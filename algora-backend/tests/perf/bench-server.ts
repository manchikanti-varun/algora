/**
 * PERFORMANCE HARNESS ONLY (never imported by src/). One API replica: the real src/server.ts startup, with Google sign-in and the
 * LeetCode provider stubbed, against the MONGODB_URI given by bench.mjs. Adds two measurement aids outside the app:
 *  - a Server-Timing header built from the per-request timings the routes already record, and
 *  - a control port (PORT + 1000) that reports how many data commands this process has sent to MongoDB.
 */
import http from 'node:http';
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import mongoose from 'mongoose';
(OAuth2Client.prototype as any).verifyIdToken = async ({ idToken }: { idToken: string }) => {
  const [p, sub, email, name] = idToken.split('|');
  if (p !== 'tok') throw new Error('bad');
  return { getPayload: () => ({ sub, email, email_verified: true, name }) };
};
const port = Number(process.env.PORT);
Object.assign(process.env, {
  NODE_ENV: 'development', GOOGLE_CLIENT_ID: 'bench', SUPER_ADMIN_EMAIL: 'admin@example.com', SESSION_SECRET: 'b'.repeat(40),
  FRONTEND_URL: process.env.BENCH_FRONTEND_URL ?? 'http://localhost:3000', ALLOW_LOCAL_MONGODB: 'true', LOG_LEVEL: 'warn',
  LEETCODE_SYNC_ENABLED: 'true', LEETCODE_MOCK_ENABLED: 'true', LEETCODE_PROVIDER_PRIORITY: 'mock', LEETCODE_STUDENT_COOLDOWN_SEC: '10', LEETCODE_SCHEDULER_ENABLED: 'false',
});
// Server-Timing from the timings the student routes record (dashboard.*, chapter.*, leaderboard.*, courses.*).
const originalJson = express.response.json;
express.response.json = function patched(this: express.Response, body: unknown) {
  const timings = this.locals.requestTimings as Record<string, number> | undefined;
  if (timings && !this.headersSent) this.setHeader('server-timing', Object.entries(timings).map(([k, v]) => `${k.replace(/[^\w.-]/g, '_')};dur=${v}`).join(', '));
  return originalJson.call(this, body);
} as typeof originalJson;
(async () => {
  const { MockProvider } = await import('../../src/modules/leetcode/providers/mock.provider.js');
  const { setProviderForTests } = await import('../../src/modules/leetcode/providers/provider.registry.js');
  const mock = new MockProvider(); mock.latencyMs = 150;
  setProviderForTests(mock);
  await import('../../src/server.js');
  const { workerStep } = await import('../../src/modules/leetcode/sync-queue.js');
  const inFlight = new Set<Promise<unknown>>();
  let busy = false;
  setInterval(async () => { if (busy) return; busy = true; try { await workerStep(inFlight); } catch { /* next tick */ } finally { busy = false; } }, 500);
  let commands = 0;
  const DATA = new Set(['find', 'aggregate', 'update', 'insert', 'delete', 'findAndModify', 'count', 'distinct', 'getMore', 'commitTransaction']);
  while (mongoose.connection.readyState !== 1) await new Promise((r) => setTimeout(r, 100));
  const trace: string[] = [];
  mongoose.connection.getClient().on('commandStarted', (e) => {
    if (!DATA.has(e.commandName)) return;
    commands++;
    if (trace.length < 400) trace.push(`${e.commandName}:${String(e.command[e.commandName])}`);
  });
  http.createServer((req, res) => {
    if (req.url === '/reset') { trace.length = 0; return void res.end('{}'); }
    res.end(JSON.stringify(req.url === '/trace' ? { trace } : { commands }));
  }).listen(port + 1000, '127.0.0.1');
})();
