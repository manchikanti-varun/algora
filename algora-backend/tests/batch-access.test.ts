import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { Batch, BatchAccessRequest, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, PendingEnrollment, Problem, TrainerBatchAssignment, User } from '../src/models';
import { app, collegeId, login, otherCollege, resetDb, startDb, stopDb, tok } from './helpers';
/** Super Admin approval for batch access through one shareable registration link per batch. */
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
async function world() {
  const admin = await login(tok('sub-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
  const adminId = (await User.findOne({ role: 'SUPER_ADMIN' }).lean())!._id;
  const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: adminId });
  const chapter = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 0 });
  const problem = await Problem.create({ chapterId: chapter._id, courseId: course._id, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', slug: 'two-sum', difficulty: 'EASY', order: 0 });
  const mkBatch = async (name: string) => {
    const batch = await Batch.create({ name, status: 'ACTIVE', createdBy: adminId });
    const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: adminId });
    await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true, studentAiEnabled: true });
    const code = (await admin.call('get', `/batches/${batch._id}/access-requests/link`)).body.code as string;
    return { batch, bc, code };
  };
  const A = await mkBatch('Batch A'); const B = await mkBatch('Batch B');
  const trainer = await User.create({ googleSub: 'sub-trainer', email: 'trainer@example.com', role: 'TRAINER', fullName: 'Rahul', trainerId: 'tr_rahul' });
  await TrainerBatchAssignment.create({ trainerId: trainer._id, batchId: A.batch._id, assignedBy: adminId });
  const student = async (n: number, college = collegeId()) => {
    await User.create({ googleSub: `s${n}`, email: `s${n}@example.com`, role: 'STUDENT', fullName: `Student ${n}`, rollNumber: `AB${String(n).padStart(8, '0')}`, collegeId: college });
    return login(tok(`s${n}`, `s${n}@example.com`, `Student ${n}`));
  };
  return { admin, adminId, chapter, problem, A, B, student, trainer: () => login(tok('sub-trainer', 'trainer@example.com', 'Rahul')) };
}
type Session = Awaited<ReturnType<typeof login>>;
async function contentStatuses(s: Session, bcId: unknown, chapterId: unknown, problemId: unknown) {
  const q = `batchCourseId=${bcId}`;
  return {
    chapter: (await s.call('get', `/student/chapters/${chapterId}?${q}`)).status,
    problem: (await s.call('get', `/student/problems/${problemId}?${q}`)).status,
    ai: (await s.call('get', `/student/ai/availability?${q}&problemId=${problemId}`)).status,
    feedback: (await s.call('get', `/student/chapters/${chapterId}/feedback?${q}`)).status,
    leaderboard: (await s.call('get', `/student/leaderboard?${q}`)).status,
    rank: (await s.call('get', `/student/rank?${q}`)).status,
    dashboard: (await s.call('get', `/student/dashboard?${q}`)).status,
  };
}
const LOCKED = { chapter: 404, problem: 404, ai: 404, feedback: 404, leaderboard: 404, rank: 404, dashboard: 404 };
describe('batch access requests', () => {
  it('one link per batch; Request Access creates one pending request; pending students cannot reach any course content', async () => {
    const w = await world();
    const s1 = await w.student(1); const s2 = await w.student(2);
    for (const s of [s1, s2]) {
      expect((await s.call('get', `/student/join/${w.A.code}`)).body).toMatchObject({ batch: { name: 'Batch A', open: true }, state: 'NONE' });
      const r = await s.call('post', `/student/join/${w.A.code}/request`);
      expect(r.status).toBe(201);
      expect(r.body.state).toBe('PENDING');
      expect((await s.call('post', `/student/join/${w.A.code}/request`)).body.state).toBe('PENDING'); // repeat: no change
    }
    expect(await BatchAccessRequest.countDocuments({ batchId: w.A.batch._id })).toBe(2);
    expect((await s1.call('get', '/student/access-requests')).body.items).toEqual([expect.objectContaining({ batchName: 'Batch A' })]);
    expect((await s1.call('get', '/student/courses')).body.items).toEqual([]);
    expect(await contentStatuses(s1, w.A.bc._id, w.chapter._id, w.problem._id)).toEqual(LOCKED);
    expect((await s1.call('get', '/student/join/not-a-real-code')).status).toBe(404);
    expect((await w.admin.call('get', `/batches/${w.A.batch._id}/access-requests/link`)).body.code).toBe(w.A.code); // stable link
  });
  it('approval unlocks only the intended batch, is safe to repeat, and keeps existing enrollments', async () => {
    const w = await world();
    const s1 = await w.student(1);
    await s1.call('post', `/student/join/${w.A.code}/request`);
    await s1.call('post', `/student/join/${w.B.code}/request`);
    const id = (await User.findOne({ googleSub: 's1' }).lean())!._id;
    const first = await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(id)] });
    expect(first.body.results).toEqual([{ studentId: String(id), result: 'ENROLLED' }]);
    const enrolledAt = (await Enrollment.findOne({ studentId: id, batchId: w.A.batch._id }).lean())!.enrolledAt;
    const again = await Promise.all([1, 2, 3].map(() => w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(id)] })));
    expect(again.map((r) => r.body.results[0].result)).toEqual(['ALREADY_ENROLLED', 'ALREADY_ENROLLED', 'ALREADY_ENROLLED']);
    expect(await Enrollment.countDocuments({ studentId: id })).toBe(1);
    expect((await Enrollment.findOne({ studentId: id, batchId: w.A.batch._id }).lean())!.enrolledAt).toEqual(enrolledAt);
    const open = (await s1.call('get', `/student/join/${w.A.code}`)).body;
    expect(open).toMatchObject({ state: 'ENROLLED', courseHref: `/student/courses/${w.A.bc._id}` });
    const a = await contentStatuses(s1, w.A.bc._id, w.chapter._id, w.problem._id);
    expect([a.chapter, a.problem, a.ai, a.feedback, a.leaderboard, a.rank, a.dashboard]).toEqual([200, 200, 200, 200, 200, 200, 200]);
    expect(await contentStatuses(s1, w.B.bc._id, w.chapter._id, w.problem._id)).toEqual(LOCKED); // Batch B still pending
    expect((await s1.call('get', `/student/join/${w.B.code}`)).body.state).toBe('PENDING');
    expect((await s1.call('get', '/student/access-requests')).body.items).toEqual([expect.objectContaining({ batchName: 'Batch B' })]);
    // Approving a student who never asked is refused for this endpoint (the roll-number paste is the way to add them).
    const s2 = await w.student(2);
    const id2 = (await User.findOne({ googleSub: 's2' }).lean())!._id;
    expect((await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(id2)] })).body.results[0].result).toBe('NO_REQUEST');
    expect((await s2.call('get', '/student/courses')).body.items).toEqual([]);
  });
  it('a removed student can request again and is re-enrolled by approval', async () => {
    const w = await world();
    const s1 = await w.student(1);
    await s1.call('post', `/student/join/${w.A.code}/request`);
    const id = (await User.findOne({ googleSub: 's1' }).lean())!._id;
    await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(id)] });
    expect((await w.admin.call('delete', `/batches/${w.A.batch._id}/enrollments/${id}`)).status).toBe(204);
    expect((await s1.call('get', `/student/join/${w.A.code}`)).body.state).toBe('NONE');
    expect((await s1.call('post', `/student/join/${w.A.code}/request`)).body.state).toBe('PENDING');
    expect((await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(id)] })).body.results[0].result).toBe('ENROLLED');
    expect(await Enrollment.countDocuments({ studentId: id, status: 'ACTIVE' })).toBe(1);
  });
  it('Approve & Enroll from pasted roll numbers reports enrolled, already enrolled, unmatched, duplicates and invalid entries', async () => {
    const w = await world();
    const s1 = await w.student(1); await w.student(2); await w.student(3);
    await s1.call('post', `/student/join/${w.A.code}/request`); // requested
    const id3 = (await User.findOne({ googleSub: 's3' }).lean())!._id;
    await Enrollment.create({ studentId: id3, batchId: w.A.batch._id, status: 'ACTIVE' }); // already enrolled
    const text = 'AB00000001\nab00000002, AB00000003  AB00000001\nZZ99999999;short';
    const r = await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve-rolls`, { rollNumbers: text });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ enrolled: ['AB00000001', 'AB00000002'], alreadyEnrolled: ['AB00000003'], unmatched: ['ZZ99999999'], invalid: ['SHORT'], duplicates: ['AB00000001'] });
    expect(await Enrollment.countDocuments({ batchId: w.A.batch._id, status: 'ACTIVE' })).toBe(3);
    expect(await PendingEnrollment.countDocuments()).toBe(0); // unmatched: nothing reserved, no automatic enrollment later
    expect((await BatchAccessRequest.findOne({ studentId: (await User.findOne({ googleSub: 's1' }).lean())!._id }).lean())!.status).toBe('APPROVED');
    // Same paste again: nothing new.
    const again = await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve-rolls`, { rollNumbers: text });
    expect(again.body.enrolled).toEqual([]);
    expect(again.body.alreadyEnrolled).toEqual(['AB00000001', 'AB00000002', 'AB00000003']);
    // The unmatched student registers later: they still need to request access and be approved.
    await User.create({ googleSub: 's99', email: 's99@example.com', role: 'STUDENT', fullName: 'Late Student', rollNumber: 'ZZ99999999', collegeId: collegeId() });
    const late = await login(tok('s99', 's99@example.com', 'Late Student'));
    expect((await late.call('get', '/student/courses')).body.items).toEqual([]);
    expect((await late.call('post', `/student/join/${w.A.code}/request`)).body.state).toBe('PENDING');
    const lateId = (await User.findOne({ googleSub: 's99' }).lean())!._id;
    expect((await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: [String(lateId)] })).body.results[0].result).toBe('ENROLLED');
    expect((await late.call('get', '/student/courses')).body.items).toHaveLength(1);
  });
  it('lists with counts, search, college and status filters; the export matches the list across every page', async () => {
    const w = await world();
    const other = await otherCollege();
    for (let i = 1; i <= 30; i++) {
      const s = await w.student(i, i % 3 ? collegeId() : String(other._id));
      await s.call('post', `/student/join/${w.A.code}/request`);
    }
    const ids = (await User.find({ role: 'STUDENT' }, '_id rollNumber').sort({ rollNumber: 1 }).lean()).slice(0, 12).map((u) => String(u._id));
    await w.admin.call('post', `/batches/${w.A.batch._id}/access-requests/approve`, { studentIds: ids });
    const base = `/batches/${w.A.batch._id}/access-requests`;
    const first = (await w.admin.call('get', `${base}?pageSize=5`)).body;
    expect(first.counts).toEqual({ pending: 18, enrolled: 12 });
    for (const query of ['', 'status=PENDING', 'status=ENROLLED', `collegeId=${other._id}`, `q=student%201&status=PENDING&collegeId=${collegeId()}`]) {
      const rolls: string[] = []; let total = 0;
      for (let page = 1; ; page++) {
        const r = (await w.admin.call('get', `${base}?${query}&page=${page}&pageSize=7`)).body;
        total = r.total; rolls.push(...r.items.map((i: { rollNumber: string }) => i.rollNumber));
        if (page * 7 >= total) break;
      }
      const file = await w.admin.call('get', `${base}/export?${query}`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
      expect(file.headers['content-disposition']).toMatch(/filename="students-Batch-A-\d{4}-\d{2}-\d{2}\.xlsx"/);
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(file.body as any);
      const rows: string[][] = []; wb.worksheets[0].eachRow((row) => rows.push((row.values as unknown[]).slice(1).map((v) => String(v ?? ''))));
      expect(rows[0]).toEqual(['Roll number', 'Name', 'College', 'Status', 'Requested on', 'Enrolled on']);
      expect(rows.slice(1).map((r) => r[0]), query).toEqual(rolls);
      expect(JSON.stringify(rows)).not.toMatch(/@example\.com|fee|payment/i);
    }
  });
  it('trainers and students cannot approve, list, link or export through the API; anonymous requests get 401', async () => {
    const w = await world();
    const s1 = await w.student(1);
    await s1.call('post', `/student/join/${w.A.code}/request`);
    const id = String((await User.findOne({ googleSub: 's1' }).lean())!._id);
    const base = `/batches/${w.A.batch._id}/access-requests`;
    const trainer = await w.trainer();
    for (const who of [trainer, s1]) {
      for (const [method, path, body] of [['get', base], ['get', `${base}/export`], ['get', `${base}/link`], ['post', `${base}/approve`, { studentIds: [id] }], ['post', `${base}/approve-rolls`, { rollNumbers: 'AB00000001' }]] as const) {
        expect((await who.call(method, path, body)).status, `${method} ${path}`).toBe(403);
      }
    }
    expect((await request(app).get(`/api/v1${base}/export`)).status).toBe(401);
    expect((await request(app).get(`/api/v1/student/join/${w.A.code}`)).status).toBe(401);
    expect(await Enrollment.countDocuments()).toBe(0);
    expect((await trainer.call('get', `/student/join/${w.A.code}`)).status).toBe(403); // the link is for students
  });
});
