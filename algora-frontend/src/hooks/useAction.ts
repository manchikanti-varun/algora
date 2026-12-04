'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage, isUnconfirmed } from '@/lib/api';
/**
 * State for user actions (save, publish, submit, delete, download) on one page or component.
 * - Each action has a key. A synchronous guard drops repeat clicks of the same key while it is pending, even before React
 *   re-renders. Different keys run independently, so unrelated controls stay usable.
 * - `isPending(key)` lets only the clicked control show progress.
 * - The last error stays until the next attempt. A write whose outcome is unknown (timeout, dropped connection) is
 *   `unconfirmed`: if `verify` is given it runs once, using an existing read, to learn the real state before a retry is
 *   offered. `verify` returns true (the write was applied), false (it was not) or nothing (state reloaded, outcome unclear).
 * - Pending state always clears on success, failure, timeout or unmount, so nothing stays on a spinner.
 */
type Check = 'checking' | 'checked' | 'failed' | null;
interface Failure { key: string; message: string; unconfirmed: boolean }
export interface ActionState {
  error: string | null;
  errorKey: string | null;
  /** The last failure was a write with an unknown outcome. */
  unconfirmed: boolean;
  /** For an unconfirmed write: 'checking' while verify runs, 'checked' once current state was reloaded, 'failed' if that check failed. */
  check: Check;
  retry: (() => void) | null;
  recheck: (() => void) | null;
  clear: () => void;
}
export function useAction(options: { verify?: (key: string) => Promise<boolean | void>; onError?: (key: string, message: string, unconfirmed: boolean) => void } = {}) {
  const [running, setRunning] = useState<string[]>([]);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [check, setCheck] = useState<Check>(null);
  const inFlight = useRef(new Set<string>());
  const mounted = useRef(true);
  const attempts = useRef(new Map<string, { fn: () => Promise<unknown>; onSuccess?: (r: unknown) => void }>());
  const verifyRef = useRef(options.verify);
  const onErrorRef = useRef(options.onError);
  useEffect(() => { verifyRef.current = options.verify; onErrorRef.current = options.onError; });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const verify = useCallback(async (key: string) => {
    const fn = verifyRef.current;
    if (!fn) return;
    setCheck('checking');
    try {
      const applied = await fn(key);
      if (!mounted.current) return;
      if (applied === true) { setFailure(null); setCheck(null); attempts.current.get(key)?.onSuccess?.(undefined); return; }
      setCheck('checked');
    } catch {
      if (mounted.current) setCheck('failed');
    }
  }, []);
  /** Runs `fn` unless the same action is already running. Resolves to the result, or undefined if it failed or was dropped. */
  const run = useCallback(async <R,>(key: string, fn: () => Promise<R>, onSuccess?: (r: R) => void): Promise<R | undefined> => {
    if (inFlight.current.has(key)) return undefined;
    inFlight.current.add(key);
    attempts.current.set(key, { fn, onSuccess: onSuccess as ((r: unknown) => void) | undefined });
    setRunning((r) => [...r, key]);
    setFailure((f) => (f?.key === key ? null : f)); setCheck(null);
    try {
      const r = await fn();
      if (mounted.current) { setFailure((f) => (f?.key === key ? null : f)); onSuccess?.(r); }
      return r;
    } catch (e) {
      if (mounted.current) {
        const unconfirmed = isUnconfirmed(e);
        const message = errorMessage(e);
        setFailure({ key, message, unconfirmed });
        onErrorRef.current?.(key, message, unconfirmed);
        if (unconfirmed) void verify(key);
      }
      return undefined;
    } finally {
      inFlight.current.delete(key);
      if (mounted.current) setRunning((r) => r.filter((k) => k !== key));
    }
  }, [verify]);
  const isPending = useCallback((key: string) => running.includes(key), [running]);
  const clear = useCallback(() => { setFailure(null); setCheck(null); }, []);
  const retry = useCallback(() => {
    const key = failure?.key;
    const a = key ? attempts.current.get(key) : undefined;
    if (key && a) void run(key, a.fn, a.onSuccess);
  }, [failure, run]);
  const state: ActionState = {
    error: failure?.message ?? null, errorKey: failure?.key ?? null, unconfirmed: !!failure?.unconfirmed, check,
    // An unconfirmed write is offered for retry only after its state was checked, or when there is no way to check it.
    retry: failure && (!failure.unconfirmed || check === 'checked' || !options.verify) ? retry : null,
    recheck: failure?.unconfirmed && check === 'failed' ? () => void verify(failure.key) : null,
    clear,
  };
  return { run, isPending, pending: running.length > 0, state, ...state };
}
