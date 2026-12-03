import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { notFound, parse } from '../../lib/errors';
import { objectId } from '../../lib/validate';
import { Enrollment, FeedbackResponse, User } from '../../models';
import { courseContent } from '../progress/course-content';
import { studentContexts } from '../student/contexts';
import { answersSchema, submitFeedback } from './feedback.service';

/** Mounted at /student/chapters/:chapterId/feedback behind the student-only auth of the student router. */
export const studentFeedbackRouter = Router({ mergeParams: true });

const chapterParam = (req: { params: object }) => (req.params as Record<string, string>).chapterId;
/** Same fresh check as the chapter page: active enrollment, active batch and course, and a visible chapter. Otherwise 404. */
async function chapterAccess(studentId: Types.ObjectId, chapterIdRaw: unknown, batchCourseIdRaw: unknown) {
  const chapterId = parse(objectId, chapterIdRaw);
  const batchCourseId = parse(objectId, batchCourseIdRaw);
  const ctx = (await studentContexts(studentId, undefined, 'feedback.context', { visibility: true })).find((c) => String(c.bc._id) === batchCourseId);
  const visible = ctx?.visible?.find((v) => String(v.chapterId) === chapterId);
  if (!ctx || !visible) throw notFound('Chapter not found');
  const content = await courseContent(ctx.bc.courseId);
  if (!content.chapterById.has(chapterId)) throw notFound('Chapter not found');
  return { ctx, visible, content, chapterId: new Types.ObjectId(chapterId) };
}

studentFeedbackRouter.get('/', async (req, res) => {
  const { batchCourseId } = parse(z.object({ batchCourseId: objectId }), req.query);
  const { ctx, visible, content, chapterId } = await chapterAccess(req.user!._id, chapterParam(req), batchCourseId);
  const submitted = !!(await FeedbackResponse.exists({ batchCourseId: ctx.bc._id, chapterId, studentId: req.user!._id }));
  const problems = content.problemsByChapter.get(String(chapterId)) ?? [];
  const topics = [...new Set(problems.flatMap((p) => p.topics))].sort((a, b) => a.localeCompare(b));
  res.set('Cache-Control', 'no-store');
  res.json({
    open: visible.feedbackOpen === true, submitted,
    revisitOptions: [
      ...problems.map((p) => ({ value: p.title, label: p.title, kind: 'PROBLEM' as const })),
      ...topics.map((t) => ({ value: t, label: t, kind: 'TOPIC' as const })),
    ],
  });
});

studentFeedbackRouter.post('/', async (req, res) => {
  // Only the answers and the batch-course come from the client. Identity, enrollment and access are resolved here.
  const body = parse(z.object({ batchCourseId: objectId, answers: z.unknown() }).strict(), req.body);
  const answers = parse(answersSchema, body.answers);
  const { ctx, visible, chapterId } = await chapterAccess(req.user!._id, chapterParam(req), body.batchCourseId);
  const [enrollment, user] = await Promise.all([
    Enrollment.findOne({ studentId: req.user!._id, batchId: ctx.bc.batchId, status: 'ACTIVE' }, '_id').lean(),
    User.findById(req.user!._id, 'email rollNumber').lean(),
  ]);
  const result = await submitFeedback(
    { batchId: ctx.bc.batchId, batchCourseId: ctx.bc._id, courseId: ctx.bc.courseId, chapterId },
    { studentId: req.user!._id, enrollmentId: enrollment?._id, rollNumber: user?.rollNumber ?? undefined, email: user?.email ?? undefined },
    answers, visible.feedbackOpen === true);
  res.set('Cache-Control', 'no-store');
  res.json(result);
});
