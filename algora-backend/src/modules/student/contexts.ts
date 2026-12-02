import type { Types } from 'mongoose';
import { measureRequestPart, type RequestTimings } from '../../lib/request-timings';
import { Batch, BatchCourse, Course, Enrollment } from '../../models';

/** Contexts a student may currently see: active enrollment + active batch + active assignment + published course. */
export async function studentContexts(studentId: Types.ObjectId, timings?: RequestTimings, timingPrefix = 'contexts') {
  const enr = await measureRequestPart(timings, `${timingPrefix}.enrollments`, async () =>
    Enrollment.find({ studentId, status: 'ACTIVE' }, 'batchId').lean());
  const batchIds = enr.map((e) => e.batchId);
  if (!batchIds.length) return [];
  const [batches, assignments] = await Promise.all([
    measureRequestPart(timings, `${timingPrefix}.batches`, async () =>
      Batch.find({ _id: { $in: batchIds }, status: 'ACTIVE' }, 'name').lean()),
    measureRequestPart(timings, `${timingPrefix}.assignments`, async () =>
      BatchCourse.find({ batchId: { $in: batchIds }, status: 'ACTIVE' }).lean()),
  ]);
  const activeBatchIds = new Set(batches.map((b) => String(b._id)));
  const bcs = assignments.filter((bc) => activeBatchIds.has(String(bc.batchId)));
  const courses = await measureRequestPart(timings, `${timingPrefix}.courses`, async () =>
    Course.find({ _id: { $in: bcs.map((b) => b.courseId) }, status: 'PUBLISHED' }, 'title description').lean());
  const bName = new Map(batches.map((b) => [String(b._id), b.name]));
  const cMap = new Map(courses.map((c) => [String(c._id), c]));
  return bcs.filter((bc) => cMap.has(String(bc.courseId))).map((bc) => ({ bc, course: cMap.get(String(bc.courseId))!, batchName: bName.get(String(bc.batchId))! }));
}
