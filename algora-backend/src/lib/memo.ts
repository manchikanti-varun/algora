/**
 * Small per-process TTL cache for shared, non-student-specific reads. Concurrent misses for the same key share one promise,
 * failures are not cached, and the oldest entry is evicted past maxEntries. ALGORA_STUDENT_CACHE=off bypasses it.
 *
 * `refreshAheadMs` (optional, must be below ttlMs): once an entry is older than this, the next read still gets the cached
 * value immediately and starts ONE background reload. Under steady traffic the entry is replaced before it expires, so no
 * request waits for a reload, and no served value is older than ttlMs. After a quiet period longer than ttlMs the entry has
 * expired and the next read loads fresh data and waits for it, so an old value is never served to a returning user.
 * clear() also cancels reloads that are already running, so a reload that started before a write cannot put old data back.
 */
export function createMemo<T>(ttlMs: number, maxEntries = 500, options: { refreshAheadMs?: number } = {}) {
  interface Entry { at: number; value: Promise<T>; reloading?: boolean }
  const entries = new Map<string, Entry>();
  let generation = 0;
  const refreshAhead = options.refreshAheadMs && options.refreshAheadMs < ttlMs ? options.refreshAheadMs : null;
  function reload(key: string, entry: Entry, load: () => Promise<T>) {
    entry.reloading = true;
    const started = generation;
    load().then((value) => {
      // Replace the entry only if nothing cleared or replaced it while this reload was running.
      if (started === generation && entries.get(key) === entry) entries.set(key, { at: Date.now(), value: Promise.resolve(value) });
    }, () => { /* keep serving the current value until it expires; the next read after that surfaces the error */ })
      .finally(() => { entry.reloading = false; });
  }
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      if (process.env.ALGORA_STUDENT_CACHE === 'off') return load();
      const hit = entries.get(key);
      if (hit) {
        const age = Date.now() - hit.at;
        if (age < ttlMs) {
          if (refreshAhead !== null && age >= refreshAhead && !hit.reloading) reload(key, hit, load);
          return hit.value;
        }
      }
      const value = load().catch((error) => {
        if (entries.get(key)?.value === value) entries.delete(key);
        throw error;
      });
      entries.delete(key);
      entries.set(key, { at: Date.now(), value });
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value!);
      return value;
    },
    clear() { generation++; entries.clear(); },
  };
}
