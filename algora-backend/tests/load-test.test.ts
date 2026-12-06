import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { Batch, LoadTestRun, User } from '../src/models';
import { beginProductionLoadTest, externalLoadTestBlocker, recoverInterruptedLoadTestsIfIdle, requestLoadTestStop } from '../src/modules/admin/load-test.service';
import { rawSettings, saveSettings } from '../src/modules/leetcode/integration-settings';
import { app, login, resetDb, startDb, stopDb, tok } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
const originalIsProd = env.isProd;
const originalExternalUrl = env.LOAD_TEST_EXTERNAL_API_URL;
const originalSyncEnabled = env.LEETCODE_SYNC_ENABLED;
const originalReplicaId = process.env.RAILWAY_REPLICA_ID;
beforeEach(async () => {
  await resetDb();
  (env as any).isProd = true;
});
afterEach(() => {
  (env as any).isProd = originalIsProd;
  env.LOAD_TEST_EXTERNAL_API_URL = originalExternalUrl;
  env.LEETCODE_SYNC_ENABLED = originalSyncEnabled;
  if (originalReplicaId === undefined) delete process.env.RAILWAY_REPLICA_ID;
  else process.env.RAILWAY_REPLICA_ID = originalReplicaId;
});

async function waitForTerminalStatus(runId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const run = await LoadTestRun.findById(runId).lean();
    if (run && ['SUCCEEDED', 'STOPPED', 'FAILED', 'CLEANUP_FAILED'].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Capacity test did not finish before timeout');
}

describe('production capacity test', () => {
  it('gradually ramps student arrivals instead of starting the whole cohort together', async () => {
    const adminLogin = await login(tok('capacity-ramp-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
    expect(adminLogin.res.status).toBe(200);
    const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean();
    const arrivals: number[] = [];
    const testApp = express();
    testApp.use('/api/v1', (_req, res) => {
      arrivals.push(Date.now());
      res.sendStatus(200);
    });
    const server = testApp.listen(0);
    await once(server, 'listening');
    try {
      const port = (server.address() as AddressInfo).port;
      const run = await beginProductionLoadTest({
        createdBy: String(admin!._id), port, maxStudents: 3, durationMs: 2_000,
      });
      expect(run).not.toBeNull();
      const finished = await waitForTerminalStatus(String(run!._id));
      expect(finished.status).toBe('SUCCEEDED');
      expect(arrivals).toHaveLength(3);
      expect(Math.max(...arrivals) - Math.min(...arrivals)).toBeGreaterThanOrEqual(400);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('exposes app-side system health only to Super Admins', async () => {
    const adminLogin = await login(tok('system-health-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
    const health = await adminLogin.call('get', '/leetcode/integration/system-health');
    expect(health.status).toBe(200);
    expect(health.body.database).toMatchObject({ state: 'CONNECTED', pingError: null });
    expect(health.body.database.pingMs).toEqual(expect.any(Number));
    expect(health.body.database.pool).toMatchObject({
      windowSec: 300,
      checkoutCount: expect.any(Number),
      failedCheckoutCount: expect.any(Number),
    });
    expect(health.body.database.pool.p95WaitMs).toEqual(expect.any(Number));
    expect(health.body.database.commands.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ operation: 'ping', count: expect.any(Number), p95Ms: expect.any(Number) }),
    ]));
    expect(health.body.process.rssMb).toEqual(expect.any(Number));

    await User.create({
      googleSub: 'system-health-student', email: 'system-health@example.com', role: 'STUDENT',
      fullName: 'System Health Student', rollNumber: 'R000000002',
    });
    const studentLogin = await login(tok('system-health-student', 'system-health@example.com', 'Student'));
    expect((await studentLogin.call('get', '/leetcode/integration/system-health')).status).toBe(403);
  });

  it('sends bounded student traffic, retains metrics, and removes only its synthetic records', async () => {
    const adminLogin = await login(tok('capacity-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
    expect(adminLogin.res.status).toBe(200);
    const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean();
    const ordinary = await User.create({
      googleSub: 'ordinary-student', email: 'ordinary@example.com', role: 'STUDENT',
      fullName: 'Ordinary Student', rollNumber: 'R000000001',
    });

    const server = app.listen(0);
    await once(server, 'listening');
    try {
      const port = (server.address() as AddressInfo).port;
      const run = await beginProductionLoadTest({
        createdBy: String(admin!._id), port, maxStudents: 2, durationMs: 5_500,
      });
      expect(run).not.toBeNull();
      const finished = await waitForTerminalStatus(String(run!._id));
      expect(finished.status).toBe('SUCCEEDED');
      expect(finished.cleanupCompleted).toBe(true);
      expect(finished.metrics.requestCount).toBeGreaterThan(0);
      expect(finished.metrics.endpointStats.dashboard.requests).toBeGreaterThan(0);
      expect(finished.samples.length).toBeGreaterThan(0);
      expect(finished.metrics.syntheticStudentsCreated).toBe(2);
      expect(finished.metrics.syntheticStudentsDeleted).toBe(2);
      expect(await User.countDocuments({ googleSub: /^capacity-test:/ })).toBe(0);
      expect(await User.findById(ordinary._id)).not.toBeNull();
      expect(await Batch.countDocuments({ name: /^Temporary capacity test/ })).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('sends external-mode requests through the configured public target and counts the serving replica', async () => {
    env.LEETCODE_SYNC_ENABLED = false;
    process.env.RAILWAY_REPLICA_ID = 'test-replica';
    const server = app.listen(0);
    await once(server, 'listening');
    try {
      const port = (server.address() as AddressInfo).port;
      env.LOAD_TEST_EXTERNAL_API_URL = `http://127.0.0.1:${port}/api/v1`;
      const adminLogin = await login(tok('external-capacity-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
      expect(adminLogin.res.status).toBe(200);
      const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean();
      const run = await beginProductionLoadTest({
        createdBy: String(admin!._id), port, maxStudents: 3, durationMs: 2_000, targetMode: 'external',
      });
      expect(run).not.toBeNull();
      const finished = await waitForTerminalStatus(String(run!._id), 60_000);
      expect(finished.status).toBe('SUCCEEDED');
      expect(finished.targetMode).toBe('external');
      expect(finished.warmupSec).toBe(30);
      expect(finished.rampUpSec).toBe(0);
      expect(finished.metrics.requestCount).toBeGreaterThan(0);
      expect(finished.metrics.replicaRequestCounts['test-replica']).toBe(finished.metrics.requestCount);
      expect(finished.metrics.rateCapLimitRps).toBe(20);
      expect(finished.metrics.rateCapWaitMaxMs).not.toBeNull();
      expect(finished.metrics.failureCount).toBe(0);
      expect(finished.metrics.fullConcurrencyReached).toBe(true);
      expect(finished.metrics.fullConcurrencyHoldSec).toBeGreaterThanOrEqual(1);
      expect(finished.cleanupCompleted).toBe(true);
      expect(await User.countDocuments({ googleSub: /^capacity-test:/ })).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }, 60_000);

  it('blocks external tests while LeetCode sync is enabled', async () => {
    env.LOAD_TEST_EXTERNAL_API_URL = 'https://api.example.test/api/v1';
    env.LEETCODE_SYNC_ENABLED = true;
    await expect(beginProductionLoadTest({
      createdBy: 'unused', port: 1234, maxStudents: 1, durationMs: 1_000, targetMode: 'external',
    })).rejects.toMatchObject({ code: 'LOAD_TEST_SYNC_ENABLED' });
    expect(await LoadTestRun.countDocuments()).toBe(0);
  });
  it('allows an external test once the Super Admin pauses synchronization, without changing any environment variable', async () => {
    env.LOAD_TEST_EXTERNAL_API_URL = 'https://api.example.test/api/v1';
    env.LEETCODE_SYNC_ENABLED = true;
    expect(await externalLoadTestBlocker()).toMatch(/Pause LeetCode synchronization/);
    await saveSettings({ ...(await rawSettings()), paused: true }, null);
    expect(await externalLoadTestBlocker()).toBeNull();
    await saveSettings({ ...(await rawSettings()), paused: false }, null);
    expect(await externalLoadTestBlocker()).toMatch(/Pause LeetCode synchronization/);
  });
  it('derives the public URL from the Railway domain when no URL variable is set', async () => {
    env.LOAD_TEST_EXTERNAL_API_URL = undefined;
    env.LEETCODE_SYNC_ENABLED = false;
    const domain = process.env.RAILWAY_PUBLIC_DOMAIN;
    delete process.env.RAILWAY_PUBLIC_DOMAIN;
    expect(await externalLoadTestBlocker()).toMatch(/public URL of this Railway service/);
    process.env.RAILWAY_PUBLIC_DOMAIN = 'algora-api.up.railway.app';
    try { expect(await externalLoadTestBlocker()).toBeNull(); } finally { if (domain === undefined) delete process.env.RAILWAY_PUBLIC_DOMAIN; else process.env.RAILWAY_PUBLIC_DOMAIN = domain; }
  });
  it('honors an administrator stop and cleans up created records', async () => {
    const adminLogin = await login(tok('capacity-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
    expect(adminLogin.res.status).toBe(200);
    const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean();
    const server = app.listen(0);
    await once(server, 'listening');
    try {
      const port = (server.address() as AddressInfo).port;
      const run = await beginProductionLoadTest({
        createdBy: String(admin!._id), port, maxStudents: 1, durationMs: 120_000,
      });
      expect(run).not.toBeNull();
      const deadline = Date.now() + 10_000;
      let runningRun = await LoadTestRun.findById(run!._id).lean();
      while (runningRun?.status !== 'RUNNING' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        runningRun = await LoadTestRun.findById(run!._id).lean();
      }
      expect(runningRun?.status).toBe('RUNNING');
      expect(await User.countDocuments({ googleSub: /^capacity-test:/ })).toBe(1);
      const stopped = await requestLoadTestStop(String(run!._id));
      expect(stopped?.stopRequested).toBe(true);
      const finished = await waitForTerminalStatus(String(run!._id));
      expect(finished.status).toBe('STOPPED');
      expect(finished.cleanupCompleted).toBe(true);
      expect(await User.countDocuments({ googleSub: /^capacity-test:/ })).toBe(0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('recovers interrupted setup records once the run lease is idle', async () => {
    const adminLogin = await login(tok('capacity-admin', env.SUPER_ADMIN_EMAIL, 'Admin'));
    expect(adminLogin.res.status).toBe(200);
    const admin = await User.findOne({ role: 'SUPER_ADMIN' }).lean();
    const stale = await LoadTestRun.create({
      createdBy: admin!._id, status: 'PREPARING', maxStudents: 300, durationSec: 120,
      cleanupCompleted: false,
    });
    await recoverInterruptedLoadTestsIfIdle();
    const recovered = await LoadTestRun.findById(stale._id).lean();
    expect(recovered?.status).toBe('FAILED');
    expect(recovered?.cleanupCompleted).toBe(true);
  });

  it('rejects tests outside production and requests exceeding the fixed limits', async () => {
    (env as any).isProd = false;
    await expect(beginProductionLoadTest({ createdBy: 'unused', port: 1234, maxStudents: 1, durationMs: 1_000 }))
      .rejects.toMatchObject({ code: 'LOAD_TEST_PRODUCTION_ONLY' });
    (env as any).isProd = true;
    await expect(beginProductionLoadTest({ createdBy: 'unused', port: 1234, maxStudents: 301, durationMs: 1_000 }))
      .rejects.toMatchObject({ code: 'LOAD_TEST_LIMIT_EXCEEDED' });
    expect(await LoadTestRun.countDocuments()).toBe(0);
  });
});
