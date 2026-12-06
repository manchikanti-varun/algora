'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { clearAiDrafts } from './aiDrafts';
import { api, ApiError, SESSION_REPLACED, setCsrfToken, setUnauthorizedHandler } from './api';
import { homeOf } from './nav';

export type Role = 'SUPER_ADMIN' | 'TRAINER' | 'STUDENT';
export interface SessionUser {
  id: string; role: Role; email: string; fullName: string; picture?: string;
  trainerId?: string; rollNumber?: string; canManageCourses: boolean;
}
interface Ctx {
  user: SessionUser | null;
  loading: boolean;
  expired: boolean;
  /** True when this browser was signed out because the account signed in on another browser or device. */
  replaced: boolean;
  /** True after the user chose to sign out in this tab: the sign-in page then opens clean, without a return destination. */
  signedOut: boolean;
  setSession: (user: SessionUser, csrfToken: string) => void;
  logout: () => Promise<void>;
}
const AuthCtx = createContext<Ctx | null>(null);
export const homeFor = (r: Role) => homeOf(r);
/** An idle tab that becomes visible again re-checks its session, at most this often. */
const RECHECK_MS = 10_000;
const isReplaced = (e: unknown) => e instanceof ApiError && e.status === 401 && e.code === SESSION_REPLACED;
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const sessionEvents = useRef<BroadcastChannel | null>(null);
  const signedIn = useRef(false);
  useEffect(() => { signedIn.current = !!user; }, [user]);
  useEffect(() => {
    /** The session is over: forget this account locally. The sign-in page explains why (expired, or replaced elsewhere). */
    const end = (code: string, tell = true) => {
      clearAiDrafts();
      setCsrfToken(null);
      if (code === SESSION_REPLACED) {
        setReplaced(true);
        // Other tabs of this browser share the cookie, so they are signed out too: tell them now rather than on their next request.
        if (tell) sessionEvents.current?.postMessage('replaced');
      }
      setUser((u) => { if (u && code !== SESSION_REPLACED) setExpired(true); return null; });
    };
    let lastCheck = Date.now();
    api<{ user: SessionUser; csrfToken: string }>('/auth/me')
      .then((r) => { setCsrfToken(r.csrfToken); setUser(r.user); })
      .catch((e) => {
        if (isReplaced(e)) setReplaced(true);
        else if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      })
      .finally(() => setLoading(false));
    // Any 401 later (expired, suspended, revoked, or replaced by a newer sign-in) signs the user out of the UI.
    setUnauthorizedHandler((code) => end(code));
    // A tab left open in the background finds out as soon as it is looked at again, without waiting for the next click.
    const recheck = () => {
      if (document.hidden || !signedIn.current || Date.now() - lastCheck < RECHECK_MS) return;
      lastCheck = Date.now();
      api<{ user: SessionUser; csrfToken: string }>('/auth/me')
        .then((r) => setCsrfToken(r.csrfToken))
        .catch((e) => { if (e instanceof ApiError && e.status === 401) end(e.code); });
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('algora-session');
    sessionEvents.current = channel;
    channel?.addEventListener('message', (event: MessageEvent<string>) => {
      // Another tab learned that this browser's session was replaced: sign this tab out too, with the same explanation.
      if (event.data === 'replaced') return end(SESSION_REPLACED, false);
      // The session cookie is shared across tabs. Reload to discard the previous account's state and rehydrate.
      setCsrfToken(null);
      window.location.reload();
    });
    return () => {
      sessionEvents.current = null;
      channel?.close();
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
      setUnauthorizedHandler(null);
    };
  }, []);
  const setSession = useCallback((u: SessionUser, t: string) => {
    clearAiDrafts();
    setCsrfToken(t);
    setExpired(false);
    setReplaced(false);
    setSignedOut(false);
    setUser(u);
    sessionEvents.current?.postMessage('changed');
  }, []);
  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' });
    clearAiDrafts();
    setCsrfToken(null);
    setSignedOut(true);
    setUser(null);
    sessionEvents.current?.postMessage('changed');
  }, []);
  return <AuthCtx.Provider value={{ user, loading, expired, replaced, signedOut, setSession, logout }}>{children}</AuthCtx.Provider>;
}
export const useAuth = () => {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
};
export const isAdmin = (u: SessionUser | null) => u?.role === 'SUPER_ADMIN';
