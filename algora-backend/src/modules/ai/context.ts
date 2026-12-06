import { createHash } from 'node:crypto';
import { notFound } from '../../lib/errors';
import { Batch, BatchChapterAccess, BatchCourse, CatalogProblem, Chapter, Course, Problem, type UserDoc } from '../../models';
import { AiBatch, AiPractice } from '../../models/ai';
import { trainerBatchIds } from '../access';
import { studentContexts } from '../student/contexts';
import { configuredProvider, settings } from './runtime';

export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function batchAiAvailable(controls: {
  enabled?: boolean | null; courseIds?: string[]; startsAt?: Date | null; endsAt?: Date | null;
  startMinute?: number | null; endMinute?: number | null;
} | null, courseId: string, now = new Date()) {
  // Missing configuration inherits the global Student AI policy. Only an explicit false is a batch override.
  if (!controls) return true;
  if (controls.enabled === false) return false;
  const minute = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  const start = controls?.startMinute;
  const end = controls?.endMinute;
  const inWindow = start == null || end == null || (start <= end ? minute >= start && minute < end : minute >= start || minute < end);
  return (!controls.courseIds?.length || controls.courseIds.includes(courseId))
    && (!controls.startsAt || controls.startsAt <= now) && (!controls.endsAt || controls.endsAt > now) && inWindow;
}

export type StudentAiAvailabilityReason =
  | 'AVAILABLE' | 'GLOBAL_DISABLED' | 'BATCH_DISABLED' | 'BATCH_SCHEDULE'
  | 'CHAPTER_HIDDEN' | 'CHAPTER_DISABLED' | 'CONTEXT_INACTIVE'
  | 'PROVIDER_NOT_CONFIGURED' | 'ALLOWANCE_EXHAUSTED';

export function studentAiAvailability(input: {
  globalEnabled: boolean; batchEnabled: boolean; chapterVisible: boolean; chapterEnabled: boolean;
  contextActive: boolean; providerReady: boolean; remaining: number;
}): { allowed: boolean; reason: StudentAiAvailabilityReason } {
  if (!input.chapterVisible) return { allowed: false, reason: 'CHAPTER_HIDDEN' };
  if (!input.chapterEnabled) return { allowed: false, reason: 'CHAPTER_DISABLED' };
  if (!input.globalEnabled) return { allowed: false, reason: 'GLOBAL_DISABLED' };
  if (!input.contextActive) return { allowed: false, reason: 'CONTEXT_INACTIVE' };
  if (!input.batchEnabled) return { allowed: false, reason: 'BATCH_DISABLED' };
  if (!input.providerReady) return { allowed: false, reason: 'PROVIDER_NOT_CONFIGURED' };
  if (input.remaining <= 0) return { allowed: false, reason: 'ALLOWANCE_EXHAUSTED' };
  return { allowed: true, reason: 'AVAILABLE' };
}

export async function studentProblem(
  user: UserDoc, batchCourseId: string, problemId: string,
  /** Already-loaded data from the same request (practice() reads them together with the saved row). */
  known: { contexts?: Awaited<ReturnType<typeof studentContexts>>; mentor?: Awaited<ReturnType<typeof settings>> } = {},
) {
  // The enrollment check, the problem and the mentor policy are independent reads, so they run together. The problem must
  // belong to the course of the checked enrollment, exactly as when it was looked up with that course id.
  const [contexts, problemDoc, mentor] = await Promise.all([
    known.contexts ?? studentContexts(user._id),
    Problem.findOne({ _id: problemId, status: 'ACTIVE' }).lean(),
    known.mentor ?? settings('STUDENT_MENTOR'),
  ]);
  const context = contexts.find(({ bc }) => String(bc._id) === batchCourseId);
  if (!context) throw notFound('Practice problem not found');
  const problem = problemDoc && String(problemDoc.courseId) === String(context.course._id) ? problemDoc : null;
  if (!problem) throw notFound('Practice problem not found');
  const [chapter, visible, catalog, controls] = await Promise.all([
    Chapter.findOne({ _id: problem.chapterId, courseId: context.course._id, status: 'ACTIVE' }).lean(),
    BatchChapterAccess.findOne({ batchCourseId, chapterId: problem.chapterId, isVisible: true }, 'studentAiEnabled').lean(),
    problem.catalogId ? CatalogProblem.findById(problem.catalogId).lean() : CatalogProblem.findOne({ platform: 'leetcode', slug: problem.slug }).lean(),
    AiBatch.findById(String(context.bc.batchId)).lean(),
  ]);
  if (!chapter || !visible) throw notFound('Practice problem not found');
  // `access` is policy only. `allowed` also needs a working provider. Published hints are served on `access` alone.
  const access = visible.studentAiEnabled === true && !!catalog && mentor.enabled && batchAiAvailable(controls, String(context.course._id));
  const allowed = access && await configuredProvider('STUDENT_MENTOR', mentor);
  return {
    batchId: String(context.bc.batchId), courseId: String(context.course._id), chapterId: String(chapter._id), problemId,
    course: context.course.title, chapter: chapter.title, title: problem.title, difficulty: problem.difficulty,
    slug: problem.slug, url: problem.url, number: catalog?.problemNumber, topics: catalog?.topics ?? [],
    catalogId: catalog ? String(catalog._id) : undefined, access, allowed, daily: controls?.daily,
  };
}

export async function practice(user: UserDoc) {
  // The saved problem, the student's courses and the mentor policy do not depend on each other: one round trip, not three.
  const [saved, contexts, mentor] = await Promise.all([AiPractice.findById(String(user._id)).lean(), studentContexts(user._id), settings('STUDENT_MENTOR')]);
  if (!saved?.batchCourseId || !saved.problemId) return null;
  try {
    // `allowed` already requires the mentor to be enabled, so no further policy read is needed.
    const problem = await studentProblem(user, saved.batchCourseId, saved.problemId, { contexts, mentor });
    return { ...problem, batchCourseId: saved.batchCourseId };
  }
  catch (error) {
    if (!(error instanceof Error && 'status' in error && error.status === 404)) throw error;
    await AiPractice.deleteOne({ _id: saved._id, batchCourseId: saved.batchCourseId, problemId: saved.problemId });
    return null;
  }
}

export async function staffCourses(user: UserDoc) {
  if (user.role === 'SUPER_ADMIN') return {};
  const batches = await Batch.find({ _id: { $in: await trainerBatchIds(user) }, status: { $ne: 'ARCHIVED' } }, '_id').lean();
  const assignments = await BatchCourse.distinct('courseId', { batchId: { $in: batches.map((batch) => batch._id) }, status: 'ACTIVE' });
  return { _id: { $in: assignments } };
}

export async function staffCourse(user: UserDoc, courseId: string) {
  const course = await Course.findOne({ $and: [{ _id: courseId, status: { $ne: 'ARCHIVED' } }, await staffCourses(user)] }).lean();
  if (!course) throw notFound('Course not found');
  return course;
}

export async function staffChapter(user: UserDoc, chapterId: string) {
  const chapter = await Chapter.findOne({ _id: chapterId, status: 'ACTIVE' }).lean();
  if (!chapter) throw notFound('Chapter not found');
  const course = await staffCourse(user, String(chapter.courseId));
  const assigned = await Problem.find({ chapterId, courseId: course._id, status: 'ACTIVE' }).sort({ order: 1, _id: 1 }).limit(501).lean();
  const catalog = await CatalogProblem.find({ $or: [
    { _id: { $in: assigned.flatMap((item) => item.catalogId ? [item.catalogId] : []) } },
    { platform: 'leetcode', slug: { $in: assigned.filter((item) => !item.catalogId).map((item) => item.slug) } },
  ] }).lean();
  const byId = new Map(catalog.map((problem) => [String(problem._id), problem]));
  const bySlug = new Map(catalog.filter((problem) => problem.platform === 'leetcode').map((problem) => [problem.slug, problem]));
  const problems = assigned.map((problem) => {
    const item = problem.catalogId ? byId.get(String(problem.catalogId)) : bySlug.get(problem.slug);
    const metadata = { title: item?.title ?? problem.title, slug: problem.slug, url: item?.url ?? problem.url,
      difficulty: item?.difficulty ?? problem.difficulty, number: item?.problemNumber, topics: item?.topics ?? [] };
    return { id: String(problem._id), catalogId: item && String(item._id), order: problem.order,
      ...metadata, fingerprint: fingerprint(metadata) };
  });
  return { course: { id: String(course._id), title: course.title }, chapter: { id: chapterId, title: chapter.title, description: chapter.description }, problems };
}
