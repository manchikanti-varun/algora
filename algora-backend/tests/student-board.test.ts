import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app, collegeId, evidenceFor, resetDb, startDb, stopDb, verifiedLink } from './helpers';
import { AttendanceRecord, AttendanceSession, Batch, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, LeetcodeLink, Problem, SolveEvidence, User } from '../src/models';
import { AiPractice } from '../src/models/ai';
import { createMemo } from '../src/lib/memo';
import { signSession } from '../src/modules/auth/session';
import { batchCourseBoard, studentBatchCourseBoard, scopeProblems } from '../src/modules/progress/progress.service';
import { studentAttendanceData } from '../src/modules/attendance/attendance.service';
import { courseContent } from '../src/modules/progress/course-content';
import { contentFor } from '../src/modules/progress/progress.service';
/**
 * The single-query student board must rank exactly like the management board; the dashboard no longer carries the rank or the
 * practice card (separate requests); the memo refreshes ahead without ever serving an expired or pre-write value.
 */
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
const cookieOf = (u: { _id: unknown; sessionVersion?: number | null }) => `algora_session=${signSession(String(u._id), u.sessionVersion ?? 0)}`;
async function world() {
  const admin = await User.create({ googleSub: 'admin', email: 'admin@example.com', role: 'SUPER_ADMIN', fullName: 'Admin' });
  const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: admin._id });
  const batch = await Batch.create({ name: 'Batch A', status: 'ACTIVE', createdBy: admin._id });
  const otherBatch = await Batch.create({ name: 'Batch B', status: 'ACTIVE', createdBy: admin._id });
  const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: admin._id });
  const otherBc = await BatchCourse.create({ batchId: otherBatch._id, courseId: course._id, status: 'ACTIVE', assignedBy: admin._id });
  const visible = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 0 });
  const hidden = await Chapter.create({ courseId: course._id, title: 'Graphs', order: 1 });
  const mk = (chapter: typeof visible, slug: string, difficulty: 'EASY' | 'MEDIUM' | 'HARD', order: number) =>
    Problem.create({ chapterId: chapter._id, courseId: course._id, title: slug, url: `https://leetcode.com/problems/${slug}/`, slug, difficulty, order });
  await Promise.all([mk(visible, 'two-sum', 'EASY', 0), mk(visible, 'three-sum', 'MEDIUM', 1), mk(visible, 'trap-water', 'HARD', 2), mk(hidden, 'dfs-graph', 'EASY', 0)]);
  await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: visible._id, isVisible: true });
  await BatchChapterAccess.create({ batchCourseId: otherBc._id, chapterId: hidden._id, isVisible: true });
  const student = async (n: number, slugs: string[], opts: { batchId?: Types.ObjectId; consent?: boolean; status?: 'ACTIVE' | 'SUSPENDED'; enrolled?: boolean } = {}) => {
    const u = await User.create({ googleSub: `s${n}`, email: `s${n}@example.com`, role: 'STUDENT', fullName: `Student ${n}`, rollNumber: `AB${String(n).padStart(8, '0')}`, collegeId: collegeId(), status: opts.status ?? 'ACTIVE' });
    if (opts.enrolled !== false) await Enrollment.create({ studentId: u._id, batchId: opts.batchId ?? batch._id, status: 'ACTIVE', enrolledBy: admin._id });
    const link = await verifiedLink(u._id, `lc_${n}`);
    if (opts.consent === false) await LeetcodeLink.updateOne({ _id: link._id }, { $unset: { consentedAt: 1 } });
    for (const slug of slugs) await evidenceFor(u._id, link, slug);
    return { u, link };
  };
  return { admin, course, batch, bc, otherBc, visible, hidden, student };
}
describe('student board', () => {
  it('ranks exactly like the management board, including ties, hidden problems, no consent, no link and suspended students', async () => {
    const w = await world();
    const a = await w.student(1, ['two-sum', 'three-sum', 'trap-water']);
    await w.student(2, ['two-sum', 'three-sum']);
    await w.student(3, ['two-sum', 'three-sum']); // ties with student 2
    await w.student(4, ['two-sum', 'dfs-graph']); // dfs-graph is in a chapter this batch cannot see
    await w.student(5, ['two-sum'], { consent: false }); // withdrew consent: evidence does not count
    await w.student(6, []);
    await w.student(7, ['two-sum'], { status: 'SUSPENDED' }); // not on the board
    await w.student(8, ['two-sum'], { batchId: (await Batch.findOne({ name: 'Batch B' }))!._id }); // another batch
    const noLink = await User.create({ googleSub: 's9', email: 's9@example.com', role: 'STUDENT', fullName: 'Student 9', rollNumber: 'AB00000009', collegeId: collegeId() });
    await Enrollment.create({ studentId: noLink._id, batchId: w.batch._id, status: 'ACTIVE', enrolledBy: w.admin._id });
    await SolveEvidence.create({ studentId: noLink._id, slug: 'two-sum', leetcodeUsername: 'x', status: 'VERIFIED', source: 'MOCK_DEV' }); // legacy row without a link
    const expected = await batchCourseBoard(String(w.bc._id));
    const content = contentFor(await courseContent(w.course._id), [w.visible._id]);
    const actual = await studentBatchCourseBoard(w.batch._id, scopeProblems([content]));
    expect(actual.scope).toEqual(expected!.scope);
    expect(actual.rows.map(({ lastSyncAt: _a, ...row }) => row)).toEqual(expected!.rows.map(({ lastSyncAt: _a, ...row }) => row));
    expect(actual.rows.find((r) => r.name === 'Student 1')!.points).toBe(10 + 20 + 30);
    expect(actual.rows.map((r) => r.name)).not.toContain('Student 7');
    expect(actual.rows.find((r) => r.name === 'Student 9')!.points).toBe(0);
    expect(a.u.fullName).toBe('Student 1');
  });
  it('answers an empty scope without touching evidence', async () => {
    const w = await world();
    await w.student(1, ['two-sum']);
    const board = await studentBatchCourseBoard(w.batch._id, new Map());
    expect(board.rows).toHaveLength(1);
    expect(board.rows[0]).toMatchObject({ solved: 0, points: 0, completionPct: null });
  });
});
describe('dashboard, rank, practice and contexts', () => {
  it('keeps the rank and the practice card out of the dashboard and serves them separately', async () => {
    const w = await world();
    const s1 = await w.student(1, ['two-sum', 'three-sum']);
    const s2 = await w.student(2, ['two-sum']);
    const problem = (await Problem.findOne({ slug: 'two-sum' }))!;
    await AiPractice.create({ _id: String(s1.u._id), batchCourseId: String(w.bc._id), problemId: String(problem._id) });
    const dash = await request(app).get(`/api/v1/student/dashboard?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(s1.u));
    expect(dash.status).toBe(200);
    expect(dash.body.summary).not.toHaveProperty('batchRank');
    expect(dash.body).not.toHaveProperty('previousPractice');
    expect(dash.body.summary.verifiedSolved).toBe(2);
    const rank1 = await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(s1.u));
    const rank2 = await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(s2.u));
    expect([rank1.body, rank2.body]).toEqual([{ batchRank: 1 }, { batchRank: 2 }]);
    const practice = await request(app).get('/api/v1/student/practice').set('Cookie', cookieOf(s1.u));
    expect(practice.status).toBe(200);
    expect(practice.body.previousPractice).toMatchObject({ title: 'two-sum', batchCourseId: String(w.bc._id) });
    expect((await request(app).get('/api/v1/student/practice').set('Cookie', cookieOf(s2.u))).body).toEqual({ previousPractice: null });
    const lb = await request(app).get(`/api/v1/student/leaderboard?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(s2.u));
    expect(lb.body.me).toMatchObject({ rank: 2, points: 10, isMe: true });
    expect(lb.body.items.every((r: Record<string, unknown>) => !('studentId' in r) || r.studentId === undefined)).toBe(true);
  });
  it('refuses a rank or leaderboard for a course the student is not enrolled in, and for non-students', async () => {
    const w = await world();
    const s1 = await w.student(1, ['two-sum']);
    for (const path of [`/api/v1/student/rank?batchCourseId=${w.otherBc._id}`, `/api/v1/student/leaderboard?batchCourseId=${w.otherBc._id}`]) {
      expect((await request(app).get(path).set('Cookie', cookieOf(s1.u))).status).toBe(404);
    }
    const outsider = await User.create({ googleSub: 'x', email: 'x@example.com', role: 'STUDENT', fullName: 'X', rollNumber: 'ZZ00000001', collegeId: collegeId() });
    expect((await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(outsider))).status).toBe(404);
    expect((await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`)).status).toBe(401);
    expect((await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(w.admin))).status).toBe(403);
    expect((await request(app).get('/api/v1/student/contexts').set('Cookie', cookieOf(w.admin))).status).toBe(403);
    const ctx = await request(app).get('/api/v1/student/contexts').set('Cookie', cookieOf(s1.u));
    expect(ctx.body.contexts).toEqual([expect.objectContaining({ batchCourseId: String(w.bc._id), batchName: 'Batch A', courseTitle: 'DSA' })]);
  });
  it('answers the leaderboard without a batchCourseId with the first course, and refuses it when there is none', async () => {
    const w = await world();
    const s1 = await w.student(1, ['two-sum']);
    const lb = await request(app).get('/api/v1/student/leaderboard').set('Cookie', cookieOf(s1.u));
    expect(lb.status).toBe(200);
    expect(lb.body.me).toMatchObject({ rank: 1, points: 10, isMe: true });
    const none = await User.create({ googleSub: 'n', email: 'n@example.com', role: 'STUDENT', fullName: 'N', rollNumber: 'NN00000001', collegeId: collegeId() });
    expect((await request(app).get('/api/v1/student/leaderboard').set('Cookie', cookieOf(none))).status).toBe(404);
  });
  it('shows a new solve in the rank right after the cache is cleared (a finished progress update)', async () => {
    process.env.ALGORA_BOARD_CACHE = 'on';
    try {
      const w = await world();
      const s1 = await w.student(1, ['two-sum']);
      const s2 = await w.student(2, ['two-sum', 'three-sum']);
      const rank = async () => (await request(app).get(`/api/v1/student/rank?batchCourseId=${w.bc._id}`).set('Cookie', cookieOf(s1.u))).body.batchRank;
      expect(await rank()).toBe(2);
      await evidenceFor(s1.u._id, s1.link, 'trap-water');
      expect(await rank()).toBe(2); // cached for a few seconds, like before
      (await import('../src/modules/progress/progress.service.js')).clearBoardCache();
      expect(await rank()).toBe(1);
      expect(s2.u.fullName).toBe('Student 2');
    } finally {
      process.env.ALGORA_BOARD_CACHE = 'off';
    }
  });
});
describe('attendance', () => {
  it('returns the same totals, per-type counts, history and batch names as before for every filter', async () => {
    const w = await world();
    const s1 = await w.student(1, []);
    const other = await Batch.create({ name: 'Batch Z', status: 'ACTIVE', createdBy: w.admin._id });
    await Enrollment.create({ studentId: s1.u._id, batchId: other._id, status: 'ACTIVE', enrolledBy: w.admin._id });
    const mk = async (date: string, type: 'MORNING' | 'AFTERNOON', status: 'PRESENT' | 'ABSENT', batchId = w.batch._id, sessionStatus: 'FINALIZED' | 'DRAFT' = 'FINALIZED') => {
      const session = await AttendanceSession.create({ batchId, batchName: 'x', attendanceDate: date, sessionType: type, attendanceTime: '09:30', status: sessionStatus, createdBy: w.admin._id });
      await AttendanceRecord.create({ sessionId: session._id, studentId: s1.u._id, batchId, rollNumber: s1.u.rollNumber ?? '', attendanceDate: date, sessionType: type, sessionStatus, status });
    };
    await mk('2026-12-01', 'MORNING', 'PRESENT'); await mk('2026-12-01', 'AFTERNOON', 'ABSENT'); await mk('2026-12-02', 'MORNING', 'PRESENT');
    await mk('2026-12-03', 'MORNING', 'PRESENT', other._id); await mk('2026-12-04', 'MORNING', 'PRESENT', w.batch._id, 'DRAFT');
    const id = String(s1.u._id);
    const all = await studentAttendanceData(id, {});
    expect(all.summary).toMatchObject({ eligible: 4, present: 3, absent: 1, morning: { eligible: 3, present: 3 }, afternoon: { eligible: 1, present: 0 } });
    expect(all.history).toHaveLength(4); // the draft session is never counted
    expect(all.student.batches.map((b) => b.name).sort()).toEqual(['Batch A', 'Batch Z']);
    expect(all.student.college).toBe('JNTU');
    expect((await studentAttendanceData(id, { sessionType: 'MORNING' })).summary).toMatchObject({ eligible: 3, present: 3, morning: { eligible: 3 }, afternoon: { eligible: 1 } });
    expect((await studentAttendanceData(id, { batchId: String(other._id) })).summary).toMatchObject({ eligible: 1, present: 1 });
    expect((await studentAttendanceData(id, { from: '2026-12-02', to: '2026-12-03' })).summary).toMatchObject({ eligible: 2, present: 2 });
    expect((await studentAttendanceData(id, { status: 'ABSENT' })).history).toHaveLength(1);
    expect((await studentAttendanceData(id, { batchId: String(w.otherBc._id) })).summary).toMatchObject({ eligible: 0, present: 0, percentage: null });
    await expect(studentAttendanceData(String(w.admin._id), {})).rejects.toMatchObject({ status: 404 });
  });
});
describe('createMemo refresh-ahead', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it('serves the cached value and reloads once in the background after the refresh-ahead age', async () => {
    const memo = createMemo<number>(10_000, 10, { refreshAheadMs: 4_000 });
    let n = 0; const load = vi.fn(async () => ++n);
    expect(await memo.get('k', load)).toBe(1);
    vi.advanceTimersByTime(3_000);
    expect(await memo.get('k', load)).toBe(1); expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2_000); // age 5 s: past the refresh-ahead age
    const [first, second] = [memo.get('k', load), memo.get('k', load)]; // both before the reload finishes
    expect([await first, await second]).toEqual([1, 1]); // the cached value: nobody waits, and only one reload was started
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(await memo.get('k', load)).toBe(2); // the replaced entry is fresh again
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('never serves a value older than the TTL: an expired entry is reloaded and awaited', async () => {
    const memo = createMemo<number>(10_000, 10, { refreshAheadMs: 4_000 });
    let n = 0; const load = async () => ++n;
    expect(await memo.get('k', load)).toBe(1);
    vi.advanceTimersByTime(11_000);
    expect(await memo.get('k', load)).toBe(2);
  });
  it('clear() drops entries and a reload that started before it cannot put old data back', async () => {
    const memo = createMemo<string>(10_000, 10, { refreshAheadMs: 4_000 });
    let release!: (v: string) => void;
    let calls = 0;
    const load = () => (++calls === 1 ? Promise.resolve('v1') : calls === 2 ? new Promise<string>((r) => { release = r; }) : Promise.resolve('after-write'));
    expect(await memo.get('k', load)).toBe('v1');
    vi.advanceTimersByTime(5_000);
    expect(await memo.get('k', load)).toBe('v1'); // starts the slow background reload
    memo.clear(); // a write happened
    release('old-data'); // the reload that began before the write finishes
    await vi.advanceTimersByTimeAsync(0);
    expect(await memo.get('k', load)).toBe('after-write');
  });
  it('keeps serving the cached value when a background reload fails and does not cache the failure', async () => {
    const memo = createMemo<number>(10_000, 10, { refreshAheadMs: 4_000 });
    let calls = 0;
    const load = async () => { if (++calls === 2) throw new Error('db down'); return calls; };
    expect(await memo.get('k', load)).toBe(1);
    vi.advanceTimersByTime(5_000);
    expect(await memo.get('k', load)).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(await memo.get('k', load)).toBe(1); // reload failed: the cached value stays until it expires
    vi.advanceTimersByTime(6_000);
    expect(await memo.get('k', load)).toBe(3);
  });
});
