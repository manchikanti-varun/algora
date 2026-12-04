'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, cachedApiValue, errorMessage } from '@/lib/api';
interface Result<T> { path: string; view: string; data: T | null; error: string | null; loading: boolean }
/**
 * `keep` keeps the results on screen while a new request for the same view loads (filters, pages, sort, refresh after a
 * sync), so a table updates in place instead of flashing to a skeleton. `true` means "same endpoint, different query";
 * a string names the view explicitly. A different entity (another student, course or chapter) never shows old data.
 */
export interface UseApiOptions { keep?: boolean | string }
const viewOf = (path: string, keep: boolean | string | undefined) =>
  typeof keep === 'string' ? `k:${keep}` : keep ? `p:${path.split('?')[0]}` : `u:${path}`;
/** Keep cached content during a same-route refresh and isolate results by URL. Only the latest request updates the view. */
export function useApi<T>(path: string | null, options: UseApiOptions = {}) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const sequence = useRef(0);
  // The read this hook is waiting for. Superseded or abandoned reads are cancelled, not just ignored.
  const inFlight = useRef<AbortController | null>(null);
  // Verify current chapter access and account state on every fresh visit.
  const cache = !!path && !path.startsWith('/student/');
  const view = path ? viewOf(path, options.keep) : '';
  const reload = useCallback(async () => {
    if (!path) return;
    const id = ++sequence.current;
    setResult((previous) => ({
      path, view,
      data: previous?.path === path || previous?.view === view ? previous.data : (cache ? cachedApiValue<T>(path) ?? null : null),
      error: null, loading: true,
    }));
    const controller = new AbortController();
    const previous = inFlight.current;
    inFlight.current = controller;
    const request = api<T>(path, { cache, signal: controller.signal });
    // Cancel after joining, so a refresh of the same path reuses the shared in-flight request instead of restarting it.
    previous?.abort();
    try {
      const data = await request;
      if (id === sequence.current) setResult({ path, view, data, error: null, loading: false });
    } catch (error) {
      if (id === sequence.current) setResult({ path, view, data: null, error: errorMessage(error), loading: false });
    }
  }, [path, view, cache]);
  const invalidate = useCallback(() => { sequence.current++; inFlight.current?.abort(); inFlight.current = null; }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
    return invalidate;
  }, [reload, invalidate]);
  const setData = useCallback((data: T | null | ((old: T | null) => T | null)) => {
    if (!path) return;
    setResult((old) => ({ path, view, data: typeof data === 'function' ? (data as (old: T | null) => T | null)(old?.path === path ? old.data : null) : data, error: null, loading: false }));
  }, [path, view]);
  // Before the effect for a new path runs, the previous result may still belong to the same view: show it rather than nothing.
  const current = result && (result.path === path || (result.view === view && !!path)) ? result : null;
  const data = current ? current.data : (path && cache ? cachedApiValue<T>(path) ?? null : null);
  const loading = current ? current.loading || current.path !== path : !!path;
  return { data, error: current?.path === path ? current.error : null, loading, updating: loading && data !== null, reload, setData };
}
/** Debounced value for search inputs. */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
