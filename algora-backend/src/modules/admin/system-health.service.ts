import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { log } from '../../lib/logger';
import { mongoCommandMetrics, observeMongoCommands } from '../../lib/mongo-command-metrics';
import { mongoPoolMetrics, observeMongoPool } from '../../lib/mongo-pool-metrics';

const connectionStates: Record<number, string> = {
  0: 'DISCONNECTED',
  1: 'CONNECTED',
  2: 'CONNECTING',
  3: 'DISCONNECTING',
};

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024 * 10) / 10;

export async function systemHealth() {
  const connection = mongoose.connection;
  const memory = process.memoryUsage();
  let pingMs: number | null = null;
  let pingError: string | null = null;

  if (connection.readyState === 1 && connection.db) {
    const client = connection.getClient();
    observeMongoPool(client);
    observeMongoCommands(client);
    const started = performance.now();
    try {
      await connection.db.admin().ping();
      pingMs = Math.round((performance.now() - started) * 10) / 10;
    } catch (error) {
      log.warn('system health MongoDB ping failed', { error });
      pingError = error instanceof Error ? error.name : 'MongoDB ping failed';
    }
  }

  const client = connection.readyState === 1 ? connection.getClient() : null;
  return {
    checkedAt: new Date(),
    database: {
      state: connectionStates[connection.readyState] ?? 'UNKNOWN',
      pingMs,
      pingError,
      maxPoolSize: client?.options.maxPoolSize ?? null,
      pool: mongoPoolMetrics(),
      commands: mongoCommandMetrics(),
    },
    process: {
      uptimeSec: Math.round(process.uptime()),
      rssMb: mb(memory.rss),
      heapUsedMb: mb(memory.heapUsed),
      heapTotalMb: mb(memory.heapTotal),
    },
  };
}
