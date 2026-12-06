import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app, collegeId, evidenceFor, resetDb, startDb, stopDb, verifiedLink } from './helpers';
import {
  Batch, BatchChapterAccess, BatchCourse, CatalogProblem, Chapter, Course, Enrollment, Problem, User,
} from '../src/models';
import { signSession } from '../src/modules/auth/session';
import { linkEvidencePipeline } from '../src/modules/leetcode/evidence.repository';
import { contextsPipeline } from '../src/modules/student/contexts';

/**
 * Counts MongoDB commands per student browsing route with the capacity runner's exact journey:
 * dashboard -> courses -> chapter, and 1 in 4 students also open the leaderboard.
 * The workload-weighted figure is (dashboard + courses + chapter + 0.25 * leaderboard) / 3.25.
 */
type Route = 'dashboard' | 'courses' | 'chapter' | 'leaderboard';
const ROUTES: Route[] = ['dashboard', 'courses', 'chapter', 'leaderboard'];
const IGNORED = new Set(['hello', 'isMaster', 'ismaster', 'ping', 'endSessions', 'saslStart', 'saslContinue']);

let commands: string[] = [];
function startCounting() {
  commands = [];
}
function onCommand(event: { commandName: string; command: Record<string, unknown> }) {
  if (IGNORED.has(event.commandName)) return;
  const target = event.command[event.commandName];
  commands.push(typeof target === 'string' ? `${event.commandName}:${target}` : event.commandName);
}

interface World {
  batchCourseId: string;
  chapterId: string;
  students: { id: Types.ObjectId; cookie: string }[];
}

async function seedWorld(studentCount = 60): Promise<World> {
  const admin = await User.create({ googleSub: 'admin', email: 'admin@example.com', role: 'SUPER_ADMIN', fullName: 'Admin' });
  const course = await Course.create({ title: 'DSA', description: 'Course', status: 'PUBLISHED', createdBy: admin._id });
  const batch = await Batch.create({ name: 'Batch A', status: 'ACTIVE', createdBy: admin._id });
  const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: admin._id });
  const chapters = [];
  const diffs = ['EASY', 'MEDIUM', 'HARD'] as const;
  for (let c = 0; c < 6; c++) {
    const chapter = await Chapter.create({ courseId: course._id, title: `Chapter ${c + 1}`, order: c, status: 'ACTIVE' });
    chapters.push(chapter);
    const catalog = await CatalogProblem.insertMany(Array.from({ length: 10 }, (_, p) => ({
      problemNumber: c * 100 + p + 1, title: `P ${c}-${p}`, titleKey: `p ${c}-${p}`, slug: `p-${c}-${p}`,
      url: `https://leetcode.com/problems/p-${c}-${p}/`, difficulty: diffs[p % 3], topics: ['array'], platform: 'leetcode',
      source: 'test', metadataStatus: 'AVAILABLE',
    })));
    // Half the problems are linked to the catalog; the rest are matched by slug (the chapter.catalog query).
    await Problem.insertMany(Array.from({ length: 10 }, (_, p) => ({
      chapterId: chapter._id, courseId: course._id, title: `P ${c}-${p}`, url: `https://leetcode.com/problems/p-${c}-${p}/`,
      slug: `p-${c}-${p}`, difficulty: diffs[p % 3], order: p, status: 'ACTIVE', ...(p % 2 === 0 ? { catalogId: catalog[p]._id } : {}),
    })));
    // Four of six chapters are visible to the batch.
    if (c < 4) await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true, studentAiEnabled: false });
  }
  const students = [];
  for (let i = 0; i < studentCount; i++) {
    const user = await User.create({
      googleSub: `s${i}`, email: `s${i}@example.com`, role: 'STUDENT', fullName: `Student ${i}`,
      rollNumber: `AB${String(i).padStart(8, '0')}`, collegeId: collegeId(), sync: { lastActiveAt: new Date() },
    });
    await Enrollment.create({ studentId: user._id, batchId: batch._id, status: 'ACTIVE', enrolledBy: admin._id });
    const link = await verifiedLink(user._id, `lc_${i}`);
    for (let k = 0; k < 5 + (i % 10); k++) await evidenceFor(user._id, link, `p-${k % 4}-${k % 10}`);
    students.push({ id: user._id, cookie: `algora_session=${signSession(String(user._id), user.sessionVersion ?? 0)}` });
  }
  return { batchCourseId: String(bc._id), chapterId: String(chapters[1]._id), students };
}

function paths(world: World): Record<Route, string> {
  const q = `?batchCourseId=${world.batchCourseId}`;
  return {
    dashboard: '/api/v1/student/dashboard',
    courses: '/api/v1/student/courses',
    chapter: `/api/v1/student/chapters/${world.chapterId}${q}`,
    leaderboard: `/api/v1/student/leaderboard${q}`,
  };
}

async function measure(world: World, cookie: string) {
  const counts = {} as Record<Route, number>;
  const detail = {} as Record<Route, string[]>;
  const p = paths(world);
  for (const route of ROUTES) {
    startCounting();
    const res = await request(app).get(p[route]).set('Cookie', cookie);
    expect(res.status, `${route}: ${JSON.stringify(res.body).slice(0, 200)}`).toBe(200);
    counts[route] = commands.length;
    detail[route] = [...commands];
  }
  const weighted = (counts.dashboard + counts.courses + counts.chapter + 0.25 * counts.leaderboard) / 3.25;
  return { counts, detail, weighted: Math.round(weighted * 100) / 100 };
}

describe('student browsing MongoDB operations', () => {
  let world: World;
  beforeAll(async () => {
    await startDb();
    mongoose.connection.getClient().on('commandStarted', onCommand);
  });
  afterAll(async () => {
    delete process.env.ALGORA_STUDENT_CACHE;
    await stopDb();
  });
  beforeEach(async () => {
    process.env.ALGORA_BOARD_CACHE = 'on';
    process.env.ALGORA_STUDENT_CACHE = 'on';
    await resetDb();
    world = await seedWorld();
  });

  it('reports cold and warm per-route command counts', async () => {
    const cold = await measure(world, world.students[0].cookie);
    const warm = await measure(world, world.students[1].cookie);
    const repeat = await measure(world, world.students[1].cookie);
    const report = { cold, warm, repeat };
    console.log(`STUDENT_OPS ${JSON.stringify({
      cold: { ...cold.counts, weighted: cold.weighted },
      warmOtherStudent: { ...warm.counts, weighted: warm.weighted },
      warmSameStudent: { ...repeat.counts, weighted: repeat.weighted },
    })}`);
    if (process.env.STUDENT_OPS_DETAIL) console.log(JSON.stringify(report.cold.detail, null, 1), JSON.stringify(report.warm.detail, null, 1));
    process.env.ALGORA_BOARD_CACHE = 'off';
    // Ceiling for the warm path; raise it only with a new measurement.
    // The dashboard no longer reads the "continue practice" row (its own request) and the rank is a separate request too.
    expect(warm.counts).toEqual({ dashboard: 3, courses: 3, chapter: 4, leaderboard: 2 });
    expect(warm.weighted).toBeLessThanOrEqual(3.5);
  });

  // Writes made directly on the collection bypass this process's model hooks, which is what a change handled by the
  // other Railway replica looks like from here: the shared content cache is NOT invalidated.
  const raw = (name: string) => mongoose.connection.collection(name);

  it('hides a chapter immediately even when the shared content cache is warm (other-replica write)', async () => {
    const p = paths(world);
    const cookie = world.students[0].cookie;
    expect((await request(app).get(p.chapter).set('Cookie', cookie)).status).toBe(200);
    await raw('batch_chapter_access').updateOne({ chapterId: new Types.ObjectId(world.chapterId) }, { $set: { isVisible: false } });
    expect((await request(app).get(p.chapter).set('Cookie', cookie)).status).toBe(404);
    const courses = await request(app).get(p.courses).set('Cookie', cookie);
    expect(courses.body.items[0].chapters.map((c: { _id: string }) => c._id)).not.toContain(world.chapterId);
    const dashboard = await request(app).get(p.dashboard).set('Cookie', cookie);
    expect(dashboard.body.chapters.map((c: { chapterId: string }) => c.chapterId)).not.toContain(world.chapterId);
    expect(dashboard.body.summary.accessibleProblems).toBe(30);
  });

  it('revokes access immediately on removal, unpublish and session revocation (other-replica writes)', async () => {
    const p = paths(world);
    const [a, b, c] = world.students;
    for (const route of ROUTES) expect((await request(app).get(p[route]).set('Cookie', a.cookie)).status).toBe(200);
    await raw('enrollments').updateOne({ studentId: a.id }, { $set: { status: 'REMOVED' } });
    expect((await request(app).get(p.chapter).set('Cookie', a.cookie)).status).toBe(404);
    expect((await request(app).get(p.leaderboard).set('Cookie', a.cookie)).status).toBe(404);
    expect((await request(app).get(p.courses).set('Cookie', a.cookie)).body.items).toEqual([]);
    expect((await request(app).get(p.dashboard).set('Cookie', a.cookie)).body.selected).toBeNull();

    await raw('users').updateOne({ _id: b.id }, { $inc: { sessionVersion: 1 } });
    expect((await request(app).get(p.chapter).set('Cookie', b.cookie)).status).toBe(401);

    await raw('courses').updateMany({}, { $set: { status: 'DRAFT' } });
    expect((await request(app).get(p.chapter).set('Cookie', c.cookie)).status).toBe(404);
    expect((await request(app).get(p.courses).set('Cookie', c.cookie)).body.items).toEqual([]);
  });

  it('keeps each student\'s progress separate while sharing cached content', async () => {
    const p = paths(world);
    const [a, b] = world.students; // a has 5 evidence rows, b has 6 (see seedWorld)
    const chapterA = (await request(app).get(p.chapter).set('Cookie', a.cookie)).body;
    const chapterB = (await request(app).get(p.chapter).set('Cookie', b.cookie)).body;
    const verified = (body: { problems: { slug: string; verified: boolean }[] }) => body.problems.filter((x) => x.verified).map((x) => x.slug);
    expect(verified(chapterA)).toEqual(['p-1-1']);
    expect(verified(chapterB)).toEqual(['p-1-1', 'p-1-5']);
    const dashA = (await request(app).get(p.dashboard).set('Cookie', a.cookie)).body;
    const dashB = (await request(app).get(p.dashboard).set('Cookie', b.cookie)).body;
    expect(dashA.summary.verifiedSolved).toBe(5);
    expect(dashB.summary.verifiedSolved).toBe(6);
    // A student with no link sees no progress, even right after others warmed the cache.
    await raw('leetcode_links').updateOne({ studentId: a.id }, { $set: { consentedAt: null } });
    const after = (await request(app).get(p.dashboard).set('Cookie', a.cookie)).body;
    expect(after.summary.verifiedSolved).toBe(0);
    expect(after.sync.link.state).toBe('CONSENT_WITHDRAWN');
  });

  it('invalidates shared content immediately for writes on this replica', async () => {
    const p = paths(world);
    const cookie = world.students[0].cookie;
    const before = (await request(app).get(p.chapter).set('Cookie', cookie)).body;
    expect(before.problems).toHaveLength(10);
    await Problem.updateOne({ chapterId: world.chapterId, slug: 'p-1-3' }, { $set: { status: 'ARCHIVED' } });
    const after = (await request(app).get(p.chapter).set('Cookie', cookie)).body;
    expect(after.problems.map((x: { slug: string }) => x.slug)).not.toContain('p-1-3');
    await Chapter.updateOne({ _id: world.chapterId }, { $set: { title: 'Renamed' } });
    expect((await request(app).get(p.chapter).set('Cookie', cookie)).body.chapter.title).toBe('Renamed');
  });

  it.runIf(process.env.STUDENT_OPS_EXPLAIN)('explains the fresh per-request aggregates', async () => {
    const studentId = world.students[0].id;
    const plans: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      const n = node as Record<string, unknown>;
      if (typeof n.stage === 'string') plans.push(n.stage + (n.indexName ? `(${n.indexName})` : ''));
      if (typeof n.strategy === 'string') plans.push(`lookup:${n.strategy}${n.indexName ? `(${n.indexName})` : ''}`);
      Object.values(n).forEach(walk);
    };
    const db = mongoose.connection.db!;
    const ctxPipeline = contextsPipeline(studentId, { visibility: true });
    const linkPipeline = linkEvidencePipeline(studentId);
    for (const [name, coll, pipeline] of [['contexts', 'enrollments', ctxPipeline], ['linkEvidence', 'leetcode_links', linkPipeline]] as const) {
      plans.length = 0;
      const explained = await db.collection(coll).aggregate(pipeline as object[]).explain('executionStats');
      walk(explained);
      console.log(`EXPLAIN ${name} ${[...new Set(plans)].join(' ')}`);
    }
  });

  it('coalesces concurrent cache misses into one content load per key', async () => {
    const p = paths(world);
    startCounting();
    const responses = await Promise.all(world.students.slice(0, 20).map((s) => request(app).get(p.courses).set('Cookie', s.cookie)));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(commands.filter((c) => c === 'find:chapters')).toHaveLength(1);
    expect(commands.filter((c) => c === 'find:problems')).toHaveLength(1);
  });
});
