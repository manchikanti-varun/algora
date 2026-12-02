import mongoose from 'mongoose';

type MongoClient = ReturnType<typeof mongoose.connection.getClient>;
type PendingCommand = { operation: string };
type CommandSample = { at: number; durationMs: number; failed: boolean; operation: string };

const WINDOW_MS = 5 * 60_000;
const MAX_SAMPLES = 20_000;
const MAX_PENDING = 10_000;
const pending = new Map<number, PendingCommand>();
const samples: CommandSample[] = [];
let observedClient: MongoClient | null = null;

export function observeMongoCommands(client: MongoClient) {
  if (observedClient === client) return;
  observedClient = client;
  client.on('commandStarted', (event) => {
    const target = event.command[event.commandName];
    const operation = typeof target === 'string' ? `${event.commandName}:${target}` : event.commandName;
    if (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) pending.delete(oldest);
    }
    pending.set(event.requestId, { operation });
  });
  client.on('commandSucceeded', (event) => complete(event.requestId, event.commandName, event.duration, false));
  client.on('commandFailed', (event) => complete(event.requestId, event.commandName, event.duration, true));
}

function prune(now: number) {
  const cutoff = now - WINDOW_MS;
  while (samples.length && samples[0].at < cutoff) samples.shift();
}

function complete(requestId: number, commandName: string, durationMs: number, failed: boolean) {
  const { operation } = pending.get(requestId) ?? { operation: commandName };
  pending.delete(requestId);
  const now = Date.now();
  prune(now);
  if (samples.length >= MAX_SAMPLES) samples.shift();
  samples.push({ at: now, durationMs, failed, operation });
}

export function mongoCommandMetrics(now = Date.now()) {
  prune(now);
  const grouped = new Map<string, CommandSample[]>();
  for (const sample of samples) {
    const group = grouped.get(sample.operation) ?? [];
    group.push(sample);
    grouped.set(sample.operation, group);
  }

  const operations = [...grouped].map(([operation, entries]) => {
    const durations = entries.map((entry) => entry.durationMs).sort((a, b) => a - b);
    const percentile = (fraction: number) =>
      Math.round(durations[Math.min(durations.length - 1, Math.ceil(durations.length * fraction) - 1)] * 10) / 10;
    return {
      operation,
      count: entries.length,
      failedCount: entries.filter((entry) => entry.failed).length,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      maxMs: Math.round(durations[durations.length - 1] * 10) / 10,
    };
  }).sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count).slice(0, 10);

  return { windowSec: WINDOW_MS / 1000, operations };
}
