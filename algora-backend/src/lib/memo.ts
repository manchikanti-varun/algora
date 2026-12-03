/**
 * Small per-process TTL cache for shared, non-student-specific reads. Concurrent misses for the same key share one promise,
 * failures are not cached, and the oldest entry is evicted past maxEntries. ALGORA_STUDENT_CACHE=off bypasses it.
 */
export function createMemo<T>(ttlMs: number, maxEntries = 500) {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      if (process.env.ALGORA_STUDENT_CACHE === 'off') return load();
      const hit = entries.get(key);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value;
      const value = load().catch((error) => {
        if (entries.get(key)?.value === value) entries.delete(key);
        throw error;
      });
      entries.delete(key);
      entries.set(key, { at: Date.now(), value });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
      return value;
    },
    clear() { entries.clear(); },
  };
}
