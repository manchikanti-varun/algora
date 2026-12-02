import { Schema, model, Types } from 'mongoose';

const oid = (ref: string) => ({ type: Types.ObjectId, ref });
const syntheticSchema = new Schema({
  userIds: { type: [Types.ObjectId], default: [] },
  enrollmentIds: { type: [Types.ObjectId], default: [] },
  batchId: Types.ObjectId,
  courseId: Types.ObjectId,
  chapterId: Types.ObjectId,
  problemId: Types.ObjectId,
  batchCourseId: Types.ObjectId,
  chapterAccessId: Types.ObjectId,
}, { _id: false });

const loadTestRunSchema = new Schema({
  createdBy: { ...oid('User'), required: true },
  status: { type: String, enum: ['PREPARING', 'RUNNING', 'STOPPING', 'SUCCEEDED', 'STOPPED', 'FAILED', 'CLEANUP_FAILED'], required: true },
  terminalStatus: { type: String, enum: ['SUCCEEDED', 'STOPPED', 'FAILED'] },
  maxStudents: { type: Number, required: true },
  durationSec: { type: Number, required: true },
  warmupSec: { type: Number, default: 0 },
  rampUpSec: { type: Number, default: 0 },
  targetMode: { type: String, enum: ['local', 'external'], default: 'local' },
  startedAt: Date,
  finishedAt: Date,
  stopRequested: { type: Boolean, default: false },
  stopReason: String,
  failure: String,
  cleanupCompleted: { type: Boolean, default: false },
  synthetic: { type: syntheticSchema, default: () => ({}) },
  metrics: { type: Schema.Types.Mixed, default: () => ({}) },
  samples: { type: [Schema.Types.Mixed], default: [] },
}, { timestamps: true });

loadTestRunSchema.index({ createdAt: -1 });
loadTestRunSchema.index({ status: 1, createdAt: -1 });

export const LoadTestRun = model('LoadTestRun', loadTestRunSchema, 'load_test_runs');
