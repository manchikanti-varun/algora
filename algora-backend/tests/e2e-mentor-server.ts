// TEST HARNESS ONLY: the real app with Google stubbed, a seeded batch, and a scripted Groq mock for the Ask AI browser test.
// Control port 5198: GET /fail?n=2 fails the next n provider calls, /ok restores the provider, /daily?n=2 sets the batch limit, /chapter-ai?on=0 turns Ask AI off. Never imported by src/.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { OAuth2Client } from 'google-auth-library';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { groqResponse } from './ai-fixtures';
(OAuth2Client.prototype as any).verifyIdToken = async ({ idToken }: { idToken: string }) => {
  const [p, sub, email, name] = idToken.split('|');
  if (p !== 'tok') throw new Error('bad');
  return { getPayload: () => ({ sub, email, email_verified: true, name }) };
};
const hints = ['Restate the task: what goes in, and what exactly must come out?', 'Look at the target and one number at a time. What is the other number you would need?',
  'A structure that answers “have I seen this value?” quickly fits this property.', 'Check the order: when does an index become available to look up?'];
function reply(data: { mode: string; hintLevel?: number; input: Record<string, string | number> }) {
  const base = { diagnosis: '', location: '', explanation: '', question: '', diagnosticTest: '', nextAction: '', confidence: '', example: '' };
  switch (data.mode) {
    case 'Hint': return { ...base, explanation: hints[(data.hintLevel ?? 1) - 1], question: 'What do you notice when you try the smallest example by hand?', nextAction: 'Write one small input and its expected output, then compare it with what your attempt does.' };
    case 'Failing tests': return { ...base, diagnosis: 'Your attempt likely reuses the same index when two values are equal.', location: 'the lookup before the insert', confidence: 'likely',
      explanation: 'With input `[3, 3]` and target `6`, check which indexes your code can pair. If the first `3` is stored before the lookup, the answer pairs it with itself.',
      diagnosticTest: 'Constructed dry run: trace `[3, 3]` and write the stored map after each step.', nextAction: 'Print the stored map before each lookup and see which index comes back for the second `3`.' };
    case 'Explain a concept': return { ...base, explanation: 'A hash map answers “is this key present?” in about constant time by jumping straight to a bucket.', example: 'ages = {"asha": 21}\nprint("asha" in ages)', nextAction: 'Try one lookup for a key that is not in your own small map and predict the result first.' };
    default: return { ...base, diagnosis: 'Your attempt is close. One condition decides the result.', location: 'the loop condition', confidence: 'unknown', explanation: 'Compare the last value the loop visits with the last valid position.', nextAction: 'Run it by hand on a one-element input and note which value the condition sees last.' };
  }
}
(async () => {
  const mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  Object.assign(process.env, {
    NODE_ENV: 'development', PORT: '5100', MONGODB_URI: mongod.getUri(), GOOGLE_CLIENT_ID: 'e2e', SUPER_ADMIN_EMAIL: 'admin@example.com',
    SESSION_SECRET: randomBytes(32).toString('hex'), FRONTEND_URL: process.env.E2E_FRONTEND_URL ?? 'http://localhost:3000', ALLOW_LOCAL_MONGODB: 'true',
    AI_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  });
  let failures = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url !== 'https://api.groq.com/openai/v1/chat/completions') return original(url, init);
    if (failures > 0) { failures--; return new Response('{}', { status: 500 }); }
    const body = JSON.parse(String(init?.body));
    return groqResponse(reply(JSON.parse(body.messages[1].content)));
  };
  await import('../src/server.js');
  const { AiBatch, AiHint, AiProvider, AiSettings } = await import('../src/models/ai.js');
  const m = await import('../src/models/index.js');
  const { encrypt } = await import('../src/modules/ai/runtime.js');
  const owner = await m.User.create({ googleSub: 'sub-admin', email: 'admin@example.com', role: 'SUPER_ADMIN', fullName: 'Ada Admin' });
  const trainer = await m.User.create({ googleSub: 'sub-trainer', email: 'rahul@x.com', role: 'TRAINER', fullName: 'Rahul Sharma', canManageCourses: true });
  const student = await m.User.create({ googleSub: 'sub-student', email: 'asha@x.com', role: 'STUDENT', fullName: 'Asha Rao', rollNumber: '22AG1A0001' });
  const course = await m.Course.create({ title: 'Arrays and Hashing', status: 'PUBLISHED', createdBy: owner._id });
  const batch = await m.Batch.create({ name: 'Batch 2026 A', status: 'ACTIVE', createdBy: owner._id });
  const bc = await m.BatchCourse.create({ batchId: batch._id, courseId: course._id, assignedBy: owner._id });
  await m.TrainerBatchAssignment.create({ trainerId: trainer._id, batchId: batch._id, status: 'ACTIVE', assignedBy: owner._id });
  await m.Enrollment.create({ studentId: student._id, batchId: batch._id, status: 'ACTIVE', enrolledBy: owner._id });
  const chapters = [] as { _id: unknown }[];
  const problems = [] as { _id: unknown; catalogId: unknown }[];
  for (const [index, [title, slug, name]] of [['Hash maps', 'two-sum', 'Two Sum'], ['Sliding window', 'longest-substring-without-repeating-characters', 'Longest Substring Without Repeating Characters']].entries()) {
    const chapter = await m.Chapter.create({ courseId: course._id, title, order: index + 1 });
    const catalog = await m.CatalogProblem.create({ titleKey: name.toLowerCase(), title: name, slug, url: `https://leetcode.com/problems/${slug}/`, difficulty: index ? 'MEDIUM' : 'EASY',
      metadataStatus: 'AVAILABLE', source: 'fixture', problemNumber: index ? 3 : 1, topics: ['Array', 'Hash Table'] });
    const problem = await m.Problem.create({ catalogId: catalog._id, courseId: course._id, chapterId: chapter._id, title: name, slug, url: catalog.url, difficulty: catalog.difficulty, order: 1 });
    await m.BatchChapterAccess.create({ batchCourseId: bc._id, chapterId: chapter._id, isVisible: true, studentAiEnabled: true });
    chapters.push(chapter);
    problems.push({ _id: problem._id, catalogId: catalog._id });
  }
  await AiBatch.create({ _id: String(batch._id), enabled: true });
  const config = await AiProvider.create({ workload: 'STUDENT_MENTOR', slot: 1, name: 'Student Key 1', model: 'openai/gpt-oss-20b', quotaGroup: 'demo', encrypted: encrypt(`gsk_demo_${'x'.repeat(24)}`, 'STUDENT_MENTOR'),
    masked: 'gsk_…xxxx', plan: 'FREE', version: 1, provider: 'GROQ', enabled: true, limits: { requestsMinute: 40, tokensMinute: 100000, requestsDay: 1000, tokensDay: 1000000 } });
  await AiSettings.create({ _id: 'STUDENT_MENTOR', enabled: true, activeId: String(config._id), mode: 'MANUAL', limits: { minute: 30, requestsMinute: 40, tokensMinute: 100000 } });
  await AiHint.create({ _id: 'demo-hint-1', catalogId: String(problems[0].catalogId), courseId: String(course._id), language: 'Java', level: 1, text: 'Restate the task: two different positions whose values add up to the target. What must you be able to answer for each number?', status: 'PUBLISHED', version: 1 });
  fs.writeFileSync('/tmp/mentor-seed.json', JSON.stringify({ batchId: String(batch._id), batchCourseId: String(bc._id), chapterId: String(chapters[0]._id), problemId: String(problems[0]._id), secondProblemId: String(problems[1]._id) }));
  http.createServer(async (req, res) => {
    if (req.url?.startsWith('/fail')) failures = Number(new URL(req.url, 'http://x').searchParams.get('n') ?? 1);
    if (req.url === '/ok') {
      failures = 0;
      const done = await AiProvider.updateMany({}, { $unset: { circuitUntil: 1, circuitReason: 1 } });
      const { AiCounter } = await import('../src/models/ai.js');
      const paused = await AiCounter.deleteMany({ _id: /:pause$/ });
      return res.end(JSON.stringify({ providers: done.modifiedCount, pauses: paused.deletedCount }));
    }
    if (req.url?.startsWith('/daily')) await AiBatch.updateOne({ _id: String(batch._id) }, { $set: { daily: Number(new URL(req.url, 'http://x').searchParams.get('n')) } });
    if (req.url?.startsWith('/chapter-ai')) await m.BatchChapterAccess.updateMany({ batchCourseId: bc._id }, { $set: { studentAiEnabled: new URL(req.url, 'http://x').searchParams.get('on') === '1' } });
    res.end('ok');
  }).listen(5198, '127.0.0.1');
  console.log('mentor demo ready');
})();
