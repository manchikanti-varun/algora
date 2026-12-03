import type { Types } from 'mongoose';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { BatchCourse, SolveEvidence, type UserDoc } from '../../models';
import { countingSources, currentLinkWithEvidence, verifiedLinkIds } from '../leetcode/evidence.repository';
import { linkViewFrom } from '../leetcode/links.service';
import { studentContexts } from '../student/contexts';
import { courseContent } from './course-content';
import { batchBoard, batchCourseBoard, cachedBoard, contentFor, scopeProblems, scoreFromEvidence } from './progress.service';
import { getScoring } from './scoring';

/**
 * Student dashboard. `user` is the document requireAuth already loaded and re-validated for this request.
 * Fresh reads: enrollment + chapter visibility (one aggregate) and the current link with its countable evidence (one
 * aggregate). Shared course content, scoring and the batch-course board come from per-replica caches.
 */
export async function buildDashboard(user: Pick<UserDoc, '_id' | 'sync' | 'leetcodeUsername'>, batchCourseId?: string, timings?: RequestTimings) {
  const studentId = user._id;
  const [ctxs, current] = await Promise.all([
    measureRequestPart(timings, 'dashboard.contexts', () => studentContexts(studentId, timings, 'dashboard.context', { visibility: true })),
    measureRequestPart(timings, 'dashboard.linkEvidence', () => currentLinkWithEvidence(studentId)),
  ]);
  const link = linkViewFrom(current.link);
  const contexts = ctxs.map((c) => ({ batchCourseId: String(c.bc._id), batchId: String(c.bc.batchId), batchName: c.batchName, courseId: String(c.course._id), courseTitle: c.course.title }));
  const ctx = ctxs.find((c) => String(c.bc._id) === batchCourseId) ?? (batchCourseId ? null : ctxs[0]);
  const sync = {
    status: user?.sync?.status ?? 'IDLE', lastSuccessAt: user?.sync?.lastSuccessAt ?? null, possibleGap: !!user?.sync?.possibleGap, hasUsername: !!user?.leetcodeUsername, link,
    note: 'Problems are verified from accepted LeetCode submissions seen by Algora. A problem that is not shown as solved may still have been solved: it is simply not verified.',
  };
  if (!ctx) return { contexts, selected: null, sync, summary: null, chapters: [], difficulty: null };

  const [course, scoring, bcBoard] = await Promise.all([
    measureRequestPart(timings, 'dashboard.content', () => courseContent(ctx.bc.courseId)),
    measureRequestPart(timings, 'dashboard.scoringConfig', () => getScoring()),
    measureRequestPart(timings, 'dashboard.batchBoard', () => cachedBoard(`bc:${ctx.bc._id}`, () => batchCourseBoard(String(ctx.bc._id)))),
  ]);
  const content = contentFor(course, (ctx.visible ?? []).map((v) => v.chapterId));
  const scope = scopeProblems([content]);
  const score = scoreFromEvidence(studentId, current.evidence, scope, scoring);
  const total = { EASY: 0, MEDIUM: 0, HARD: 0 };
  for (const p of scope.values()) total[p.difficulty]++;

  const feedbackOpen = new Set((ctx.visible ?? []).filter((v) => v.feedbackOpen === true).map((v) => String(v.chapterId)));
  const chapters = content.map((c) => {
    const solved = c.problems.filter((p) => score.solved.has(p.slug));
    const by = (d: string, list = c.problems) => list.filter((p) => p.difficulty === d).length;
    return {
      chapterId: c.chapterId, title: c.title, order: c.order, total: c.problems.length, solved: solved.length, feedbackOpen: feedbackOpen.has(String(c.chapterId)),
      completionPct: c.problems.length ? Math.round((solved.length / c.problems.length) * 1000) / 10 : null,
      difficulty: { EASY: { solved: by('EASY', solved), total: by('EASY') }, MEDIUM: { solved: by('MEDIUM', solved), total: by('MEDIUM') }, HARD: { solved: by('HARD', solved), total: by('HARD') } },
      problems: c.problems.map((p) => ({ ...p, verified: score.solved.has(p.slug) })),
    };
  });
  // Unranked until at least one problem is verified: a rank with zero verified evidence would misrepresent standing.
  const rankIn = (b: { rows: { studentId: string; rank: number; points: number }[] } | null) => { const r = b?.rows.find((x) => x.studentId === String(studentId)); return r && r.points > 0 ? r.rank : null; };
  return {
    contexts,
    selected: { batchCourseId: String(ctx.bc._id), batchName: ctx.batchName, courseTitle: ctx.course.title },
    sync,
    summary: {
      accessibleProblems: scope.size, verifiedSolved: score.solved.size,
      completionPct: scope.size ? Math.round((score.solved.size / scope.size) * 1000) / 10 : null, // null when nothing is unlocked
      points: score.points, batchRank: rankIn(bcBoard),
      unlockedChapters: chapters.length, completedChapters: chapters.filter((c) => c.total > 0 && c.solved === c.total).length,
      scoring,
    },
    difficulty: { EASY: { solved: score.easy, total: total.EASY }, MEDIUM: { solved: score.medium, total: total.MEDIUM }, HARD: { solved: score.hard, total: total.HARD } },
    chapters,
  };
}

/** Verified evidence list for the student's own history view (current verified link only). */
export async function verifiedHistory(studentId: Types.ObjectId) {
  const link = (await verifiedLinkIds([studentId])).get(String(studentId));
  if (!link) return [];
  const ev = await SolveEvidence.find({ studentId, linkId: link, status: 'VERIFIED', source: { $in: countingSources() } } as Record<string, unknown>, 'slug title earliestObservedSolvedAt latestObservedSolvedAt firstVerifiedAt lastVerifiedAt').sort({ firstVerifiedAt: -1 }).lean();
  return ev.map((e) => ({ slug: e.slug, title: e.title, earliestObservedSolvedAt: e.earliestObservedSolvedAt ?? null, latestObservedSolvedAt: e.latestObservedSolvedAt ?? null, firstVerifiedAt: e.firstVerifiedAt ?? null, lastVerifiedAt: e.lastVerifiedAt ?? null }));
}

export { batchBoard };
export const _bc = BatchCourse;
