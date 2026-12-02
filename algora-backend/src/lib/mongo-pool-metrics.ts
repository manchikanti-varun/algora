import mongoose from 'mongoose';

type MongoClient = ReturnType<typeof mongoose.connection.getClient>;
type CheckoutSample = { at: number; durationMs: number; failed: boolean };

const WINDOW_MS = 5 * 60_000;
const MAX_SAMPLES = 20_000;
const samples: CheckoutSample[] = [];
let observedClient: MongoClient | null = null;

export function observeMongoPool(client: MongoClient) {
  if (observedClient === client) return;
  observedClient = client;
  client.on('connectionCheckedOut', (event) => record(event.durationMS, false));
  client.on('connectionCheckOutFailed', (event) => record(event.durationMS, true));
}

function prune(now: number) {
  const cutoff = now - WINDOW_MS;
  while (samples.length && samples[0].at < cutoff) samples.shift();
}

function record(durationMs: number, failed: boolean) {
  const now = Date.now();
  prune(now);
  if (samples.length >= MAX_SAMPLES) samples.shift();
  samples.push({ at: now, durationMs, failed });
}

export function mongoPoolMetrics(now = Date.now()) {
  prune(now);
  const waits = samples.map((sample) => sample.durationMs).sort((a, b) => a - b);
  const percentile = (fraction: number) => waits.length
    ? Math.round(waits[Math.min(waits.length - 1, Math.ceil(waits.length * fraction) - 1)] * 10) / 10
    : null;

  return {
    windowSec: WINDOW_MS / 1000,
    checkoutCount: samples.filter((sample) => !sample.failed).length,
    failedCheckoutCount: samples.filter((sample) => sample.failed).length,
    p50WaitMs: percentile(0.5),
    p95WaitMs: percentile(0.95),
    maxWaitMs: waits.length ? Math.round(waits[waits.length - 1] * 10) / 10 : null,
  };
}
