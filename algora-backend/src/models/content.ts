import { Schema, model, Types } from 'mongoose';
import { bumpContentVersion } from '../lib/content-version';
/** Every write to cached course content invalidates this replica's content cache (see lib/content-version). */
const CONTENT_WRITES = ['save', 'updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
  'replaceOne', 'deleteOne', 'deleteMany', 'insertMany', 'bulkWrite'] as const;
function watchContent(schema: Schema) {
  for (const hook of CONTENT_WRITES) {
    schema.pre(hook as 'save', function noop() { bumpContentVersion(); });
    schema.post(hook as 'save', function noop() { bumpContentVersion(); });
  }
}

const oid = (ref: string, required = true) => ({ type: Types.ObjectId, ref, required });

export const Course = model(
  'Course',
  new Schema(
    {
      title: { type: String, required: true, trim: true },
      description: { type: String, default: '' },
      aiLanguage: String,
      status: { type: String, enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'], default: 'DRAFT' },
      createdBy: oid('User'),
    },
    { timestamps: true },
  ),
  'courses',
);

const chapterSchema = new Schema(
  {
    courseId: oid('Course'),
    title: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    order: { type: Number, required: true },
    status: { type: String, enum: ['ACTIVE', 'ARCHIVED'], default: 'ACTIVE' },
  },
  { timestamps: true },
);
chapterSchema.index({ courseId: 1, status: 1, order: 1 });
watchContent(chapterSchema);
export const Chapter = model('Chapter', chapterSchema, 'chapters');

const catalogSchema = new Schema(
  {
    problemNumber: Number,
    title: { type: String, required: true },
    titleKey: { type: String, required: true },
    slug: { type: String, required: true },
    url: { type: String, required: true },
    difficulty: { type: String, enum: ['EASY', 'MEDIUM', 'HARD'], required: true },
    topics: { type: [String], default: [] },
    isPremium: Boolean,
    /** Metadata provider. Only 'leetcode' is imported today; the pair with slug is the identity. */
    platform: { type: String, required: true, default: 'leetcode', lowercase: true },
    source: { type: String, required: true },
    metadataStatus: { type: String, enum: ['PARTIAL', 'AVAILABLE'], required: true },
  },
  { timestamps: true },
);
catalogSchema.index({ platform: 1, slug: 1 }, { unique: true });
catalogSchema.index({ problemNumber: 1 }, { unique: true, partialFilterExpression: { problemNumber: { $type: 'number' } } });
catalogSchema.index({ titleKey: 1 });
catalogSchema.index({ topics: 1 });
catalogSchema.index({ difficulty: 1, isPremium: 1 });
watchContent(catalogSchema);
export const CatalogProblem = model('CatalogProblem', catalogSchema, 'problem_catalog');

const problemSchema = new Schema(
  {
    chapterId: oid('Chapter'),
    catalogId: oid('CatalogProblem', false),
    courseId: oid('Course'), // denormalised for course-level queries
    title: { type: String, required: true, trim: true },
    url: { type: String, required: true },
    slug: { type: String, required: true, lowercase: true },
    difficulty: { type: String, enum: ['EASY', 'MEDIUM', 'HARD'], required: true },
    order: { type: Number, required: true },
    status: { type: String, enum: ['ACTIVE', 'ARCHIVED'], default: 'ACTIVE' },
  },
  { timestamps: true },
);
// Same slug may appear in different chapters, never twice (active) in one chapter.
problemSchema.index({ chapterId: 1, slug: 1 }, { unique: true, partialFilterExpression: { status: 'ACTIVE' } });
problemSchema.index({ chapterId: 1, status: 1, order: 1 });
problemSchema.index({ courseId: 1, slug: 1 });
watchContent(problemSchema);
export const Problem = model('Problem', problemSchema, 'problems');

const bcSchema = new Schema(
  {
    batchId: oid('Batch'),
    courseId: oid('Course'),
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE' },
    assignedBy: oid('User'),
    assignedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
bcSchema.index({ batchId: 1, courseId: 1 }, { unique: true });
bcSchema.index({ courseId: 1, status: 1 });
export const BatchCourse = model('BatchCourse', bcSchema, 'batch_courses');

const accessSchema = new Schema(
  {
    batchCourseId: oid('BatchCourse'),
    chapterId: oid('Chapter'),
    isVisible: { type: Boolean, default: false },
    studentAiEnabled: { type: Boolean, default: false },
    /** Session feedback collection for this batch chapter. A missing field means closed (existing rows stay off). */
    feedbackOpen: { type: Boolean, default: false },
    feedbackOpenedAt: Date,
    /** Latest open-to-closed transition. Starts the 24-hour wait before Super Admin may delete responses. */
    feedbackClosedAt: Date,
    feedbackResponsesDeletedAt: Date,
    unlockedAt: Date,
    unlockedBy: oid('User', false),
  },
  { timestamps: { createdAt: false, updatedAt: true } },
);
accessSchema.index({ batchCourseId: 1, chapterId: 1 }, { unique: true });
export const BatchChapterAccess = model('BatchChapterAccess', accessSchema, 'batch_chapter_access');
