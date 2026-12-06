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
  // Round trip 1: chapters and problems together. Problems carry their course id, so they do not wait for the chapter list;
  // a problem counts only if its chapter is an ACTIVE chapter of this course, exactly as before.
  const [chapters, courseProblems] = await Promise.all([
    Chapter.find({ courseId, status: 'ACTIVE' }, '_id title order description').sort({ order: 1, _id: 1 }).lean(),
    Problem.find({ courseId, status: 'ACTIVE' }, 'chapterId title url slug difficulty order catalogId').sort({ order: 1, _id: 1 }).lean(),
  ]);
  const activeChapters = new Set(chapters.map((chapter) => String(chapter._id)));
  const problems = courseProblems.filter((p) => activeChapters.has(String(p.chapterId)));
  // Round trip 2: catalog rows by link and, for problems without a link, by slug, in one query.
  const linkedIds = [...new Set(problems.filter((p) => p.catalogId).map((p) => String(p.catalogId)))];
  const unlinkedSlugs = [...new Set(problems.filter((p) => !p.catalogId).map((p) => p.slug))];
  const found = linkedIds.length || unlinkedSlugs.length
    ? await CatalogProblem.find({ $or: [
      ...(linkedIds.length ? [{ _id: { $in: linkedIds } }] : []),
      ...(unlinkedSlugs.length ? [{ platform: 'leetcode', slug: { $in: unlinkedSlugs } }] : []),
    ] }, 'platform slug problemNumber topics').lean()
    : [];
  const linkedById = new Map(found.map((item) => [String(item._id), item]));
  const bySlug = new Map(found.filter((item) => item.platform === 'leetcode').map((item) => [item.slug, item]));
  // A problem whose link no longer resolves is matched by slug, as the chapter page always did. Rare, so a third round trip.
  const dangling = [...new Set(problems.filter((p) => p.catalogId && !linkedById.has(String(p.catalogId)) && !bySlug.has(p.slug)).map((p) => p.slug))];
  if (dangling.length) {
    for (const item of await CatalogProblem.find({ platform: 'leetcode', slug: { $in: dangling } }, 'platform slug problemNumber topics').lean()) bySlug.set(item.slug, item);
  }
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
