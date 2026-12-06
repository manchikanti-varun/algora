import { Types, type PipelineStage } from 'mongoose';
import { createMemo } from '../../lib/memo';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { BatchChapterAccess, BatchCourse, Batch, COUNTING_LINK_STATUSES, Enrollment, LeetcodeLink, SolveEvidence, User } from '../../models';
import { countingSources, verifiedLinkIds } from '../leetcode/evidence.repository';
import { getScoring, type Scoring } from './scoring';
import { courseContent, type CourseContent } from './course-content';

type Diff = 'EASY' | 'MEDIUM' | 'HARD';
export interface ScopeProblem { slug: string; difficulty: Diff; title: string; url?: string }
export interface ChapterInfo { chapterId: string; title: string; order: number; problems: ScopeProblem[] }

/**
 * Chapters and problems currently visible for a batch-course. Missing access record = hidden. Distinct by slug within each
 * chapter. Visibility is read fresh; the published chapter/problem content comes from the shared course-content cache.
 */
export async function visibleContent(
  batchCourseId: Types.ObjectId | string,
  courseId: Types.ObjectId | string,
  timings?: RequestTimings,
  timingPrefix = 'content',
): Promise<ChapterInfo[]> {
  const [vis, content] = await Promise.all([
    measureRequestPart(timings, `${timingPrefix}.access`, async () =>
      BatchChapterAccess.find({ batchCourseId, isVisible: true }, 'chapterId').lean()),
    measureRequestPart(timings, `${timingPrefix}.course`, () => courseContent(courseId)),
  ]);
  return contentFor(content, vis.map((v) => v.chapterId));
}
/** Visible chapters of cached course content, in chapter order. visibleChapterIds must come from a fresh visibility read. */
export function contentFor(content: CourseContent, visibleChapterIds: (Types.ObjectId | string)[]): ChapterInfo[] {
  const visibleIds = new Set(visibleChapterIds.map(String));
  return content.chapters.filter((chapter) => visibleIds.has(String(chapter._id))).map((c) => {
    const entries = new Map<string, ScopeProblem>();
    for (const p of content.problemsByChapter.get(String(c._id)) ?? []) {
      if (!entries.has(p.slug)) entries.set(p.slug, { slug: p.slug, difficulty: p.difficulty, title: p.title, url: p.url });
    }
    return { chapterId: String(c._id), title: c.title, order: c.order, problems: [...entries.values()] };
  });
}
/** A ranking scope counts each unique slug once. If a slug appears with different difficulties, the first (by chapter/problem order) wins. */
export function scopeProblems(chapterSets: ChapterInfo[][]): Map<string, ScopeProblem> {
  const m = new Map<string, ScopeProblem>();
  for (const chapters of chapterSets) for (const c of chapters) for (const p of c.problems) if (!m.has(p.slug)) m.set(p.slug, p);
  return m;
}

export interface StudentScore { studentId: string; solved: Set<string>; easy: number; medium: number; hard: number; points: number; lastVerifiedAt: Date | null }

export interface ScoreOpts { scoring?: Scoring; from?: Date; to?: Date; dateBasis?: 'verified' | 'submitted' }

/**
 * Evidence that counts: VERIFIED, counting source, belonging to the student's currently VERIFIED link, restricted to scope slugs.
 * Optional date range filters on firstVerifiedAt (when CodeEdge first confirmed the problem).
 */
export async function scoreStudents(studentIds: Types.ObjectId[], scope: Map<string, ScopeProblem>, scoringOrOpts?: Scoring | ScoreOpts): Promise<Map<string, StudentScore>> {
  const opts: ScoreOpts = scoringOrOpts && 'EASY' in scoringOrOpts ? { scoring: scoringOrOpts } : (scoringOrOpts as ScoreOpts) ?? {};
  const sc = opts.scoring ?? (await getScoring());
  const out = new Map<string, StudentScore>(studentIds.map((id) => [String(id), { studentId: String(id), solved: new Set(), easy: 0, medium: 0, hard: 0, points: 0, lastVerifiedAt: null }]));
  if (!studentIds.length || !scope.size) return out;
  const links = await verifiedLinkIds(studentIds);
  if (!links.size) return out;
  const q: Record<string, unknown> = { linkId: { $in: [...links.values()] }, slug: { $in: [...scope.keys()] }, status: 'VERIFIED', source: { $in: countingSources() } };
  if (opts.from || opts.to) {
    const range = { ...(opts.from ? { $gte: opts.from } : {}), ...(opts.to ? { $lte: opts.to } : {}) };
    // 'verified': CodeEdge first confirmed it in range. 'submitted': at least one OBSERVED accepted submission in range.
    if (opts.dateBasis === 'submitted') q.observedAt = { $elemMatch: range };
    else q.firstVerifiedAt = range;
  }
  const ev = await SolveEvidence.find(q, 'studentId linkId slug lastVerifiedAt').lean();
  for (const e of ev) {
    const sid = String(e.studentId);
    if (String(links.get(sid)) !== String(e.linkId)) continue;
    addEvidence(out.get(sid)!, e, scope, sc);
  }
  return out;
}
function addEvidence(s: StudentScore, e: { slug: string; lastVerifiedAt?: Date | null }, scope: Map<string, ScopeProblem>, sc: Scoring) {
  const problem = scope.get(e.slug);
  if (!problem || s.solved.has(e.slug)) return; // outside the scope, or already counted: each unique problem counts once
  s.solved.add(e.slug);
  if (e.lastVerifiedAt && (!s.lastVerifiedAt || e.lastVerifiedAt > s.lastVerifiedAt)) s.lastVerifiedAt = e.lastVerifiedAt;
  if (problem.difficulty === 'EASY') s.easy++; else if (problem.difficulty === 'MEDIUM') s.medium++; else s.hard++;
  s.points += sc[problem.difficulty];
}
/**
 * One student's score from evidence already loaded with currentLinkWithEvidence() (VERIFIED, counting source, current
 * consented link). Same result as scoreStudents([studentId], scope, scoring) without the two extra queries.
 */
export function scoreFromEvidence(studentId: Types.ObjectId | string, evidence: { slug: string; lastVerifiedAt?: Date | null }[], scope: Map<string, ScopeProblem>, scoring: Scoring): StudentScore {
  const score: StudentScore = { studentId: String(studentId), solved: new Set(), easy: 0, medium: 0, hard: 0, points: 0, lastVerifiedAt: null };
  for (const e of evidence) addEvidence(score, e, scope, scoring);
  return score;
}

export interface BoardRow { rank: number; studentId: string; name: string; rollNumber?: string; batch?: string; solved: number; points: number; completionPct: number | null; easy: number; medium: number; hard: number; lastSyncAt: Date | null; syncStatus: string }
export interface Board { scope: { type: 'BATCH_COURSE' | 'COURSE' | 'BATCH'; problems: number; students: number; batches?: number; note?: string }; rows: BoardRow[] }

/** Competition ranking by points (ties share a rank: 1,2,2,4). Deterministic order inside ties: solved desc, then roll number. */
export async function buildBoard(type: Board['scope']['type'], studentIds: Types.ObjectId[], scope: Map<string, ScopeProblem>, extra: { batches?: number; note?: string } = {}, includeRoll = false): Promise<Board> {
  const ids = [...new Map(studentIds.map((i) => [String(i), i])).values()];
  const [scores, users] = await Promise.all([scoreStudents(ids, scope), User.find({ _id: { $in: ids }, status: 'ACTIVE' }, 'fullName rollNumber sync').lean()]);
  return rankBoard(type, users.map((u) => ({ u, s: scores.get(String(u._id))! })), scope, extra, includeRoll);
}
interface BoardEntry { u: { _id: unknown; fullName: string; rollNumber?: string | null; sync?: { lastSuccessAt?: Date | null; status?: string | null } | null }; s: StudentScore }
/** Orders students and assigns competition ranks. Shared by every way of building a board so they cannot disagree. */
function rankBoard(type: Board['scope']['type'], entries: BoardEntry[], scope: Map<string, ScopeProblem>, extra: { batches?: number; note?: string }, includeRoll: boolean): Board {
  const sorted = entries.sort((a, b) => b.s.points - a.s.points || b.s.solved.size - a.s.solved.size || (a.u.rollNumber ?? '').localeCompare(b.u.rollNumber ?? ''));
  const rows: BoardRow[] = [];
  sorted.forEach(({ u, s }, i) => {
    const rank = i > 0 && rows[i - 1].points === s.points ? rows[i - 1].rank : i + 1;
    rows.push({
      rank, studentId: String(u._id), name: u.fullName, ...(includeRoll ? { rollNumber: u.rollNumber ?? undefined } : {}), solved: s.solved.size, points: s.points,
      completionPct: scope.size ? Math.round((s.solved.size / scope.size) * 1000) / 10 : null, easy: s.easy, medium: s.medium, hard: s.hard,
      lastSyncAt: u.sync?.lastSuccessAt ?? null, syncStatus: u.sync?.status ?? 'IDLE',
    });
  });
  return { scope: { type, problems: scope.size, students: rows.length, ...extra }, rows };
}
/**
 * The student-facing batch-course board in ONE database round trip. The caller has already checked enrollment and read the
 * visible chapters (studentContexts), so this skips re-reading the assignment, the visibility rows and the course content,
 * and joins enrollments, students, their current consented link and that link's countable evidence in a single aggregate.
 * Same rules as scoreStudents(): VERIFIED evidence from a counting source, on the student's current consented link, inside
 * the scope slugs; each problem counts once. Management pages keep using batchCourseBoard().
 */
export async function studentBatchCourseBoard(batchId: Types.ObjectId | string, scope: Map<string, ScopeProblem>, scoring?: Scoring): Promise<Board> {
  const sc = scoring ?? (await getScoring());
  const slugs = [...scope.keys()];
  const rows = await Enrollment.aggregate<{ u: BoardEntry['u']; evidence: { slug: string; lastVerifiedAt?: Date | null }[] }>(boardPipeline(batchId, slugs));
  const entries = rows.map(({ u, evidence }) => {
    const s: StudentScore = { studentId: String(u._id), solved: new Set(), easy: 0, medium: 0, hard: 0, points: 0, lastVerifiedAt: null };
    for (const e of evidence) addEvidence(s, e, scope, sc);
    return { u, s };
  });
  return rankBoard('BATCH_COURSE', entries, scope, {}, false);
}
/** The studentBatchCourseBoard() pipeline (exported for explain() checks). */
export function boardPipeline(batchId: Types.ObjectId | string, slugs: string[]): PipelineStage[] {
  return [
    { $match: { batchId: new Types.ObjectId(String(batchId)), status: 'ACTIVE' } },
    { $lookup: {
      from: User.collection.name, localField: 'studentId', foreignField: '_id', as: 'u',
      pipeline: [{ $match: { status: 'ACTIVE' } }, { $project: { fullName: 1, rollNumber: 1, 'sync.lastSuccessAt': 1, 'sync.status': 1 } }],
    } },
    { $unwind: '$u' },
    ...(slugs.length ? [
      { $lookup: {
        from: LeetcodeLink.collection.name, localField: 'studentId', foreignField: 'studentId', as: 'link',
        pipeline: [{ $match: { isCurrent: true, status: { $in: [...COUNTING_LINK_STATUSES] }, consentedAt: { $type: 'date' } } }, { $project: { _id: 1 } }],
      } },
      { $lookup: {
        from: SolveEvidence.collection.name, let: { links: '$link._id' }, localField: 'studentId', foreignField: 'studentId', as: 'evidence',
        pipeline: [
          // A student without a current consented link has no countable evidence (legacy rows without a linkId never match).
          { $match: { status: 'VERIFIED', source: { $in: countingSources() }, slug: { $in: slugs }, $expr: { $and: [{ $gt: [{ $size: '$$links' }, 0] }, { $in: ['$linkId', '$$links'] }] } } },
          { $project: { _id: 0, slug: 1, lastVerifiedAt: 1 } },
        ],
      } },
    ] as PipelineStage[] : [{ $addFields: { evidence: [] } }]),
    { $project: { _id: 0, u: 1, evidence: 1 } },
  ];
}
async function enrolledIn(batchIds: (Types.ObjectId | string)[]) {
  return Enrollment.distinct('studentId', { batchId: { $in: batchIds }, status: 'ACTIVE' });
}

export async function batchCourseBoard(bcId: string, includeRoll = false): Promise<Board | null> {
  const bc = await BatchCourse.findOne({ _id: bcId, status: 'ACTIVE' }).lean();
  if (!bc) return null;
  const content = await visibleContent(bc._id, bc.courseId);
  return buildBoard('BATCH_COURSE', await enrolledIn([bc.batchId]), scopeProblems([content]), {}, includeRoll);
}

/**
 * Course-wide: only problems visible in EVERY participating batch-course are compared, so batches that have unlocked
 * different amounts are ranked on the same problem set. If a batch has nothing visible, the common set is empty.
 */
export async function courseBoard(courseId: string, includeRoll = false): Promise<Board> {
  const bcs = await BatchCourse.find({ courseId, status: 'ACTIVE' }).lean();
  const batches = await Batch.find({ _id: { $in: bcs.map((b) => b.batchId) }, status: 'ACTIVE' }, '_id').lean();
  const live = bcs.filter((b) => batches.some((x) => String(x._id) === String(b.batchId)));
  const sets = await Promise.all(live.map(async (b) => scopeProblems([await visibleContent(b._id, courseId)])));
  let common = new Map<string, ScopeProblem>();
  if (sets.length) { common = new Map(sets[0]); for (const s of sets.slice(1)) for (const k of [...common.keys()]) if (!s.has(k)) common.delete(k); }
  const board = await buildBoard('COURSE', await enrolledIn(live.map((b) => b.batchId)), common, { batches: live.length, note: 'Compared on problems unlocked in every participating batch' });
  // Batch context is advisory only: a student in two batches is shown with both, never ranked twice.
  const [enrollments, batchDocs] = await Promise.all([
    Enrollment.find({ studentId: { $in: board.rows.map((r) => r.studentId) }, batchId: { $in: live.map((b) => b.batchId) }, status: 'ACTIVE' }, 'studentId batchId').lean(),
    Batch.find({ _id: { $in: live.map((b) => b.batchId) } }, 'name').lean(),
  ]);
  const batchNames = new Map(batchDocs.map((b) => [String(b._id), b.name]));
  for (const row of board.rows) {
    row.batch = enrollments.filter((e) => String(e.studentId) === row.studentId).map((e) => batchNames.get(String(e.batchId))).filter(Boolean).join(', ') || undefined;
  }
  return board;
}

/** Combined batch: union of visible problems across all active courses, each unique slug once. */
export async function batchBoard(batchId: string, includeRoll = false): Promise<Board> {
  const bcs = await BatchCourse.find({ batchId, status: 'ACTIVE' }).lean();
  const sets = await Promise.all(bcs.map((b) => visibleContent(b._id, b.courseId)));
  return buildBoard('BATCH', await enrolledIn([batchId]), scopeProblems(sets), {}, includeRoll);
}

export function paginate<T>(rows: T[], page: number, pageSize: number) { return rows.slice((page - 1) * pageSize, page * pageSize); }

/**
 * Leaderboards are recomputed from evidence on demand. Under load every dashboard and leaderboard visit asks for the same
 * 1-2 boards, so results are kept in-process for BOARD_TTL_MS. While traffic continues the entry is refreshed in the
 * background from BOARD_REFRESH_AHEAD_MS on, so a visitor never waits for a recompute and no board served is older than the
 * TTL. A successful sync that adds evidence clears it on the instance that ran the sync (clearBoardCache); another replica
 * shows the previous ranking for at most BOARD_TTL_MS.
 */
const BOARD_TTL_MS = 10_000;
const BOARD_REFRESH_AHEAD_MS = 4_000;
const boards = createMemo<Board | null>(BOARD_TTL_MS, 2000, { refreshAheadMs: BOARD_REFRESH_AHEAD_MS });
export function cachedBoard(key: string, fn: () => Promise<Board | null>): Promise<Board | null> {
  if (process.env.ALGORA_BOARD_CACHE === 'off') return fn();
  return boards.get(key, fn);
}
export const clearBoardCache = () => boards.clear();
