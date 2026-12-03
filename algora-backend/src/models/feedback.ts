import { Schema, model, Types } from 'mongoose';
const oid = (ref: string, required = true) => ({ type: Types.ObjectId, ref, required });
export const FEEDBACK_BLOCKERS = ['NOT_ENOUGH_TIME', 'TOO_DIFFICULT', 'STUCK_NO_HELP', 'PLATFORM_ISSUE', 'NOTHING'] as const;
export type FeedbackBlocker = (typeof FEEDBACK_BLOCKERS)[number];
export const FEEDBACK_BLOCKER_LABELS: Record<FeedbackBlocker, string> = {
  NOT_ENOUGH_TIME: 'Not enough time', TOO_DIFFICULT: 'Problems were too difficult',
  STUCK_NO_HELP: 'I got stuck and couldn’t get help', PLATFORM_ISSUE: 'Platform issue', NOTHING: 'Nothing',
};
/**
 * One response per student per batch chapter. `batchCourseId` is itself batch-specific, so the unique index isolates
 * batches. The ratings are stored as numbers; "Didn't attend" leaves the rating unset and the matching `*Attended`
 * flag false, so averages naturally exclude it. Identity fields are server-resolved snapshots and are never exported by default.
 */
const schema = new Schema(
  {
    batchId: oid('Batch'),
    batchCourseId: oid('BatchCourse'),
    courseId: oid('Course'),
    chapterId: oid('Chapter'),
    studentId: oid('User'),
    enrollmentId: oid('Enrollment', false),
    rollNumber: String,
    email: String,
    classAttended: { type: Boolean, required: true },
    classRating: { type: Number, min: 1, max: 5 },
    labAttended: { type: Boolean, required: true },
    labRating: { type: Number, min: 1, max: 5 },
    learningFeedback: { type: String, required: true, maxlength: 2000 },
    revisit: { type: String, maxlength: 300 },
    confidence: { type: Number, required: true, min: 1, max: 5 },
    blockers: { type: [{ type: String, enum: FEEDBACK_BLOCKERS }], default: [] },
    submittedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: false },
);
schema.index({ batchCourseId: 1, chapterId: 1, studentId: 1 }, { unique: true, name: 'one_feedback_per_student_batch_chapter' });
schema.index({ batchCourseId: 1, chapterId: 1, submittedAt: 1 });
export const FeedbackResponse = model('FeedbackResponse', schema, 'feedback_responses');
