import { Router } from 'express';
import { z } from 'zod';
import { badRequest, conflict, notFound, parse } from '../../lib/errors';
import { objectId } from '../../lib/validate';
import { requireRole } from '../../middleware/auth';
import { Batch, BatchCourse, Chapter, Enrollment, User } from '../../models';
import { AiBatch, AiCreditGrant, AiCreditLedger, AiProvider, AiUsage } from '../../models/ai';
import { audit } from '../audit/audit';
import { loadBatchFor } from '../access';
import { activeGrants, dayStart, nextReset } from './credits';
import { modes } from './policy';
import { settings } from './runtime';
/**
 * Credit analytics and top-ups. Everything here is built from the credit ledger and provider usage events, which hold no student code,
 * prompts or reply text. Student credits (ledger) and provider usage (AiUsage) are reported separately. Staff preparation usage is
 * reported in its own block and never mixed into student credits.
 */
const dayMs = 86_400_000;
const workload = 'STUDENT_MENTOR' as const;
const filters = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(), batchId: objectId.optional(), chapterId: objectId.optional(), mode: z.enum(modes).optional(),
});
type Filters = z.infer<typeof filters>;
function window(query: Filters) {
  const start = query.from ? new Date(`${query.from}T00:00:00+05:30`) : new Date(+dayStart() - 6 * dayMs);
  const end = query.to ? new Date(Date.parse(`${query.to}T00:00:00+05:30`) + dayMs) : nextReset();
  if (+end <= +start || +end - +start > 92 * dayMs) throw badRequest('Choose a date range of up to 92 days.');
  return { start, end };
}
const count = (condition: unknown) => ({ $sum: { $cond: [condition, 1, 0] } });
const failedStatus = { $in: ['$status', ['FAILED', 'RATE_LIMITED']] };
const rows = { credits: { $sum: '$credits' }, replies: { $sum: 1 }, paid: count({ $eq: ['$kind', 'CREDIT'] }),
  free: count({ $eq: ['$kind', 'PUBLISHED_HINT'] }), other: count({ $in: ['$kind', ['POLICY', 'SAFETY_FALLBACK']] }) };
async function summarize(query: Filters, forced?: { batchId: string }, includeProviders = true) {
  const { start, end } = window(query);
  const batchId = forced?.batchId ?? query.batchId;
  const ledgerMatch = { at: { $gte: start, $lt: end }, ...(batchId && { batchId }), ...(query.chapterId && { chapterId: query.chapterId }), ...(query.mode && { mode: query.mode }) };
  const usageMatch = { workload, createdAt: { $gte: start, $lt: end }, ...(batchId && { batchId }), ...(query.chapterId && { chapterId: query.chapterId }), action: query.mode ?? { $ne: 'CONNECTION_TEST' } };
  const [ledger] = await AiCreditLedger.aggregate([{ $match: ledgerMatch }, { $facet: {
    totals: [{ $group: { _id: null, ...rows, users: { $addToSet: '$userId' } } }, { $set: { activeStudents: { $size: '$users' } } }, { $unset: ['users', '_id'] }],
    byMode: [{ $group: { _id: '$mode', ...rows, users: { $addToSet: '$userId' } } }, { $set: { students: { $size: '$users' } } }, { $unset: 'users' }, { $sort: { replies: -1, _id: 1 } }],
    byChapter: [{ $group: { _id: '$chapterId', ...rows, users: { $addToSet: '$userId' } } }, { $set: { students: { $size: '$users' } } }, { $unset: 'users' }, { $sort: { replies: -1 } }, { $limit: 200 }],
    byBatch: [{ $group: { _id: '$batchId', ...rows, users: { $addToSet: '$userId' } } }, { $set: { students: { $size: '$users' } } }, { $unset: 'users' }, { $sort: { credits: -1 } }, { $limit: 25 }],
    daily: [{ $group: { _id: '$day', ...rows } }, { $sort: { _id: 1 } }],
  } }]);
  const totals = ledger.totals[0] ?? { credits: 0, replies: 0, paid: 0, free: 0, other: 0, activeStudents: 0 };
  const names = async () => {
    const batchIds = [...new Set<string>([...ledger.byBatch.map((row: { _id: string }) => row._id)])];
    const chapterIds = [...new Set<string>(ledger.byChapter.map((row: { _id: string }) => row._id))];
    const [batches, chapters] = await Promise.all([Batch.find({ _id: { $in: batchIds } }, 'name').lean(), Chapter.find({ _id: { $in: chapterIds } }, 'title').lean()]);
    return { batch: new Map(batches.map((row) => [String(row._id), row.name])), chapter: new Map(chapters.map((row) => [String(row._id), row.title])) };
  };
  const label = await names();
  const result: Record<string, unknown> = {
    range: { from: start.toISOString(), to: end.toISOString() },
    credits: { consumed: totals.credits, repliesDelivered: totals.paid, freeHints: totals.free, safetyReplies: totals.other, activeStudents: totals.activeStudents },
    byMode: ledger.byMode.map((row: { _id: string }) => ({ ...row, mode: row._id })),
    byChapter: ledger.byChapter.map((row: { _id: string }) => ({ ...row, chapterId: row._id, title: label.chapter.get(row._id) ?? 'Removed chapter' })),
    byBatch: ledger.byBatch.map((row: { _id: string }) => ({ ...row, batchId: row._id, name: label.batch.get(row._id) ?? 'Removed batch' })),
    daily: ledger.daily.map((row: { _id: string }) => ({ ...row, day: row._id })),
  };
  if (!includeProviders) return result;
  const [usage] = await AiUsage.aggregate([{ $match: usageMatch }, { $facet: {
    attempts: [{ $match: { recordKind: 'ATTEMPT', outbound: true } }, { $group: { _id: null, requests: { $sum: 1 }, success: count({ $eq: ['$status', 'SUCCESS'] }), failed: count(failedStatus),
      rateLimited: count({ $eq: ['$status', 'RATE_LIMITED'] }), failovers: count({ $ne: [{ $ifNull: ['$failoverReason', null] }, null] }),
      input: { $sum: '$input' }, output: { $sum: '$output' }, total: { $sum: '$total' }, unknownTokens: count({ $eq: [{ $ifNull: ['$total', null] }, null] }), latency: { $avg: '$latency' } } }],
    logical: [{ $match: { recordKind: 'LOGICAL' } }, { $group: { _id: '$status', n: { $sum: 1 } } }],
    keys: [{ $match: { recordKind: 'ATTEMPT', outbound: true } }, { $group: { _id: '$configId', requests: { $sum: 1 }, success: count({ $eq: ['$status', 'SUCCESS'] }), failed: count(failedStatus),
      rateLimited: count({ $eq: ['$status', 'RATE_LIMITED'] }), failoversServed: count({ $ne: [{ $ifNull: ['$failoverReason', null] }, null] }), total: { $sum: '$total' }, latency: { $avg: '$latency' },
      lastSuccess: { $max: { $cond: [{ $eq: ['$status', 'SUCCESS'] }, '$finishedAt', null] } }, lastFailureAt: { $max: { $cond: [failedStatus, '$finishedAt', null] } } } }],
  } }]);
  const attempts = usage.attempts[0] ?? { requests: 0, success: 0, failed: 0, rateLimited: 0, failovers: 0, input: 0, output: 0, total: 0, unknownTokens: 0 };
  const logical: Record<string, number> = Object.fromEntries(usage.logical.map((row: { _id: string; n: number }) => [row._id, row.n]));
  const finished = (logical.COMPLETED ?? 0) + (logical.LOGICAL_FAILED ?? 0);
  const configs = await AiProvider.find({ workload, archivedAt: null }, 'name masked model plan enabled circuitUntil circuitReason').lean();
  const byKey = new Map<string, Record<string, unknown>>(usage.keys.map((row: { _id: string }) => [row._id, row]));
  const state = await settings(workload);
  result.provider = {
    requests: attempts.requests, succeeded: attempts.success, failed: attempts.failed, rateLimited: attempts.rateLimited, failovers: attempts.failovers,
    failureRate: attempts.requests ? attempts.failed / attempts.requests : null,
    replyFailureRate: finished ? (logical.LOGICAL_FAILED ?? 0) / finished : null,
    averageLatencyMs: attempts.latency == null ? null : Math.round(attempts.latency),
    tokens: { input: attempts.input, output: attempts.output, total: attempts.total, callsWithoutUsage: attempts.unknownTokens, source: 'Reported by the provider. Calls without a usage report are excluded.' },
  };
  result.keys = configs.map((config) => {
    const id = String(config._id);
    const stats = (byKey.get(id) ?? {}) as Record<string, number | Date | null | undefined>;
    return { id, name: config.name, masked: config.masked, model: config.model, plan: config.plan ?? 'FREE', enabled: config.enabled !== false, active: state.activeId === id,
      cooling: !!config.circuitUntil && config.circuitUntil > new Date(), circuitReason: config.circuitUntil && config.circuitUntil > new Date() ? config.circuitReason : undefined,
      requests: stats.requests ?? 0, succeeded: stats.success ?? 0, failed: stats.failed ?? 0, rateLimited: stats.rateLimited ?? 0, failoversServed: stats.failoversServed ?? 0,
      tokens: stats.total ?? 0, averageLatencyMs: typeof stats.latency === 'number' ? Math.round(stats.latency) : null, lastSuccess: stats.lastSuccess ?? null, lastFailureAt: stats.lastFailureAt ?? null };
  });
  return result;
}
async function staffBlock(query: Filters) {
  const { start, end } = window(query);
  const [row] = await AiUsage.aggregate([{ $match: { workload: 'STAFF_PREPARATION', createdAt: { $gte: start, $lt: end }, outbound: true, recordKind: 'ATTEMPT', action: { $ne: 'CONNECTION_TEST' } } },
    { $group: { _id: null, requests: { $sum: 1 }, failed: count(failedStatus), total: { $sum: '$total' } } }]);
  return { requests: row?.requests ?? 0, failed: row?.failed ?? 0, tokens: row?.total ?? 0, note: 'Staff teaching preparation. Not part of student credits.' };
}
async function policyRows(batchIds: string[]) {
  const config = await settings(workload);
  const now = new Date();
  const [controls, grants, batches] = await Promise.all([
    AiBatch.find({ _id: { $in: batchIds } }, 'daily enabled').lean(),
    AiCreditGrant.find({ ...activeGrants(now), scope: 'BATCH', batchId: { $in: batchIds } }, 'batchId credits expiresAt').lean(),
    Batch.find({ _id: { $in: batchIds } }, 'name').lean(),
  ]);
  const override = new Map(controls.map((row) => [row._id, row]));
  return { globalDaily: config.limits.daily, resetsAt: nextReset().toISOString(), batches: batches.map((batch) => {
    const id = String(batch._id);
    const extra = grants.filter((grant) => grant.batchId === id);
    const base = override.get(id)?.daily ?? config.limits.daily;
    const topUp = extra.reduce((total, grant) => total + (grant.credits ?? 0), 0);
    return { batchId: id, name: batch.name, baseDaily: base, baseSource: override.get(id)?.daily != null ? 'BATCH_OVERRIDE' : 'GLOBAL', batchTopUp: topUp, effectiveDaily: base + topUp,
      topUpExpiresAt: extra.map((grant) => +grant.expiresAt!).sort((a, b) => a - b)[0] ? new Date(extra.map((grant) => +grant.expiresAt!).sort((a, b) => a - b)[0]).toISOString() : undefined };
  }) };
}
export const RULE = 'Credits are counted per student account each India calendar day, across all batches. The daily limit is set by the batch of the problem being worked on (batch override, otherwise the global default), plus active top-ups. Switching batches never resets or adds to the count.';
/** Super Admin: global dashboard, policy and top-ups. Mounted under /ai/management/credits (already restricted to SUPER_ADMIN). */
export const creditsAdmin = Router();
creditsAdmin.get('/summary', async (req, res) => {
  const query = parse(filters, req.query);
  const [summary, staff] = await Promise.all([summarize(query), staffBlock(query)]);
  res.json({ ...summary, staff });
});
creditsAdmin.get('/policy', async (_req, res) => {
  const batches = await Batch.find({ status: { $ne: 'ARCHIVED' } }, '_id').sort({ name: 1 }).limit(200).lean();
  res.json({ ...(await policyRows(batches.map((batch) => String(batch._id)))), rule: RULE });
});
creditsAdmin.get('/chapters', async (req, res) => {
  const { batchId } = parse(z.object({ batchId: objectId }), req.query);
  const courses = await BatchCourse.find({ batchId }, 'courseId').lean();
  const chapters = await Chapter.find({ courseId: { $in: courses.map((row) => row.courseId) }, status: 'ACTIVE' }, 'title').sort({ order: 1 }).limit(300).lean();
  res.json({ items: chapters.map((chapter) => ({ id: String(chapter._id), title: chapter.title })) });
});
const grantInput = z.object({
  scope: z.enum(['USER', 'BATCH']), rollNumber: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/).optional(), batchId: objectId.optional(),
  credits: z.number().int().min(1).max(100), expiresAt: z.iso.datetime({ offset: true }), reason: z.string().trim().min(5).max(200),
}).strict().superRefine((value, context) => {
  if (value.scope === 'USER' && !value.rollNumber) context.addIssue({ code: 'custom', path: ['rollNumber'], message: 'Enter the student roll number.' });
  if (value.scope === 'BATCH' && !value.batchId) context.addIssue({ code: 'custom', path: ['batchId'], message: 'Choose a batch.' });
});
async function audience(input: z.infer<typeof grantInput>) {
  const expires = Date.parse(input.expiresAt);
  if (!(expires > Date.now() + 60_000) || expires > Date.now() + 31 * dayMs) throw badRequest('Choose an expiry between a minute and 31 days from now.');
  const config = await settings(workload);
  if (input.scope === 'USER') {
    const student = await User.findOne({ role: 'STUDENT', rollNumber: input.rollNumber }, 'fullName rollNumber').lean();
    if (!student) throw notFound('No student has that roll number.');
    return { affected: 1, sample: [{ name: student.fullName, rollNumber: student.rollNumber }], userId: String(student._id), globalDaily: config.limits.daily };
  }
  const batch = await Batch.findOne({ _id: input.batchId, status: { $ne: 'ARCHIVED' } }, 'name').lean();
  if (!batch) throw notFound('Batch not found');
  const enrolled = await Enrollment.find({ batchId: input.batchId, status: 'ACTIVE' }, 'studentId').lean();
  const students = await User.find({ _id: { $in: enrolled.slice(0, 8).map((row) => row.studentId) } }, 'fullName rollNumber').lean();
  const policy = (await policyRows([input.batchId!])).batches[0];
  return { affected: enrolled.length, sample: students.map((student) => ({ name: student.fullName, rollNumber: student.rollNumber })), batchName: batch.name,
    currentDaily: policy?.effectiveDaily, globalDaily: config.limits.daily };
}
creditsAdmin.post('/grants/preview', async (req, res) => {
  const input = parse(grantInput, req.body);
  const who = await audience(input);
  res.json({ ...who, credits: input.credits, expiresAt: input.expiresAt, newDaily: who.currentDaily === undefined ? undefined : who.currentDaily + input.credits,
    note: input.scope === 'USER' ? 'Adds to this student’s daily limit in every batch until it expires.' : 'Adds to each enrolled student’s daily limit for this batch until it expires.' });
});
creditsAdmin.post('/grants', async (req, res) => {
  const { confirmAffected, ...rest } = parse(grantInput.and(z.object({ confirmAffected: z.number().int().min(0) })), req.body) as z.infer<typeof grantInput> & { confirmAffected: number };
  const input = rest as z.infer<typeof grantInput>;
  const who = await audience(input);
  if (who.affected !== confirmAffected) throw conflict('The affected students changed since the preview. Review it again.');
  const grant = await AiCreditGrant.create({ scope: input.scope, userId: 'userId' in who ? who.userId : undefined, batchId: input.scope === 'BATCH' ? input.batchId : undefined,
    credits: input.credits, reason: input.reason, startsAt: new Date(), expiresAt: new Date(input.expiresAt), createdBy: String(req.user!._id), affected: who.affected });
  await audit(req, 'ai.credit.grant', { type: 'AiCreditGrant', id: grant._id }, { scope: input.scope, batchId: input.batchId, userId: 'userId' in who ? who.userId : undefined,
    credits: input.credits, expiresAt: input.expiresAt, reason: input.reason, affected: who.affected });
  res.status(201).json({ id: String(grant._id) });
});
creditsAdmin.get('/grants', async (req, res) => {
  const { batchId, status } = parse(z.object({ batchId: objectId.optional(), status: z.enum(['active', 'all']).default('active') }), req.query);
  const now = new Date();
  const rows = await AiCreditGrant.find({ ...(batchId ? { batchId } : {}), ...(status === 'active' ? activeGrants(now) : {}) }).sort({ createdAt: -1 }).limit(100).lean();
  const [batches, students, admins] = await Promise.all([
    Batch.find({ _id: { $in: rows.flatMap((row) => row.batchId ? [row.batchId] : []) } }, 'name').lean(),
    User.find({ _id: { $in: rows.flatMap((row) => row.userId ? [row.userId] : []) } }, 'fullName rollNumber').lean(),
    User.find({ _id: { $in: rows.flatMap((row) => row.createdBy ? [row.createdBy] : []) } }, 'fullName').lean(),
  ]);
  const batch = new Map(batches.map((row) => [String(row._id), row.name]));
  const student = new Map(students.map((row) => [String(row._id), row]));
  const admin = new Map(admins.map((row) => [String(row._id), row.fullName]));
  res.json({ items: rows.map((row) => ({
    id: String(row._id), scope: row.scope, credits: row.credits, reason: row.reason, startsAt: row.startsAt, expiresAt: row.expiresAt, affected: row.affected,
    batch: row.batchId ? { id: row.batchId, name: batch.get(row.batchId) } : undefined,
    student: row.userId ? { name: student.get(row.userId)?.fullName, rollNumber: student.get(row.userId)?.rollNumber } : undefined,
    createdBy: admin.get(row.createdBy ?? ''), status: row.revokedAt ? 'REVOKED' : row.expiresAt! <= now ? 'EXPIRED' : 'ACTIVE',
  })) });
});
creditsAdmin.delete('/grants/:id', async (req, res) => {
  const id = parse(objectId, req.params.id);
  const done = await AiCreditGrant.updateOne({ _id: id, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date(), revokedBy: String(req.user!._id) } });
  if (!done.matchedCount) throw notFound('Top-up not found');
  await audit(req, 'ai.credit.revoke', { type: 'AiCreditGrant', id }, {});
  res.status(204).end();
});
/** Trainers and Super Admins: one batch's Ask AI usage. Authorization is by batch assignment, so other batches answer 404. */
export const batchAiUsage = Router();
batchAiUsage.use(requireRole('SUPER_ADMIN', 'TRAINER'));
batchAiUsage.get('/:batchId', async (req, res) => {
  const batchId = parse(objectId, req.params.batchId);
  await loadBatchFor(req.user!, batchId);
  const query = parse(filters.omit({ batchId: true }), req.query);
  const [summary, policy, enrolled] = await Promise.all([
    summarize(query, { batchId }, false), policyRows([batchId]), Enrollment.countDocuments({ batchId, status: 'ACTIVE' }),
  ]);
  res.json({ ...summary, enrolledStudents: enrolled, policy: { ...policy.batches[0], globalDaily: policy.globalDaily, resetsAt: policy.resetsAt, rule: RULE } });
});
