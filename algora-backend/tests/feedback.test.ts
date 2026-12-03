import { Types } from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLog, Batch, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, FeedbackResponse, Problem, TrainerBatchAssignment, User } from '../src/models';
import { app, collegeId, login, resetDb, startDb, stopDb, tok } from './helpers';
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
afterEach(() => vi.useRealTimers());
const DAY = 86_400_000;
const good = (over: Record<string, unknown> = {}) => ({
  classRating: 4, labRating: 'DIDNT_ATTEND', learningFeedback: 'The worked example helped', revisit: 'Two Sum', confidence: 3, blockers: ['NOT_ENOUGH_TIME'], ...over,
});
let seq = 0;
async function student(batchId: Types.ObjectId | null, name: string) {
  const n = ++seq;
  const u = await User.create({ googleSub: `fs-${n}`, email: `fs${n}@example.com`, role: 'STUDENT', fullName: name, rollNumber: `22AG1A${String(n).padStart(4, '0')}`, collegeId: collegeId() });
  if (batchId) await Enrollment.create({ studentId: u._id, batchId, status: 'ACTIVE' });
  return { user: u, s: await login(tok(`fs-${n}`, u.email, name)) };
}
async function world() {
  const admin = await login(tok('sub-admin', 'admin@example.com', 'Admin'));
  const adminUser = (await User.findOne({ email: 'admin@example.com' }))!;
  const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: adminUser._id });
  const ch1 = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 1 });
  const ch2 = await Chapter.create({ courseId: course._id, title: 'Trees', order: 2 });
  await Problem.create({ chapterId: ch1._id, courseId: course._id, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', slug: 'two-sum', difficulty: 'EASY', order: 1 });
  const mk = async (name: string) => {
    const batch = await Batch.create({ name, status: 'ACTIVE', createdBy: adminUser._id });
    const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: adminUser._id });
    for (const c of [ch1, ch2]) await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: c._id, isVisible: true });
    return { batch, bc };
  };
  const A = await mk('Batch A'); const B = await mk('Batch B');
  const trainerUser = await User.create({ googleSub: 'tr1', email: 'tr1@example.com', role: 'TRAINER', fullName: 'Trainer', trainerId: 'tr_1' });
  await TrainerBatchAssignment.create({ trainerId: trainerUser._id, batchId: A.batch._id, status: 'ACTIVE', assignedBy: adminUser._id });
  const trainer = await login(tok('tr1', 'tr1@example.com', 'Trainer'));
  const url = (b: typeof A, ch = ch1, tail = '') => `/batches/${b.batch._id}/courses/${course._id}/chapters/${ch._id}/feedback${tail}`;
  const toggle = (who: typeof admin, b: typeof A, enabled: boolean, ch = ch1) => who.call('put', url(b, ch), { enabled });
  const submit = (who: typeof admin, b: typeof A, body: unknown, ch = ch1) =>
    who.call('post', `/student/chapters/${ch._id}/feedback`, { batchCourseId: String(b.bc._id), answers: body });
  return { admin, trainer, A, B, ch1, ch2, course, url, toggle, submit };
}
describe('feedback controls', () => {
  it('defaults off, is scoped to the batch chapter, and lists in chapter access', async () => {
    const w = await world();
    const before = (await w.admin.call('get', `/batches/${w.A.batch._id}/chapter-access`)).body.items[0].chapters;
    expect(before.every((c: any) => c.feedbackOpen === false)).toBe(true);
    expect((await w.toggle(w.admin, w.A, true)).body.enabled).toBe(true);
    const a = (await w.admin.call('get', `/batches/${w.A.batch._id}/chapter-access`)).body.items[0].chapters;
    expect(a.find((c: any) => c.chapterId === String(w.ch1._id)).feedbackOpen).toBe(true);
    expect(a.find((c: any) => c.chapterId === String(w.ch2._id)).feedbackOpen).toBe(false);
    const b = (await w.admin.call('get', `/batches/${w.B.batch._id}/chapter-access`)).body.items[0].chapters;
    expect(b.every((c: any) => c.feedbackOpen === false)).toBe(true);
  });
  it('records the latest close time only on open-to-closed and is idempotent', async () => {
    const w = await world();
    await w.toggle(w.admin, w.A, true);
    expect((await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!.feedbackClosedAt).toBeUndefined();
    await w.toggle(w.admin, w.A, false);
    const first = (await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!.feedbackClosedAt!;
    expect(first).toBeInstanceOf(Date);
    await new Promise((r) => setTimeout(r, 15));
    await w.toggle(w.admin, w.A, false); // already closed: unchanged
    expect((await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!.feedbackClosedAt!.getTime()).toBe(first.getTime());
    await w.toggle(w.admin, w.A, true); await w.toggle(w.admin, w.A, true);
    await new Promise((r) => setTimeout(r, 15));
    await w.toggle(w.admin, w.A, false);
    expect((await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!.feedbackClosedAt!.getTime()).toBeGreaterThan(first.getTime());
  });
  it('lets a trainer toggle only their own batch and blocks students', async () => {
    const w = await world();
    expect((await w.toggle(w.trainer, w.A, true)).status).toBe(200);
    expect((await w.toggle(w.trainer, w.B, true)).status).toBe(404);
    const { s } = await student(w.A.batch._id, 'S');
    expect((await w.toggle(s, w.A, true)).status).toBe(403);
  });
});
describe('student form', () => {
  it('shows state on the chapter page, submits once, and survives retries', async () => {
    const w = await world();
    const { s, user } = await student(w.A.batch._id, 'Asha');
    const page = () => s.call('get', `/student/chapters/${w.ch1._id}?batchCourseId=${w.A.bc._id}`);
    expect((await page()).body.feedback).toEqual({ open: false });
    expect((await w.submit(s, w.A, good())).status).toBe(409);
    await w.toggle(w.admin, w.A, true);
    expect((await page()).body.feedback).toEqual({ open: true });
    const form = (await s.call('get', `/student/chapters/${w.ch1._id}/feedback?batchCourseId=${w.A.bc._id}`)).body;
    expect(form.revisitOptions.map((o: any) => o.value)).toContain('Two Sum');
    const [r1, r2] = await Promise.all([w.submit(s, w.A, good()), w.submit(s, w.A, good())]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect([r1.body.alreadySubmitted, r2.body.alreadySubmitted].sort()).toEqual([false, true]);
    expect((await w.submit(s, w.A, good({ confidence: 5 }))).body.alreadySubmitted).toBe(true);
    expect(await FeedbackResponse.countDocuments()).toBe(1);
    const saved = (await FeedbackResponse.findOne())!;
    expect(String(saved.studentId)).toBe(String(user._id));
    expect(saved.rollNumber).toBe(user.rollNumber);
    expect(saved.email).toBe(user.email);
    expect(saved.labAttended).toBe(false);
    expect(saved.labRating).toBeUndefined();
    // Submitted state is not part of the chapter payload (no feedback query on a chapter visit); the form reports it on demand.
    expect((await page()).body.feedback).toEqual({ open: true });
    expect((await s.call('get', `/student/chapters/${w.ch1._id}/feedback?batchCourseId=${w.A.bc._id}`)).body.submitted).toBe(true);
    // Closing hides the form, but a retry still succeeds idempotently.
    await w.toggle(w.admin, w.A, false);
    expect((await w.submit(s, w.A, good())).body.alreadySubmitted).toBe(true);
  });
  it('validates answers, including Nothing exclusivity, and ignores client-sent identity', async () => {
    const w = await world();
    await w.toggle(w.admin, w.A, true);
    const { s } = await student(w.A.batch._id, 'V');
    for (const bad of [
      good({ classRating: 0 }), good({ classRating: 6 }), good({ classRating: undefined }), good({ labRating: 'x' }), good({ learningFeedback: '   ' }),
      good({ confidence: 'DIDNT_ATTEND' }), good({ confidence: undefined }), good({ blockers: ['NOTHING', 'PLATFORM_ISSUE'] }), good({ blockers: ['BOGUS'] }),
      good({ email: 'x@y.z' }), good({ studentId: String(new Types.ObjectId()) }),
    ]) expect((await w.submit(s, w.A, bad)).status).toBe(400);
    expect(await FeedbackResponse.countDocuments()).toBe(0);
    expect((await w.submit(s, w.A, good({ revisit: undefined, blockers: ['NOTHING'], classRating: 'DIDNT_ATTEND' }))).status).toBe(200);
  });
  it('requires enrollment, chapter visibility and the right batch', async () => {
    const w = await world();
    await w.toggle(w.admin, w.A, true);
    await w.toggle(w.admin, w.B, true);
    const outsider = await student(null, 'Out');
    const inB = await student(w.B.batch._id, 'InB');
    const inA = await student(w.A.batch._id, 'InA');
    expect((await w.submit(outsider.s, w.A, good())).status).toBe(404);
    expect((await w.submit(inB.s, w.A, good())).status).toBe(404); // another batch's form
    await BatchChapterAccess.updateOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }, { $set: { isVisible: false } });
    expect((await w.submit(inA.s, w.A, good())).status).toBe(404); // hidden chapter
    expect((await inA.s.call('get', `/student/chapters/${w.ch1._id}/feedback?batchCourseId=${w.A.bc._id}`)).status).toBe(404);
    await BatchChapterAccess.updateOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }, { $set: { isVisible: true } });
    await Enrollment.updateOne({ studentId: inA.user._id }, { $set: { status: 'REMOVED' } });
    expect((await w.submit(inA.s, w.A, good())).status).toBe(404);
    // Batch B's open form does not open Batch A for its own student.
    await w.toggle(w.admin, w.A, false);
    const a2 = await student(w.A.batch._id, 'A2');
    expect((await w.submit(a2.s, w.A, good())).status).toBe(409);
    expect((await w.submit(inB.s, w.B, good())).status).toBe(200);
  });
  it('does not touch progress or access', async () => {
    const w = await world();
    await w.toggle(w.admin, w.A, true);
    const { s } = await student(w.A.batch._id, 'P');
    const dash = () => s.call('get', `/student/progress?batchCourseId=${w.A.bc._id}`).then((r) => JSON.stringify(r.body.chapters));
    const before = await dash();
    await w.submit(s, w.A, good());
    expect(await dash()).toBe(before);
    expect((await s.call('get', `/student/chapters/${w.ch1._id}?batchCourseId=${w.A.bc._id}`)).status).toBe(200);
  });
});
describe('management view and CSV', () => {
  async function seed() {
    const w = await world();
    await w.toggle(w.admin, w.A, true);
    const rows = [
      good({ classRating: 5, labRating: 4, confidence: 5, blockers: ['NOTHING'] }),
      good({ classRating: 2, labRating: 'DIDNT_ATTEND', confidence: 2, blockers: ['NOT_ENOUGH_TIME', 'PLATFORM_ISSUE'], learningFeedback: '=HYPERLINK("x")' }),
      good({ classRating: 'DIDNT_ATTEND', labRating: 2, confidence: 2, revisit: undefined, blockers: [] }),
    ];
    for (const [i, r] of rows.entries()) { const st = await student(w.A.batch._id, `S${i}`); expect((await w.submit(st.s, w.A, r)).status).toBe(200); }
    const other = await student(w.B.batch._id, 'OtherBatch');
    await w.toggle(w.admin, w.B, true); await w.submit(other.s, w.B, good({ classRating: 1 }));
    return w;
  }
  it('summarises ratings excluding "Didn’t attend", blockers and written responses', async () => {
    const w = await seed();
    const v = (await w.admin.call('get', w.url(w.A))).body;
    expect(v.collection.open).toBe(true);
    expect(v.responseCount).toBe(3);
    expect(v.ratings.class).toEqual({ average: 3.5, count: 2, didNotAttend: 1 });
    expect(v.ratings.lab).toEqual({ average: 3, count: 2, didNotAttend: 1 });
    expect(v.ratings.confidence.average).toBe(3);
    const counts = Object.fromEntries(v.blockers.map((b: any) => [b.key, b.count]));
    expect(counts).toMatchObject({ NOTHING: 1, NOT_ENOUGH_TIME: 1, PLATFORM_ISSUE: 1, TOO_DIFFICULT: 0 });
    expect(v.responses.items).toHaveLength(3);
    expect(JSON.stringify(v)).not.toMatch(/@example\.com|22AG1A/);
    expect((await w.admin.call('get', w.url(w.B))).body.responseCount).toBe(1);
  });
  it('scopes view and export by role and batch', async () => {
    const w = await seed();
    expect((await w.trainer.call('get', w.url(w.A))).status).toBe(200);
    expect((await w.trainer.call('get', w.url(w.B))).status).toBe(404);
    expect((await w.trainer.call('get', w.url(w.B, w.ch1, '/export'))).status).toBe(404);
    const { s } = await student(w.A.batch._id, 'Nope');
    expect((await s.call('get', w.url(w.A))).status).toBe(403);
    expect((await s.call('get', w.url(w.A, w.ch1, '/export'))).status).toBe(403);
  });
  it('exports CSV open or closed, without identity by default, neutralising formulas', async () => {
    const w = await seed();
    for (const phase of ['open', 'closed']) {
      if (phase === 'closed') await w.toggle(w.admin, w.A, false);
      const r = await w.admin.call('get', w.url(w.A, w.ch1, '/export'));
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toMatch(/text\/csv/);
      expect(r.headers['content-disposition']).toMatch(/attachment; filename="feedback-Batch-A-Arrays\.csv"/);
      const lines = r.text.trim().split('\n');
      expect(lines[0].startsWith('Submitted at,How would you rate today’s class?,')).toBe(true);
      expect(lines[0].split(',').length).toBeGreaterThanOrEqual(7);
      expect(r.text).not.toMatch(/@example\.com|22AG1A/);
      expect(r.text).toContain('Didn’t attend');
      expect(r.text).toContain('\'=HYPERLINK');
      expect(r.text).toContain('Not enough time; Platform issue');
    }
    expect((await w.trainer.call('get', w.url(w.A, w.ch1, '/export?includeStudent=true'))).status).toBe(403);
    const withId = await w.admin.call('get', w.url(w.A, w.ch1, '/export?includeStudent=true'));
    expect(withId.text).toMatch(/@example\.com/);
    expect(await AuditLog.countDocuments({ action: 'chapter.feedback.export' })).toBe(3);
  });
});
describe('Super Admin deletion', () => {
  async function closedWorld() {
    const w = await world();
    await w.toggle(w.admin, w.A, true); await w.toggle(w.admin, w.B, true);
    const a = await student(w.A.batch._id, 'A'); const a2 = await student(w.A.batch._id, 'A2'); const b = await student(w.B.batch._id, 'B');
    await w.submit(a.s, w.A, good()); await w.submit(a2.s, w.A, good()); await w.submit(b.s, w.B, good());
    await w.admin.call('put', w.url(w.A, w.ch2), { enabled: true });
    await w.admin.call('put', w.url(w.A, w.ch2), { enabled: false });
    await w.toggle(w.admin, w.A, false);
    const del = (who: typeof w.admin) => who.call('delete', w.url(w.A, w.ch1, '/responses'), { confirm: true });
    const closeAt = async (at: Date) => BatchChapterAccess.updateOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }, { $set: { feedbackClosedAt: at } });
    return { ...w, a, b, del, closeAt };
  }
  it('denies non-Super-Admin roles and students', async () => {
    const w = await closedWorld();
    await w.closeAt(new Date(Date.now() - 2 * DAY));
    expect((await w.del(w.trainer)).status).toBe(403);
    expect((await w.del(w.a.s)).status).toBe(403);
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id })).toBe(2);
  });
  it('is blocked while open and blocked 1 ms before 24h, allowed at 24h', async () => {
    const w = await closedWorld();
    const fixed = new Date();
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(fixed);
    await w.closeAt(new Date(fixed.getTime() - DAY + 1));
    const view = (await w.admin.call('get', w.url(w.A))).body;
    expect(view.deletion).toMatchObject({ canDelete: false, reason: 'WAITING' });
    expect(new Date(view.deletion.availableAt).getTime()).toBe(fixed.getTime() + 1);
    const early = await w.del(w.admin);
    expect(early.status).toBe(409); expect(early.body.error.code).toBe('DELETE_LOCKED');
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id })).toBe(2);
    await w.closeAt(new Date(fixed.getTime() - DAY));
    expect((await w.admin.call('get', w.url(w.A))).body.deletion.canDelete).toBe(true);
    // A trainer view of the same state is not deletable.
    expect((await w.trainer.call('get', w.url(w.A))).body.deletion.canDelete).toBe(false);
    const ok = await w.del(w.admin);
    expect(ok.status).toBe(200); expect(ok.body.deleted).toBe(2);
  });
  it('deletes only the selected batch chapter and keeps settings, users and enrollment', async () => {
    const w = await closedWorld();
    await w.closeAt(new Date(Date.now() - 2 * DAY));
    const ch2Student = await student(w.A.batch._id, 'C2');
    await FeedbackResponse.create({ batchId: w.A.batch._id, batchCourseId: w.A.bc._id, courseId: w.course._id, chapterId: w.ch2._id, studentId: ch2Student.user._id, classAttended: true, classRating: 3, labAttended: true, labRating: 3, learningFeedback: 'x', confidence: 3 });
    expect((await w.del(w.admin)).status).toBe(200);
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id })).toBe(0);
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id, chapterId: w.ch2._id })).toBe(1);
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.B.bc._id })).toBe(1);
    const acc = (await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!;
    expect(acc.feedbackOpen).toBe(false); expect(acc.isVisible).toBe(true);
    expect(await Chapter.countDocuments()).toBe(2);
    expect(await Enrollment.countDocuments({ batchId: w.A.batch._id })).toBe(3);
    expect(await User.exists({ _id: w.a.user._id })).toBeTruthy();
    const v = (await w.admin.call('get', w.url(w.A))).body;
    expect(v.responseCount).toBe(0); expect(v.ratings.class.average).toBeNull(); expect(v.collection.open).toBe(false);
    expect(await AuditLog.countDocuments({ action: 'chapter.feedback.delete_responses' })).toBe(1);
    // Fresh round: reopening lets the same student submit again.
    await w.toggle(w.admin, w.A, true);
    expect((await w.submit(w.a.s, w.A, good())).body.alreadySubmitted).toBe(false);
  });
  it('locks on reopen, keeps responses, and restarts the countdown on the next close', async () => {
    const w = await closedWorld();
    await w.closeAt(new Date(Date.now() - 2 * DAY));
    await w.toggle(w.admin, w.A, true);
    const open = await w.del(w.admin);
    expect(open.status).toBe(409); expect(open.body.error.code).toBe('FEEDBACK_OPEN');
    expect((await w.admin.call('get', w.url(w.A))).body.deletion).toMatchObject({ canDelete: false, reason: 'COLLECTION_OPEN', availableAt: null });
    expect((await w.submit(w.a.s, w.A, good())).body.alreadySubmitted).toBe(true); // one-response rule survives reopen
    expect(await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id })).toBe(2);
    await w.toggle(w.admin, w.A, false);
    const again = await w.del(w.admin);
    expect(again.status).toBe(409); expect(again.body.error.code).toBe('DELETE_LOCKED');
    const v = (await w.admin.call('get', w.url(w.A))).body;
    expect(new Date(v.deletion.availableAt).getTime()).toBeGreaterThan(Date.now() + DAY - 60_000);
  });
  it('requires explicit confirmation and never lets a reopen racing the delete lose responses', async () => {
    const w = await closedWorld();
    await w.closeAt(new Date(Date.now() - 2 * DAY));
    expect((await w.admin.call('delete', w.url(w.A, w.ch1, '/responses'), {})).status).toBe(400);
    const [d, o] = await Promise.all([w.del(w.admin), w.toggle(w.admin, w.A, true)]);
    expect(o.status).toBe(200);
    const open = (await BatchChapterAccess.findOne({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id }))!.feedbackOpen;
    const remaining = await FeedbackResponse.countDocuments({ batchCourseId: w.A.bc._id, chapterId: w.ch1._id });
    // Either the delete ran first (form then reopened, empty) or the reopen won (nothing deleted).
    if (d.status === 200) expect(remaining).toBe(0); else { expect(d.status).toBe(409); expect(remaining).toBe(2); }
    expect(open).toBe(true);
  });
});
