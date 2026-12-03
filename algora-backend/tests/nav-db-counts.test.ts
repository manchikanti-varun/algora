import { writeFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Batch, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, Problem, User } from '../src/models';
import { app, collegeId, login, resetDb, startDb, stopDb, tok } from './helpers';
beforeAll(startDb);
afterAll(stopDb);
beforeEach(resetDb);
/**
 * Counts MongoDB commands per request for the navigation flows (student course -> chapter, and the management tabs).
 * Prints a JSON table; the assertions pin the requirement that opening a chapter issues no feedback query.
 */
const IGNORED = new Set(['hello', 'isMaster', 'ismaster', 'ping', 'endSessions', 'saslStart', 'saslContinue']);
let commands: string[] = [];
const onCommand = (e: { commandName: string; command: Record<string, unknown> }) => {
  if (IGNORED.has(e.commandName)) return;
  const target = e.command[e.commandName];
  commands.push(typeof target === 'string' ? `${e.commandName}:${target}` : e.commandName);
};
async function count<T>(fn: () => Promise<T>) {
  commands = [];
  const client = mongoose.connection.getClient();
  client.on('commandStarted', onCommand);
  try { const r = await fn(); return { r, commands: [...commands] }; } finally { client.off('commandStarted', onCommand); }
}
const rows: Record<string, number> = {};
describe('navigation database cost', () => {
  it('student course -> chapter flow and management tabs', async () => {
    const admin = await login(tok('sub-admin', 'admin@example.com', 'Admin'));
    const a = (await User.findOne({ email: 'admin@example.com' }))!;
    const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: a._id });
    const ch = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 1 });
    await Problem.create({ chapterId: ch._id, courseId: course._id, title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/', slug: 'two-sum', difficulty: 'EASY', order: 1 });
    const batch = await Batch.create({ name: 'B', status: 'ACTIVE', createdBy: a._id });
    const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: a._id });
    await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: ch._id, isVisible: true });
    const u = await User.create({ googleSub: 's1', email: 's1@example.com', role: 'STUDENT', fullName: 'S', rollNumber: '22AG1A0001', collegeId: collegeId() });
    await Enrollment.create({ studentId: u._id, batchId: batch._id, status: 'ACTIVE' });
    const s = await login(tok('s1', 's1@example.com', 'S'));
    for (const feedback of [false, true]) {
      await admin.call('put', `/batches/${batch._id}/courses/${course._id}/chapters/${ch._id}/feedback`, { enabled: feedback });
      const tag = feedback ? 'feedback open' : 'feedback closed';
      const courses = await count(() => s.call('get', '/student/courses'));
      const course1 = await count(() => s.call('get', `/student/dashboard?batchCourseId=${bc._id}`));
      const chapter = await count(() => s.call('get', `/student/chapters/${ch._id}?batchCourseId=${bc._id}`));
      rows[`student GET /student/courses (${tag})`] = courses.commands.length;
      rows[`student GET /student/dashboard?batchCourseId (${tag})`] = course1.commands.length;
      rows[`student GET /student/chapters/:id (${tag})`] = chapter.commands.length;
      if (!process.env.BASELINE) expect(chapter.commands.filter((c) => c.includes('feedback'))).toEqual([]);
      if (!process.env.BASELINE) expect(courses.commands.filter((c) => c.includes('feedback'))).toEqual([]);
      if (!process.env.BASELINE) expect(course1.commands.filter((c) => c.includes('feedback'))).toEqual([]);
      if (!process.env.BASELINE) expect(chapter.r.body.feedback?.open).toBe(feedback);
      rows[`  chapter feedback_responses commands (${tag})`] = chapter.commands.filter((c) => c.includes('feedback_responses')).length;
    }
    const admins: [string, string][] = [
      ['GET /batches/:id', `/batches/${batch._id}`], ['GET /analytics/batches/:id (Overview tab)', `/analytics/batches/${batch._id}`],
      ['GET /batches/:id/enrollments (Students tab)', `/batches/${batch._id}/enrollments`], ['GET /batches/:id/courses (Courses tab)', `/batches/${batch._id}/courses`],
      ['GET /batches/:id/chapter-access (Chapter Access tab)', `/batches/${batch._id}/chapter-access`],
      ['GET …/feedback (Feedback tab, on demand)', `/batches/${batch._id}/courses/${course._id}/chapters/${ch._id}/feedback`],
    ];
    for (const [name, path] of admins) { const r = await count(() => admin.call('get', path)); rows[`admin ${name}`] = r.commands.length; expect(r.r.status).toBe(200); }
    // Not on the normal path: the chapter-access tab must not read responses.
    const ca = await count(() => admin.call('get', `/batches/${batch._id}/chapter-access`));
    expect(ca.commands.filter((c) => c.includes('feedback_responses'))).toEqual([]);
    if (process.env.DB_COUNTS_OUT) writeFileSync(process.env.DB_COUNTS_OUT, JSON.stringify(rows, null, 1));
  });
});
