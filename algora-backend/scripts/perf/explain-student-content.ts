import mongoose, { Types } from 'mongoose';
import { BatchChapterAccess, BatchCourse, Chapter, Problem } from '../../src/models';

type ExplainResult = {
  queryPlanner?: { winningPlan?: unknown };
  executionStats?: {
    nReturned?: number;
    totalKeysExamined?: number;
    totalDocsExamined?: number;
    executionTimeMillis?: number;
    executionStages?: unknown;
  };
};

function planDetails(plan: unknown) {
  const stages = new Set<string>();
  const indexes = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (typeof node.stage === 'string') stages.add(node.stage);
    if (typeof node.indexName === 'string') indexes.add(node.indexName);
    Object.values(node).forEach(visit);
  };
  visit(plan);
  return {
    stages: [...stages],
    indexes: [...indexes],
    blockingSort: stages.has('SORT'),
    collectionScan: stages.has('COLLSCAN'),
  };
}

function explainSummary(result: ExplainResult) {
  const stats = result.executionStats ?? {};
  return {
    ...planDetails(result.queryPlanner?.winningPlan),
    nReturned: stats.nReturned ?? null,
    totalKeysExamined: stats.totalKeysExamined ?? null,
    totalDocsExamined: stats.totalDocsExamined ?? null,
    executionTimeMillis: stats.executionTimeMillis ?? null,
  };
}

async function main() {
  const [batchCourseRaw, courseRaw] = process.argv.slice(2);
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set; the URI is never printed.');
  if (!Types.ObjectId.isValid(batchCourseRaw) || !Types.ObjectId.isValid(courseRaw)) {
    throw new Error('Usage: explain-student-content <active-batch-course-id> <published-course-id>');
  }

  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5_000 });
  try {
    const batchCourseId = new Types.ObjectId(batchCourseRaw);
    const courseId = new Types.ObjectId(courseRaw);
    const batchCourse = await BatchCourse.findOne({ _id: batchCourseId, courseId, status: 'ACTIVE' }, '_id').lean();
    if (!batchCourse) throw new Error('The active batch-course does not belong to the supplied course.');

    const [access, chaptersExplain] = await Promise.all([
      BatchChapterAccess.find({ batchCourseId, isVisible: true }, 'chapterId').maxTimeMS(5_000).lean(),
      Chapter.find({ courseId, status: 'ACTIVE' }, '_id title order')
        .sort({ order: 1 }).maxTimeMS(5_000).explain('executionStats'),
    ]);
    const visibleIds = new Set(access.map((item) => String(item.chapterId)));
    const chapters = await Chapter.find({ courseId, status: 'ACTIVE' }, '_id title order')
      .sort({ order: 1 }).maxTimeMS(5_000).lean();
    const visibleChapters = chapters.filter((chapter) => visibleIds.has(String(chapter._id)));
    if (!visibleChapters.length) throw new Error('The selected batch-course has no active visible chapters.');

    const problemsExplain = await Problem.find(
      { chapterId: { $in: visibleChapters.map((chapter) => chapter._id) }, status: 'ACTIVE' },
      'chapterId slug difficulty title url order',
    ).sort({ order: 1 }).maxTimeMS(5_000).explain('executionStats');

    console.log(JSON.stringify({
      batchCourseId: String(batchCourseId),
      courseId: String(courseId),
      visibleChapterCount: visibleChapters.length,
      chapters: explainSummary(chaptersExplain as ExplainResult),
      problems: explainSummary(problemsExplain as ExplainResult),
    }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Student content explain failed');
  process.exitCode = 1;
});
