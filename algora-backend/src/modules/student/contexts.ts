import type { PipelineStage, Types } from 'mongoose';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { Batch, BatchChapterAccess, BatchCourse, Course, Enrollment } from '../../models';

export interface VisibleChapterAccess { chapterId: Types.ObjectId; studentAiEnabled?: boolean; feedbackOpen?: boolean }
export interface StudentContext {
  bc: { _id: Types.ObjectId; batchId: Types.ObjectId; courseId: Types.ObjectId };
  course: { _id: Types.ObjectId; title: string; description: string };
  batchName: string;
  /** Present only with { visibility: true }: chapters currently visible to this batch-course, read in the same query. */
  visible?: VisibleChapterAccess[];
}
/**
 * Contexts a student may currently see: active enrollment + active batch + active assignment + published course.
 * Always read fresh: this is the authorization check. With { visibility: true } the batch-course's visible chapters are
 * joined in the same aggregate, so hiding a chapter takes effect on every replica immediately at no extra query.
 */
export async function studentContexts(
  studentId: Types.ObjectId, timings?: RequestTimings, timingPrefix = 'contexts', options: { visibility?: boolean } = {},
): Promise<StudentContext[]> {
  return measureRequestPart(timings, `${timingPrefix}.aggregate`, () =>
    Enrollment.aggregate<StudentContext>(contextsPipeline(studentId, options)).exec());
}
/** The studentContexts() pipeline (exported for explain() checks). */
export function contextsPipeline(studentId: Types.ObjectId, options: { visibility?: boolean } = {}) {
  const visibilityStages = options.visibility ? [{
    $lookup: {
      from: BatchChapterAccess.collection.name,
      let: { batchCourseId: '$bc._id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$batchCourseId', '$$batchCourseId'] }, isVisible: true } },
        { $project: { _id: 0, chapterId: 1, studentAiEnabled: 1, feedbackOpen: 1 } },
      ],
      as: 'visible',
    },
  }] : [];
  return [
      { $match: { studentId, status: 'ACTIVE' } },
      {
        $lookup: {
          from: Batch.collection.name,
          let: { batchId: '$batchId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$batchId'] }, status: 'ACTIVE' } },
            { $project: { _id: 1, name: 1 } },
          ],
          as: 'batch',
        },
      },
      { $unwind: '$batch' },
      {
        $lookup: {
          from: BatchCourse.collection.name,
          let: { batchId: '$batchId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$batchId', '$$batchId'] }, status: 'ACTIVE' } },
            { $project: { _id: 1, batchId: 1, courseId: 1 } },
          ],
          as: 'bc',
        },
      },
      { $unwind: '$bc' },
      {
        $lookup: {
          from: Course.collection.name,
          let: { courseId: '$bc.courseId' },
          pipeline: [
            { $match: { $expr: { $eq: ['$_id', '$$courseId'] }, status: 'PUBLISHED' } },
            { $project: { _id: 1, title: 1, description: 1 } },
          ],
          as: 'course',
        },
      },
      { $unwind: '$course' },
      ...visibilityStages,
      {
        $project: {
          _id: 0,
          bc: { _id: '$bc._id', batchId: '$bc.batchId', courseId: '$bc.courseId' },
          course: 1,
          batchName: '$batch.name',
          ...(options.visibility ? { visible: 1 } : {}),
        },
      },
    ] as PipelineStage[];
}
