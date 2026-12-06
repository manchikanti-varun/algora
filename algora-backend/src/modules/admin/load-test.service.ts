import crypto from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { env } from '../../config/env';
import { conflict } from '../../lib/errors';
import { log } from '../../lib/logger';
import { acquireLease, assertLease, releaseLease, renewLease, type Lease } from '../../lib/lease';
import {
  Batch, BatchChapterAccess, BatchCourse, Chapter, Course, Enrollment, LoadTestRun, Problem, User,
} from '../../models';
import { clearBoardCache } from '../progress/progress.service';
import { loadSettings } from '../leetcode/integration-settings';
import { newSessionId, signSession } from '../auth/session';

const LEASE_KEY = 'production-capacity-test';
const LEASE_TTL_MS = 30_000;
const MAX_STUDENTS = 300;
const DURATION_MS = 2 * 60_000;
const MAX_EXTERNAL_HOLD_MS = 15 * 60_000;
const MAX_REQUESTS_PER_SECOND = 20;
const MAX_RAMP_UP_MS = 60_000;
const STUDENT_ARRIVAL_RATE_PER_SECOND = 5;
const EXTERNAL_WARMUP_MS = 30_000;
const EXTERNAL_WARMUP_STUDENTS = 10;
const PAGE_THINK_TIME_MS = 5_000;
const PAGE_THINK_TIME_STEP_MS = 5_000;
const SESSION_PAUSE_MS = 20_000;
const SESSION_PAUSE_STEP_MS = 5_000;
const RATE_CAP_DELAY_MS = 100;
const ERROR_RATE_LIMIT = 0.05;
const LATENCY_LIMIT_MS = 2_000;
const ENDPOINTS = ['dashboard', 'courses', 'chapter', 'leaderboard'] as const;
type Endpoint = (typeof ENDPOINTS)[number];
type TerminalStatus = 'SUCCEEDED' | 'STOPPED' | 'FAILED';

interface SyntheticData {
  userIds: Types.ObjectId[];
  enrollmentIds: Types.ObjectId[];
  batchId: Types.ObjectId;
  courseId: Types.ObjectId;
  chapterId: Types.ObjectId;
  problemId: Types.ObjectId;
  batchCourseId: Types.ObjectId;
  chapterAccessId: Types.ObjectId;
}

interface Metrics {
  requestCount: number;
  failureCount: number;
  timeoutCount: number;
  errorRatePct: number;
  statusCounts: Record<string, number>;
  endpointStats: Record<string, { requests: number; failures: number; timeouts: number; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; maxMs: number | null }>;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  throughputRps: number;
  peakActiveStudents: number;
  fullConcurrencyReached: boolean;
  fullConcurrencyHoldSec: number;
  peakInFlightRequests: number;
  peakRssMb: number;
  eventLoopP95Ms: number | null;
  cpuMs: number;
  syntheticStudentsCreated: number;
  syntheticStudentsDeleted: number;
  replicaRequestCounts: Record<string, number>;
  rateCapLimitRps: number;
  rateCapWaitP95Ms: number | null;
  rateCapWaitMaxMs: number | null;
  rateCapWaitTotalSec: number;
  rateCapDelayedRequests: number;
  samples: Array<{ atSec: number; activeStudents: number; requests: number; failures: number; intervalRps: number; p95Ms: number | null; rssMb: number }>;
}

interface StartOptions {
  createdBy: string;
  port: number;
  maxStudents?: number;
  durationMs?: number;
  targetMode?: 'local' | 'external';
}

const running = new Map<string, AbortController>();
const samplePercentile = (values: number[], p: number): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)]);
};
const emptyMetrics = (): Metrics => ({
  requestCount: 0, failureCount: 0, timeoutCount: 0, errorRatePct: 0, statusCounts: {},
  endpointStats: Object.fromEntries(ENDPOINTS.map((endpoint) => [endpoint, {
    requests: 0, failures: 0, timeouts: 0, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null,
  }])),
  p50Ms: null, p95Ms: null, p99Ms: null, throughputRps: 0,
  peakActiveStudents: 0, fullConcurrencyReached: false, fullConcurrencyHoldSec: 0,
  peakInFlightRequests: 0, peakRssMb: 0,
  eventLoopP95Ms: null, cpuMs: 0, syntheticStudentsCreated: 0, syntheticStudentsDeleted: 0, samples: [],
  replicaRequestCounts: {},
  rateCapLimitRps: MAX_REQUESTS_PER_SECOND, rateCapWaitP95Ms: null, rateCapWaitMaxMs: null, rateCapWaitTotalSec: 0, rateCapDelayedRequests: 0,
});

/**
 * The public API URL of this Railway service. LOAD_TEST_EXTERNAL_API_URL overrides it; otherwise it comes from the domain
 * Railway provides, so no variable has to be set for a test. Only this service's own domain is ever accepted (see below).
 */
function externalUrl() {
  if (env.LOAD_TEST_EXTERNAL_API_URL) return env.LOAD_TEST_EXTERNAL_API_URL;
  const domain = process.env.RAILWAY_PUBLIC_DOMAIN;
  return env.isProd && domain ? `https://${domain}/api/v1` : undefined;
}
/**
 * LeetCode synchronization must be inactive during a browsing test: switched off in the environment, or paused by the Super
 * Admin (LeetCode & Integrations → Pause synchronization). The pause is a database setting, so it needs no redeploy.
 */
async function syncInactive() {
  return !env.LEETCODE_SYNC_ENABLED || (await loadSettings(true)).paused;
}
async function externalTargetUrl() {
  const raw = externalUrl();
  if (!raw) throw conflict('External capacity tests need the public URL of this Railway service', 'LOAD_TEST_EXTERNAL_TARGET_UNAVAILABLE');
  if (!(await syncInactive())) {
    throw conflict('Pause LeetCode synchronization (LeetCode & Integrations → Pause synchronization) before starting external browsing tests', 'LOAD_TEST_SYNC_ENABLED');
  }
  const target = new URL(raw);
  if (target.username || target.password || target.search || target.hash || target.pathname.replace(/\/$/, '') !== '/api/v1') {
    throw conflict('External capacity-test URL must be a public /api/v1 URL without credentials or query parameters', 'LOAD_TEST_EXTERNAL_TARGET_INVALID');
  }
  if (env.NODE_ENV === 'test') return target.toString().replace(/\/$/, '');
  const publicDomain = process.env.RAILWAY_PUBLIC_DOMAIN?.toLowerCase();
  if (target.protocol !== 'https:' ||
    !publicDomain || target.hostname.toLowerCase() !== publicDomain || !process.env.RAILWAY_REPLICA_ID) {
    throw conflict('External capacity tests require the public URL of this Railway service and a replica ID', 'LOAD_TEST_EXTERNAL_TARGET_UNSAFE');
  }
  return target.toString().replace(/\/$/, '');
}
/** Why a public-URL test cannot start right now, or null when it can. Shown next to the traffic-target choice. */
export async function externalLoadTestBlocker(): Promise<string | null> {
  if (!env.isProd) return 'Public-URL tests run on the production service only.';
  try {
    await externalTargetUrl();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'Unavailable';
  }
}
export async function externalLoadTestAvailable() {
  return (await externalLoadTestBlocker()) === null;
}
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted || ms <= 0) return resolve();
  const timer = setTimeout(done, ms);
  function done() {
    clearTimeout(timer);
    signal.removeEventListener('abort', done);
    resolve();
  }
  signal.addEventListener('abort', done, { once: true });
});

function storedSyntheticData(value: unknown): SyntheticData | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new Error('Stored capacity-test cleanup data is invalid');
  const data = value as Record<string, unknown>;
  if (!Array.isArray(data.userIds) || data.userIds.length === 0) {
    const hasStoredIds = Object.values(data).some((item) => item !== undefined && item !== null &&
      (!Array.isArray(item) || item.length > 0));
    if (hasStoredIds) throw new Error('Stored capacity-test student IDs are missing');
    return undefined;
  }
  const objectId = (raw: unknown) => {
    const id = String(raw ?? '');
    if (!Types.ObjectId.isValid(id)) throw new Error('Stored capacity-test cleanup ID is invalid');
    return new Types.ObjectId(id);
  };
  const userIds = data.userIds.map(objectId);
  const enrollmentIds = Array.isArray(data.enrollmentIds) ? data.enrollmentIds.map(objectId) : [];
  if (!userIds.length || !enrollmentIds.length) throw new Error('Stored capacity-test student IDs are missing');
  return {
    userIds, enrollmentIds,
    batchId: objectId(data.batchId), courseId: objectId(data.courseId), chapterId: objectId(data.chapterId),
    problemId: objectId(data.problemId), batchCourseId: objectId(data.batchCourseId), chapterAccessId: objectId(data.chapterAccessId),
  };
}

function summarize(latencies: number[], failures: number) {
  return {
    requests: latencies.length,
    failures,
    p50Ms: samplePercentile(latencies, 50),
    p95Ms: samplePercentile(latencies, 95),
    p99Ms: samplePercentile(latencies, 99),
    maxMs: latencies.length ? Math.round(Math.max(...latencies)) : null,
  };
}

function metricsSnapshot(state: {
  startedAt: number;
  requestCount: number;
  failureCount: number;
  timeoutCount: number;
  statusCounts: Record<string, number>;
  latencies: number[];
  endpointLatencies: Record<Endpoint, number[]>;
  endpointFailures: Record<Endpoint, number>;
  endpointTimeouts: Record<Endpoint, number>;
  endpointRequestCounts: Record<Endpoint, number>;
  activeStudents: number;
  peakActiveStudents: number;
  fullConcurrencyReached: boolean;
  fullConcurrencyReachedAt: number | null;
  steadyStateStartedAt: number | null;
  fullConcurrencyHoldSec: number;
  plannedEndAt: number;
  inFlight: number;
  peakInFlightRequests: number;
  peakRssMb: number;
  eventLoopP95Ms: number | null;
  cpuMs: number;
  syntheticStudentsCreated: number;
  syntheticStudentsDeleted: number;
  replicaRequestCounts: Record<string, number>;
  rateCapWaits: number[];
  samples: Metrics['samples'];
}): Metrics {
  const elapsedSec = Math.max(0.001, (Date.now() - state.startedAt) / 1000);
  const summary = summarize(state.latencies, state.failureCount);
  const holdStartedAt = state.steadyStateStartedAt ?? state.fullConcurrencyReachedAt;
  const endpointStats = Object.fromEntries(ENDPOINTS.map((name) => [
    name,
    {
      ...summarize(state.endpointLatencies[name], state.endpointFailures[name]),
      requests: state.endpointRequestCounts[name],
      timeouts: state.endpointTimeouts[name],
    },
  ]));
  return {
    requestCount: state.requestCount, failureCount: state.failureCount,
    errorRatePct: state.requestCount ? Math.round(state.failureCount / state.requestCount * 10_000) / 100 : 0,
    timeoutCount: state.timeoutCount,
    statusCounts: { ...state.statusCounts }, endpointStats,
    p50Ms: summary.p50Ms, p95Ms: summary.p95Ms, p99Ms: summary.p99Ms,
    throughputRps: Math.round(state.requestCount / elapsedSec * 100) / 100,
    peakActiveStudents: state.peakActiveStudents, peakInFlightRequests: state.peakInFlightRequests,
    fullConcurrencyReached: state.fullConcurrencyReached,
    fullConcurrencyHoldSec: holdStartedAt === null
      ? state.fullConcurrencyHoldSec
      : Math.max(0, Math.floor((Math.min(Date.now(), state.plannedEndAt) - holdStartedAt) / 1000)),
    peakRssMb: state.peakRssMb, eventLoopP95Ms: state.eventLoopP95Ms,
    cpuMs: state.cpuMs, syntheticStudentsCreated: state.syntheticStudentsCreated,
    syntheticStudentsDeleted: state.syntheticStudentsDeleted,
    replicaRequestCounts: { ...state.replicaRequestCounts },
    rateCapLimitRps: MAX_REQUESTS_PER_SECOND,
    rateCapWaitP95Ms: samplePercentile(state.rateCapWaits, 95),
    rateCapWaitMaxMs: state.rateCapWaits.length ? Math.round(Math.max(...state.rateCapWaits)) : null,
    rateCapWaitTotalSec: Math.round(state.rateCapWaits.reduce((a, b) => a + b, 0) / 10) / 100,
    rateCapDelayedRequests: state.rateCapWaits.filter((ms) => ms > RATE_CAP_DELAY_MS).length,
    samples: [...state.samples],
  };
}

async function seedSyntheticStudents(runId: string, createdBy: string, maxStudents: number): Promise<SyntheticData> {
  const userIds = Array.from({ length: maxStudents }, () => new Types.ObjectId());
  const enrollmentIds = Array.from({ length: maxStudents }, () => new Types.ObjectId());
  const batchId = new Types.ObjectId();
  const courseId = new Types.ObjectId();
  const chapterId = new Types.ObjectId();
  const problemId = new Types.ObjectId();
  const batchCourseId = new Types.ObjectId();
  const chapterAccessId = new Types.ObjectId();
  const synthetic: SyntheticData = { userIds, enrollmentIds, batchId, courseId, chapterId, problemId, batchCourseId, chapterAccessId };
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await User.insertMany(userIds.map((id, i) => ({
        _id: id,
        googleSub: `capacity-test:${runId}:${i}`,
        email: `capacity-test+${runId}.${i}@load-test.invalid`,
        role: 'STUDENT',
        fullName: `Capacity Test Student ${i + 1}`,
        rollNumber: crypto.randomBytes(5).toString('hex').toUpperCase(),
      })), { session });
      await Batch.create([{
        _id: batchId, name: `Temporary capacity test ${runId}`, description: 'Automatically removed after the production capacity test.',
        status: 'ACTIVE', createdBy,
      }], { session });
      await Course.create([{
        _id: courseId, title: `Temporary capacity test ${runId}`, description: 'Automatically removed after the production capacity test.',
        status: 'PUBLISHED', createdBy,
      }], { session });
      await Chapter.create([{
        _id: chapterId, courseId, title: 'Capacity test chapter', order: 0, status: 'ACTIVE',
      }], { session });
      await Problem.create([{
        _id: problemId, chapterId, courseId, title: 'Capacity test problem', url: 'https://example.invalid/capacity-test',
        slug: `capacity-test-${runId}`, difficulty: 'EASY', order: 0, status: 'ACTIVE',
      }], { session });
      await BatchCourse.create([{
        _id: batchCourseId, batchId, courseId, status: 'ACTIVE', assignedBy: createdBy,
      }], { session });
      await BatchChapterAccess.create([{
        _id: chapterAccessId, batchCourseId, chapterId, isVisible: true, studentAiEnabled: false,
      }], { session });
      await Enrollment.insertMany(userIds.map((studentId, i) => ({
        _id: enrollmentIds[i], studentId, batchId, status: 'ACTIVE', enrolledBy: createdBy,
      })), { session });
      const transitioned = await LoadTestRun.updateOne({ _id: runId, status: 'PREPARING' }, { $set: { synthetic, status: 'RUNNING', startedAt: new Date() } }, { session });
      if (transitioned.modifiedCount !== 1) throw new Error('Capacity test was stopped during setup');
    });
  } finally {
    await session.endSession();
  }
  return synthetic;
}

async function cleanupSyntheticData(synthetic: SyntheticData | undefined) {
  if (!synthetic) return 0;
  let deletedStudents = 0;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await Enrollment.deleteMany({ _id: { $in: synthetic.enrollmentIds } }, { session });
      const users = await User.deleteMany({ _id: { $in: synthetic.userIds }, role: 'STUDENT' }, { session });
      deletedStudents = users.deletedCount;
      await BatchChapterAccess.deleteOne({ _id: synthetic.chapterAccessId }, { session });
      await BatchCourse.deleteOne({ _id: synthetic.batchCourseId }, { session });
      await Problem.deleteOne({ _id: synthetic.problemId }, { session });
      await Chapter.deleteOne({ _id: synthetic.chapterId }, { session });
      await Course.deleteOne({ _id: synthetic.courseId }, { session });
      await Batch.deleteOne({ _id: synthetic.batchId }, { session });
    });
  } finally {
    await session.endSession();
  }
  clearBoardCache();
  return deletedStudents;
}

async function recoverInterruptedRuns() {
  const oldRuns = await LoadTestRun.find({ status: { $in: ['PREPARING', 'RUNNING', 'STOPPING', 'CLEANUP_FAILED'] } }).lean();
  let cleanupFailed = false;
  for (const run of oldRuns) {
    try {
      await cleanupSyntheticData(storedSyntheticData(run.synthetic));
      const terminalStatus: TerminalStatus = run.terminalStatus === 'STOPPED' ? 'STOPPED' : 'FAILED';
      await LoadTestRun.updateOne({ _id: run._id }, {
        $set: {
          status: terminalStatus, terminalStatus, cleanupCompleted: true, finishedAt: new Date(),
          failure: run.failure ?? 'Previous load-test process stopped unexpectedly; temporary test data was cleaned.',
        },
      });
    } catch (error) {
      cleanupFailed = true;
      log.error('interrupted capacity test cleanup failed', { runId: String(run._id), error });
      await LoadTestRun.updateOne({ _id: run._id }, {
        $set: {
          status: 'CLEANUP_FAILED',
          terminalStatus: run.terminalStatus ?? 'FAILED',
          finishedAt: new Date(),
          cleanupCompleted: false,
          failure: error instanceof Error ? error.message.slice(0, 500) : 'Interrupted capacity test cleanup failed',
        },
      });
    }
  }
  return !cleanupFailed;
}

export async function recoverInterruptedLoadTestsIfIdle() {
  if (running.size > 0) return;
  const interrupted = await LoadTestRun.exists({
    status: { $in: ['PREPARING', 'RUNNING', 'STOPPING'] },
  });
  if (!interrupted) return;
  const lease = await acquireLease(LEASE_KEY, LEASE_TTL_MS);
  if (!lease) return;
  try {
    await recoverInterruptedRuns();
  } finally {
    await releaseLease(lease);
  }
}

export async function beginProductionLoadTest(options: StartOptions) {
  if (!env.isProd) throw conflict('Production capacity tests can only run in production', 'LOAD_TEST_PRODUCTION_ONLY');
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw conflict('Could not determine the local API port', 'LOAD_TEST_PORT_UNAVAILABLE');
  const maxStudents = options.maxStudents ?? MAX_STUDENTS;
  const durationMs = options.durationMs ?? DURATION_MS;
  const targetMode = options.targetMode ?? 'local';
  const maxDurationMs = targetMode === 'external' ? MAX_EXTERNAL_HOLD_MS : DURATION_MS;
  if (!Number.isInteger(maxStudents) || maxStudents < 1 || maxStudents > MAX_STUDENTS ||
    !Number.isInteger(durationMs) || durationMs < 1_000 || durationMs > maxDurationMs) {
    throw conflict('Capacity-test bounds exceed the production safety limits', 'LOAD_TEST_LIMIT_EXCEEDED');
  }
  const targetBaseUrl = targetMode === 'external'
    ? await externalTargetUrl()
    : `http://127.0.0.1:${options.port}/api/v1`;
  const warmupMs = targetMode === 'external' ? EXTERNAL_WARMUP_MS : 0;
  const warmupStudents = targetMode === 'external' ? Math.min(maxStudents, EXTERNAL_WARMUP_STUDENTS) : 0;
  const remainingStudents = maxStudents - warmupStudents;
  const rampUpMs = targetMode === 'external'
    ? remainingStudents
      ? Math.min(MAX_RAMP_UP_MS, Math.ceil(remainingStudents / STUDENT_ARRIVAL_RATE_PER_SECOND * 1000))
      : 0
    : Math.min(
      MAX_RAMP_UP_MS,
      durationMs / 2,
      Math.ceil(maxStudents / STUDENT_ARRIVAL_RATE_PER_SECOND * 1000),
    );
  const lease = await acquireLease(LEASE_KEY, LEASE_TTL_MS);
  if (!lease) return null;
  try {
    if (!(await recoverInterruptedRuns())) {
      throw conflict('An interrupted capacity test still needs cleanup before another can start', 'LOAD_TEST_CLEANUP_REQUIRED');
    }
    const run = await LoadTestRun.create({
      createdBy: options.createdBy,
      status: 'PREPARING',
      maxStudents,
      durationSec: Math.round(durationMs / 1000),
      warmupSec: warmupMs / 1000,
      rampUpSec: Math.ceil(rampUpMs / 1000),
      targetMode,
      cleanupCompleted: false,
      metrics: emptyMetrics(),
    });
    const controller = new AbortController();
    running.set(String(run._id), controller);
    void executeRun(
      String(run._id), targetBaseUrl, targetMode === 'external', maxStudents, durationMs,
      warmupMs, warmupStudents, rampUpMs, lease, controller,
    ).catch(async (error) => {
      controller.abort();
      log.error('capacity test runner terminated unexpectedly', { runId: String(run._id), error });
      try {
        const current = await LoadTestRun.findById(run._id).lean();
        if (current && !current.cleanupCompleted) {
          const terminalStatus: TerminalStatus = current.stopRequested ? 'STOPPED' : 'FAILED';
          try {
            await cleanupSyntheticData(storedSyntheticData(current.synthetic));
            await LoadTestRun.updateOne({ _id: run._id }, {
              $set: {
                status: terminalStatus, terminalStatus, finishedAt: new Date(),
                failure: terminalStatus === 'FAILED' ? (error instanceof Error ? error.message.slice(0, 500) : 'Capacity test failed unexpectedly') : null,
                cleanupCompleted: true,
              },
            });
          } catch (cleanupError) {
            log.error('unexpected capacity test cleanup failed', { runId: String(run._id), error: cleanupError });
            await LoadTestRun.updateOne({ _id: run._id }, {
              $set: {
                status: 'CLEANUP_FAILED', terminalStatus, finishedAt: new Date(),
                failure: cleanupError instanceof Error ? cleanupError.message.slice(0, 500) : 'Synthetic data cleanup failed',
                cleanupCompleted: false,
              },
            });
          }
        }
      } catch (recoveryError) {
        log.error('unexpected capacity test recovery failed', { runId: String(run._id), error: recoveryError });
      } finally {
        running.delete(String(run._id));
        await releaseLease(lease).catch((releaseError) => log.error('capacity test lease release failed', { runId: String(run._id), error: releaseError }));
      }
    });
    return run;
  } catch (error) {
    await releaseLease(lease);
    throw error;
  }
}

async function executeRun(
  runId: string,
  targetBaseUrl: string,
  holdAfterRamp: boolean,
  maxStudents: number,
  durationMs: number,
  warmupMs: number,
  warmupStudents: number,
  rampUpMs: number,
  lease: Lease,
  controller: AbortController,
) {
  const signal = controller.signal;
  let startedAt = Date.now();
  let terminalStatus: TerminalStatus = 'SUCCEEDED';
  let stopReason: string | undefined;
  let failure: string | undefined;
  let synthetic: SyntheticData | undefined;
  const monitor = monitorEventLoopDelay({ resolution: 20 });
  monitor.enable();
  let cpuStart = process.cpuUsage();
  const endpointLatencies: Record<Endpoint, number[]> = { dashboard: [], courses: [], chapter: [], leaderboard: [] };
  const endpointFailures: Record<Endpoint, number> = { dashboard: 0, courses: 0, chapter: 0, leaderboard: 0 };
  const endpointTimeouts: Record<Endpoint, number> = { dashboard: 0, courses: 0, chapter: 0, leaderboard: 0 };
  const endpointRequestCounts: Record<Endpoint, number> = { dashboard: 0, courses: 0, chapter: 0, leaderboard: 0 };
  const state = {
    startedAt, requestCount: 0, failureCount: 0, statusCounts: {} as Record<string, number>,
    timeoutCount: 0,
    latencies: [] as number[],
    endpointLatencies, endpointFailures, endpointTimeouts, endpointRequestCounts,
    activeStudents: 0, peakActiveStudents: 0, inFlight: 0, peakInFlightRequests: 0,
    fullConcurrencyReached: false, fullConcurrencyReachedAt: null as number | null,
    steadyStateStartedAt: null as number | null, fullConcurrencyHoldSec: 0,
    plannedEndAt: 0,
    peakRssMb: 0, eventLoopP95Ms: null as number | null, cpuMs: 0,
    syntheticStudentsCreated: 0, syntheticStudentsDeleted: 0,
    replicaRequestCounts: {} as Record<string, number>,
    rateCapWaits: [] as number[],
    samples: [] as Metrics['samples'],
  };
  let nextRequestAt = Date.now();
  let abnormalSamples = 0;
  let previousRequestCount = 0;
  let previousLatencyCount = 0;
  let previousFailureCount = 0;
  let previousSampleAt = Date.now();

  const pace = async () => {
    if (signal.aborted) return false;
    const slot = Math.max(Date.now(), nextRequestAt);
    nextRequestAt = slot + 1000 / MAX_REQUESTS_PER_SECOND;
    state.rateCapWaits.push(slot - Date.now());
    await sleep(slot - Date.now(), signal);
    return !signal.aborted;
  };

  const request = async (endpoint: Endpoint, token: string, path: string) => {
    if (!(await pace())) return;
    const before = performance.now();
    state.inFlight++;
    state.peakInFlightRequests = Math.max(state.peakInFlightRequests, state.inFlight);
    state.requestCount++;
    state.endpointRequestCounts[endpoint]++;
    let status = 'NETWORK_ERROR';
    const requestController = new AbortController();
    const timeout = setTimeout(() => requestController.abort(), 8_000);
    const stopRequest = () => requestController.abort();
    signal.addEventListener('abort', stopRequest, { once: true });
    try {
      const response = await fetch(`${targetBaseUrl}${path}`, {
        headers: {
          cookie: `algora_session=${token}`,
          'x-capacity-test-run-id': runId,
        },
        redirect: 'error',
        signal: requestController.signal,
      });
      status = String(response.status);
      const replicaId = response.headers.get('x-railway-replica-id') ?? 'unknown';
      state.replicaRequestCounts[replicaId] = (state.replicaRequestCounts[replicaId] ?? 0) + 1;
      await response.arrayBuffer();
    } catch {
      status = signal.aborted ? 'ABORTED' : requestController.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR';
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', stopRequest);
      state.inFlight--;
      const elapsed = performance.now() - before;
      if (status !== 'ABORTED') {
        state.latencies.push(elapsed);
        state.endpointLatencies[endpoint].push(elapsed);
        state.statusCounts[status] = (state.statusCounts[status] ?? 0) + 1;
        if (status === 'TIMEOUT') {
          state.timeoutCount++;
          state.endpointTimeouts[endpoint]++;
        }
        if (Number(status) >= 400 || status === 'TIMEOUT' || status === 'NETWORK_ERROR') {
          state.failureCount++;
          state.endpointFailures[endpoint]++;
        }
      } else {
        state.statusCounts.ABORTED = (state.statusCounts.ABORTED ?? 0) + 1;
      }
    }
  };

  const monitorStop = setInterval(async () => {
    if (signal.aborted) return;
    try {
      const run = await LoadTestRun.findById(runId, 'stopRequested').lean();
      if (run?.stopRequested) controller.abort();
      await assertLease(lease);
    } catch (error) {
      log.error('capacity test lease or stop check failed', { runId, error });
      controller.abort();
    }
  }, 1000);
  monitorStop.unref();
  const renew = setInterval(() => {
    void renewLease(lease, LEASE_TTL_MS).then((ok) => { if (!ok) controller.abort(); }).catch((error) => {
      log.error('capacity test lease renewal failed', { runId, error });
      controller.abort();
    });
  }, 10_000);
  renew.unref();

  try {
    await assertLease(lease);
    synthetic = await seedSyntheticStudents(runId, String((await LoadTestRun.findById(runId).lean())!.createdBy), maxStudents);
    startedAt = Date.now();
    state.startedAt = startedAt;
    previousSampleAt = startedAt;
    cpuStart = process.cpuUsage();
    monitor.reset();
    state.syntheticStudentsCreated = synthetic.userIds.length;
    const users = await User.find({ _id: { $in: synthetic.userIds } }, '_id sessionVersion').sort({ _id: 1 }).lean();
    // Each synthetic student gets its own active session, exactly as a real sign-in would store it.
    const sessions = new Map(users.map((user) => [String(user._id), newSessionId()]));
    await User.bulkWrite(users.map((user) => ({ updateOne: { filter: { _id: user._id }, update: { $set: { activeSessionId: sessions.get(String(user._id)) } } } })));
    const batchCourseId = String(synthetic.batchCourseId);
    const chapterId = String(synthetic.chapterId);
    state.plannedEndAt = startedAt + (holdAfterRamp ? warmupMs + rampUpMs : 0) + durationMs;
    const workers = users.map((user, index) => {
      const token = signSession(String(user._id), user.sessionVersion ?? 0, sessions.get(String(user._id))!);
      const courseQuery = `?batchCourseId=${batchCourseId}`;
      const journey: Array<[Endpoint, string]> = [
        ['dashboard', '/student/dashboard'],
        ['courses', '/student/courses'],
        ['chapter', `/student/chapters/${chapterId}${courseQuery}`],
        ['leaderboard', `/student/leaderboard${courseQuery}`],
      ];
      if (index % 4 !== 0) journey.pop();
      const rampingStudents = maxStudents - warmupStudents;
      const arrivalDelayMs = holdAfterRamp
        ? index < warmupStudents
          ? 0
          : warmupMs + (rampingStudents > 1 ? (index - warmupStudents) * rampUpMs / (rampingStudents - 1) : 0)
        : users.length > 1 ? index * rampUpMs / (users.length - 1) : 0;
      return (async () => {
        await sleep(arrivalDelayMs, signal);
        if (signal.aborted) return;
        state.activeStudents++;
        state.peakActiveStudents = Math.max(state.peakActiveStudents, state.activeStudents);
        if (state.activeStudents === maxStudents && state.fullConcurrencyReachedAt === null) {
          state.fullConcurrencyReached = true;
          state.fullConcurrencyReachedAt = Date.now();
          if (holdAfterRamp) {
            state.steadyStateStartedAt = Math.max(state.fullConcurrencyReachedAt, startedAt + warmupMs);
            state.plannedEndAt = state.steadyStateStartedAt + durationMs;
          }
        }
        try {
          while (!signal.aborted && Date.now() < state.plannedEndAt) {
            for (let step = 0; step < journey.length; step++) {
              if (signal.aborted) break;
              const [endpoint, path] = journey[step];
              await request(endpoint, token, path);
              if (step < journey.length - 1) {
                await sleep(PAGE_THINK_TIME_MS + ((index + step) % 4) * PAGE_THINK_TIME_STEP_MS, signal);
              }
            }
            await sleep(SESSION_PAUSE_MS + (index % 5) * SESSION_PAUSE_STEP_MS, signal);
          }
        } finally {
          state.activeStudents--;
        }
      })();
    });

    while (!signal.aborted && Date.now() < state.plannedEndAt) {
      const remainingMs = state.plannedEndAt - Date.now();
      await sleep(Math.min(5_000, remainingMs), signal);
      if (signal.aborted) break;
      state.eventLoopP95Ms = Math.round(monitor.percentile(95) / 1e6);
      const cpu = process.cpuUsage(cpuStart);
      state.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
      state.peakRssMb = Math.max(state.peakRssMb, Math.round(process.memoryUsage().rss / 1024 / 1024));
      const now = Date.now();
      const intervalRequests = state.requestCount - previousRequestCount;
      const intervalFailures = state.failureCount - previousFailureCount;
      const intervalLatencies = state.latencies.slice(previousLatencyCount);
      const elapsedSec = Math.max(0.001, (now - previousSampleAt) / 1000);
      const intervalP95 = samplePercentile(intervalLatencies, 95);
      state.samples.push({
        atSec: Math.round((now - startedAt) / 1000),
        activeStudents: state.activeStudents,
        requests: state.requestCount,
        failures: state.failureCount,
        intervalRps: Math.round(intervalRequests / elapsedSec * 100) / 100,
        p95Ms: intervalP95,
        rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      });
      await LoadTestRun.updateOne({ _id: runId }, { $set: { metrics: metricsSnapshot(state), samples: state.samples } });
      const errorThresholdExceeded = intervalRequests > 0 && intervalFailures / intervalRequests > ERROR_RATE_LIMIT;
      const latencyThresholdExceeded = intervalP95 !== null && intervalP95 > LATENCY_LIMIT_MS;
      abnormalSamples = errorThresholdExceeded || latencyThresholdExceeded ? abnormalSamples + 1 : 0;
      if (abnormalSamples >= 2) {
        stopReason = 'SAFETY_THRESHOLD';
        terminalStatus = 'STOPPED';
        controller.abort();
      }
      previousRequestCount = state.requestCount;
      previousFailureCount = state.failureCount;
      previousLatencyCount = state.latencies.length;
      previousSampleAt = now;
      if (now >= state.plannedEndAt) break;
    }
    if (signal.aborted && !stopReason) {
      const current = await LoadTestRun.findById(runId, 'stopRequested').lean();
      if (current?.stopRequested) {
        terminalStatus = 'STOPPED';
        stopReason = 'ADMIN_STOPPED';
      } else if (lease.lost) {
        terminalStatus = 'FAILED';
        failure = 'Capacity test stopped after losing its coordination lease.';
      }
    }
    controller.abort();
    await Promise.all(workers);
    state.eventLoopP95Ms = Math.round(monitor.percentile(95) / 1e6);
    const cpu = process.cpuUsage(cpuStart);
    state.cpuMs = Math.round((cpu.user + cpu.system) / 1000);
    state.peakRssMb = Math.max(state.peakRssMb, Math.round(process.memoryUsage().rss / 1024 / 1024));
    await LoadTestRun.updateOne({ _id: runId }, { $set: { metrics: metricsSnapshot(state), samples: state.samples } });
  } catch (error) {
    const stopped = await LoadTestRun.findById(runId, 'stopRequested').lean().catch(() => null);
    terminalStatus = stopped?.stopRequested ? 'STOPPED' : 'FAILED';
    stopReason = stopped?.stopRequested ? 'ADMIN_STOPPED' : stopReason;
    failure = terminalStatus === 'FAILED' ? (error instanceof Error ? error.message.slice(0, 500) : 'Capacity test failed') : undefined;
    controller.abort();
    log.error('production capacity test failed', { runId, error });
  } finally {
    clearInterval(monitorStop);
    monitor.disable();
    try {
      const holdStartedAt = state.steadyStateStartedAt ?? state.fullConcurrencyReachedAt;
      state.fullConcurrencyHoldSec = holdStartedAt
        ? Math.max(0, Math.floor((Math.min(Date.now(), state.plannedEndAt) - holdStartedAt) / 1000))
        : 0;
      const current = await LoadTestRun.findById(runId).lean();
      state.syntheticStudentsDeleted = await cleanupSyntheticData(storedSyntheticData(current?.synthetic) ?? synthetic);
      await LoadTestRun.updateOne({ _id: runId }, {
        $set: {
          status: terminalStatus,
          terminalStatus,
          finishedAt: new Date(),
          stopReason,
          failure,
          cleanupCompleted: true,
          metrics: metricsSnapshot(state),
          samples: state.samples,
        },
      });
    } catch (error) {
      log.error('production capacity test cleanup failed', { runId, error });
      await LoadTestRun.updateOne({ _id: runId }, {
        $set: {
          status: 'CLEANUP_FAILED',
          terminalStatus,
          finishedAt: new Date(),
          stopReason,
          failure: error instanceof Error ? error.message.slice(0, 500) : 'Synthetic data cleanup failed',
          cleanupCompleted: false,
          metrics: metricsSnapshot(state),
          samples: state.samples,
        },
      });
    } finally {
      running.delete(runId);
      clearInterval(renew);
      await releaseLease(lease).catch((error) => log.error('capacity test lease release failed', { runId, error }));
    }
  }
}

export async function requestLoadTestStop(runId: string) {
  const run = await LoadTestRun.findOneAndUpdate(
    { _id: runId, status: { $in: ['PREPARING', 'RUNNING'] } },
    { $set: { status: 'STOPPING', stopRequested: true, stopReason: 'ADMIN_STOPPED' } },
    { returnDocument: 'after' },
  ).lean();
  running.get(runId)?.abort();
  return run;
}

export async function retryLoadTestCleanup(runId: string) {
  const lease = await acquireLease(LEASE_KEY, LEASE_TTL_MS);
  if (!lease) return { kind: 'BUSY' as const };
  try {
    const run = await LoadTestRun.findById(runId).lean();
    if (!run) return { kind: 'NOT_FOUND' as const };
    if (run.cleanupCompleted) return { kind: 'ALREADY_CLEAN' as const };
    await cleanupSyntheticData(storedSyntheticData(run.synthetic));
    const status = (run.terminalStatus as TerminalStatus | undefined) ?? 'FAILED';
    await LoadTestRun.updateOne({ _id: runId }, { $set: { status, cleanupCompleted: true, failure: run.failure ?? null } });
    return { kind: 'CLEANED' as const };
  } finally {
    await releaseLease(lease);
  }
}

export function publicLoadTestRun(run: any) {
  const metrics = { ...emptyMetrics(), ...(run.metrics ?? {}) };
  metrics.endpointStats = Object.fromEntries(ENDPOINTS.map((endpoint) => [
    endpoint,
    { ...emptyMetrics().endpointStats[endpoint], ...(metrics.endpointStats?.[endpoint] ?? {}) },
  ]));
  return {
    id: String(run._id),
    status: run.status,
    targetMode: run.targetMode ?? 'local',
    maxStudents: run.maxStudents,
    durationSec: run.durationSec,
    warmupSec: run.warmupSec ?? 0,
    rampUpSec: run.rampUpSec ?? 0,
    createdAt: run.createdAt,
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    stopReason: run.stopReason ?? null,
    failure: run.failure ?? null,
    cleanupCompleted: run.cleanupCompleted,
    metrics,
    samples: run.samples ?? [],
  };
}
