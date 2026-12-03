import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { app, verifiedLink } from './helpers';
import { env } from '../src/config/env';
import { Batch, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, LeetcodeSyncJob, Problem, User, syncAllIndexes } from '../src/models';
import { signSession } from '../src/modules/auth/session';
import { invalidateSettings } from '../src/modules/leetcode/integration-settings';

/**
 * Server time of admin and student requests with MongoDB behind a TCP proxy that delays every packet by DELAY_MS each way,
 * so each database round trip costs about 2 * DELAY_MS, close to the measured Railway Singapore -> Atlas Mumbai ping (~60-70 ms).
 * Server time ~= sequential database round trips x RTT, so it exposes chained queries.
 * Opt-in (slow): ADMIN_LATENCY=1 npx vitest run tests/admin-latency.test.ts --silent=false
 */
const DELAY_MS = 30;
let delay = 0;
let commands = 0;

function delayProxy(target: { host: string; port: number }) {
  return net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    // Equal timeouts fire in order, so each direction keeps its byte order.
    client.on('data', (chunk) => (delay ? setTimeout(() => upstream.write(chunk), delay) : upstream.write(chunk)));
    upstream.on('data', (chunk) => (delay ? setTimeout(() => client.write(chunk), delay) : client.write(chunk)));
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on('error', close); upstream.on('error', close); client.on('close', close); upstream.on('close', close);
  });
}

describe.runIf(process.env.ADMIN_LATENCY)('admin and student request latency with a 60 ms database round trip', () => {
  let rs: MongoMemoryReplSet;
  let proxy: net.Server;
  let adminCookie = '';
  let studentCookie = '';
  let chapterPath = '';

  beforeAll(async () => {
    rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const target = new URL(rs.getUri().replace('mongodb://', 'http://').split(',')[0]);
    proxy = delayProxy({ host: target.hostname, port: Number(target.port) });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as net.AddressInfo).port;
    await mongoose.connect(`mongodb://127.0.0.1:${port}/algora?directConnection=true`, { monitorCommands: true });
    mongoose.connection.getClient().on('commandStarted', (e) => { if (!['hello', 'isMaster', 'ping', 'endSessions'].includes(e.commandName)) commands++; });
    await syncAllIndexes();

    const admin = await User.create({ googleSub: 'admin', email: env.SUPER_ADMIN_EMAIL, role: 'SUPER_ADMIN', fullName: 'Admin' });
    adminCookie = `algora_session=${signSession(String(admin._id), admin.sessionVersion ?? 0)}`;
    const course = await Course.create({ title: 'DSA', status: 'PUBLISHED', createdBy: admin._id });
    const batch = await Batch.create({ name: 'Batch A', status: 'ACTIVE', createdBy: admin._id });
    const bc = await BatchCourse.create({ batchId: batch._id, courseId: course._id, status: 'ACTIVE', assignedBy: admin._id });
    const chapter = await Chapter.create({ courseId: course._id, title: 'Arrays', order: 0, status: 'ACTIVE' });
    await Problem.insertMany(Array.from({ length: 10 }, (_, p) => ({ chapterId: chapter._id, courseId: course._id, title: `P${p}`, url: `https://leetcode.com/problems/p-${p}/`, slug: `p-${p}`, difficulty: 'EASY', order: p })));
    await BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true });
    const users = await User.insertMany(Array.from({ length: 300 }, (_, i) => ({
      googleSub: `s${i}`, email: `s${i}@example.com`, role: 'STUDENT', fullName: `Student ${i}`, rollNumber: `AB${String(i).padStart(8, '0')}`,
      sync: { lastActiveAt: new Date(), lastSuccessAt: new Date(Date.now() - i * 60_000), nextAutoSyncAt: new Date(Date.now() + 30 * 60_000) },
    })));
    await Enrollment.insertMany(users.map((u) => ({ studentId: u._id, batchId: batch._id, status: 'ACTIVE', enrolledBy: admin._id })));
    for (const u of users.slice(0, 50)) await verifiedLink(u._id, `lc_${u.rollNumber}`);
    await LeetcodeSyncJob.insertMany(users.slice(0, 20).map((u, i) => ({ studentId: u._id, trigger: 'SCHEDULE', status: i < 5 ? 'QUEUED' : 'SUCCEEDED', dueAt: new Date(), runAfter: new Date(), enqueuedAt: new Date(), startedAt: new Date(), finishedAt: new Date() })));
    studentCookie = `algora_session=${signSession(String(users[0]._id), users[0].sessionVersion ?? 0)}`;
    chapterPath = `/api/v1/student/chapters/${chapter._id}?batchCourseId=${bc._id}`;
  }, 120_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await new Promise((resolve) => proxy.close(resolve));
    await rs.stop();
  });

  async function time(path: string, cookie: string, runs = 5) {
    const results: { ms: number; commands: number }[] = [];
    for (let i = 0; i < runs; i++) {
      invalidateSettings(); // the page polls every 15 s, longer than the 3 s settings cache
      commands = 0;
      const t0 = performance.now();
      const res = await request(app).get(path).set('Cookie', cookie);
      expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(200);
      results.push({ ms: Math.round(performance.now() - t0), commands });
    }
    const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
    return { medianMs: sorted[Math.floor(sorted.length / 2)], minMs: sorted[0], maxMs: sorted[sorted.length - 1], commands: results[0].commands, firstMs: results[0].ms };
  }

  it('measures', async () => {
    const report: Record<string, unknown> = {};
    for (const [label, d] of [['rtt0', 0], ['rtt60', DELAY_MS]] as const) {
      delay = d;
      report[label] = {
        adminIntegration: await time('/api/v1/leetcode/integration', adminCookie),
        adminSystemHealth: await time('/api/v1/leetcode/integration/system-health', adminCookie),
        adminGaps: await time('/api/v1/leetcode/integration/gaps', adminCookie),
        adminEvents: await time('/api/v1/leetcode/integration/events', adminCookie),
        adminJobsFilter: await time('/api/v1/leetcode/integration/jobs?status=FAILED&page=1&pageSize=15', adminCookie),
        studentDashboard: await time('/api/v1/student/dashboard', studentCookie),
        studentChapter: await time(chapterPath, studentCookie),
      };
    }
    delay = 0;
    console.log(`ADMIN_LATENCY ${JSON.stringify(report)}`);
  }, 300_000);
});
