import type { Types } from 'mongoose';
import { contentVersion } from '../../lib/content-version';
import { createMemo } from '../../lib/memo';
import { CatalogProblem, Chapter, Problem } from '../../models';

/**
 * Shared, published course content: ACTIVE chapters and their ACTIVE problems with catalog metadata. It contains no
 * student data and no visibility decisions. Callers must check enrollment and chapter visibility (fresh, per request)
 * before using it, and must only expose chapters the student's batch-course has made visible.
 *
 * Writes on this replica invalidate it immediately (content-version hooks on the models). Another replica serves the old
 * version for at most CONTENT_TTL_MS after an edit, archive or new problem.
 */
export const CONTENT_TTL_MS = 30_000;
type Diff = 'EASY' | 'MEDIUM' | 'HARD';
export interface CachedChapter { _id: Types.ObjectId; title: string; order: number; description?: string }
export interface CachedProblem {
  _id: Types.ObjectId; title: string; url: string; slug: string; difficulty: Diff; order: number;
  catalogEligible: boolean; problemNumber: number | null; topics: string[];
  /** Resolved link to the shared catalog row (null when none). Used by on-demand detail views; not sent in list responses. */
  catalogId: string | null;
}
export interface CourseContent {
  /** ACTIVE chapters sorted by order. */
  chapters: CachedChapter[];
  chapterById: Map<string, CachedChapter>;
  /** ACTIVE problems per chapter, sorted by order then _id. */
  problemsByChapter: Map<string, CachedProblem[]>;
}

const memo = createMemo<CourseContent>(CONTENT_TTL_MS);
export const clearCourseContentCache = () => memo.clear();

export function courseContent(courseId: Types.ObjectId | string): Promise<CourseContent> {
  return memo.get(`course:${String(courseId)}:v${contentVersion()}`, () => loadCourseContent(courseId));
}

async function loadCourseContent(courseId: Types.ObjectId | string): Promise<CourseContent> {
  const chapters = await Chapter.find({ courseId, status: 'ACTIVE' }, '_id title order description').sort({ order: 1, _id: 1 }).lean();
  const problems = chapters.length ? await Problem.find(
    { chapterId: { $in: chapters.map((chapter) => chapter._id) }, status: 'ACTIVE' },
    'chapterId title url slug difficulty order catalogId',
  ).sort({ order: 1, _id: 1 }).lean() : [];
  const linkedIds = [...new Set(problems.filter((p) => p.catalogId).map((p) => String(p.catalogId)))];
  const linked = linkedIds.length
    ? await CatalogProblem.find({ _id: { $in: linkedIds } }, 'problemNumber topics').lean()
    : [];
  const linkedById = new Map(linked.map((item) => [String(item._id), item]));
  // A problem without a (resolvable) catalog link is matched by slug, as the chapter page always did.
  const unlinkedSlugs = [...new Set(problems.filter((p) => !p.catalogId || !linkedById.has(String(p.catalogId))).map((p) => p.slug))];
  const bySlug = unlinkedSlugs.length
    ? new Map((await CatalogProblem.find({ platform: 'leetcode', slug: { $in: unlinkedSlugs } }, 'slug problemNumber topics').lean())
      .map((item) => [item.slug, item]))
    : new Map();
  const problemsByChapter = new Map<string, CachedProblem[]>();
  for (const p of problems) {
    const metadata = (p.catalogId && linkedById.get(String(p.catalogId))) || bySlug.get(p.slug);
    const key = String(p.chapterId);
    const list = problemsByChapter.get(key) ?? [];
    if (!problemsByChapter.has(key)) problemsByChapter.set(key, list);
    list.push({
      _id: p._id, title: p.title, url: p.url, slug: p.slug, difficulty: p.difficulty as Diff, order: p.order,
      catalogEligible: !!metadata, problemNumber: metadata?.problemNumber ?? null, topics: metadata?.topics ?? [],
      catalogId: metadata ? String(metadata._id) : null,
    });
  }
  const typed = chapters.map((c) => ({ _id: c._id, title: c.title, order: c.order, description: c.description }));
  return { chapters: typed, chapterById: new Map(typed.map((c) => [String(c._id), c])), problemsByChapter };
}
