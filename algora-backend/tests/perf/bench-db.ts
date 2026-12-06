/**
 * PERFORMANCE HARNESS ONLY. Never imported by src/ and never pointed at a shared or production database.
 *
 * Starts a throw-away replica-set MongoDB (mongodb-memory-server) on this machine, seeds a realistic bootcamp, and puts a TCP
 * proxy in front that adds BENCH_RTT_MS of network round-trip time to every query. That reproduces the dominant cost of the
 * real deployment (API in Singapore, Atlas in Mumbai): each sequential database round trip costs one RTT.
 *
 * It measures the application's query shape and request path. It does not measure Atlas M10 compute, storage or network.
 */
import net from 'node:net';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
const RTT = Number(process.env.BENCH_RTT_MS ?? 70);
const N = Number(process.env.BENCH_STUDENTS ?? 300);
const CHAPTERS = 8; const PER_CHAPTER = 12; const VISIBLE_CHAPTERS = 6; const DAYS = 15;
function delayedPipe(from: net.Socket, to: net.Socket, ms: number) {
  const queue: { at: number; chunk: Buffer }[] = [];
  let timer: NodeJS.Timeout | null = null;
  const pump = () => {
    timer = null;
    const now = Date.now();
    while (queue.length && queue[0].at <= now) { if (!to.destroyed) to.write(queue.shift()!.chunk); else queue.shift(); }
    if (queue.length) timer = setTimeout(pump, Math.max(0, queue[0].at - now));
  };
  from.on('data', (chunk: Buffer) => { queue.push({ at: Date.now() + ms, chunk }); if (!timer) timer = setTimeout(pump, ms); });
  from.on('end', () => setTimeout(() => to.end(), ms));
  from.on('error', () => to.destroy());
}
function startProxy(targetPort: number, rttMs: number): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer((client) => {
      const upstream = net.connect(targetPort, '127.0.0.1');
      client.setNoDelay(true); upstream.setNoDelay(true);
      if (rttMs > 0) { delayedPipe(client, upstream, rttMs / 2); delayedPipe(upstream, client, rttMs / 2); }
      else { client.pipe(upstream); upstream.pipe(client); }
      client.on('close', () => upstream.destroy()); upstream.on('close', () => client.destroy());
      client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy());
    });
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
}
(async () => {
  const rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGODB_URI: rs.getUri('algora'), GOOGLE_CLIENT_ID: 'bench', SUPER_ADMIN_EMAIL: 'admin@example.com',
    SESSION_SECRET: 'b'.repeat(40), FRONTEND_URL: 'http://localhost:3000',
  });
  const m = await import('../../src/models/index.js');
  await mongoose.connect(rs.getUri('algora'), { maxPoolSize: 20 });
  await m.syncAllIndexes();
  const admin = await m.User.create({ googleSub: 'sub-admin', email: 'admin@example.com', role: 'SUPER_ADMIN', fullName: 'Admin' });
  const course = await m.Course.create({ title: 'Java & DSA', status: 'PUBLISHED', createdBy: admin._id });
  const diffs = ['EASY', 'MEDIUM', 'HARD'] as const;
  const slugs: string[] = []; const chapters = [];
  for (let c = 0; c < CHAPTERS; c++) {
    const chapter = await m.Chapter.create({ courseId: course._id, title: `Chapter ${c + 1}`, description: `Topic ${c + 1}`, order: c });
    chapters.push(chapter);
    const rows = Array.from({ length: PER_CHAPTER }, (_, p) => {
      const slug = `problem-${c}-${p}`; slugs.push(slug);
      return { slug, difficulty: diffs[(c + p) % 3], title: `Problem ${c}.${p}`, number: c * 100 + p + 1 };
    });
    const catalog = await m.CatalogProblem.insertMany(rows.map((r) => ({
      problemNumber: r.number, title: r.title, titleKey: r.title.toLowerCase(), slug: r.slug, url: `https://leetcode.com/problems/${r.slug}/`,
      difficulty: r.difficulty, topics: ['Array', 'Hash Table'], platform: 'leetcode', source: 'bench', metadataStatus: 'AVAILABLE',
    })));
    await m.Problem.insertMany(rows.map((r, p) => ({
      chapterId: chapter._id, courseId: course._id, catalogId: catalog[p]._id, title: r.title, url: `https://leetcode.com/problems/${r.slug}/`,
      slug: r.slug, difficulty: r.difficulty, order: p,
    })));
  }
  const batches: Array<{ _id: mongoose.Types.ObjectId; name: string }> = [];
  for (let b = 0; b < 2; b++) {
    const batch = await m.Batch.create({ name: `Batch ${b + 1}`, status: 'ACTIVE', createdBy: admin._id });
    const bc = await m.BatchCourse.create({ batchId: batch._id, courseId: course._id, assignedBy: admin._id });
    await m.BatchChapterAccess.insertMany(chapters.slice(0, VISIBLE_CHAPTERS).map((ch) => ({ batchCourseId: bc._id, chapterId: ch._id, isVisible: true })));
    batches.push(batch);
  }
  const users: Array<Record<string, unknown> & { _id: mongoose.Types.ObjectId; fullName: string; rollNumber: string }> = []; const links = []; const enrollments = []; const evidence = [];
  const visibleSlugs = slugs.slice(0, VISIBLE_CHAPTERS * PER_CHAPTER);
  for (let i = 0; i < N; i++) {
    const _id = new mongoose.Types.ObjectId(); const linkId = new mongoose.Types.ObjectId();
    users.push({ _id, googleSub: `s${i}`, email: `s${i}@bench.test`, role: 'STUDENT', fullName: `Student ${i}`, rollNumber: `B${String(i).padStart(9, '0')}`, leetcodeUsername: `lc${i}`,
      sync: { status: 'SYNC_SUCCESS', lastSuccessAt: new Date(Date.now() - 600_000), lastAttemptAt: new Date(Date.now() - 600_000), lastActiveAt: new Date(Date.now() - 60_000) } });
    links.push({ _id: linkId, studentId: _id, username: `lc${i}`, usernameNorm: `lc${i}`, status: 'VERIFIED', ...m.linkFlags('VERIFIED'), challenge: 'x', verifiedAt: new Date(), consentedAt: new Date() });
    enrollments.push({ studentId: _id, batchId: batches[i % 2]._id });
    const solved = 8 + (i % 40);
    for (let j = 0; j < solved; j++) {
      const slug = visibleSlugs[(i * 7 + j) % visibleSlugs.length];
      const at = new Date(Date.now() - j * 3_600_000);
      evidence.push({ studentId: _id, linkId, slug, leetcodeUsername: `lc${i}`, title: slug, status: 'VERIFIED', source: 'AUTOMATED_PROVIDER', provider: 'direct', providers: ['direct'],
        submissionId: `${i}-${j}`, earliestObservedSolvedAt: at, latestObservedSolvedAt: at, observedAt: [at], firstVerifiedAt: at, lastVerifiedAt: at });
    }
  }
  await m.User.insertMany(users); await m.LeetcodeLink.insertMany(links); await m.Enrollment.insertMany(enrollments);
  for (let i = 0; i < evidence.length; i += 5000) await m.SolveEvidence.insertMany(evidence.slice(i, i + 5000), { ordered: false });
  // 60% of students have used Ask AI before, so their dashboard shows "Continue practice".
  const bcs = await m.BatchCourse.find({}, '_id batchId').lean();
  const firstProblem = (await m.Problem.findOne({ chapterId: chapters[0]._id, status: 'ACTIVE' }).sort({ order: 1 }).lean())!;
  const { AiPractice } = await import('../../src/models/ai.js');
  await AiPractice.insertMany(users.filter((_, i) => i % 5 < 3).map((u, i) => {
    const batchIndex = users.indexOf(u) % 2;
    const bc = bcs.find((x) => String(x.batchId) === String(batches[batchIndex]._id))!;
    return { _id: String(u._id), batchCourseId: String(bc._id), problemId: String(firstProblem._id), ...(i >= 0 ? {} : {}) };
  }));
  // Finalized attendance: DAYS days x 2 sessions per batch, most students present.
  const today = new Date();
  for (let b = 0; b < 2; b++) {
    const roster = users.filter((_, i) => i % 2 === b);
    for (let d = 0; d < DAYS; d++) {
      const date = new Date(today.getTime() - (d + 1) * 86_400_000).toISOString().slice(0, 10);
      for (const type of ['MORNING', 'AFTERNOON'] as const) {
        const session = await m.AttendanceSession.create({
          batchId: batches[b]._id, batchName: batches[b].name, attendanceDate: date, sessionType: type, attendanceTime: type === 'MORNING' ? '09:30' : '14:00',
          status: 'FINALIZED', eligibleCount: roster.length, presentCount: Math.floor(roster.length * 0.9), absentCount: roster.length - Math.floor(roster.length * 0.9),
          roster: roster.map((u) => ({ studentId: u._id, rollNumber: u.rollNumber, name: u.fullName })), createdBy: admin._id, finalizedBy: admin._id, finalizedAt: new Date(),
        });
        await m.AttendanceRecord.insertMany(roster.map((u, k) => ({
          sessionId: session._id, studentId: u._id, batchId: batches[b]._id, rollNumber: u.rollNumber, studentName: u.fullName, attendanceDate: date, sessionType: type,
          sessionStatus: 'FINALIZED', status: k % 10 === 0 ? 'ABSENT' : 'PRESENT', scanAt: new Date(), markingSource: 'CSV_SCAN', recordedBy: admin._id,
        })));
      }
    }
  }
  const counts = { students: N, evidence: evidence.length, chapters: CHAPTERS, problems: slugs.length, attendanceRecords: await m.AttendanceRecord.countDocuments() };
  await mongoose.disconnect();
  const target = Number(new URL(rs.getUri().replace('mongodb://', 'http://')).port);
  const port = await startProxy(target, RTT);
  console.log(`BENCH_READY direct=${rs.getUri()} uri=mongodb://127.0.0.1:${port}/algora?directConnection=true counts=${JSON.stringify(counts)} rtt=${RTT}`);
  const stop = async () => { await rs.stop(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})();
