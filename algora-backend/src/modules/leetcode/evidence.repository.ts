import type { ClientSession, PipelineStage, Types } from 'mongoose';
import { env } from '../../config/env';
import { COUNTING_LINK_STATUSES, COUNTING_SOURCES, EvidenceConflict, LeetcodeLink, ObservedSubmission, SolveEvidence } from '../../models';
import type { AcceptedSubmission } from './leetcode.types';

/** Sources that currently count. MOCK_DEV never counts (or is written) in production. */
export const countingSources = () => (env.isProd ? ['AUTOMATED_PROVIDER'] : [...COUNTING_SOURCES]);

export interface LinkCtx { studentId: Types.ObjectId | string; linkId: Types.ObjectId | string; username: string }

const TIMESTAMP_TOLERANCE_MS = 120_000;

/**
 * Persist one sync's observations as ONE bulk write. Call it inside `withFencedWrite` so a worker that lost its lease
 * cannot insert or update anything. Idempotent and monotonic across providers:
 *  - one row per (student, link, slug, source): a problem seen through Direct and later through Alfa is ONE row
 *    (`providers` lists both), so switching providers never duplicates points;
 *  - earliest/latest observed timestamps only move outward; firstVerifiedAt is set once; nothing is deleted or downgraded.
 * Conflicts (only detectable when providers return submission ids): an id reported with a different slug is NOT used
 * (no unsupported verification); an id reported with a different timestamp keeps the problem verified but the conflicting
 * timestamp is not used. Both are recorded in `evidence_conflicts`.
 * Returns the number of slugs verified for the first time.
 */
export async function recordObservations(
  ctx: LinkCtx,
  submissions: AcceptedSubmission[],
  meta: { source: 'AUTOMATED_PROVIDER' | 'MOCK_DEV'; provider: string; futureTimestamps?: number },
  now: Date,
  session?: ClientSession,
): Promise<number> {
  if (meta.source === 'MOCK_DEV' && env.isProd) throw new Error('MOCK_DEV evidence is not allowed in production');
  const conflicts: Record<string, unknown>[] = [];
  if (meta.futureTimestamps) conflicts.push({ studentId: ctx.studentId, linkId: ctx.linkId, type: 'FUTURE_TIMESTAMP', provider: meta.provider, received: { count: meta.futureTimestamps } });

  // Cross-provider consistency on submission ids.
  let usable = submissions;
  const withId = submissions.filter((s) => s.submissionId);
  if (withId.length) {
    const known = new Map((await ObservedSubmission.find({ linkId: ctx.linkId, submissionId: { $in: withId.map((s) => s.submissionId!) } }).session(session ?? null).lean()).map((o) => [o.submissionId, o]));
    usable = [];
    const obsOps = [];
    for (const s of submissions) {
      if (!s.submissionId) { usable.push(s); continue; }
      const k = known.get(s.submissionId);
      if (k && k.slug !== s.problemSlug) {
        conflicts.push({ studentId: ctx.studentId, linkId: ctx.linkId, type: 'SUBMISSION_SLUG_MISMATCH', submissionId: s.submissionId, slug: s.problemSlug, expected: { slug: k.slug }, received: { slug: s.problemSlug }, provider: meta.provider });
        continue;
      }
      if (k && k.submittedAt && s.submittedAt && Math.abs(new Date(k.submittedAt).getTime() - s.submittedAt.getTime()) > TIMESTAMP_TOLERANCE_MS) {
        conflicts.push({ studentId: ctx.studentId, linkId: ctx.linkId, type: 'TIMESTAMP_MISMATCH', submissionId: s.submissionId, slug: s.problemSlug, expected: { submittedAt: k.submittedAt }, received: { submittedAt: s.submittedAt }, provider: meta.provider });
        usable.push({ ...s, submittedAt: null });
        continue;
      }
      usable.push(s);
      obsOps.push({ updateOne: { filter: { linkId: ctx.linkId, submissionId: s.submissionId }, update: { $setOnInsert: { studentId: ctx.studentId, slug: s.problemSlug, submittedAt: s.submittedAt, firstSeenAt: now }, $addToSet: { providers: meta.provider } }, upsert: true } });
    }
    if (obsOps.length) await ObservedSubmission.bulkWrite(obsOps as any, { ordered: false, session });
  }
  if (conflicts.length) await EvidenceConflict.insertMany(conflicts.map((c) => ({ ...c, at: now })), { session });

  const bySlug = new Map<string, AcceptedSubmission[]>();
  for (const s of usable) bySlug.set(s.problemSlug.toLowerCase(), [...(bySlug.get(s.problemSlug.toLowerCase()) ?? []), s]);
  if (!bySlug.size) return 0;
  const username = ctx.username.toLowerCase();
  const ops = [...bySlug].map(([slug, subs]) => {
    const times = subs.map((s) => s.submittedAt).filter((d): d is Date => !!d);
    const ids = subs.map((s) => s.submissionId).filter((i): i is string => !!i);
    const update: Record<string, unknown> = {
      $set: { status: 'VERIFIED', lastVerifiedAt: now, provider: meta.provider, title: subs[0].problemTitle, ...(ids.length ? { submissionId: ids[0] } : {}) },
      $setOnInsert: { firstVerifiedAt: now },
      $addToSet: { providers: meta.provider, ...(times.length ? { observedAt: { $each: times } } : {}) },
    };
    if (times.length) {
      update.$min = { earliestObservedSolvedAt: new Date(Math.min(...times.map((d) => d.getTime()))) };
      update.$max = { latestObservedSolvedAt: new Date(Math.max(...times.map((d) => d.getTime()))) };
    }
    return { updateOne: { filter: { studentId: ctx.studentId, linkId: ctx.linkId, slug, leetcodeUsername: username, source: meta.source }, update, upsert: true } };
  });
  const r = await SolveEvidence.bulkWrite(ops as any, { ordered: false, session });
  return r.upsertedCount;
}

const SUBMISSION_ID = /^\d{1,20}$/;
/** Link to the submission on LeetCode. Built only from a numeric provider id; LeetCode decides who may open it. */
export const submissionUrl = (submissionId: string | null | undefined) =>
  submissionId && SUBMISSION_ID.test(submissionId) ? `https://leetcode.com/submissions/detail/${submissionId}/` : null;

/**
 * One student's synced accepted submissions for one problem, from CodeEdge's database only (never contacts LeetCode).
 * Scoped to the student's current consented link, like counting evidence. Fields the provider does not return (language,
 * runtime, memory, tests passed, percentile) are not invented.
 */
export async function submissionHistory(studentId: Types.ObjectId, slug: string, limit = 50) {
  const link = await LeetcodeLink.findOne({ studentId, isCurrent: true }, '_id status consentedAt').lean();
  const counts = !!link && (COUNTING_LINK_STATUSES as readonly string[]).includes(link.status) && link.consentedAt instanceof Date;
  if (!link || !counts) return { linked: false, verified: false, solvedOn: null, verifiedByAlgoraOn: null, total: 0, submissions: [] };
  const [evidence, rows, total] = await Promise.all([
    SolveEvidence.findOne({ studentId, linkId: link._id, slug, status: 'VERIFIED', source: { $in: countingSources() } } as Record<string, unknown>, 'earliestObservedSolvedAt firstVerifiedAt').lean<{ earliestObservedSolvedAt?: Date | null; firstVerifiedAt?: Date | null }>(),
    ObservedSubmission.find({ studentId, linkId: link._id, slug }, 'submissionId submittedAt firstSeenAt').sort({ submittedAt: -1, firstSeenAt: -1 }).limit(limit).lean(),
    ObservedSubmission.countDocuments({ studentId, linkId: link._id, slug }),
  ]);
  return {
    linked: true, verified: !!evidence,
    /** Provider submission time of the earliest accepted submission CodeEdge observed, when the provider gave one. */
    solvedOn: evidence?.earliestObservedSolvedAt ?? null,
    /** When CodeEdge first confirmed the problem. Shown instead of "Solved on" when no submission time is known. */
    verifiedByAlgoraOn: evidence?.firstVerifiedAt ?? null,
    total,
    submissions: rows.map((r) => ({ submissionId: r.submissionId, status: 'ACCEPTED' as const, submittedAt: r.submittedAt ?? null, firstSeenAt: r.firstSeenAt ?? null, url: submissionUrl(r.submissionId) })),
  };
}

/** Student withdrew consent and asked for deletion: remove every LeetCode-derived record for them. */
export async function purgeStudentLeetcodeData(studentId: Types.ObjectId | string) {
  const [e, o, c] = await Promise.all([
    SolveEvidence.deleteMany({ studentId }), ObservedSubmission.deleteMany({ studentId }), EvidenceConflict.deleteMany({ studentId }),
  ]);
  return { evidence: e.deletedCount, observed: o.deletedCount, conflicts: c.deletedCount };
}

/** Student -> id of their currently linked account. Only these links' evidence counts. */
export async function verifiedLinkIds(studentIds: (Types.ObjectId | string)[]): Promise<Map<string, Types.ObjectId>> {
  // Consent is required for evidence to count (withdrawal = unlink, which revokes the link).
  const links = await LeetcodeLink.find(
    { studentId: { $in: studentIds }, status: { $in: [...COUNTING_LINK_STATUSES] }, isCurrent: true, consentedAt: { $type: 'date' } },
    'studentId',
  ).lean();
  return new Map(links.map((l) => [String(l.studentId), l._id]));
}

export interface CountableEvidence {
  slug: string; linkId: Types.ObjectId; firstVerifiedAt?: Date | null; lastVerifiedAt?: Date | null;
  earliestObservedSolvedAt?: Date | null; latestObservedSolvedAt?: Date | null;
  /** Most recent confirmed submission id (null when the provider gave none) and how many distinct submissions were observed. */
  submissionId?: string | null; observedCount?: number;
}
export interface CurrentLinkDoc { _id: Types.ObjectId; studentId: Types.ObjectId; status: string; consentedAt?: Date | null; username: string; linkedAt?: Date | null; createdAt?: Date | null }
/**
 * One query for a student's current link and the evidence that counts for it. Same rules as verifiedLinkIds() plus
 * countableEvidence(): the link must be current, in a counting status and consented; evidence must be VERIFIED, from a
 * counting source and belong to that link. Evidence is read fresh on every call (never cached).
 */
export async function currentLinkWithEvidence(studentId: Types.ObjectId): Promise<{ link: CurrentLinkDoc | null; evidence: CountableEvidence[] }> {
  const [row] = await LeetcodeLink.aggregate<CurrentLinkDoc & { evidence: CountableEvidence[] }>(linkEvidencePipeline(studentId));
  if (!row) return { link: null, evidence: [] };
  const { evidence, ...link } = row;
  const counts = (COUNTING_LINK_STATUSES as readonly string[]).includes(link.status) && link.consentedAt instanceof Date;
  return { link, evidence: counts ? evidence : [] };
}

/** The currentLinkWithEvidence() pipeline (exported for explain() checks). */
export function linkEvidencePipeline(studentId: Types.ObjectId): PipelineStage[] {
  return [
    { $match: { studentId, isCurrent: true } },
    { $limit: 1 },
    {
      $lookup: {
        from: SolveEvidence.collection.name,
        let: { linkId: '$_id' },
        pipeline: [
          { $match: { studentId, status: 'VERIFIED', source: { $in: countingSources() }, $expr: { $eq: ['$linkId', '$$linkId'] } } },
          // Same documents, two more fields: lets the chapter page link the submission without another query.
          { $project: { _id: 0, slug: 1, linkId: 1, firstVerifiedAt: 1, lastVerifiedAt: 1, earliestObservedSolvedAt: 1, latestObservedSolvedAt: 1,
            submissionId: 1, observedCount: { $size: { $ifNull: ['$observedAt', []] } } } },
        ],
        as: 'evidence',
      },
    },
  ];
}

/** Evidence that counts for a student: VERIFIED, counting source, and belonging to the student's currently linked account. */
export async function countableEvidence(studentId: Types.ObjectId | string) {
  const link = (await verifiedLinkIds([studentId])).get(String(studentId));
  if (!link) return [];
  return SolveEvidence.find({ studentId, linkId: link, status: 'VERIFIED', source: { $in: countingSources() } } as Record<string, unknown>).lean();
}
