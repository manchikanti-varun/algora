import type { Types } from 'mongoose';
import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import {
  Batch, BatchChapterAccess, BatchCourse, CatalogProblem, Chapter, Course, Enrollment, LeetcodeLink, LeetcodeSyncJob, ObservedSubmission, Problem, SolveEvidence, TrainerBatchAssignment, User,
} from '../src/models';
import { recordObservations, submissionHistory, submissionUrl } from '../src/modules/leetcode/evidence.repository';
import { completionReport } from '../src/modules/analytics/analytics.service';
import { syncStudent } from '../src/modules/leetcode/leetcode-sync.service';
import { ProviderError } from '../src/modules/leetcode/leetcode.types';
import { MockProvider } from '../src/modules/leetcode/providers/mock.provider';
import { setProviderForTests } from '../src/modules/leetcode/providers/provider.registry';
import { startLeetcodeSyncJob } from '../src/jobs/leetcode-sync.job';
import { workerStep } from '../src/modules/leetcode/sync-queue';
import { clearCourseContentCache } from '../src/modules/progress/course-content';
import { collegeId, login, resetDb, startDb, stopDb, tok, verifiedLink } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
let mock: MockProvider;
let roll = 0;
beforeEach(async () => {
  await resetDb();
  clearCourseContentCache();
  mock = new MockProvider();
  setProviderForTests(mock);
  (env as any).LEETCODE_SYNC_ENABLED = true;
});
afterEach(() => { (env as any).LEETCODE_SYNC_ENABLED = false; setProviderForTests(undefined); });

const T = (m: number) => new Date(Date.UTC(2025, 0, 6, 5, 0) + m * 60_000);
async function student(name: string, username = name) {
  const u = await User.create({ googleSub: `s-${name}`, email: `${name}@x.com`, role: 'STUDENT', fullName: name, rollNumber: `AB${String(++roll).padStart(8, '0')}`, collegeId: collegeId() });
  const link = await verifiedLink(u._id, username);
  return { u, link };
}
async function course(studentIds: string[], trainerId?: Types.ObjectId) {
  const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean() ?? await User.create({ googleSub: 'a', email: env.SUPER_ADMIN_EMAIL, role: 'SUPER_ADMIN', fullName: 'Admin' });
  const c = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: admin._id });
  const batch = await Batch.create({ name: 'Batch A', status: 'ACTIVE', createdBy: admin._id });
  const bc = await BatchCourse.create({ batchId: batch._id, courseId: c._id, status: 'ACTIVE', assignedBy: admin._id });
  const chapter = await Chapter.create({ courseId: c._id, title: 'Arrays', order: 0, status: 'ACTIVE' });
  await CatalogProblem.create({ problemNumber: 1, title: 'Two Sum', titleKey: 'two sum', slug: 'two-sum', url: 'https://leetcode.com/problems/two-sum/', difficulty: 'EASY', topics: ['Array', 'Hash Table'], platform: 'leetcode', source: 'test', metadataStatus: 'AVAILABLE' });
  await Problem.insertMany([
    { chapterId: chapter._id, courseId: c._id, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', slug: 'two-sum', difficulty: 'EASY', order: 0, status: 'ACTIVE' },
    { chapterId: chapter._id, courseId: c._id, title: 'Valid Parentheses', url: 'https://leetcode.com/problems/valid-parentheses/', slug: 'valid-parentheses', difficulty: 'EASY', order: 1, status: 'ACTIVE' },
  ]);
  await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true });
  await Enrollment.insertMany(studentIds.map((id) => ({ studentId: id, batchId: batch._id, status: 'ACTIVE', enrolledBy: admin._id })));
  if (trainerId) await TrainerBatchAssignment.create({ trainerId, batchId: batch._id, status: 'ACTIVE', assignedBy: admin._id });
  return { admin, batch, bc, chapter };
}

describe('submission URL', () => {
  it('builds a link only from a numeric id, never fabricated', () => {
    expect(submissionUrl('123456')).toBe('https://leetcode.com/submissions/detail/123456/');
    expect(submissionUrl(null)).toBeNull();
    expect(submissionUrl('abc')).toBeNull();
    expect(submissionUrl('1; DROP')).toBeNull();
  });
});

describe('submissionHistory', () => {
  it('records one row per submission id, awards one solve, and shows three observed submissions', async () => {
    const { u } = await student('asha');
    mock.solve('asha', 'two-sum', T(0), 'Two Sum', 's1');
    mock.solve('asha', 'two-sum', T(5), 'Two Sum', 's2');
    mock.solve('asha', 'two-sum', T(9), 'Two Sum', 's3');
    expect((await syncStudent(String(u._id), 'MANUAL')).newlyVerified).toBe(1);
    expect(await SolveEvidence.countDocuments({ studentId: u._id, slug: 'two-sum' })).toBe(1);
    const h = await submissionHistory(u._id, 'two-sum');
    expect(h).toMatchObject({ linked: true, verified: true, total: 3 });
    expect(h.submissions.map((s) => s.submissionId)).toEqual(['s3', 's2', 's1']); // newest first
    expect(h.solvedOn?.getTime()).toBe(T(0).getTime()); // earliest observed
    expect(h.submissions.every((s) => s.status === 'ACCEPTED')).toBe(true);
  });

  it('is idempotent across repeated syncs and retries (no duplicate observed rows)', async () => {
    const { u } = await student('bo');
    mock.solve('bo', 'two-sum', T(0), 'Two Sum', 's1');
    await syncStudent(String(u._id), 'MANUAL');
    await syncStudent(String(u._id), 'MANUAL');
    await syncStudent(String(u._id), 'SCHEDULE');
    expect(await ObservedSubmission.countDocuments({ studentId: u._id, slug: 'two-sum' })).toBe(1);
  });

  it('keeps the verified solve but reports no per-submission rows when the provider returned no ids', async () => {
    const { u } = await student('cy');
    mock.solve('cy', 'two-sum', T(0)); // no submissionId
    expect((await syncStudent(String(u._id), 'MANUAL')).newlyVerified).toBe(1);
    const h = await submissionHistory(u._id, 'two-sum');
    expect(h.verified).toBe(true);
    expect(h.total).toBe(0);
    expect(h.verifiedByAlgoraOn).not.toBeNull();
  });

  it('returns nothing countable once consent is withdrawn (same rule as scoring)', async () => {
    const { u, link } = await student('di');
    mock.solve('di', 'two-sum', T(0), 'Two Sum', 's1');
    await syncStudent(String(u._id), 'MANUAL');
    await LeetcodeLink.updateOne({ _id: link._id }, { $set: { consentedAt: null } });
    const h = await submissionHistory(u._id, 'two-sum');
    expect(h).toMatchObject({ linked: false, verified: false, total: 0 });
  });
});

describe('concurrency and unlinking', () => {
  it('two writers recording the same observations at once leave one row per submission and one solve', async () => {
    const { u, link } = await student('eve');
    const subs = [1, 2, 3].map((n) => ({ submissionId: `20${n}`, username: 'eve', problemTitle: 'Two Sum', problemSlug: 'two-sum', status: 'ACCEPTED' as const, submittedAt: T(n), provider: 'mock' }));
    const ctx = { studentId: u._id, linkId: link._id, username: 'eve' };
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => recordObservations(ctx, subs, { source: 'MOCK_DEV', provider: 'mock' }, new Date())));
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(await ObservedSubmission.countDocuments({ linkId: link._id })).toBe(3);
    expect(await SolveEvidence.countDocuments({ studentId: u._id, slug: 'two-sum' })).toBe(1);
  });

  it('unlinking while a job is running saves no evidence and no submission history', async () => {
    const { u, link } = await student('fay');
    mock.solve('fay', 'two-sum', T(0), 'Two Sum', '301'); mock.latencyMs = 200;
    const running = syncStudent(String(u._id), 'MANUAL');
    await new Promise((r) => setTimeout(r, 60));
    await LeetcodeLink.updateOne({ _id: link._id }, { $set: { status: 'REVOKED', isActive: false, isCurrent: false } });
    expect((await running).status).toBe('VERIFICATION_UNAVAILABLE');
    expect(await SolveEvidence.countDocuments({ studentId: u._id })).toBe(0);
    expect(await ObservedSubmission.countDocuments({ studentId: u._id })).toBe(0);
    expect((await submissionHistory(u._id, 'two-sum')).linked).toBe(false);
  });

  it('students who were verified before submission history existed still show as verified with no rows', async () => {
    const { u, link } = await student('gus');
    await SolveEvidence.create({ studentId: u._id, linkId: link._id, slug: 'two-sum', leetcodeUsername: 'gus', title: 'Two Sum', status: 'VERIFIED', source: 'MOCK_DEV', firstVerifiedAt: T(0), lastVerifiedAt: T(0) });
    const h = await submissionHistory(u._id, 'two-sum');
    expect(h).toMatchObject({ linked: true, verified: true, total: 0, solvedOn: null });
    expect(h.verifiedByAlgoraOn?.getTime()).toBe(T(0).getTime());
  });
});

describe('API replica with the scheduler off, plus a separate worker', () => {
  it('accepts a manual request and serves status on the API; the worker completes it; repeated clicks make one job', async () => {
    const { u } = await student('hal');
    mock.solve('hal', 'two-sum', T(0), 'Two Sum', '401');
    (env as any).LEETCODE_SCHEDULER_ENABLED = false;
    const stop = startLeetcodeSyncJob(); // what an API replica does with the scheduler disabled: nothing runs here
    await stop();
    const s = await login(tok('s-hal', 'hal@x.com', 'hal'));
    const [first, second] = await Promise.all([s.call('post', '/leetcode/request-sync', {}), s.call('post', '/leetcode/request-sync', {})]);
    expect([first.status, second.status].every((x) => x === 202 || x === 429)).toBe(true);
    const status = await s.call('get', '/leetcode/sync-status');
    expect(status.body.job).toMatchObject({ status: 'QUEUED' });
    expect(await LeetcodeSyncJob.countDocuments({ studentId: u._id, status: { $in: ['QUEUED', 'RUNNING'] } })).toBe(1);
    expect(mock.calls).toBe(0); // the API never calls LeetCode

    // The worker process (npm run start:worker) claims and runs it.
    const inFlight = new Set<Promise<unknown>>();
    await workerStep(inFlight);
    await Promise.all([...inFlight]);
    const done = await s.call('get', '/leetcode/sync-status');
    expect(done.body.job).toBeNull();
    expect(done.body.lastJob).toMatchObject({ status: 'SUCCEEDED', newlyVerified: 1 });
    expect(mock.calls).toBe(1);
  });
});

describe('empty window when the account check cannot run', () => {
  class NoProbe extends MockProvider {
    async probeAccount(): Promise<never> { throw new ProviderError('PROVIDER_UNAVAILABLE', 'no budget for a probe'); }
  }
  it('defers only the next automatic attempt: no false success, manual updates stay available', async () => {
    const noProbe = new NoProbe();
    setProviderForTests(noProbe);
    const { u } = await student('jo');
    noProbe.register('jo'); // account exists, nothing solved yet
    const at = new Date('2025-01-06T10:00:00+05:30'); // inside bootcamp hours
    const outcome = await syncStudent(String(u._id), 'SCHEDULE', undefined, () => at);
    expect(outcome.status).toBe('NO_SUBMISSIONS_OBSERVED');
    const after = await User.findById(u._id).lean();
    expect(after!.sync!.lastSuccessAt).toBeFalsy();                 // not reported as a success
    expect(after!.sync!.nextEligibleAt).toBeFalsy();                // a manual update is not blocked
    expect(after!.sync!.nextAutoSyncAt!.getTime()).toBeGreaterThan(at.getTime()); // not re-queued every few minutes
  });
});

describe('status polling cost', () => {
  it('a status read uses at most 4 database commands (login check, link, jobs, cached settings), and the click response carries the new cooldown', async () => {
    const { u } = await student('ivy');
    const seen: string[] = [];
    mongoose.connection.getClient().on('commandStarted', (e) => { if (!['hello', 'isMaster', 'ping', 'endSessions'].includes(e.commandName)) seen.push(e.commandName); });
    const s = await login(tok('s-ivy', 'ivy@x.com', 'ivy'));
    await s.call('get', '/leetcode/sync-status'); // warms the settings cache
    seen.length = 0;
    const idle = await s.call('get', '/leetcode/sync-status');
    expect(idle.status).toBe(200);
    expect(seen.length).toBeLessThanOrEqual(4);
    expect(idle.body).toMatchObject({ job: null, canRequest: true });

    const click = await s.call('post', '/leetcode/request-sync', {});
    expect(click.status).toBe(202);
    expect(click.body.sync.job).toMatchObject({ status: 'QUEUED' }); // "Update queued" is in the accepted response itself
    expect(click.body.sync.nextManualAt).not.toBeNull();            // fresh cooldown, not the pre-click value
    expect(click.body.sync.canRequest).toBe(false);
    void u;
  });
});

describe('HTTP: student submissions and analytics (no LeetCode traffic)', () => {
  it('serves one student\'s own submission history and per-topic analytics', async () => {
    const asha = await student('asha');
    await student('other');
    await course([String(asha.u._id)]);
    mock.solve('asha', 'two-sum', T(0), 'Two Sum', '1001');
    await syncStudent(String(asha.u._id), 'MANUAL');
    mock.calls = 0; mock.probeCalls = 0;
    const s = await login(tok('s-asha', 'asha@x.com', 'asha'));
    const bc = await BatchCourse.findOne({}).lean();

    const sub = await s.call('get', '/student/submissions?slug=two-sum');
    expect(sub.status).toBe(200);
    expect(sub.body).toMatchObject({ label: 'Synced accepted submissions', verified: true, total: 1 });
    expect(sub.body.submissions[0].url).toBe('https://leetcode.com/submissions/detail/1001/');

    const an = await s.call('get', `/student/analytics?batchCourseId=${bc!._id}`);
    expect(an.status).toBe(200);
    expect(an.body).toMatchObject({ assigned: 2, completed: 1 });
    const array = an.body.byTopic.find((t: { topic: string }) => t.topic === 'Array');
    expect(array).toMatchObject({ solved: 1, total: 1 });
    expect(an.body.recent[0]).toMatchObject({ slug: 'two-sum' });
    // Reads only; nothing left this server.
    expect(mock.calls).toBe(0);
    expect(mock.probeCalls).toBe(0);
  });

  it('never shows one student another student\'s submissions or progress', async () => {
    const asha = await student('asha');
    const bo = await student('bo');
    await course([String(asha.u._id), String(bo.u._id)]);
    mock.solve('asha', 'two-sum', T(0), 'Two Sum', '5001'); mock.solve('asha', 'two-sum', T(2), 'Two Sum', '5002');
    mock.solve('bo', 'valid-parentheses', T(1), 'Valid Parentheses', '6001');
    await syncStudent(String(asha.u._id), 'MANUAL'); await syncStudent(String(bo.u._id), 'MANUAL');
    const a = await login(tok('s-asha', 'asha@x.com', 'asha'));
    const b = await login(tok('s-bo', 'bo@x.com', 'bo'));
    const aTwo = (await a.call('get', '/student/submissions?slug=two-sum')).body;
    const bTwo = (await b.call('get', '/student/submissions?slug=two-sum')).body;
    expect(aTwo.submissions.map((x: { submissionId: string }) => x.submissionId).sort()).toEqual(['5001', '5002']);
    expect(bTwo).toMatchObject({ verified: false, total: 0, submissions: [] });
    const bc = await BatchCourse.findOne({}).lean();
    expect((await a.call('get', `/student/analytics?batchCourseId=${bc!._id}`)).body.recent.map((r: { slug: string }) => r.slug)).toEqual(['two-sum']);
    expect((await b.call('get', `/student/analytics?batchCourseId=${bc!._id}`)).body.recent.map((r: { slug: string }) => r.slug)).toEqual(['valid-parentheses']);
  });

  it('rejects a bad slug and never leaks another student by id', async () => {
    const asha = await student('asha');
    await course([String(asha.u._id)]);
    const s = await login(tok('s-asha', 'asha@x.com', 'asha'));
    expect((await s.call('get', '/student/submissions?slug=Two Sum')).status).toBe(400);
    // There is no studentId parameter: the route always uses the authenticated user.
    const r = await s.call('get', '/student/submissions?slug=two-sum&studentId=000000000000000000000000');
    expect(r.status).toBe(200);
  });
});

describe('trainer completion report', () => {
  it('reports completion, dates solves by submission time when known, and shows sync health; scoped to the trainer', async () => {
    const trainer = await User.create({ googleSub: 't', email: 't@x.com', role: 'TRAINER', fullName: 'Trainer' });
    const asha = await student('asha');
    const bo = await student('bo');
    await course([String(asha.u._id), String(bo.u._id)], trainer._id);
    const recent = new Date(Date.now() - 2 * 86_400_000);
    mock.solve('asha', 'two-sum', recent, 'Two Sum', '1001');
    await syncStudent(String(asha.u._id), 'MANUAL'); // bo solves nothing

    const report = await completionReport(trainer as any, {} as any);
    expect(report.items).toHaveLength(1);
    const item = report.items[0];
    expect(item.students).toBe(2);
    expect(item.problems[0].completed + item.problems[1].completed).toBe(1);
    expect(item.solves).toMatchObject({ total: 1, withSubmissionDate: 1 });
    expect(item.sync.linked).toBe(2);
    expect(mock.calls).toBe(1); // only asha's sync above; building the report sent nothing to the provider
    expect(mock.probeCalls).toBe(0);
    expect(item.daily).toHaveLength(1);
    expect(item.daily[0]).toMatchObject({ newSolves: 1, cumulativeSolves: 1 });

    // A different trainer with no assignment sees nothing.
    const other = await User.create({ googleSub: 't2', email: 't2@x.com', role: 'TRAINER', fullName: 'Other' });
    expect((await completionReport(other as any, {} as any)).items).toHaveLength(0);
  });

  it('flags a possible gap and a missing link in the sync health counts', async () => {
    const trainer = await User.create({ googleSub: 't', email: 't@x.com', role: 'TRAINER', fullName: 'Trainer' });
    const gap = await student('gap');
    const unlinked = await User.create({ googleSub: 's-nolink', email: 'nolink@x.com', role: 'STUDENT', fullName: 'nolink', rollNumber: `AB${String(++roll).padStart(8, '0')}`, collegeId: collegeId() });
    await course([String(gap.u._id), String(unlinked._id)], trainer._id);
    await User.updateOne({ _id: gap.u._id }, { $set: { 'sync.possibleGap': true, 'sync.lastSuccessAt': T(0), 'sync.status': 'POSSIBLE_EVIDENCE_GAP' } });
    const item = (await completionReport(trainer as any, {} as any)).items[0];
    expect(item.sync.possibleGap).toBe(1);
    expect(item.sync.missingLink).toBe(1);
  });
});
