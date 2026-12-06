import { AiHint } from '../../models/ai';
import { CatalogProblem, type UserDoc } from '../../models';
import { studentProblem } from '../ai/context';
import { courseContent } from '../progress/course-content';
import type { StudentContext } from './contexts';
export interface ProblemDetails {
  _id: string;
  title: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  /** Canonical problem link recorded for the assignment (management may have curated it). */
  url: string;
  /** Optional fields below are omitted when there is no value, never sent as empty placeholders. */
  problemNumber?: number;
  topics?: string[];
  /** Only when the catalog source says the problem is premium on LeetCode. */
  premium?: true;
  /** CodeEdge-authored hints exist and the student may use them (Ask AI is on for this chapter, even if the provider is down). */
  hints?: true;
}
/**
 * Problem metadata for one assigned problem, read when the student opens it. The problem must be ACTIVE in a chapter this
 * batch-course currently shows; anything else returns null (reported as not found). Title, difficulty and URL come from the
 * assignment, so curated edits always win. Number, topics and premium flag come from the shared catalog row (linked by id,
 * else matched by slug for older records). Per-submission data is not part of this response.
 */
export async function problemDetails(user: UserDoc, ctx: StudentContext, problemId: string): Promise<ProblemDetails | null> {
  const content = await courseContent(ctx.bc.courseId);
  const visible = new Map((ctx.visible ?? []).map((v) => [String(v.chapterId), v]));
  for (const [chapterId, problems] of content.problemsByChapter) {
    const access = visible.get(chapterId);
    const problem = access && problems.find((p) => String(p._id) === problemId);
    if (!problem || !access) continue;
    const catalog = problem.catalogId
      ? await CatalogProblem.findById(problem.catalogId, 'isPremium problemNumber topics').lean()
      : null;
    const hints = access.studentAiEnabled === true && !!problem.catalogId
      // Published hints are served without a provider call, so the link follows chapter access, not provider health.
      && (await studentProblem(user, String(ctx.bc._id), problemId)).access
      && !!(await AiHint.exists({ catalogId: problem.catalogId, courseId: String(ctx.course._id), status: 'PUBLISHED' }));
    return {
      _id: String(problem._id), title: problem.title, difficulty: problem.difficulty, url: problem.url,
      ...(catalog?.problemNumber != null ? { problemNumber: catalog.problemNumber } : {}),
      ...(catalog?.topics?.length ? { topics: catalog.topics } : {}),
      ...(catalog?.isPremium === true ? { premium: true as const } : {}),
      ...(hints ? { hints: true as const } : {}),
    };
  }
  return null;
}
