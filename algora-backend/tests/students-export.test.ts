import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { Batch, College, Enrollment, TrainerBatchAssignment, User } from '../src/models';
import { app, collegeId, login, otherCollege, resetDb, startDb, stopDb, tok, verifiedLink } from './helpers';
/** Super Admin Excel export of the Students page: same students as the list (all pages), and nobody else may download it. */
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
async function world() {
  const admin = await login(tok('sub-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
  const adminId = (await User.findOne({ role: 'SUPER_ADMIN' }).lean())!._id;
  const b1 = await Batch.create({ name: 'Batch A', status: 'ACTIVE', createdBy: adminId });
  const b2 = await Batch.create({ name: 'Batch B', status: 'ACTIVE', createdBy: adminId });
  const other = await otherCollege();
  // 60 students: alternating batches and colleges, every third one without a LeetCode link, names "Asha 0".."Ravi 59".
  for (let i = 0; i < 60; i++) {
    const u = await User.create({ googleSub: `s${i}`, email: `s${i}@example.com`, role: 'STUDENT', fullName: `${i % 2 ? 'Ravi' : 'Asha'} ${i}`,
      rollNumber: `AB${String(i).padStart(8, '0')}`, collegeId: i % 4 < 2 ? collegeId() : other._id, mobile: '9876543210' });
    await Enrollment.create({ studentId: u._id, batchId: i % 2 ? b2._id : b1._id, status: 'ACTIVE', enrolledBy: adminId });
    if (i % 3) await verifiedLink(u._id, `lc_${i}`);
  }
  const trainer = await User.create({ googleSub: 'sub-trainer', email: 'trainer@example.com', role: 'TRAINER', fullName: 'Rahul', trainerId: 'tr_rahul' });
  await TrainerBatchAssignment.create({ trainerId: trainer._id, batchId: b1._id, assignedBy: adminId });
  return { admin, b1, b2, other };
}
async function sheetRows(body: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(body as any);
  const ws = wb.worksheets[0];
  const rows: string[][] = [];
  ws.eachRow((row) => rows.push((row.values as unknown[]).slice(1).map((v) => String(v ?? ''))));
  return rows;
}
const exportOf = (admin: Awaited<ReturnType<typeof login>>, query: string) =>
  admin.call('get', `/students/export${query}`).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
async function listAll(admin: Awaited<ReturnType<typeof login>>, query: string) {
  const rolls: string[] = [];
  for (let page = 1; ; page++) {
    const r = await admin.call('get', `/students${query}${query ? '&' : '?'}page=${page}&pageSize=7`);
    expect(r.status).toBe(200);
    rolls.push(...r.body.items.map((i: { rollNumber: string }) => i.rollNumber));
    if (page * 7 >= r.body.total) return { rolls, total: r.body.total };
  }
}
describe('students export', () => {
  it('exports exactly the students the list shows, across every page, for combined filters and search', async () => {
    const { admin, b1, other } = await world();
    const cases = ['', `?batchId=${b1._id}`, `?q=asha&collegeId=${other._id}`, `?batchId=${b1._id}&issue=MISSING_USERNAME`, `?q=AB0000001&batchId=${b1._id}&collegeId=${collegeId()}`];
    for (const query of cases) {
      const list = await listAll(admin, query);
      const file = await exportOf(admin, query);
      expect(file.status, query).toBe(200);
      expect(file.headers['content-type']).toContain('spreadsheetml');
      expect(file.headers['content-disposition']).toMatch(/attachment; filename="students-\d{4}-\d{2}-\d{2}\.xlsx"/);
      const [header, ...rows] = await sheetRows(file.body);
      expect(header).toEqual(['Roll number', 'Name', 'College', 'Batches', 'LeetCode username', 'LeetCode link', 'Last update status', 'Last updated', 'Incomplete history', 'Account status', 'Registered on']);
      expect(rows.map((r) => r[0]), query).toEqual(list.rolls); // same students, same order, all pages
      expect(rows).toHaveLength(list.total);
    }
    const all = await listAll(admin, '');
    expect(all.total).toBe(60); // more than one page of the on-screen list
  });
  it('contains only admin reporting fields (no contact details or internal ids)', async () => {
    const { admin } = await world();
    const text = JSON.stringify(await sheetRows((await exportOf(admin, '')).body));
    expect(text).not.toMatch(/@example\.com|9876543210|sub-|"[a-f0-9]{24}"/);
    expect(text).toContain('lc_1');
  });
  it('returns an empty sheet with headers when nothing matches', async () => {
    const { admin } = await world();
    const [header, ...rows] = await sheetRows((await exportOf(admin, '?q=nobody-matches')).body);
    expect(header[0]).toBe('Roll number');
    expect(rows).toEqual([]);
  });
  it('requires a signed-in Super Admin: 401 without a session, 403 for a trainer or a student', async () => {
    await world();
    expect((await request(app).get('/api/v1/students/export')).status).toBe(401);
    const trainer = await login(tok('sub-trainer', 'trainer@example.com', 'Rahul'));
    expect(trainer.res.status).toBe(200);
    expect((await trainer.call('get', '/students')).status).toBe(200); // the trainer can still use the list
    const denied = await trainer.call('get', '/students/export');
    expect(denied.status).toBe(403);
    expect(denied.headers['content-disposition']).toBeUndefined();
    const student = await login(tok('s0', 's0@example.com', 'Asha 0'));
    expect((await student.call('get', '/students/export')).status).toBe(403);
  });
});
