import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Batch, BatchChapterAccess, BatchCourse, CatalogProblem, Chapter, Course, Enrollment, Problem, User } from '../src/models';
import { importCatalog, type DatasetProblem } from '../src/modules/catalog/catalog-dataset';
import { collegeId, login, resetDb, startDb, stopDb, tok } from './helpers';
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
const IGNORED = new Set(['hello', 'isMaster', 'ismaster', 'ping', 'endSessions', 'saslStart', 'saslContinue']);
async function commandsDuring<T>(fn: () => Promise<T>) {
  const seen: string[] = [];
  const onCommand = (e: { commandName: string; command: Record<string, unknown> }) => {
    if (!IGNORED.has(e.commandName)) seen.push(`${e.commandName}:${String(e.command[e.commandName])}`);
  };
  const client = mongoose.connection.getClient();
  client.on('commandStarted', onCommand);
  try { const result = await fn(); return { result, count: seen.length, seen }; } finally { client.off('commandStarted', onCommand); }
}
const row = (over: Partial<DatasetProblem>): DatasetProblem => ({
  id: 704, title: 'Binary Search', slug: 'binary-search', difficulty: 'Easy', url: 'https://leetcode.com/problems/binary-search/',
  isPremium: false, topics: ['Array', 'Binary Search'], platform: 'leetcode', ...over,
});
async function world() {
  await login(tok('sub-admin', 'admin@example.com', 'Admin'));
  const admin = (await User.findOne({ email: 'admin@example.com' }))!;
  const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: admin._id });
  const chapter = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 1 });
  const hidden = await Chapter.create({ courseId: course._id, title: 'Hidden', order: 2 });
  const batch = await Batch.create({ name: 'B', status: 'ACTIVE', createdBy: admin._id });
  const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: admin._id });
  await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true });
  const student = await User.create({ googleSub: 's1', email: 's1@example.com', role: 'STUDENT', fullName: 'S', rollNumber: '22AG1A0001', collegeId: collegeId() });
  await Enrollment.create({ studentId: student._id, batchId: batch._id, status: 'ACTIVE' });
  const s = await login(tok('s1', 's1@example.com', 'S'));
  const add = (chapterId: mongoose.Types.ObjectId, slug: string, title: string, extra: Record<string, unknown> = {}) =>
    Problem.create({ chapterId, courseId: course._id, title, slug, url: `https://leetcode.com/problems/${slug}/`, difficulty: 'EASY', order: 1, ...extra });
  return { s, bc, chapter, hidden, add };
}
describe('student problem details', () => {
  it('serves catalog fields for linked, newly imported, slug-matched and metadata-less problems', async () => {
    const w = await world();
    await importCatalog([row({}), row({ id: 1, title: 'Two Sum', slug: 'two-sum', url: 'https://leetcode.com/problems/two-sum/', isPremium: true, topics: [] })], { version: 't', dryRun: false });
    const bs = (await CatalogProblem.findOne({ slug: 'binary-search' }))!;
    const linked = await w.add(w.chapter._id, 'binary-search', 'Binary Search', { catalogId: bs._id });
    const legacy = await w.add(w.chapter._id, 'two-sum', 'Two Sum');           // older record: no catalogId
    const bare = await w.add(w.chapter._id, 'custom-problem', 'Custom Problem'); // no catalog row at all
    const get = (id: unknown) => w.s.call('get', `/student/problems/${id}?batchCourseId=${w.bc._id}`);

    const a = await get(linked._id);
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ _id: String(linked._id), title: 'Binary Search', difficulty: 'EASY', url: 'https://leetcode.com/problems/binary-search/', problemNumber: 704, topics: ['array', 'binary search'] });
    const b = await get(legacy._id);
    expect(b.body).toEqual({ _id: String(legacy._id), title: 'Two Sum', difficulty: 'EASY', url: 'https://leetcode.com/problems/two-sum/', problemNumber: 1, premium: true });
    const c = await get(bare._id);
    expect(c.body).toEqual({ _id: String(bare._id), title: 'Custom Problem', difficulty: 'EASY', url: 'https://leetcode.com/problems/custom-problem/' });
  });

  it('keeps curated title/difficulty over catalog values and enforces chapter visibility', async () => {
    const w = await world();
    await importCatalog([row({})], { version: 't', dryRun: false });
    const bs = (await CatalogProblem.findOne({ slug: 'binary-search' }))!;
    const curated = await w.add(w.chapter._id, 'binary-search', 'Binary Search (class version)', { catalogId: bs._id, difficulty: 'MEDIUM' });
    const secret = await w.add(w.hidden._id, 'two-sum', 'Two Sum');
    const ok = await w.s.call('get', `/student/problems/${curated._id}?batchCourseId=${w.bc._id}`);
    expect(ok.body).toMatchObject({ title: 'Binary Search (class version)', difficulty: 'MEDIUM' });
    expect((await w.s.call('get', `/student/problems/${secret._id}?batchCourseId=${w.bc._id}`)).status).toBe(404);
    expect((await w.s.call('get', `/student/problems/${new mongoose.Types.ObjectId()}?batchCourseId=${w.bc._id}`)).status).toBe(404);
  });

  it('adds no database work to chapter browsing and leaks no catalog id in the row payload', async () => {
    const w = await world();
    await importCatalog([row({})], { version: 't', dryRun: false });
    const bs = (await CatalogProblem.findOne({ slug: 'binary-search' }))!;
    await w.add(w.chapter._id, 'binary-search', 'Binary Search', { catalogId: bs._id });
    const path = `/student/chapters/${w.chapter._id}?batchCourseId=${w.bc._id}`;
    await w.s.call('get', path); // warm the shared content cache
    const warm = await commandsDuring(() => w.s.call('get', path));
    expect(warm.result.body.problems[0]).toMatchObject({ problemNumber: 704, topics: ['array', 'binary search'], difficulty: 'EASY' });
    expect(warm.result.body.problems[0]).not.toHaveProperty('catalogId');
    expect(warm.result.body.problems[0]).not.toHaveProperty('premium');
    // Opening details is the only path that adds a catalog read.
    const details = await commandsDuring(() => w.s.call('get', `/student/problems/${(warm.result.body.problems[0]._id)}?batchCourseId=${w.bc._id}`));
    // Chapter browsing (warm cache) never touches the catalog or hint collections; details reads exactly one catalog row.
    expect(warm.seen.filter((c) => /problem_catalog|ai_problem_hints/.test(c))).toEqual([]);
    expect(details.seen.filter((c) => c.includes('problem_catalog'))).toHaveLength(1);
    console.log('chapter commands (warm):', warm.count, warm.seen.join(','), '| details commands:', details.count);
  });
});
