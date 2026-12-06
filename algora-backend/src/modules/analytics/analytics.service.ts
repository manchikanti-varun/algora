import { Types } from 'mongoose';
import { Batch, BatchCourse, College, Course, Enrollment, LeetcodeLink, LeetcodeSyncJob, LeetcodeSyncLog, PendingEnrollment, SolveEvidence, User, type UserDoc } from '../../models';
import { countingSources, verifiedLinkIds } from '../leetcode/evidence.repository';
import { trainerBatchIds } from '../access';
import { scopeProblems, scoreStudents, visibleContent, type ChapterInfo } from '../progress/progress.service';
import { getScoring } from '../progress/scoring';
import { displayStatus } from '../leetcode/sync-metrics';

export interface Filters {
  collegeId?: string; batchId?: string; courseId?: string; chapterId?: string; studentId?: string; slug?: string; difficulty?: 'EASY' | 'MEDIUM' | 'HARD';
  /** LINKED/UNLINKED are current; the legacy values are accepted so old links keep working. */
  q?: string; verification?: 'LINKED' | 'UNLINKED' | 'VERIFIED' | 'PENDING_VERIFICATION' | 'REVALIDATION_REQUIRED'; minPct?: number; maxPct?: number;
  from?: Date; to?: Date; dateBasis?: 'verified' | 'submitted';
  /** Synchronization health filter. ATTENTION = failed, delayed, possible gap or not linked. */
  syncFilter?: 'QUEUED' | 'DELAYED' | 'FAILED' | 'GAP' | 'ATTENTION';
}

export interface PerfRow {
  studentId: string; rollNumber: string; name: string; college: string | null; batchId: string; batch: string; courseId: string; course: string; batchCourseId: string;
  easy: number; medium: number; hard: number; solved: number; accessible: number; completionPct: number | null; points: number; rank: number;
  lastVerifiedAt: Date | null; linkState: string; syncStatus: string; lastSyncAt: Date | null;
  /** Live job state (QUEUED, DELAYED, UPDATING) or the last stored outcome. */
  syncDisplay: string; nextAutoSyncAt: Date | null; possibleGap: boolean; needsAttention: boolean;
}

/** Batches the user may report on. Trainers: assigned batches only. Archived batches are excluded from analytics. */
export async function scopedBatches(u: UserDoc, f: Filters) {
  const q: Record<string, unknown> = { status: { $ne: 'ARCHIVED' } };
  if (u.role === 'TRAINER') q._id = { $in: await trainerBatchIds(u) };
  if (f.batchId) q._id = u.role === 'TRAINER' ? { $in: ((q._id as any).$in as Types.ObjectId[]).filter((id) => String(id) === f.batchId) } : f.batchId;
  if (f.collegeId) q.collegeId = f.collegeId;
  return Batch.find(q).lean();
}

/** Visible content filtered by chapter and difficulty. */
function narrow(content: ChapterInfo[], f: Filters): ChapterInfo[] {
  return content
    .filter((c) => !f.chapterId || c.chapterId === f.chapterId)
    .map((c) => ({ ...c, problems: c.problems.filter((p) => (!f.difficulty || p.difficulty === f.difficulty) && (!f.slug || p.slug === f.slug)) }));
}

/** Bounded parallelism: independent contexts are fetched concurrently without flooding the database. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

const COUNTING = new Set(['LINKED', 'VERIFIED']);
const linkStates = async (ids: Types.ObjectId[]) => {
  const links = await LeetcodeLink.find({ studentId: { $in: ids }, isCurrent: true }, 'studentId status consentedAt').lean();
  // Consent withdrawal stops verification immediately, so it must also stop counting as connected in analytics.
  return new Map(links.map((l) => [String(l.studentId), COUNTING.has(l.status) && !!l.consentedAt ? 'LINKED' : 'UNLINKED']));
};

/**
 * One row per (student, batch-course). Ranking is competition ranking within the batch-course on the filtered problem set.
 * Every number comes from stored, verified evidence; nothing is extrapolated.
 */
export async function performanceRows(u: UserDoc, f: Filters): Promise<{ rows: PerfRow[]; batches: Awaited<ReturnType<typeof scopedBatches>>; contexts: { bc: any; batch: any; course: any; content: ChapterInfo[]; studentIds: Types.ObjectId[] }[] }> {
  const batches = await scopedBatches(u, f);
  const bcs = await BatchCourse.find({ batchId: { $in: batches.map((b) => b._id) }, status: 'ACTIVE', ...(f.courseId ? { courseId: f.courseId } : {}) }).lean();
  const courses = new Map((await Course.find({ _id: { $in: bcs.map((b) => b.courseId) } }, 'title').lean()).map((c) => [String(c._id), c]));
  const batchMap = new Map(batches.map((b) => [String(b._id), b]));
  const scoring = await getScoring();
  // Independent batch-courses are loaded and scored in parallel (bounded), rather than one round trip at a time.
  const built = await mapLimit(bcs, 4, async (bc) => {
    const content = narrow(await visibleContent(bc._id, bc.courseId), f);
    const scope = scopeProblems([content]);
    const studentIds = (await Enrollment.distinct('studentId', { batchId: bc.batchId, status: 'ACTIVE' })) as Types.ObjectId[];
    const scores = await scoreStudents(studentIds, scope, { scoring, from: f.from, to: f.to, dateBasis: f.dateBasis });
    const ordered = [...scores.values()].sort((a, b) => b.points - a.points || b.solved.size - a.solved.size);
    const builtRows: PerfRow[] = [];
    let prev: { points: number; rank: number } | null = null;
    ordered.forEach((s, i) => {
      const rank = prev && prev.points === s.points ? prev.rank : i + 1; prev = { points: s.points, rank };
      builtRows.push({
        studentId: s.studentId, rollNumber: '', name: '', college: null, batchId: String(bc.batchId), batch: batchMap.get(String(bc.batchId))?.name ?? '',
        courseId: String(bc.courseId), course: courses.get(String(bc.courseId))?.title ?? '', batchCourseId: String(bc._id),
        easy: s.easy, medium: s.medium, hard: s.hard, solved: s.solved.size, accessible: scope.size,
        completionPct: scope.size ? Math.round((s.solved.size / scope.size) * 1000) / 10 : null, points: s.points, rank,
        lastVerifiedAt: s.lastVerifiedAt, linkState: 'UNLINKED', syncStatus: 'IDLE', lastSyncAt: null,
        syncDisplay: 'IDLE', nextAutoSyncAt: null, possibleGap: false, needsAttention: false,
      });
    });
    return { bc, batch: batchMap.get(String(bc.batchId)), course: courses.get(String(bc.courseId)), content, studentIds, builtRows };
  });
  const contexts = built.map(({ bc, batch, course, content, studentIds }) => ({ bc, batch, course, content, studentIds }));
  const rows: PerfRow[] = built.flatMap((b) => b.builtRows);
  const allIds = new Set(rows.map((r) => r.studentId));
  const ids = [...allIds].map((i) => new Types.ObjectId(i));
  const users = new Map((await User.find({ _id: { $in: ids }, status: 'ACTIVE' }, 'fullName rollNumber collegeId sync').lean()).map((x) => [String(x._id), x]));
  const colleges = new Map((await College.find({ _id: { $in: [...users.values()].map((x) => x.collegeId).filter(Boolean) } }, 'name').lean()).map((c) => [String(c._id), c.name]));
  const links = await linkStates(ids);
  const q = f.q?.trim().toLowerCase();
  const now = new Date();
  const jobs = new Map<string, any>((await LeetcodeSyncJob.find({ studentId: { $in: ids }, status: { $in: ['QUEUED', 'RUNNING'] } }, 'studentId status runAfter dueAt attempts').lean()).map((j: any) => [String(j.studentId), j]));
  const FAILED = new Set(['SYNC_FAILED', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED', 'ACCOUNT_NOT_FOUND', 'SUBMISSIONS_UNAVAILABLE']);
  const out = rows
    .filter((r) => users.has(r.studentId))
    .map((r) => {
      const x = users.get(r.studentId)!;
      return { ...r, name: x.fullName, rollNumber: x.rollNumber ?? '', college: x.collegeId ? colleges.get(String(x.collegeId)) ?? null : null, linkState: links.get(r.studentId) ?? 'UNLINKED', syncStatus: x.sync?.status ?? 'IDLE', lastSyncAt: x.sync?.lastSuccessAt ?? null, ...syncFlags(x.sync, jobs.get(r.studentId), links.get(r.studentId) ?? 'UNLINKED', now, FAILED) };
    })
    .filter((r) => !f.syncFilter || (f.syncFilter === 'QUEUED' ? r.syncDisplay === 'QUEUED' : f.syncFilter === 'DELAYED' ? r.syncDisplay === 'DELAYED' : f.syncFilter === 'FAILED' ? FAILED.has(r.syncDisplay) : f.syncFilter === 'GAP' ? r.possibleGap : r.needsAttention))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.rollNumber.toLowerCase().includes(q))
    .filter((r) => !f.studentId || r.studentId === f.studentId)
    .filter((r) => !f.verification || r.linkState === f.verification)
    .filter((r) => f.minPct === undefined || (r.completionPct ?? 0) >= f.minPct)
    .filter((r) => f.maxPct === undefined || (r.completionPct ?? 0) <= f.maxPct)
    .filter((r) => !f.collegeId || users.get(r.studentId)?.collegeId?.toString() === f.collegeId || batchMap.get(r.batchId)?.collegeId?.toString() === f.collegeId);
  return { rows: out, contexts, batches };
}

function syncFlags(sync: any, job: any, linkState: string, now: Date, failed: Set<string>) {
  const syncDisplay = displayStatus(job, sync?.status, now);
  const possibleGap = !!sync?.possibleGap;
  return { syncDisplay, nextAutoSyncAt: sync?.nextAutoSyncAt ?? null, possibleGap, needsAttention: syncDisplay === 'DELAYED' || failed.has(syncDisplay) || possibleGap || linkState !== 'LINKED' };
}
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

export async function overview(u: UserDoc, f: Filters, opts: { withRows?: boolean } = {}) {
  const { rows, contexts, batches } = await performanceRows(u, f);
  const batchIds = batches.map((batch) => batch._id);
  const [pending, enrollments, batchColleges] = await Promise.all([
    PendingEnrollment.countDocuments({ batchId: { $in: batchIds }, status: 'PENDING' }),
    Enrollment.aggregate<{ _id: Types.ObjectId; students: Types.ObjectId[] }>([
      { $match: { batchId: { $in: batchIds }, status: 'ACTIVE' } },
      { $group: { _id: '$batchId', students: { $addToSet: '$studentId' } } },
    ]),
    College.find({ _id: { $in: batches.flatMap((batch) => batch.collegeId ? [batch.collegeId] : []) } }, 'name').lean(),
  ]);
  const ids = [...new Map(enrollments.flatMap((row) => row.students).map((id) => [String(id), id])).values()];
  const [users, links] = await Promise.all([User.find({ _id: { $in: ids } }, 'sync').lean(), linkStates(ids)]);
  const allEnrolled = ids.length;
  const studentsByBatch = new Map(enrollments.map((row) => [String(row._id), row.students.length]));
  const collegeNames = new Map(batchColleges.map((college) => [String(college._id), college.name]));
  const coursesByBatch = new Map<string, Set<string>>();
  for (const { bc, course } of contexts) {
    const id = String(bc.batchId);
    const titles = coursesByBatch.get(id) ?? new Set<string>();
    if (course?.title) titles.add(course.title);
    coursesByBatch.set(id, titles);
  }
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  const syncCounts: Record<string, number> = {};
  for (const x of users) { const st = x.sync?.status ?? 'IDLE'; syncCounts[st] = (syncCounts[st] ?? 0) + 1; }
  const verified = [...links.values()].filter((s) => s === 'LINKED').length;
  const withWork = rows.filter((r) => r.accessible > 0);
  const diff = { EASY: { solved: 0, available: 0 }, MEDIUM: { solved: 0, available: 0 }, HARD: { solved: 0, available: 0 } };
  for (const c of contexts) {
    const scope = scopeProblems([c.content]);
    const n = c.studentIds.length;
    for (const p of scope.values()) diff[p.difficulty].available += n;
  }
  for (const r of rows) { diff.EASY.solved += r.easy; diff.MEDIUM.solved += r.medium; diff.HARD.solved += r.hard; }

  const byBatch = new Map<string, PerfRow[]>();
  for (const r of rows) byBatch.set(r.batchId, [...(byBatch.get(r.batchId) ?? []), r]);
  const batchComparison = batches.map((b) => {
    const rs = byBatch.get(String(b._id)) ?? [];
    const w = rs.filter((r) => r.accessible > 0);
    return { batchId: String(b._id), name: b.name, status: b.status, college: collegeNames.get(String(b.collegeId)) ?? null, courses: [...(coursesByBatch.get(String(b._id)) ?? [])], students: studentsByBatch.get(String(b._id)) ?? 0, avgCompletionPct: avg(w.map((r) => r.completionPct ?? 0)), verifiedCompletions: rs.reduce((a, r) => a + r.solved, 0) };
  });
  const byCourse = new Map<string, PerfRow[]>();
  for (const r of rows) byCourse.set(r.courseId, [...(byCourse.get(r.courseId) ?? []), r]);
  const courseCompletion = [...byCourse].map(([courseId, rs]) => {
    const w = rs.filter((r) => r.accessible > 0);
    return { courseId, title: rs[0].course, rows: rs.length, avgCompletionPct: avg(w.map((r) => r.completionPct ?? 0)), completed: w.filter((r) => r.solved === r.accessible).length };
  });
  const lastJob = await LeetcodeSyncLog.findOne({ kind: 'JOB' }).sort({ startedAt: -1 }).lean();
  return {
    totals: {
      batches: batches.length, courses: new Set(contexts.map((c) => String(c.bc.courseId))).size, enrolledStudents: allEnrolled, pendingEnrollments: pending,
      registeredStudents: allEnrolled, activeStudents7d: users.filter((x) => x.sync?.lastActiveAt && x.sync.lastActiveAt.getTime() > weekAgo).length,
      accessibleProblems: contexts.reduce((a, c) => a + scopeProblems([c.content]).size, 0), verifiedCompletions: rows.reduce((a, r) => a + r.solved, 0),
      avgCompletionPct: avg(withWork.map((r) => r.completionPct ?? 0)), completedAllAvailable: withWork.filter((r) => r.solved === r.accessible).length,
      lowProgress: withWork.filter((r) => (r.completionPct ?? 0) < 25).length,
    },
    verification: { studentsInScope: allEnrolled, verifiedLinks: verified, coveragePct: allEnrolled ? Math.round((verified / allEnrolled) * 1000) / 10 : null, linkStates: countBy([...ids.map((i) => links.get(String(i)) ?? 'UNLINKED')]) },
    sync: { byStatus: syncCounts, queued: rows.filter((r, i, a) => a.findIndex((x) => x.studentId === r.studentId) === i && r.syncDisplay === 'QUEUED').length, delayed: uniqueStudents(rows, (r) => r.syncDisplay === 'DELAYED'), failed: uniqueStudents(rows, (r) => ['SYNC_FAILED', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED', 'ACCOUNT_NOT_FOUND', 'SUBMISSIONS_UNAVAILABLE'].includes(r.syncDisplay)), possibleGaps: uniqueStudents(rows, (r) => r.possibleGap), missingUsernames: allEnrolled - verified, attention: uniqueStudents(rows, (r) => r.needsAttention), lastJob: lastJob ? { status: lastJob.status, at: lastJob.finishedAt ?? lastJob.startedAt, counts: lastJob.counts } : null },
    difficulty: diff,
    batchComparison, courseCompletion,
    needsSupport: rows.filter((r) => r.linkState !== 'LINKED' || (r.accessible > 0 && r.completionPct !== null && r.completionPct < 25 && r.syncDisplay === 'SYNC_SUCCESS' && !r.possibleGap)).sort((a, b) => (a.completionPct ?? 0) - (b.completionPct ?? 0)).slice(0, 25),
    ...(opts.withRows ? { rows } : {}),
  };
}

/**
 * Chapter-wise completion for one student, across the batch-course contexts they actually belong to. Unrelated
 * contexts are never merged: each row names its batch and course, so a student enrolled twice is not double-counted.
 */
export async function studentChapters(u: UserDoc, studentId: string, f: Filters) {
  const { contexts } = await performanceRows(u, f);
  const scoring = await getScoring();
  const id = new Types.ObjectId(studentId);
  const out = [];
  for (const c of contexts) {
    if (!c.studentIds.some((sid) => String(sid) === studentId)) continue;
    for (const ch of c.content) {
      const scope = scopeProblems([[ch]]);
      const score = (await scoreStudents([id], scope, { scoring, from: f.from, to: f.to, dateBasis: f.dateBasis })).get(studentId);
      const weights = { EASY: { solved: 0, available: 0 }, MEDIUM: { solved: 0, available: 0 }, HARD: { solved: 0, available: 0 } };
      for (const p of ch.problems) {
        if (scope.has(p.slug)) {
          weights[p.difficulty].available += 1;
          if (score?.solved.has(p.slug)) weights[p.difficulty].solved += 1;
        }
      }
      out.push({
        batchId: String(c.bc.batchId), batch: c.batch?.name ?? 'Batch', courseId: String(c.bc.courseId), course: c.course?.title ?? 'Course',
        batchCourseId: String(c.bc._id), chapterId: ch.chapterId, chapter: ch.title, problems: scope.size,
        solved: score?.solved.size ?? 0, completionPct: scope.size ? Math.round(((score?.solved.size ?? 0) / scope.size) * 1000) / 10 : null,
        difficulty: weights,
      });
    }
  }
  return out;
}

/**
 * One problem across every authorized batch-course: which eligible students have verified it. A student without
 * verified evidence is reported as `verified: false`, never as "never solved".
 */
export async function problemDetail(u: UserDoc, f: Filters, slug: string) {
  const { rows, contexts } = await performanceRows(u, { ...f, q: undefined, verification: undefined, minPct: undefined, maxPct: undefined, syncFilter: undefined });
  const scoring = await getScoring();
  const matched = [];
  let problem: { title: string; slug: string; difficulty: string; number: number | null } | null = null;
  for (const c of contexts) {
    const chapter = c.content.find((ch) => ch.problems.some((p) => p.slug === slug));
    if (!chapter) continue;
    const p = chapter.problems.find((x) => x.slug === slug)!;
    problem = { title: p.title, slug: p.slug, difficulty: p.difficulty, number: (p as { number?: number }).number ?? null };
    const scope = scopeProblems([[{ ...chapter, problems: [p] }]]);
    const scores = await scoreStudents(c.studentIds, scope, { scoring, from: f.from, to: f.to, dateBasis: f.dateBasis });
    const verified = new Set([...scores.values()].filter((s) => s.solved.has(slug)).map((s) => s.studentId));
    for (const r of rows.filter((row) => row.batchCourseId === String(c.bc._id))) {
      matched.push({
        ...r, chapterId: chapter.chapterId, chapter: chapter.title, verified: verified.has(r.studentId),
      });
    }
  }
  matched.sort((a, b) => (a.rollNumber || a.name).localeCompare(b.rollNumber || b.name));
  return {
    problem, scope: { students: matched.length, verified: matched.filter((r) => r.verified).length },
    verificationPct: matched.length ? Math.round((matched.filter((r) => r.verified).length / matched.length) * 1000) / 10 : null,
    items: matched,
  };
}

const uniqueStudents = (rows: PerfRow[], pred: (r: PerfRow) => boolean) => new Set(rows.filter(pred).map((r) => r.studentId)).size;
const countBy = (xs: string[]) => xs.reduce<Record<string, number>>((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {});

/** Per chapter of each batch-course: problems, students who completed it, average completion. */
export async function chapterStats(u: UserDoc, f: Filters) {
  const { contexts } = await performanceRows(u, { ...f, q: undefined, verification: undefined, minPct: undefined, maxPct: undefined });
  const scoring = await getScoring();
  const out = [];
  for (const c of contexts) {
    for (const ch of c.content) {
      const scope = scopeProblems([[ch]]);
      const scores = await scoreStudents(c.studentIds, scope, { scoring, from: f.from, to: f.to, dateBasis: f.dateBasis });
      const pcts = [...scores.values()].map((s) => (scope.size ? (s.solved.size / scope.size) * 100 : 0));
      out.push({ batch: c.batch?.name, course: c.course?.title, batchCourseId: String(c.bc._id), chapterId: ch.chapterId, chapter: ch.title, order: ch.order, problems: scope.size, students: c.studentIds.length,
        completedStudents: [...scores.values()].filter((s) => scope.size > 0 && s.solved.size === scope.size).length, avgCompletionPct: scope.size ? avg(pcts) : null });
    }
  }
  return out;
}

/** Per problem of each batch-course: how many enrolled students have verified it. */
export async function problemStats(u: UserDoc, f: Filters) {
  const { contexts } = await performanceRows(u, { ...f, q: undefined, verification: undefined, minPct: undefined, maxPct: undefined });
  const scoring = await getScoring();
  const out = [];
  for (const c of contexts) {
    const scope = scopeProblems([c.content]);
    const scores = await scoreStudents(c.studentIds, scope, { scoring, from: f.from, to: f.to, dateBasis: f.dateBasis });
    for (const ch of c.content) for (const p of ch.problems) {
      const solved = [...scores.values()].filter((s) => s.solved.has(p.slug)).length;
      out.push({ batch: c.batch?.name, course: c.course?.title, chapter: ch.title, problem: p.title, slug: p.slug, difficulty: p.difficulty, students: c.studentIds.length, verifiedSolved: solved,
        solvedPct: c.studentIds.length ? Math.round((solved / c.studentIds.length) * 1000) / 10 : null });
    }
  }
  return out;
}

const IST_MS = 330 * 60_000;
const dayKey = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
/**
 * Completion by day, chapter and problem for each batch-course in scope, with the sync health of the same students next to
 * it, so a low number can be read correctly (missing link, stale or gap-flagged data). Trainers only see their own batches
 * (performanceRows -> scopedBatches). Reads stored evidence only; never contacts LeetCode.
 * A day counts a solve on the provider submission date when known, otherwise on the date CodeEdge verified it.
 */
export async function completionReport(u: UserDoc, f: Filters, days = 30) {
  const { rows, contexts } = await performanceRows(u, { ...f, q: undefined, verification: undefined, minPct: undefined, maxPct: undefined, syncFilter: undefined });
  const now = Date.now();
  const since = now - days * 86_400_000;
  const items = await mapLimit(contexts, 4, async (c) => {
    const scope = scopeProblems([c.content]);
    const links = await verifiedLinkIds(c.studentIds);
    const evidence = links.size && scope.size ? await SolveEvidence.find(
      { linkId: { $in: [...links.values()] }, slug: { $in: [...scope.keys()] }, status: 'VERIFIED', source: { $in: countingSources() } } as Record<string, unknown>,
      'studentId linkId slug firstVerifiedAt earliestObservedSolvedAt',
    ).batchSize(10_000).lean<{ studentId: Types.ObjectId; linkId: Types.ObjectId; slug: string; firstVerifiedAt?: Date; earliestObservedSolvedAt?: Date }[]>() : [];
    const solved = new Map<string, Map<string, Date | null>>(); // student -> slug -> solve date
    let solvedOnKnown = 0;
    for (const e of evidence) {
      const sid = String(e.studentId);
      if (String(links.get(sid)) !== String(e.linkId)) continue;
      const m = solved.get(sid) ?? new Map<string, Date | null>();
      if (m.has(e.slug)) continue;
      if (e.earliestObservedSolvedAt) solvedOnKnown++;
      m.set(e.slug, e.earliestObservedSolvedAt ?? e.firstVerifiedAt ?? null);
      solved.set(sid, m);
    }
    const students = c.studentIds.length;
    const has = (sid: string, slug: string) => solved.get(sid)?.has(slug) ?? false;
    const chapters = c.content.map((ch) => {
      const slugs = [...new Set(ch.problems.map((p) => p.slug))];
      return { chapterId: ch.chapterId, chapter: ch.title, problems: slugs.length, students,
        completedStudents: slugs.length ? c.studentIds.filter((id) => slugs.every((slug) => has(String(id), slug))).length : 0 };
    });
    const problems = [...scope.values()].map((p) => ({ slug: p.slug, problem: p.title, difficulty: p.difficulty, students,
      completed: c.studentIds.filter((id) => has(String(id), p.slug)).length }));
    const perDay = new Map<string, number>();
    let before = 0;
    for (const m of solved.values()) for (const at of m.values()) {
      if (!at) continue;
      if (at.getTime() < since) { before++; continue; }
      perDay.set(dayKey(at), (perDay.get(dayKey(at)) ?? 0) + 1);
    }
    const possible = students * scope.size;
    let running = before;
    const daily = [...perDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, newSolves]) => {
      running += newSolves;
      return { day, newSolves, cumulativeSolves: running, completionPct: possible ? Math.round((running / possible) * 1000) / 10 : null };
    });
    const ctxRows = rows.filter((r) => r.batchCourseId === String(c.bc._id));
    const linked = ctxRows.filter((r) => r.linkState === 'LINKED');
    const FAILED = new Set(['SYNC_FAILED', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED', 'ACCOUNT_NOT_FOUND', 'SUBMISSIONS_UNAVAILABLE']);
    return {
      batchCourseId: String(c.bc._id), batchId: String(c.bc.batchId), batch: c.batch?.name ?? 'Batch', courseId: String(c.bc.courseId), course: c.course?.title ?? 'Course',
      students, problemCount: scope.size,
      completedAll: c.studentIds.filter((id) => scope.size > 0 && [...scope.keys()].every((slug) => has(String(id), slug))).length,
      solves: { total: [...solved.values()].reduce((a, m) => a + m.size, 0), withSubmissionDate: solvedOnKnown },
      sync: {
        linked: linked.length, missingLink: ctxRows.length - linked.length,
        neverSynced: linked.filter((r) => !r.lastSyncAt).length,
        // Overdue: the next automatic update should have happened more than 10 minutes ago (honours bootcamp hours).
        stale: linked.filter((r) => r.lastSyncAt && r.nextAutoSyncAt && new Date(r.nextAutoSyncAt).getTime() < now - 10 * 60_000).length,
        possibleGap: ctxRows.filter((r) => r.possibleGap).length,
        failing: ctxRows.filter((r) => FAILED.has(r.syncDisplay)).length,
        queuedOrDelayed: ctxRows.filter((r) => r.syncDisplay === 'QUEUED' || r.syncDisplay === 'DELAYED').length,
      },
      daily, chapters, problems,
    };
  });
  return { days, items };
}
