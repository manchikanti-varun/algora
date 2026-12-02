import type { Types } from 'mongoose';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { Batch, BatchCourse, Course, Enrollment } from '../../models';

/** Contexts a student may currently see: active enrollment + active batch + active assignment + published course. */
export async function studentContexts(studentId: Types.ObjectId, timings?: RequestTimings, timingPrefix = 'contexts') {
  return measureRequestPart(timings, `${timingPrefix}.aggregate`, () =>
    Enrollment.aggregate<{
      bc: { _id: Types.ObjectId; batchId: Types.ObjectId; courseId: Types.ObjectId };
      course: { _id: Types.ObjectId; title: string; description: string };
      batchName: string;
    }>([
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
      {
        $project: {
          _id: 0,
          bc: { _id: '$bc._id', batchId: '$bc.batchId', courseId: '$bc.courseId' },
          course: 1,
          batchName: '$batch.name',
        },
      },
    ]).exec());
}
