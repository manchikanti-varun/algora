import { performance } from 'node:perf_hooks';

export type RequestTimings = Record<string, number>;

export async function measureRequestPart<T>(
  timings: RequestTimings | undefined,
  name: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (!timings) return operation();
  const started = performance.now();
  try {
    return await operation();
  } finally {
    timings[name] = Math.round((performance.now() - started) * 10) / 10;
  }
}
