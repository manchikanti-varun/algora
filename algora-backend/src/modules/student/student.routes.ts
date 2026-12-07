import { collegeLabel } from '../colleges/registry';
import { Router } from 'express';
import { z } from 'zod';
import { notFound, parse } from '../../lib/errors';
import { log } from '../../lib/logger';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { objectId } from '../../lib/validate';
import { requireAuth, requireRole } from '../../middleware/auth';
import { studentContexts } from './contexts';
import { ownRequestsRouter, submitLinkRequest, submitProfileRequest } from './requests';
import { objectId as _oid, pagination as _pg } from '../../lib/validate';
import { StudentRequest, User } from '../../models';
import { audit } from '../audit/audit';
import { getScoring } from '../progress/scoring';
import { buildDashboard, studentBoard, studentRank, verifiedHistory } from '../progress/dashboard';
import { linkView, withdrawConsent } from '../leetcode/links.service';
import { currentLinkWithEvidence, purgeStudentLeetcodeData, submissionHistory, submissionUrl } from '../leetcode/evidence.repository';
import { clearBoardCache, contentFor, paginate, scopeProblems } from '../progress/progress.service';
import { courseContent } from '../progress/course-content';
import { problemDetails } from './problem-details';
import { studentAi } from '../ai/student.routes';
import { batchAiAvailable, practice } from '../ai/context';
import { configuredProvider, settings } from '../ai/runtime';
import { AiBatch, AiConversation } from '../../models/ai';
import { studentAttendanceData } from '../attendance/attendance.service';
import { studentFeedbackRouter } from '../feedback/student-feedback.routes';
import { pendingRequestsOf, studentJoinRouter } from '../batches/access-requests';


export const studentRouter = Router();
studentRouter.use(requireAuth, requireRole('STUDENT'));
studentRouter.use('/requests', ownRequestsRouter);
studentRouter.use('/ai', studentAi);
studentRouter.use('/chapters/:chapterId/feedback', studentFeedbackRouter);
studentRouter.use('/join', studentJoinRouter);
studentRouter.get('/access-requests', async (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ items: await pendingRequestsOf(req.user!._id) }); });

/** Visible chapter metadata only; problems are returned from the chapter endpoint and only when visible. */
const feedbackOpenIds = (ctx: { visible?: { chapterId: unknown; feedbackOpen?: boolean }[] }) => new Set((ctx.visible ?? []).filter((v) => v.feedbackOpen === true).map((v) => String(v.chapterId)));
studentRouter.get('/courses', async (req, res) => {
  const timings: RequestTimings = {};
  res.locals.requestTimings = timings;
  // The student's own link and evidence do not depend on which courses they have, so they are read at the same time as the
  // enrollment check instead of after it. Nothing from them is used unless the check finds a course.
  const [ctxs, { evidence }] = await Promise.all([
    measureRequestPart(timings, 'courses.contexts', () => studentContexts(req.user!._id, timings, 'courses.context', { visibility: true })),
    measureRequestPart(timings, 'courses.evidence', () => currentLinkWithEvidence(req.user!._id)),
  ]);
  if (!ctxs.length) return void res.json({ items: [] });
  const courses = await Promise.all(ctxs.map(({ bc }, index) => measureRequestPart(timings, `courses.content${index}`, () => courseContent(bc.courseId))));
  const contents = ctxs.map((ctx, index) => contentFor(courses[index], (ctx.visible ?? []).map((v) => v.chapterId)));
  const verified = new Set(evidence.map((item) => item.slug));
  const items = ctxs.map(({ bc, course, batchName }, index) => {
    const content = contents[index];
    const openFeedback = feedbackOpenIds(ctxs[index]);
    const available = scopeProblems([content]);
    const verifiedSolved = [...available.keys()].filter((slug) => verified.has(slug)).length;
    const next = content.find((chapter) => chapter.problems.some((problem) => !verified.has(problem.slug)));
    return {
      batchCourseId: bc._id, batchId: bc.batchId, batchName, courseId: course._id, title: course.title, description: course.description,
      chapters: content.map((chapter) => ({ _id: chapter.chapterId, title: chapter.title, order: chapter.order, feedbackOpen: openFeedback.has(String(chapter.chapterId)) })),
      progress: { verifiedSolved, total: available.size, completionPct: available.size ? verifiedSolved / available.size * 100 : null },
      nextChapterId: next?.chapterId ?? null,
    };
  });
  res.json({ items });
});

studentRouter.get('/chapters/:chapterId', async (req, res) => {
  const chapterId = parse(objectId, req.params.chapterId);
  const { batchCourseId } = parse(z.object({ batchCourseId: objectId }), req.query);
  const timings: RequestTimings = {};
  res.locals.requestTimings = timings;
  // Enrollment and chapter visibility are read fresh in one aggregate; chapter and problem content is shared and cached.
  // The student's own evidence, the scoring rules and their Ask AI history for this chapter do not depend on the enrollment
  // check, so they are read at the same time as it. They are only used after the check passes.
  const [contexts, { evidence }, scoring, history] = await Promise.all([
    measureRequestPart(timings, 'chapter.contexts', () => studentContexts(req.user!._id, timings, 'chapter.context', { visibility: true })),
    measureRequestPart(timings, 'chapter.evidence', () => currentLinkWithEvidence(req.user!._id)),
    measureRequestPart(timings, 'chapter.scoringConfig', () => getScoring()),
    measureRequestPart(timings, 'chapter.aiHistory', async () =>
      AiConversation.distinct('problemId', { workload: 'STUDENT_MENTOR', userId: String(req.user!._id), batchCourseId, chapterId, expiresAt: { $gt: new Date() } })),
  ]);
  const ctx = contexts.find((c) => String(c.bc._id) === batchCourseId);
  if (!ctx) throw notFound('Chapter not found');
  const visibleAccess = ctx.visible ?? [];
  const visible = visibleAccess.find((access) => String(access.chapterId) === chapterId);
  const content = visible ? await measureRequestPart(timings, 'chapter.content', () => courseContent(ctx.bc.courseId)) : null;
  const chapter = content?.chapterById.get(chapterId);
  // Same 404 for "does not exist", "not enrolled" and "hidden": hidden content is indistinguishable from absent.
  if (!chapter || !visible) throw notFound('Chapter not found');
  res.set('Cache-Control', 'no-store');
  const problems = content!.problemsByChapter.get(chapterId) ?? [];
  const visibleIds = new Set(visibleAccess.map((access) => String(access.chapterId)));
  const siblings = content!.chapters.filter((c) => visibleIds.has(String(c._id)));
  const aiEnabled = await measureRequestPart(timings, 'chapter.aiConfig', async () => visible.studentAiEnabled === true ? Promise.all([
    settings('STUDENT_MENTOR'), AiBatch.findById(String(ctx.bc.batchId)).lean(),
  ]).then(([mentor, controls]) =>
    mentor.enabled && batchAiAvailable(controls, String(ctx.bc.courseId))) : false);
  const historyIds = new Set(history.map(String));
  const ev = new Map(evidence.map((e) => [e.slug, e]));
  // Navigation only between VISIBLE chapters.
  const idx = siblings.findIndex((c) => String(c._id) === chapterId);
  res.json({
    chapter: { _id: chapter._id, title: chapter.title, description: chapter.description, studentAiEnabled: visible.studentAiEnabled === true, aiEnabled },
    course: { _id: ctx.course._id, title: ctx.course.title }, batchName: ctx.batchName,
    // Availability comes from the visibility row already read with the enrollment check: no feedback query on a chapter visit.
    feedback: { open: visible.feedbackOpen === true },
    problems: problems.map(({ catalogEligible, problemNumber, topics, catalogId: _catalogId, ...p }) => {
      const e = ev.get(p.slug);
      return { ...p, catalogEligible, hasAiHistory: historyIds.has(String(p._id)), problemNumber, topics, points: scoring[p.difficulty], verified: !!e,
        evidence: e ? { firstVerifiedAt: e.firstVerifiedAt ?? null, lastVerifiedAt: e.lastVerifiedAt ?? null, earliestObservedSolvedAt: e.earliestObservedSolvedAt ?? null, latestObservedSolvedAt: e.latestObservedSolvedAt ?? null,
          // Only for confirmed solves, and only from a real provider id: never a guessed link.
          submissionUrl: submissionUrl(e.submissionId), submissionCount: e.observedCount ?? 0 } : null };
    }),
    prev: idx > 0 ? { _id: siblings[idx - 1]._id, title: siblings[idx - 1].title } : null,
    next: idx >= 0 && idx < siblings.length - 1 ? { _id: siblings[idx + 1]._id, title: siblings[idx + 1].title } : null,
  });
});

/**
 * Richer problem information, loaded only when a student opens the details dialog (never on dashboard, course or chapter
 * browsing). Same fresh enrollment and chapter-visibility check as the chapter page.
 */
studentRouter.get('/problems/:problemId', async (req, res) => {
  const problemId = parse(objectId, req.params.problemId);
  const { batchCourseId } = parse(z.object({ batchCourseId: _oid }), req.query);
  const ctx = (await studentContexts(req.user!._id, undefined, 'problem.context', { visibility: true })).find((c) => String(c.bc._id) === batchCourseId);
  if (!ctx) throw notFound('Problem not found');
  const details = await problemDetails(req.user!, ctx, problemId);
  if (!details) throw notFound('Problem not found');
  res.set('Cache-Control', 'no-store');
  res.json(details);
});
/**
 * "Synced accepted submissions" for one problem, loaded on demand from the chapter page. The student is always the
 * authenticated user (no student id is accepted). Reads CodeEdge's database only; it never contacts LeetCode.
 */
const SLUG = z.string().trim().toLowerCase().max(120).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use a canonical problem slug');
studentRouter.get('/submissions', async (req, res) => {
  const { slug } = parse(z.object({ slug: SLUG }), req.query);
  const history = await submissionHistory(req.user!._id, slug);
  res.set('Cache-Control', 'no-store');
  res.json({
    slug, label: 'Synced accepted submissions', ...history,
    availableFields: ['status', 'submittedAt'],
    note: 'CodeEdge sees your most recent accepted submissions on each update. Older submissions outside that window may not appear; verified problems stay counted.',
  });
});
/**
 * Student analytics for one batch-course, loaded on demand by the Progress page (not on the dashboard path). Same fresh
 * enrollment + visibility check and the same counting evidence as the dashboard; topics come from the shared catalog
 * metadata. Reads CodeEdge's database only.
 */
studentRouter.get('/analytics', async (req, res) => {
  const { batchCourseId } = parse(z.object({ batchCourseId: objectId }), req.query);
  const [ctxs, { evidence }] = await Promise.all([
    studentContexts(req.user!._id, undefined, 'contexts', { visibility: true }),
    currentLinkWithEvidence(req.user!._id),
  ]);
  const ctx = ctxs.find((c) => String(c.bc._id) === batchCourseId);
  if (!ctx) throw notFound('Context not found');
  const course = await courseContent(ctx.bc.courseId);
  const visible = new Set((ctx.visible ?? []).map((v) => String(v.chapterId)));
  const solved = new Map(evidence.map((e) => [e.slug, e]));
  const topics = new Map<string, { topic: string; solved: number; total: number }>();
  const assigned = new Map<string, { slug: string; title: string; chapter: string }>();
  for (const chapter of course.chapters) {
    if (!visible.has(String(chapter._id))) continue;
    for (const p of course.problemsByChapter.get(String(chapter._id)) ?? []) {
      if (assigned.has(p.slug)) continue; // each problem once, as in scoring
      assigned.set(p.slug, { slug: p.slug, title: p.title, chapter: chapter.title });
      for (const topic of p.topics.length ? p.topics : ['Uncategorised']) {
        const t = topics.get(topic) ?? { topic, solved: 0, total: 0 };
        t.total++; if (solved.has(p.slug)) t.solved++;
        topics.set(topic, t);
      }
    }
  }
  const recent = [...assigned.values()].filter((p) => solved.has(p.slug)).map((p) => {
    const e = solved.get(p.slug)!;
    return { ...p, solvedOn: e.earliestObservedSolvedAt ?? null, verifiedByAlgoraOn: e.firstVerifiedAt ?? null };
  }).sort((a, b) => (b.solvedOn ?? b.verifiedByAlgoraOn ?? new Date(0)).getTime() - (a.solvedOn ?? a.verifiedByAlgoraOn ?? new Date(0)).getTime()).slice(0, 10);
  res.set('Cache-Control', 'no-store');
  res.json({
    assigned: assigned.size, completed: [...assigned.keys()].filter((slug) => solved.has(slug)).length,
    byTopic: [...topics.values()].sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic)),
    recent,
  });
});
// ---------- Progress, leaderboard, profile ----------

const ctxQuery = z.object({ batchCourseId: _oid.optional() });

studentRouter.get('/dashboard', async (req, res) => {
  const { batchCourseId } = parse(ctxQuery, req.query);
  const uid = req.user!._id;
  const timings: RequestTimings = {};
  res.locals.requestTimings = timings;
  // Throttled activity marker used by the sync scheduler. Does not trigger a sync. Nothing in the response depends on it, so
  // the student does not wait for the write (a failure only means the scheduler sees them as active one visit later).
  const last = req.user!.sync?.lastActiveAt;
  if (!last || Date.now() - last.getTime() > 5 * 60_000) {
    void User.updateOne({ _id: uid }, { $set: { 'sync.lastActiveAt': new Date() } }).catch((error) => log.warn('activity marker write failed', { error }));
  }
  const d = await buildDashboard(req.user!, batchCourseId, timings);
  if (batchCourseId && !d.selected) throw notFound('Context not found');
  res.json(d);
});
/**
 * Secondary dashboard data, requested by the page after the dashboard has drawn so neither delays it.
 * Rank: from the per-replica board cache (a recompute is one database round trip). Same enrollment and visibility check as the
 * leaderboard. Only the caller's own position is returned.
 */
studentRouter.get('/rank', async (req, res) => {
  const { batchCourseId } = parse(z.object({ batchCourseId: _oid }), req.query);
  const timings: RequestTimings = {};
  res.locals.requestTimings = timings;
  const ctx = (await studentContexts(req.user!._id, timings, 'rank.context', { visibility: true })).find((c) => String(c.bc._id) === batchCourseId);
  if (!ctx) throw notFound('Context not found');
  const board = await measureRequestPart(timings, 'rank.board', () => studentBoard(ctx));
  res.set('Cache-Control', 'no-store');
  res.json({ batchRank: studentRank(board, req.user!._id) });
});
/** The "continue practice" card: the last problem the student opened in Ask AI. Requested by the page after it has drawn. */
studentRouter.get('/practice', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ previousPractice: await practice(req.user!) });
});
/** The student's courses and batches only (for pickers). The dashboard, courses and leaderboard pages each need just this. */
studentRouter.get('/contexts', async (req, res) => {
  const ctxs = await studentContexts(req.user!._id);
  res.set('Cache-Control', 'no-store');
  res.json({ contexts: ctxs.map((c) => ({ batchCourseId: String(c.bc._id), batchId: String(c.bc.batchId), batchName: c.batchName, courseId: String(c.course._id), courseTitle: c.course.title })) });
});

studentRouter.get('/progress', async (req, res) => {
  const { batchCourseId, view } = parse(ctxQuery.extend({ view: z.literal('history').optional() }), req.query);
  if (view === 'history') {
    if (batchCourseId && !(await studentContexts(req.user!._id)).some((context) => String(context.bc._id) === batchCourseId)) {
      throw notFound('Context not found');
    }
    return void res.json({ history: await verifiedHistory(req.user!._id) });
  }
  const [d, history] = await Promise.all([buildDashboard(req.user!, batchCourseId), verifiedHistory(req.user!._id)]);
  if (batchCourseId && !d.selected) throw notFound('Context not found');
  res.json({ selected: d.selected, chapters: d.chapters, difficulty: d.difficulty, sync: d.sync, history });
});

studentRouter.get('/leaderboard', async (req, res) => {
  // Without a batchCourseId the first course is used, the same default as the dashboard, so the page can ask for its ranking
  // at the same time as its list of courses.
  const q = parse(_pg.extend({ batchCourseId: _oid.optional(), scope: z.literal('batch-course').default('batch-course') }), req.query);
  const timings: RequestTimings = {};
  res.locals.requestTimings = timings;
  const contexts = await measureRequestPart(timings, 'leaderboard.contexts', () => studentContexts(req.user!._id, timings, 'leaderboard.context', { visibility: true }));
  const ctx = q.batchCourseId ? contexts.find((c) => String(c.bc._id) === q.batchCourseId) : contexts[0];
  if (!ctx) throw notFound('Context not found'); // also covers contexts the student has no access to
  const board = await measureRequestPart(timings, 'leaderboard.board', () => studentBoard(ctx));
  if (!board) throw notFound('Context not found');
  const me = board.rows.find((r) => r.studentId === String(req.user!._id)) ?? null;
  const strip = (r: (typeof board.rows)[number]) => ({ ...r, studentId: undefined, isMe: r.studentId === String(req.user!._id) }); // never expose other students' ids
  res.json({
    scope: board.scope, page: q.page, pageSize: q.pageSize, total: board.rows.length,
    top3: board.rows.slice(0, 3).map(strip), items: paginate(board.rows, q.page, q.pageSize).map(strip), me: me && strip(me),
    note: 'Rankings use verified accepted submissions only. Students whose sync is incomplete may rank lower than their real LeetCode activity.',
  });
});

/**
 * Attendance QR. The payload is exactly the approved roll number (plain text) so any standard scanner returns it
 * verbatim. A pending roll-number change request does not affect this value: only an approved change updates it.
 * Students can read their own attendance only; there is no student-side attendance submission endpoint.
 */
studentRouter.get('/attendance/qr', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const u = await User.findById(req.user!._id, 'rollNumber fullName').lean();
  if (!u?.rollNumber) throw notFound('Your roll number has not been assigned yet. Ask your trainer.');
  res.json({ rollNumber: u.rollNumber, payload: u.rollNumber, studentName: u.fullName });
});

studentRouter.get('/attendance', async (req, res) => {
  const f = parse(z.object({
    batchId: _oid.optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    sessionType: z.enum(['MORNING', 'AFTERNOON']).optional(), status: z.enum(['PRESENT', 'ABSENT']).optional(),
  }).partial(), req.query);
  res.json(await studentAttendanceData(String(req.user!._id), f));
});

studentRouter.get('/profile', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const u = await User.findById(req.user!._id, 'firstName lastName email rollNumber mobile leetcodeUsername collegeId').populate('collegeId', 'name code').lean();
  res.json({ ...u, college: collegeLabel(u?.collegeId as any), collegeId: (u?.collegeId as { _id?: unknown } | null)?._id });
});

studentRouter.patch('/profile', async (req, res) => res.status(202).json(await submitProfileRequest(req)));

studentRouter.get('/leetcode', async (req, res) => res.json(await linkView(req.user!._id)));
studentRouter.post('/leetcode/link', async (req, res) => res.status(202).json(await submitLinkRequest(req)));

/**
 * Withdraw consent AND delete: revokes every link, then removes all LeetCode-derived data for this student
 * (evidence, observed submissions, conflicts). Irreversible; audited without the deleted content.
 */
studentRouter.delete('/leetcode/data', async (req, res) => {
  parse(z.object({ confirm: z.literal('DELETE') }), req.body ?? {});
  await withdrawConsent(req.user!._id);
  const removed = await purgeStudentLeetcodeData(req.user!._id);
  await StudentRequest.updateMany({ studentId: req.user!._id, kind: 'LEETCODE' }, { $unset: { current: 1, requested: 1, previousLinkId: 1 } });
  await User.updateOne({ _id: req.user!._id }, { $unset: { 'sync.lastSuccessAt': 1, 'sync.possibleGap': 1, 'sync.coverage': 1, 'sync.lastProvider': 1 }, $set: { 'sync.status': 'IDLE' } });
  await audit(req, 'student.leetcode.data_deleted', { type: 'User', id: req.user!._id }, { ...removed });
  clearBoardCache();
  res.json({ ok: true, ...removed, link: await linkView(req.user!._id) });
});

studentRouter.delete('/leetcode/link', async (req, res) => res.status(202).json(await submitLinkRequest(req, true)));
studentRouter.delete('/leetcode/consent', async (req, res) => {
  await withdrawConsent(req.user!._id);
  await audit(req, 'student.leetcode.consent_withdrawn', { type: 'User', id: req.user!._id });
  res.json(await linkView(req.user!._id));
});
