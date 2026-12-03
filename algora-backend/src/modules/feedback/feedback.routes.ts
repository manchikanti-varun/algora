import { Router, type Request } from 'express';
import { z } from 'zod';
import { forbidden, notFound, parse } from '../../lib/errors';
import { objectId, pagination } from '../../lib/validate';
import { BatchCourse, Chapter } from '../../models';
import { audit } from '../audit/audit';
import { loadBatchFor } from '../access';
import { deleteFeedbackResponses, DELETE_WAIT_MS, feedbackCsv, feedbackSummary, setFeedbackOpen } from './feedback.service';

/** Mounted under /batches/:id/courses/:courseId/chapters/:chapterId/feedback, behind the batches router's staff-only auth. */
export const manageFeedbackRouter = Router({ mergeParams: true });

async function resolve(req: Request, opts: { writable?: boolean; activeCourse?: boolean } = {}) {
  const batch = await loadBatchFor(req.user!, parse(objectId, req.params.id), { writable: opts.writable });
  const courseId = parse(objectId, req.params.courseId);
  const chapterId = parse(objectId, req.params.chapterId);
  const bc = await BatchCourse.findOne({ batchId: batch._id, courseId, ...(opts.activeCourse ? { status: 'ACTIVE' } : {}) });
  if (!bc) throw notFound('Course is not assigned to this batch');
  const chapter = await Chapter.findOne({ _id: chapterId, courseId, ...(opts.activeCourse ? { status: 'ACTIVE' } : {}) }, 'title').lean();
  if (!chapter) throw notFound('Chapter not found in this course');
  return { batch, bc, chapter, courseId, chapterId: chapter._id };
}

manageFeedbackRouter.get('/', async (req, res) => {
  const { page, pageSize } = parse(pagination.extend({ pageSize: z.coerce.number().int().min(1).max(100).default(25) }), req.query);
  const { batch, bc, chapter } = await resolve(req);
  const summary = await feedbackSummary(bc._id, chapter._id, page, pageSize);
  const isSuper = req.user!.role === 'SUPER_ADMIN';
  const { open, deleteAvailableAt } = summary.collection;
  const unlocked = !open && !!deleteAvailableAt && summary.serverTime.getTime() >= deleteAvailableAt.getTime();
  res.set('Cache-Control', 'no-store');
  res.json({
    batch: { _id: batch._id, name: batch.name }, chapter: { _id: chapter._id, title: chapter.title }, ...summary,
    deletion: {
      roleAllowed: isSuper, waitHours: DELETE_WAIT_MS / 3_600_000, availableAt: deleteAvailableAt, canDelete: isSuper && unlocked,
      reason: open ? 'COLLECTION_OPEN' : !deleteAvailableAt ? 'NEVER_CLOSED' : unlocked ? null : 'WAITING',
    },
  });
});

manageFeedbackRouter.put('/', async (req, res) => {
  const { enabled } = parse(z.object({ enabled: z.boolean() }).strict(), req.body);
  const { batch, bc, chapterId, courseId } = await resolve(req, { writable: true, activeCourse: true });
  const result = await setFeedbackOpen(bc._id, chapterId, enabled);
  if (result.changed) await audit(req, enabled ? 'chapter.feedback.open' : 'chapter.feedback.close', { type: 'Batch', id: batch._id }, { courseId: String(courseId), chapterId: String(chapterId) });
  res.json({ chapterId, enabled: result.state.open, closedAt: result.state.closedAt, deleteAvailableAt: result.state.deleteAvailableAt });
});

manageFeedbackRouter.get('/export', async (req, res) => {
  const { includeStudent } = parse(z.object({ includeStudent: z.enum(['true', 'false']).default('false') }).strict(), req.query);
  const identity = includeStudent === 'true';
  // Student emails and roll numbers are an explicit Super Admin opt-in.
  if (identity && req.user!.role !== 'SUPER_ADMIN') throw forbidden('Only Super Admin can export student identity');
  const { batch, bc, chapter, courseId } = await resolve(req);
  const csv = await feedbackCsv(bc._id, chapter._id, identity);
  await audit(req, 'chapter.feedback.export', { type: 'Batch', id: batch._id }, { courseId: String(courseId), chapterId: String(chapter._id), includeStudent: identity });
  const base = `feedback-${batch.name}-${chapter.title}`.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120);
  res.set({ 'cache-control': 'no-store', 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${base}.csv"` });
  res.send(csv);
});

manageFeedbackRouter.delete('/responses', async (req, res) => {
  if (req.user!.role !== 'SUPER_ADMIN') throw forbidden('Only Super Admin can delete feedback responses');
  parse(z.object({ confirm: z.literal(true) }).strict(), req.body ?? {});
  const { batch, bc, chapter, courseId } = await resolve(req);
  const { deleted } = await deleteFeedbackResponses(bc._id, chapter._id);
  await audit(req, 'chapter.feedback.delete_responses', { type: 'Batch', id: batch._id }, { courseId: String(courseId), chapterId: String(chapter._id), deleted });
  res.json({ deleted });
});
