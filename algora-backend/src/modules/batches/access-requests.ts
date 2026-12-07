import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { badRequest, forbidden, notFound, parse } from '../../lib/errors';
import { randomToken } from '../../lib/normalize';
import { objectId, pagination } from '../../lib/validate';
import { Batch, BatchAccessRequest, Enrollment, User, type UserDoc } from '../../models';
import { loadBatchFor } from '../access';
import { audit } from '../audit/audit';
import { collegeLabel } from '../colleges/registry';
import { toXlsx } from '../analytics/analytics.routes';
import { studentContexts } from '../student/contexts';
/*
 * Batch access through a shareable registration link. One link per batch works for the whole class:
 *   student opens /student/join/<code> -> signs in or registers -> Request Access -> Pending Approval
 *   Super Admin approves (one, selected, or a pasted list of roll numbers) -> an ACTIVE Enrollment in that batch -> Open Course
 * Only the Enrollment grants access to course content (studentContexts checks it on every student request), so a pending
 * request never unlocks anything. Approving is idempotent and keeps existing active enrollments as they are.
 */
const JOIN_CODE = z.string().regex(/^[A-Za-z0-9_-]{8,32}$/);
/** Batches that are open for new requests. Archived and completed batches keep their links but accept nobody new. */
const OPEN = ['DRAFT', 'ACTIVE'];
/** The batch id from the parent route (/batches/:id/access-requests). */
const batchIdOf = (req: Request) => parse(objectId, (req.params as Record<string, string>).id);
const superOnly: RequestHandler = (req, _res, next) => (req.user!.role === 'SUPER_ADMIN' ? next() : next(forbidden()));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// ------------------------------------------------------------------------------------------------- enrollment
type ApproveResult = 'ENROLLED' | 'ALREADY_ENROLLED';
/**
 * Make `studentId` an active member of `batchId`, safe to repeat and to run concurrently: the unique (student, batch) index
 * makes two simultaneous approvals converge on one Enrollment. An existing active enrollment is left untouched; a removed one
 * is reactivated. Any pending request for this batch is marked approved.
 */
export async function approveIntoBatch(batchId: Types.ObjectId, studentId: Types.ObjectId, actorId: Types.ObjectId): Promise<ApproveResult> {
  const now = new Date();
  let result: ApproveResult = 'ALREADY_ENROLLED';
  try {
    const created = await Enrollment.updateOne(
      { studentId, batchId },
      { $setOnInsert: { status: 'ACTIVE', enrolledAt: now, enrolledBy: actorId } },
      { upsert: true },
    );
    if (created.upsertedCount) result = 'ENROLLED';
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error; // a concurrent approval created it first
  }
  if (result !== 'ENROLLED') {
    const back = await Enrollment.updateOne(
      { studentId, batchId, status: 'REMOVED' },
      { $set: { status: 'ACTIVE', enrolledAt: now, enrolledBy: actorId }, $unset: { removedAt: 1 } },
    );
    if (back.modifiedCount) result = 'ENROLLED';
  }
  await BatchAccessRequest.updateOne(
    { batchId, studentId, status: 'PENDING' },
    { $set: { status: 'APPROVED', reviewedBy: actorId, reviewedAt: now } },
  );
  return result;
}
// ------------------------------------------------------------------------------------------------- student side
export const studentJoinRouter = Router();
async function openBatch(code: string) {
  const batch = await Batch.findOne({ joinCode: parse(JOIN_CODE, code) }, 'name status collegeId').populate('collegeId', 'name code').lean();
  if (!batch) throw notFound('This registration link is not valid.');
  return batch;
}
async function joinState(user: UserDoc, batchId: Types.ObjectId) {
  const [enrolled, request] = await Promise.all([
    Enrollment.exists({ studentId: user._id, batchId, status: 'ACTIVE' }),
    BatchAccessRequest.findOne({ batchId, studentId: user._id }, 'status requestedAt').lean(),
  ]);
  if (enrolled) {
    // "Open Course" goes straight to the course when the batch has exactly one; otherwise to the course list.
    const contexts = (await studentContexts(user._id)).filter((c) => String(c.bc.batchId) === String(batchId));
    return { state: 'ENROLLED' as const, courseHref: contexts.length === 1 ? `/student/courses/${contexts[0].bc._id}` : '/student/courses' };
  }
  if (request?.status === 'PENDING') return { state: 'PENDING' as const, requestedAt: request.requestedAt };
  return { state: 'NONE' as const };
}
const batchView = (b: Awaited<ReturnType<typeof openBatch>>) => ({ name: b.name, college: collegeLabel(b.collegeId as never), open: OPEN.includes(b.status) });
/** What the registration link shows the signed-in student: the batch and where they stand. */
studentJoinRouter.get('/:code', async (req, res) => {
  const batch = await openBatch(req.params.code);
  res.set('Cache-Control', 'no-store');
  res.json({ batch: batchView(batch), ...(await joinState(req.user!, batch._id)) });
});
/** Request Access. One request per student per batch: repeating it changes nothing. */
studentJoinRouter.post('/:code/request', async (req, res) => {
  const batch = await openBatch(req.params.code);
  const current = await joinState(req.user!, batch._id);
  if (current.state !== 'NONE') return void res.json({ batch: batchView(batch), ...current });
  if (!OPEN.includes(batch.status)) throw badRequest('This batch is no longer accepting new students.');
  if (!req.user!.rollNumber || !req.user!.collegeId) throw badRequest('Complete your profile with your college and roll number first.');
  try {
    // Re-opens a request that was approved earlier if the student has since been removed from the batch.
    await BatchAccessRequest.updateOne(
      { batchId: batch._id, studentId: req.user!._id, status: { $ne: 'PENDING' } },
      { $set: { status: 'PENDING', requestedAt: new Date() }, $unset: { reviewedBy: 1, reviewedAt: 1 } },
      { upsert: true },
    );
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error; // already pending (a second tab or a double click)
  }
  await audit(req, 'batch.access.request', { type: 'Batch', id: batch._id });
  res.status(201).json({ batch: batchView(batch), ...(await joinState(req.user!, batch._id)) });
});
/** The student's own pending requests (not yet enrolled in that batch), for the dashboard while they wait. */
export async function pendingRequestsOf(studentId: Types.ObjectId) {
  const rows = await BatchAccessRequest.find({ studentId, status: 'PENDING' }, 'batchId requestedAt').sort({ requestedAt: -1 }).lean();
  if (!rows.length) return [];
  const batchIds = rows.map((r) => r.batchId);
  const [batches, enrolled] = await Promise.all([
    Batch.find({ _id: { $in: batchIds } }, 'name').lean(),
    Enrollment.distinct('batchId', { studentId, status: 'ACTIVE', batchId: { $in: batchIds } }),
  ]);
  const names = new Map(batches.map((b) => [String(b._id), b.name]));
  const done = new Set(enrolled.map(String));
  return rows.filter((r) => names.has(String(r.batchId)) && !done.has(String(r.batchId)))
    .map((r) => ({ batchName: names.get(String(r.batchId))!, requestedAt: r.requestedAt }));
}
// ------------------------------------------------------------------------------------------------- Super Admin side
/** Mounted at /batches/:id/access-requests, behind the batches router's authentication. Every route is Super Admin only. */
export const accessRequestsRouter = Router({ mergeParams: true });
accessRequestsRouter.use(superOnly);
/** The batch's shareable registration link code, created on first use. */
accessRequestsRouter.get('/link', async (req, res) => {
  const batch = await loadBatchFor(req.user!, batchIdOf(req));
  let code = batch.joinCode;
  for (let attempt = 0; !code; attempt++) {
    const candidate = randomToken(12); // 16 URL-safe characters, 96 random bits
    try {
      const updated = await Batch.findOneAndUpdate({ _id: batch._id, joinCode: { $exists: false } }, { $set: { joinCode: candidate } }, { returnDocument: 'after' }).lean();
      code = updated?.joinCode ?? (await Batch.findById(batch._id, 'joinCode').lean())?.joinCode ?? undefined;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000 || attempt > 4) throw error; // a code collision: pick another
    }
  }
  res.set('Cache-Control', 'no-store');
  res.json({ code, open: OPEN.includes(batch.status) });
});
const listFilters = z.object({
  q: z.string().trim().max(60).optional(),
  collegeId: objectId.optional(),
  status: z.enum(['PENDING', 'ENROLLED']).optional(),
});
/**
 * The students of the Access Requests section: everyone with a pending request plus everyone actively enrolled. Enrollment
 * wins: a student enrolled by any route counts as Enrolled, never also as Pending. The list and the export both use this.
 */
async function accessQuery(batchId: Types.ObjectId, f: z.infer<typeof listFilters>) {
  const [pendingRows, enrolledRows] = await Promise.all([
    BatchAccessRequest.find({ batchId, status: 'PENDING' }, 'studentId requestedAt').lean(),
    Enrollment.find({ batchId, status: 'ACTIVE' }, 'studentId enrolledAt').lean(),
  ]);
  const enrolledAt = new Map(enrolledRows.map((e) => [String(e.studentId), e.enrolledAt]));
  const requestedAt = new Map(pendingRows.map((r) => [String(r.studentId), r.requestedAt]));
  const pendingIds = pendingRows.map((r) => r.studentId).filter((id) => !enrolledAt.has(String(id)));
  const enrolledIds = enrolledRows.map((e) => e.studentId);
  const ids = f.status === 'PENDING' ? pendingIds : f.status === 'ENROLLED' ? enrolledIds : [...pendingIds, ...enrolledIds];
  const filter: Record<string, unknown> = { _id: { $in: ids }, role: 'STUDENT' };
  if (f.collegeId) filter.collegeId = new Types.ObjectId(f.collegeId);
  if (f.q) filter.$or = [{ fullName: { $regex: escape(f.q), $options: 'i' } }, { rollNumber: { $regex: escape(f.q.toUpperCase()) } }];
  const row = (u: { _id: unknown; fullName: string; rollNumber?: string | null; collegeId?: unknown }) => {
    const id = String(u._id);
    const enrolled = enrolledAt.has(id);
    return { _id: id, fullName: u.fullName, rollNumber: u.rollNumber ?? null, college: collegeLabel(u.collegeId as never),
      status: enrolled ? 'ENROLLED' as const : 'PENDING' as const, requestedAt: requestedAt.get(id) ?? null, enrolledAt: enrolledAt.get(id) ?? null };
  };
  return { filter, row, counts: { pending: pendingIds.length, enrolled: enrolledIds.length } };
}
const FIELDS = 'fullName rollNumber collegeId';
accessRequestsRouter.get('/', async (req, res) => {
  const batch = await loadBatchFor(req.user!, batchIdOf(req));
  const f = parse(pagination.merge(listFilters), req.query);
  const { filter, row, counts } = await accessQuery(batch._id, f);
  const [items, total] = await Promise.all([
    User.find(filter, FIELDS).populate('collegeId', 'name code').sort({ rollNumber: 1, _id: 1 }).skip((f.page - 1) * f.pageSize).limit(f.pageSize).lean(),
    User.countDocuments(filter),
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({ counts, total, page: f.page, pageSize: f.pageSize, items: items.map(row) });
});
/** Excel file of every student matching the section's current search and filters (all pages, same order). */
accessRequestsRouter.get('/export', async (req, res) => {
  const batch = await loadBatchFor(req.user!, batchIdOf(req));
  const f = parse(listFilters, req.query);
  const { filter, row } = await accessQuery(batch._id, f);
  const rows = (await User.find(filter, FIELDS).populate('collegeId', 'name code').sort({ rollNumber: 1, _id: 1 }).lean()).map(row);
  const date = (d: Date | null) => (d ? d.toISOString() : '');
  const data = rows.map((r) => [r.rollNumber ?? '', r.fullName, r.college ?? '', r.status === 'ENROLLED' ? 'Enrolled' : 'Pending Approval', date(r.requestedAt), date(r.enrolledAt)]);
  await audit(req, 'batch.access.export', { type: 'Batch', id: batch._id }, { filters: f, rows: data.length });
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const name = `students-${batch.name}-${day}`.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120);
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('content-disposition', `attachment; filename="${name}.xlsx"`);
  res.send(await toXlsx(['Roll number', 'Name', 'College', 'Status', 'Requested on', 'Enrolled on'], data, 'Students'));
});
/** Approve one request or a selection. Only students with a pending request for this batch are approved. */
accessRequestsRouter.post('/approve', async (req, res) => {
  const batch = await loadBatchFor(req.user!, batchIdOf(req), { writable: true });
  const { studentIds } = parse(z.object({ studentIds: z.array(objectId).min(1).max(500) }).strict(), req.body);
  const ids = [...new Set(studentIds)].map((id) => new Types.ObjectId(id));
  const requested = new Set((await BatchAccessRequest.distinct('studentId', { batchId: batch._id, studentId: { $in: ids } })).map(String));
  const results: { studentId: string; result: ApproveResult | 'NO_REQUEST' }[] = [];
  for (const id of ids) {
    if (!requested.has(String(id))) { results.push({ studentId: String(id), result: 'NO_REQUEST' }); continue; }
    results.push({ studentId: String(id), result: await approveIntoBatch(batch._id, id, req.user!._id) });
  }
  const summary = results.reduce<Record<string, number>>((a, r) => ((a[r.result] = (a[r.result] ?? 0) + 1), a), {});
  await audit(req, 'batch.access.approve', { type: 'Batch', id: batch._id }, summary);
  res.json({ summary, results });
});
const ROLL = /^[A-Z0-9]{10}$/;
/**
 * Approve & Enroll from a pasted list of roll numbers (one per line, or separated by commas or spaces). Registered students are
 * enrolled whether or not they requested access. A roll number nobody has registered with is reported as unmatched and nothing
 * is reserved: that student registers with the link, requests access, and is approved here afterwards.
 */
accessRequestsRouter.post('/approve-rolls', async (req, res) => {
  const batch = await loadBatchFor(req.user!, batchIdOf(req), { writable: true });
  const { rollNumbers } = parse(z.object({ rollNumbers: z.string().max(20_000) }).strict(), req.body);
  const tokens = rollNumbers.split(/[\s,;]+/).map((t) => t.trim().toUpperCase()).filter(Boolean);
  if (!tokens.length) throw badRequest('Paste at least one roll number.');
  if (tokens.length > 1000) throw badRequest('Paste at most 1000 roll numbers at a time.');
  const seen = new Set<string>(); const duplicates = new Set<string>(); const invalid: string[] = [];
  for (const t of tokens) {
    if (!ROLL.test(t)) { if (!invalid.includes(t)) invalid.push(t); continue; }
    if (seen.has(t)) duplicates.add(t); else seen.add(t);
  }
  const students = await User.find({ role: 'STUDENT', rollNumber: { $in: [...seen] }, status: { $ne: 'REVOKED' } }, '_id rollNumber').lean();
  const byRoll = new Map(students.map((s) => [s.rollNumber!, s._id]));
  const out = { enrolled: [] as string[], alreadyEnrolled: [] as string[], unmatched: [] as string[], invalid, duplicates: [...duplicates] };
  for (const roll of seen) {
    const id = byRoll.get(roll);
    if (!id) { out.unmatched.push(roll); continue; }
    (await approveIntoBatch(batch._id, id, req.user!._id)) === 'ENROLLED' ? out.enrolled.push(roll) : out.alreadyEnrolled.push(roll);
  }
  await audit(req, 'batch.access.approve_rolls', { type: 'Batch', id: batch._id },
    { enrolled: out.enrolled.length, alreadyEnrolled: out.alreadyEnrolled.length, unmatched: out.unmatched.length, invalid: invalid.length, duplicates: out.duplicates.length });
  res.json(out);
});
