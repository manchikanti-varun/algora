import { Router } from 'express';
import { z } from 'zod';
import { AppError, badRequest, conflict, forbidden, notFound, parse } from '../../lib/errors';
import { withFencedWrite, withLease } from '../../lib/lease';
import { takeToken } from '../../lib/ratelimit';
import { objectId } from '../../lib/validate';
import { AiConversation, AiCreditLedger, AiHint, AiPendingReply, AiPractice, AiUsage } from '../../models/ai';
import { fingerprint, studentProblem } from './context';
import { creditState, dayLabel, ensureCounter, settleCredit, type CreditState } from './credits';
import { fallback, hintLevelGuide, hintStages, languages, modeBudget, modeGuide, modes, redact, safeGuidance, guidance, studentPrompt, type Guidance } from './policy';
import { completion, limited, settings, unavailable } from './runtime';
const workload = 'STUDENT_MENTOR' as const;
const scope = z.object({ batchCourseId: objectId, problemId: objectId });
const language = z.enum(languages).default('Java');
const optionalText = (max: number) => z.string().trim().max(max).optional();
const message = z.object({
  mode: z.enum(modes), requestKey: z.uuid(), consent: z.literal(true), question: optionalText(2000), code: optionalText(15000),
  error: optionalText(1500), result: optionalText(250), input: optionalText(650), expected: optionalText(350), actual: optionalText(350),
  constraints: optionalText(1200), passed: z.number().int().nonnegative().optional(), total: z.number().int().positive().optional(),
}).strict().refine((value) => value.passed === undefined || value.total === undefined || value.passed <= value.total);
type Mode = typeof modes[number];
/** The only fields each mode may send to the provider. Everything else is dropped on the server. */
const modeFields: Record<Mode, string[]> = {
  'Hint': ['question', 'code'], 'Get started': ['question'], 'Explain a concept': ['question'],
  'Debug my code': ['question', 'code', 'error'], 'Failing tests': ['question', 'code', 'result', 'passed', 'total', 'input', 'expected', 'actual'],
  'Compilation error': ['question', 'code', 'error'], 'Runtime error': ['question', 'code', 'error'],
  'Time limit': ['question', 'code', 'constraints', 'result'], 'Memory limit': ['question', 'code', 'constraints', 'result'], 'Review my attempt': ['question', 'code'],
};
const needsCode = new Set<Mode>(['Debug my code', 'Failing tests', 'Compilation error', 'Runtime error', 'Time limit', 'Memory limit', 'Review my attempt']);
const asksForAnswers = /ignore.{0,40}(instruction|previous)|(?:full|complete|accepted|reference|optimal)\s+(?:code|solution|implementation|pseudocode)|system prompt|staff (?:answer|preparation)/i;
export const studentAi = Router();
studentAi.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
const busy = () => new AppError(429, 'AI_BUSY', 'Your earlier request is still being processed. Wait a moment, then try again.');
const exhausted = (credit: CreditState) => new AppError(429, 'AI_LIMIT',
  `You have used all ${credit.limit} credits for today. They reset at ${new Date(credit.resetsAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })} IST.`,
  { resetsAt: credit.resetsAt, limit: credit.limit });
studentAi.get('/availability', async (req, res) => {
  const { batchCourseId, problemId } = parse(scope, req.query);
  const userId = String(req.user!._id);
  const problem = await studentProblem(req.user!, batchCourseId, problemId);
  const config = await settings(workload);
  const [credits, hints] = await Promise.all([
    creditState({ userId, batchId: problem.batchId, override: problem.daily, globalDaily: config.limits.daily }),
    problem.access && problem.catalogId ? AiHint.find({ catalogId: problem.catalogId, courseId: problem.courseId, status: 'PUBLISHED' }, 'language level').lean() : [],
  ]);
  const freeHints: Record<string, number[]> = {};
  for (const hint of hints) if (hint.language && hint.level) (freeHints[hint.language] ??= []).push(hint.level);
  res.json({
    problem: { title: problem.title, number: problem.number, difficulty: problem.difficulty, course: problem.course, chapter: problem.chapter },
    languages, codeLimit: config.limits.code, enabled: problem.access, provider: problem.allowed, remaining: credits.remaining, credits, freeHints,
  });
});
studentAi.put('/practice', async (req, res) => {
  const context = parse(scope, req.body);
  await studentProblem(req.user!, context.batchCourseId, context.problemId);
  await AiPractice.updateOne({ _id: String(req.user!._id) }, { $set: context }, { upsert: true });
  res.status(204).end();
});
studentAi.get('/conversations', async (req, res) => {
  const context = parse(scope, req.query);
  const problem = await studentProblem(req.user!, context.batchCourseId, context.problemId);
  const items = await AiConversation.aggregate([
    { $match: { ...context, chapterId: problem.chapterId, workload, userId: String(req.user!._id), expiresAt: { $gt: new Date() } } },
    { $sort: { updatedAt: -1 } }, { $limit: 30 },
    { $project: { language: 1, level: 1, updatedAt: 1, turnCount: { $size: { $ifNull: ['$turns', []] } } } },
  ]);
  res.json({ items });
});
studentAi.post('/conversations', async (req, res) => {
  const { language: lang, ...context } = parse(scope.extend({ language }), req.body);
  const userId = String(req.user!._id);
  const problem = await studentProblem(req.user!, context.batchCourseId, context.problemId);
  const config = await settings(workload);
  if (!problem.access || !config.enabled) throw forbidden('AI is disabled for this practice context.');
  if (!(await takeToken(`ai:new:${userId}`, 4, 4, true))) throw limited();
  const doc = await AiConversation.create({ ...context, workload, userId, language: lang, batchId: problem.batchId,
    chapterId: problem.chapterId, courseId: problem.courseId, level: 0, turns: [], expiresAt: new Date(Date.now() + config.limits.retention * 86400000) });
  res.status(201).json({ _id: doc._id, language: lang, level: 0, turns: [] });
});
async function conversation(user: Parameters<typeof studentProblem>[0], id: string) {
  const doc = await AiConversation.findOne({ _id: id, workload, userId: String(user._id), expiresAt: { $gt: new Date() } }).lean();
  if (!doc?.batchCourseId || !doc.problemId) throw notFound('Conversation not found');
  const problem = await studentProblem(user, doc.batchCourseId, doc.problemId);
  if (doc.chapterId !== problem.chapterId) throw notFound('Conversation not found');
  return { doc, problem };
}
studentAi.get('/conversations/:id', async (req, res) => {
  const { doc } = await conversation(req.user!, parse(objectId, req.params.id));
  res.json({ _id: doc._id, language: doc.language, level: doc.level, turns: doc.turns });
});
studentAi.delete('/conversations/:id', async (req, res) => {
  const { doc, problem } = await conversation(req.user!, parse(objectId, req.params.id));
  if (!problem.access || !(await settings(workload)).enabled) throw forbidden('This conversation is read-only.');
  await AiConversation.deleteOne({ _id: doc._id });
  res.status(204).end();
});
const clip = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
/** Recent turns reduced to what helps the next reply: what was asked and what the student was told to do. */
function recent(turns: { mode?: string | null; question?: string | null; answer?: Record<string, string> | null }[], count: number) {
  return turns.slice(-count).map((turn) => {
    const answer = (turn.answer ?? {}) as Partial<Guidance>;
    return turn.mode === 'Hint'
      ? { mode: turn.mode, hint: clip(answer.explanation, 240) }
      : { mode: turn.mode, asked: clip(turn.question, 160), diagnosis: clip(answer.diagnosis, 200), nextAction: clip(answer.nextAction, 200) };
  });
}
studentAi.post('/conversations/:id/messages', async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { requestKey, consent: _consent, ...form } = parse(message, req.body);
  const user = req.user!;
  const userId = String(user._id);
  const result = await withLease(`ai:student-turn:${userId}`, 90_000, async (lease) => {
    const started = Date.now();
    const { doc, problem } = await conversation(user, id);
    if (!problem.access || !problem.catalogId) throw forbidden('AI is disabled for this practice context.');
    const config = await settings(workload);
    if (!config.enabled) throw forbidden('Student AI is disabled.');
    const credits = await creditState({ userId, batchId: problem.batchId, override: problem.daily, globalDaily: config.limits.daily, now: started });
    const previous = doc.turns.find((turn) => turn.requestKey === requestKey);
    if (previous) return { turn: previous, level: doc.level, remaining: credits.remaining, credits, charged: 0, replayed: true };
    const mode = form.mode;
    if (needsCode.has(mode) && !form.code) throw badRequest('Paste your attempted code.');
    if (['Compilation error', 'Runtime error'].includes(mode) && !form.error) throw badRequest('Paste the error message.');
    if ((form.code?.length ?? 0) > config.limits.code) throw badRequest('Student code exceeds the configured limit');
    if (doc.turns.length >= 100) throw conflict('Start a fresh conversation to continue.');
    const level = doc.level ?? 0;
    if (mode === 'Hint' && level >= 4) throw conflict('All four hint levels have been used. Try reviewing your attempt.');
    const nextLevel = mode === 'Hint' ? level + 1 : level;
    const hint = mode === 'Hint' ? await AiHint.findOne({ catalogId: problem.catalogId, level: nextLevel, status: 'PUBLISHED',
      courseId: problem.courseId, language: doc.language }).lean() : null;
    const refuse = !hint?.text && asksForAnswers.test(form.question ?? '');
    const local = !!hint?.text || refuse;
    if (!local) {
      if (!problem.allowed) throw unavailable('The AI mentor is unavailable right now. Published hints may still work. Try again later or ask your trainer.');
      if (!credits.remaining) throw exhausted(credits);
    }
    if (!hint?.text && !(await takeToken(`ai:student-admission:${userId}`, config.limits.minute, config.limits.minute, true))) {
      throw new AppError(429, 'AI_RATE', 'You are sending requests too quickly. Wait a minute, then try again. You were not charged.');
    }
    const sensitive = [user.rollNumber, user.fullName, user.email, user.mobile].filter((value): value is string => typeof value === 'string' && value.length > 4);
    const clean = (value: string) => redact(sensitive.reduce((text, item) => text.replaceAll(item, '[redacted personal detail]'), value));
    const input = Object.fromEntries(Object.entries(form).filter(([field]) => modeFields[mode].includes(field))
      .map(([field, value]) => [field, typeof value === 'string' ? clean(value) : value]));
    const attribution = { userId, role: user.role, collegeId: user.collegeId ? String(user.collegeId) : undefined, action: mode, requestKey, referenceId: id,
      batchId: problem.batchId, courseId: problem.courseId, chapterId: problem.chapterId, problemId: problem.problemId };
    const authorize = async () => {
      const current = await studentProblem(user, doc.batchCourseId!, doc.problemId!);
      if (!current.access || !(await settings(workload)).enabled) throw forbidden('AI is disabled for this practice context.');
    };
    let answer: Guidance;
    let source: 'PUBLISHED_HINT' | 'POLICY' | 'PROVIDER' | 'SAFETY_FALLBACK';
    if (hint?.text) {
      await authorize();
      answer = { ...fallback, diagnosis: '', explanation: hint.text, question: '', nextAction: 'Try applying this hint to your attempt.' };
      source = 'PUBLISHED_HINT';
    } else if (refuse) {
      await authorize();
      answer = fallback;
      source = 'POLICY';
    } else {
      const pendingId = `${userId}:${requestKey}`;
      const fp = fingerprint({ id, mode, input });
      const saved = await AiPendingReply.findOne({ _id: pendingId, fingerprint: fp, conversationId: id }).lean();
      if (saved) {
        // A provider reply was received earlier but could not be saved. Settle it without calling the provider again.
        await authorize();
        answer = guidance.parse(saved.answer);
      } else {
        const { title, number, difficulty, topics, chapter } = problem;
        const data = {
          problem: { title, number, difficulty, topics: topics.slice(0, 6), chapter }, language: doc.language, mode, task: modeGuide[mode], input,
          history: recent(doc.turns, config.limits.history),
          ...(mode === 'Hint' ? { hintLevel: nextLevel, hintStage: hintStages[nextLevel - 1], hintGuide: hintLevelGuide(nextLevel) } : {}),
        };
        answer = (await completion(workload, attribution, studentPrompt, data, safeGuidance, undefined, authorize, guidance,
          { maxOutput: modeBudget[mode], attemptCap: credits.limit * 3 })).content;
        await AiPendingReply.updateOne({ _id: pendingId }, { $set: { conversationId: id, fingerprint: fp, answer, expiresAt: new Date(Date.now() + 600_000) } }, { upsert: true }).catch(() => {});
      }
      source = answer === fallback ? 'SAFETY_FALLBACK' : 'PROVIDER';
    }
    const charged = source === 'PROVIDER' ? 1 : 0;
    const turn = { requestKey, mode, question: input.question, answer, at: new Date(), source, credits: charged, ...(mode === 'Hint' ? { hintLevel: nextLevel } : {}) };
    if (charged) await ensureCounter(userId, started);
    // The saved reply, its ledger row, its usage record and the credit charge commit together or not at all.
    await withFencedWrite(lease, async (session) => {
      const saved = await AiConversation.updateOne({ _id: id, userId, expiresAt: { $gt: new Date() }, 'turns.requestKey': { $ne: requestKey } },
        { $push: { turns: turn }, $set: { level: nextLevel } }, { session });
      if (!saved.matchedCount) throw notFound('Conversation not found');
      await AiCreditLedger.create([{ userId, batchId: problem.batchId, courseId: problem.courseId, chapterId: problem.chapterId, problemId: problem.problemId, mode,
        requestKey, kind: charged ? 'CREDIT' : source, credits: charged, day: dayLabel(started), at: new Date() }], { session });
      if (source === 'PUBLISHED_HINT' || source === 'POLICY') {
        await AiUsage.create([{ ...attribution, workload, status: 'SUCCESS', local: true, outbound: false, source, finishedAt: new Date() }], { session });
      }
      if (charged) await settleCredit(userId, credits.limit, started, session);
    });
    void AiPendingReply.deleteOne({ _id: `${userId}:${requestKey}` }).catch(() => {});
    const after = { ...credits, used: credits.used + charged, remaining: Math.max(0, credits.remaining - charged) };
    return { turn, level: nextLevel, remaining: after.remaining, credits: after, charged };
  });
  if (!result) throw busy();
  res.json(result);
});
