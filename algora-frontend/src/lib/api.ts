import { API_ORIGIN } from './nav';
/**
 * Where API requests go. Without NEXT_PUBLIC_API_URL they use this site's /api/v1, which Vercel proxies to the backend.
 * With it, the browser calls the API site directly (for example api.codeedge.tech) and sends the session cookie with each
 * request. The API and the role sites share one parent domain, so the cookie stays first-party.
 */
const API_BASE = `${API_ORIGIN ?? ''}/api/v1`;
/** Absolute or relative URL of an API path, for links that the browser opens itself (file downloads). */
export const apiUrl = (path: string) => `${API_BASE}${path}`;
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown, public retryAfterMs?: number, public unconfirmed = false) {
    super(message);
  }
}
/** Reads give up after 30 s. Writes wait longer (AI calls can try a backup provider) but stay under the API's 66 s header timeout. */
export const READ_TIMEOUT_MS = 30_000;
export const WRITE_TIMEOUT_MS = 60_000;
export const UNCONFIRMED_MESSAGE = 'Couldn’t confirm the update. Refresh to check the current state before trying again.';
/** True when a write may have reached the server but no answer came back (timeout, dropped connection, gateway timeout). */
export const isUnconfirmed = (e: unknown) => e instanceof ApiError && e.unconfirmed;

let csrfToken: string | null = null;
let generation = 0;
/** In-flight reads, shared by every caller of the same path. A read is cancelled only when all callers that can cancel have. */
interface Flight { promise: Promise<unknown>; controller: AbortController; waiting: number; pinned: boolean }
const pending = new Map<string, Flight>();
const cache = new Map<string, { value: unknown; expires: number }>();

function invalidateReads() {
  generation++;
  cache.clear();
  pending.clear();
}
export const setCsrfToken = (t: string | null) => {
  if (t !== csrfToken) invalidateReads();
  csrfToken = t;
};
export function cachedApiValue<T>(path: string): T | undefined {
  const entry = cache.get(path);
  return entry && entry.expires > Date.now() ? entry.value as T : undefined;
}
let onUnauthorized: ((code: string) => void) | null = null;
/** Error code the API sends when this browser's session was replaced by a sign-in on another browser or device. */
export const SESSION_REPLACED = 'SESSION_REPLACED';
/** Called when a request returns 401: the session expired, was revoked, or (code SESSION_REPLACED) was replaced. */
export const setUnauthorizedHandler = (fn: ((code: string) => void) | null) => { onUnauthorized = fn; };

type Query = Record<string, string | number | boolean | undefined | null>;
export const qs = (q?: Query) => {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

const credentialPaths = new Set(['/auth/google', '/auth/register/student', '/trainer-requests']);

/**
 * One fetch with a deadline. A timeout or network failure becomes an ApiError with status 0. For writes the outcome is
 * unknown (the server may have applied it), so those errors are marked `unconfirmed` and callers check state before retrying.
 */
async function request(path: string, init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {}) {
  const method = init.method ?? 'GET';
  const write = method !== 'GET';
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (write && csrfToken && !(method === 'POST' && credentialPaths.has(path))) headers['x-csrf-token'] = csrfToken;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, init.timeoutMs ?? (write ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS));
  // Only reads accept cancellation: a write that was sent must be allowed to finish so its outcome is known.
  const cancel = () => controller.abort();
  if (!write) init.signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await fetch(apiUrl(path), { method, headers, credentials: API_ORIGIN ? 'include' : 'same-origin', signal: controller.signal, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  } catch {
    if (!write && !timedOut && init.signal?.aborted) throw new ApiError(0, 'CANCELLED', 'Cancelled');
    if (write) throw new ApiError(0, timedOut ? 'TIMEOUT' : 'NETWORK', UNCONFIRMED_MESSAGE, undefined, undefined, true);
    throw new ApiError(0, timedOut ? 'TIMEOUT' : 'NETWORK', timedOut
      ? 'This took too long to load. Check your connection and try again.'
      : 'Couldn’t reach CodeEdge. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', cancel);
  }
}

async function fail(res: Response, revision: number, write = false): Promise<never> {
  // A gateway timeout or bad gateway on a write means the API may have finished the work after the proxy gave up.
  if (write && (res.status === 502 || res.status === 504)) throw new ApiError(res.status, 'TIMEOUT', UNCONFIRMED_MESSAGE, undefined, undefined, true);
  const data = await res.json().catch(() => ({}));
  const e = data?.error ?? {};
  if (revision === generation && res.status === 401 && path401(res)) onUnauthorized?.(e.code ?? 'UNAUTHENTICATED');
  const retryAfter = res.headers.get('retry-after');
  const retryAfterMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
  const message = res.status === 429 && !data?.reason
    ? 'We’re receiving a lot of requests. Please try again in a moment.'
    : e.message ?? (res.status >= 502 && res.status <= 504 ? 'CodeEdge is taking too long to respond. Try again in a moment.' : 'Something went wrong. Please try again.');
  throw new ApiError(res.status, e.code ?? 'ERROR', message, e.details ?? data, Number.isFinite(retryAfterMs) ? Math.max(0, retryAfterMs) : undefined);
}
const path401 = (res: Response) => !res.url.endsWith('/auth/me') && !res.url.includes('/auth/google');

/**
 * `signal` (reads only) lets a caller give up on a read it no longer needs, for example an older filter result. The shared
 * request is aborted only when every caller has given up; callers without a signal keep it alive.
 */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; cache?: boolean; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
  const read = !init.method || init.method === 'GET';
  if (!read) return run<T>(path, init, false, generation);
  const key = `${init.cache ? 'cached' : 'fresh'}:${path}`;
  let flight = pending.get(key);
  if (!flight) {
    const controller = new AbortController();
    const created: Flight = { promise: Promise.resolve(), controller, waiting: 0, pinned: false };
    created.promise = run<T>(path, { ...init, signal: controller.signal }, true, generation)
      .finally(() => { if (pending.get(key) === created) pending.delete(key); });
    created.promise.catch(() => {}); // each caller observes the outcome through join()
    pending.set(key, created);
    flight = created;
  }
  return join<T>(key, flight, init.signal);
}
function join<T>(key: string, flight: Flight, signal?: AbortSignal): Promise<T> {
  if (!signal) { flight.pinned = true; return flight.promise as Promise<T>; }
  if (signal.aborted) return Promise.reject(new ApiError(0, 'CANCELLED', 'Cancelled'));
  flight.waiting++;
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = () => { done = true; flight.waiting--; signal.removeEventListener('abort', leave); };
    function leave() {
      if (done) return;
      finish();
      reject(new ApiError(0, 'CANCELLED', 'Cancelled'));
      if (flight.waiting === 0 && !flight.pinned) { flight.controller.abort(); if (pending.get(key) === flight) pending.delete(key); }
    }
    signal.addEventListener('abort', leave, { once: true });
    (flight.promise as Promise<T>).then((v) => { if (!done) { finish(); resolve(v); } }, (e) => { if (!done) { finish(); reject(e); } });
  });
}
async function run<T>(path: string, init: { method?: string; body?: unknown; cache?: boolean; timeoutMs?: number; signal?: AbortSignal }, read: boolean, revision: number): Promise<T> {
  const res = await request(path, init);
  if (!res.ok) return fail(res, revision, !read);
  if (!read) invalidateReads();
  if (res.status === 204) return undefined as T;
  const value = await res.json().catch(() => {
    if (read && init.signal?.aborted) throw new ApiError(0, 'CANCELLED', 'Cancelled');
    // The status said success but the body never arrived intact: for a write the outcome is unknown.
    throw new ApiError(0, 'NETWORK', read ? 'Couldn’t reach CodeEdge. Check your connection and try again.' : UNCONFIRMED_MESSAGE, undefined, undefined, !read);
  }) as T;
  if (read && init.cache && revision === generation) {
    cache.delete(path);
    cache.set(path, { value, expires: Date.now() + 15_000 });
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
  }
  return value;
}
export const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Download a CSV (or any file) through the authenticated proxy. */
export async function download(path: string, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
  const revision = generation;
  const deadline = Date.now() + timeoutMs;
  const res = await request(path, { timeoutMs });
  if (!res.ok) return fail(res, revision);
  // The deadline covers the file body too, so a stalled transfer ends with an error instead of an endless "Preparing download…".
  let timer: ReturnType<typeof setTimeout> | undefined;
  const blob = await Promise.race([
    res.blob().catch(() => { throw new ApiError(0, 'NETWORK', 'The download was interrupted. Try again.'); }),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ApiError(0, 'TIMEOUT', 'The download took too long. Try again.')), Math.max(0, deadline - Date.now())); }),
  ]).finally(() => clearTimeout(timer));
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'export.csv';
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const errorMessage = (e: unknown) => {
  if (e instanceof ApiError) {
    const d = e.details;
    if (Array.isArray(d) && d.length && typeof d[0] === 'object' && d[0] && 'message' in d[0]) return `${e.message}: ${d.map((x: { path: string; message: string }) => `${x.path ? x.path + ' ' : ''}${x.message}`).join('; ')}`;
    const diagnostics = d && typeof d === 'object' && 'diagnostics' in d ? (d as { diagnostics?: Record<string, unknown> }).diagnostics : undefined;
    if (diagnostics) {
      const parts = [['Provider', diagnostics.provider], ['Model', diagnostics.model], ['HTTP', diagnostics.httpStatus], ['Code', diagnostics.providerCode],
        ['Rejected parameter', diagnostics.rejectedParameter], ['Finish reason', diagnostics.finishReason], ['Request ID', diagnostics.requestId]]
        .filter(([, value]) => value !== undefined && value !== null && value !== '').map(([label, value]) => `${label}: ${String(value)}`);
      return `${e.message} (${parts.join(' · ')})${typeof diagnostics.suggestion === 'string' ? ` Suggested action: ${diagnostics.suggestion}` : ''}`;
    }
    return e.message;
  }
  return 'Something went wrong';
};
