import type { Types } from 'mongoose';
import { z } from 'zod';
import { AppError, conflict } from '../../lib/errors';
import { toCsv } from '../../lib/csv';
import { maybeTransaction } from '../../lib/lease';
import { BatchChapterAccess, FEEDBACK_BLOCKERS, FEEDBACK_BLOCKER_LABELS, FeedbackResponse, type FeedbackBlocker } from '../../models';

/** Super Admin may delete responses exactly this long after feedback was last closed. */
export const DELETE_WAIT_MS = 24 * 60 * 60 * 1000;
export const isDuplicateKey = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: unknown }).code === 11000;

/** The clock used for every feedback decision. Tests move it with fake timers. */
const now = () => new Date();

export const QUESTIONS = [
  'How would you rate today’s class?',
  'How would you rate today’s lab or practice?',
  'What helped you learn today, or what’s one thing we should change for the next session?',
  'Which topic or problem should we revisit?',
  'How confident are you that you can solve a similar problem on your own now?',
  'Did anything make today’s practice harder for you?',
] as const;

const attendRating = z.union([z.literal('DIDNT_ATTEND'), z.number().int().min(1).max(5)]);
export const answersSchema = z.object({
  classRating: attendRating,
  labRating: attendRating,
  learningFeedback: z.string().trim().min(1, 'Please answer this question').max(2000),
  revisit: z.string().trim().max(300).optional(),
  confidence: z.number().int().min(1).max(5),
  blockers: z.array(z.enum(FEEDBACK_BLOCKERS)).max(FEEDBACK_BLOCKERS.length).default([]),
}).strict().refine((v) => !v.blockers.includes('NOTHING') || v.blockers.every((b) => b === 'NOTHING'),
  { path: ['blockers'], message: '“Nothing” cannot be combined with other options' });

export type FeedbackAnswers = z.infer<typeof answersSchema>;

export interface FeedbackState { open: boolean; openedAt: Date | null; closedAt: Date | null; deleteAvailableAt: Date | null }
export function stateOf(access: { feedbackOpen?: boolean; feedbackOpenedAt?: Date | null; feedbackClosedAt?: Date | null } | null | undefined): FeedbackState {
  const open = access?.feedbackOpen === true;
  const closedAt = access?.feedbackClosedAt ?? null;
  return {
    open, openedAt: access?.feedbackOpenedAt ?? null, closedAt,
    // Never available while open, or if feedback has never been closed.
    deleteAvailableAt: !open && closedAt ? new Date(closedAt.getTime() + DELETE_WAIT_MS) : null,
  };
}

/** Open or close collection. Idempotent; the close time is written only on an open-to-closed transition. */
export async function setFeedbackOpen(batchCourseId: Types.ObjectId, chapterId: Types.ObjectId, enabled: boolean) {
  const at = now();
  let changed = false;
  if (enabled) {
    try {
      await BatchChapterAccess.updateOne({ batchCourseId, chapterId, feedbackOpen: { $ne: true } },
        { $set: { feedbackOpen: true, feedbackOpenedAt: at } }, { upsert: true });
      changed = true;
    } catch (e) {
      if (!isDuplicateKey(e)) throw e; // a concurrent request already opened it
    }
  } else {
    changed = !!(await BatchChapterAccess.findOneAndUpdate({ batchCourseId, chapterId, feedbackOpen: true },
      { $set: { feedbackOpen: false, feedbackClosedAt: at } }).lean());
  }
  const access = await BatchChapterAccess.findOne({ batchCourseId, chapterId }, 'feedbackOpen feedbackOpenedAt feedbackClosedAt').lean();
  return { changed, state: stateOf(access) };
}

const round = (n: number | null | undefined) => (n == null ? null : Math.round(n * 100) / 100);

export async function feedbackSummary(batchCourseId: Types.ObjectId, chapterId: Types.ObjectId, page: number, pageSize: number) {
  const filter = { batchCourseId, chapterId };
  const [access, ratings, blockerRows, items, total] = await Promise.all([
    BatchChapterAccess.findOne(filter, 'feedbackOpen feedbackOpenedAt feedbackClosedAt feedbackResponsesDeletedAt').lean(),
    FeedbackResponse.aggregate<{ _id: null; responses: number; classAvg: number | null; classCount: number; labAvg: number | null; labCount: number; confAvg: number | null }>([
      { $match: filter },
      // $avg ignores missing values, so "Didn't attend" (no rating) never enters an average.
      { $group: { _id: null, responses: { $sum: 1 },
        classAvg: { $avg: '$classRating' }, classCount: { $sum: { $cond: [{ $eq: ['$classAttended', true] }, 1, 0] } },
        labAvg: { $avg: '$labRating' }, labCount: { $sum: { $cond: [{ $eq: ['$labAttended', true] }, 1, 0] } },
        confAvg: { $avg: '$confidence' } } },
    ]),
    FeedbackResponse.aggregate<{ _id: FeedbackBlocker; count: number }>([
      { $match: filter }, { $unwind: '$blockers' }, { $group: { _id: '$blockers', count: { $sum: 1 } } },
    ]),
    FeedbackResponse.find(filter, 'submittedAt classAttended classRating labAttended labRating learningFeedback revisit confidence blockers')
      .sort({ submittedAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
    FeedbackResponse.countDocuments(filter),
  ]);
  const r = ratings[0];
  const counts = new Map(blockerRows.map((row) => [row._id, row.count]));
  const state = stateOf(access);
  return {
    collection: { ...state, responsesDeletedAt: access?.feedbackResponsesDeletedAt ?? null },
    responseCount: total,
    ratings: {
      class: { average: round(r?.classAvg), count: r?.classCount ?? 0, didNotAttend: total - (r?.classCount ?? 0) },
      lab: { average: round(r?.labAvg), count: r?.labCount ?? 0, didNotAttend: total - (r?.labCount ?? 0) },
      confidence: { average: round(r?.confAvg), count: total },
    },
    blockers: FEEDBACK_BLOCKERS.map((key) => ({ key, label: FEEDBACK_BLOCKER_LABELS[key], count: counts.get(key) ?? 0 })),
    responses: {
      total, page, pageSize,
      items: items.map((i) => ({
        _id: i._id, submittedAt: i.submittedAt, classRating: i.classAttended ? i.classRating ?? null : null, classAttended: i.classAttended,
        labRating: i.labAttended ? i.labRating ?? null : null, labAttended: i.labAttended,
        learningFeedback: i.learningFeedback, revisit: i.revisit ?? '', confidence: i.confidence,
        blockers: i.blockers.map((b) => FEEDBACK_BLOCKER_LABELS[b as FeedbackBlocker]),
      })),
    },
    serverTime: now(),
  };
}

const MAX_EXPORT_ROWS = 20_000;
export async function feedbackCsv(batchCourseId: Types.ObjectId, chapterId: Types.ObjectId, includeStudent: boolean) {
  const rows = await FeedbackResponse.find({ batchCourseId, chapterId }).sort({ submittedAt: 1, _id: 1 }).limit(MAX_EXPORT_ROWS).lean();
  const header = ['Submitted at', ...(includeStudent ? ['Roll number', 'Email'] : []), ...QUESTIONS];
  const rating = (attended: boolean, v?: number | null) => (attended ? v ?? '' : 'Didn’t attend');
  return toCsv(header, rows.map((r) => [
    r.submittedAt.toISOString(), ...(includeStudent ? [r.rollNumber ?? '', r.email ?? ''] : []),
    rating(r.classAttended, r.classRating), rating(r.labAttended, r.labRating), r.learningFeedback, r.revisit ?? '', r.confidence,
    r.blockers.map((b) => FEEDBACK_BLOCKER_LABELS[b as FeedbackBlocker]).join('; '),
  ]));
}

/**
 * Permanent deletion of one batch chapter's responses. Runs in one transaction that first writes the access row under
 * the closed + 24-hour condition. A concurrent reopen writes the same row, so exactly one of the two wins and a form that
 * was reopened never loses responses.
 */
export async function deleteFeedbackResponses(batchCourseId: Types.ObjectId, chapterId: Types.ObjectId) {
  const at = now();
  const result = await maybeTransaction(async (session) => {
    const locked = await BatchChapterAccess.findOneAndUpdate(
      { batchCourseId, chapterId, feedbackOpen: { $ne: true }, feedbackClosedAt: { $lte: new Date(at.getTime() - DELETE_WAIT_MS) } },
      { $set: { feedbackResponsesDeletedAt: at } }, { session }).lean();
    if (!locked) {
      const state = stateOf(await BatchChapterAccess.findOne({ batchCourseId, chapterId }, 'feedbackOpen feedbackClosedAt').session(session ?? null).lean());
      throw new AppError(409, state.open ? 'FEEDBACK_OPEN' : 'DELETE_LOCKED',
        state.open ? 'Close feedback before deleting responses.' : state.deleteAvailableAt ? 'Responses can be deleted 24 hours after feedback was closed.' : 'Feedback has not been closed yet.',
        { availableAt: state.deleteAvailableAt });
    }
    return (await FeedbackResponse.deleteMany({ batchCourseId, chapterId }, { session })).deletedCount;
  });
  return { deleted: result };
}

export interface StudentIdentity { studentId: Types.ObjectId; enrollmentId?: Types.ObjectId; rollNumber?: string; email?: string }
/** Idempotent submit: a repeat click or retry returns the existing response instead of an error. */
export async function submitFeedback(
  scope: { batchId: Types.ObjectId; batchCourseId: Types.ObjectId; courseId: Types.ObjectId; chapterId: Types.ObjectId },
  who: StudentIdentity, a: FeedbackAnswers, open: boolean,
) {
  const existing = () => FeedbackResponse.exists({ batchCourseId: scope.batchCourseId, chapterId: scope.chapterId, studentId: who.studentId });
  if (await existing()) return { submitted: true, alreadySubmitted: true };
  if (!open) throw conflict('Feedback is closed for this chapter.', 'FEEDBACK_CLOSED');
  const attended = (v: number | 'DIDNT_ATTEND') => typeof v === 'number';
  try {
    await FeedbackResponse.create({
      ...scope, ...who, classAttended: attended(a.classRating), classRating: typeof a.classRating === 'number' ? a.classRating : undefined,
      labAttended: attended(a.labRating), labRating: typeof a.labRating === 'number' ? a.labRating : undefined,
      learningFeedback: a.learningFeedback, revisit: a.revisit || undefined, confidence: a.confidence,
      blockers: [...new Set(a.blockers)], submittedAt: now(),
    });
  } catch (e) {
    if (isDuplicateKey(e)) return { submitted: true, alreadySubmitted: true };
    throw e;
  }
  return { submitted: true, alreadySubmitted: false };
}
