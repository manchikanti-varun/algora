'use client';
import Link from 'next/link';
import { Clock, Info, Link2, RefreshCw } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, errorMessage, isUnconfirmed } from '@/lib/api';
import { Button, ButtonLink, fmtTime, Notice, Popover, SLOW_TEXT, Spinner, timeAgo, useSlow, useToast } from '@/components/ui';

/*
 * Student progress updates. The backend owns every rule (30-minute automatic updates, 10-minute manual cooldown, queue,
 * verification). This file only displays state and sends the one "request an update" call. Reloading or switching pages
 * never contacts LeetCode: polling reads CodeEdge's own database through /leetcode/sync-status.
 */
export interface LinkView { state: 'LINKED' | 'UNLINKED' | 'CONSENT_WITHDRAWN'; username: string | null; current: { username: string; linkedAt: string | null } | null; countsEvidence: boolean; consentedAt?: string | null }
export interface JobInfo { id: string; status: 'QUEUED' | 'RUNNING'; trigger: string; attempts: number; enqueuedAt: string; runAfter: string; startedAt: string | null; delayed: boolean }
export interface SyncView {
  serverTime: string; syncEnabled: boolean; paused?: boolean; coverage?: 'FULL' | 'REDUCED' | null;
  status: string; statusDetail?: string | null;
  lastSuccessAt: string | null; lastAttemptAt: string | null; lastManualRequestAt: string | null;
  nextAutoSyncAt: string | null; autoIntervalMin: number; nextManualAt: string | null; cooldownRemainingSec: number; canRequest: boolean;
  job: JobInfo | null; lastJob: { status: string; trigger: string; finishedAt: string | null; newlyVerified: number; outcome: string | null } | null;
  possibleGap: boolean; hasUsername: boolean; link: LinkView;
}
interface Ctx {
  view: SyncView | null;
  /** Seconds until the next manual update, counted down to the server's timestamp (corrected for clock skew). */
  cooldown: number;
  busy: boolean; requesting: boolean; version: number;
  request: () => Promise<void>; refresh: () => Promise<void>;
}
const SyncCtx = createContext<Ctx | null>(null);
export const useSync = () => { const c = useContext(SyncCtx); if (!c) throw new Error('useSync outside SyncProvider'); return c; };

/*
 * Status polling reads CodeEdge's database only. The interval follows the job: fast while it runs, slower while it waits in the
 * queue (it cannot finish before it starts), slower still when delayed, and every two minutes when idle (an idle tab only misses a scheduled update by up to two minutes, and it refreshes immediately on return). Jitter spreads hundreds of
 * open tabs so they do not poll in lockstep. Hidden tabs do not poll; a tab refreshes as soon as it becomes visible again.
 */
const POLL_RUNNING_MS = 3_000;
const POLL_QUEUED_MS = 10_000; // the student pressed Update progress and is waiting for it
const POLL_DELAYED_MS = 20_000;
const POLL_AUTO_QUEUED_MS = 45_000; // a scheduled update waiting its turn: nobody is watching it, and it can wait behind hundreds
const POLL_IDLE_MS = 120_000;
const POLL_ACTIVE_MS = POLL_RUNNING_MS;
const jitter = (ms: number) => Math.round(ms * (0.8 + Math.random() * 0.4));
export function pollDelayMs(view: Pick<SyncView, 'job'> | null) {
  if (!view?.job) return jitter(POLL_IDLE_MS);
  if (view.job.status === 'RUNNING') return jitter(POLL_RUNNING_MS);
  if (view.job.trigger !== 'MANUAL') return jitter(POLL_AUTO_QUEUED_MS);
  return jitter(view.job.delayed ? POLL_DELAYED_MS : POLL_QUEUED_MS);
}
/** Tabs of the same browser share status results, so a second open tab does not double the polling. */
const CHANNEL = 'algora-sync-status';
export const mmss = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const verifiedText = (n: number) => (n > 0 ? `${n} new ${n === 1 ? 'problem' : 'problems'} solved` : 'No new solved problems');

export function SyncProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<SyncView | null>(null);
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [requesting, setRequesting] = useState(false);
  const [version, setVersion] = useState(0);
  const toast = useToast();
  // Keep notifications out of effect dependencies: a new toast object must never restart the status loop.
  const toastRef = useRef(toast);
  useEffect(() => { toastRef.current = toast; }, [toast]);
  const prev = useRef<{ active: boolean; success: string | null } | null>(null);
  const requestedByMe = useRef(false);

  const apply = useCallback((v: SyncView) => {
    const toast = toastRef.current;
    setView(v); setNow(Date.now()); setSkew(new Date(v.serverTime).getTime() - Date.now());
    const before = prev.current;
    if (before?.active && !v.job) {
      const ok = v.lastJob?.status === 'SUCCEEDED';
      if (requestedByMe.current || (v.lastSuccessAt && v.lastSuccessAt !== before.success)) {
        if (ok) toast.success(`Progress updated. ${verifiedText(v.lastJob?.newlyVerified ?? 0)}.`);
        else if (requestedByMe.current) toast.error('Unable to update progress. Please try again later.');
      }
      requestedByMe.current = false;
      setVersion((n) => n + 1);
    }
    prev.current = { active: !!v.job, success: v.lastSuccessAt };
  }, []);

  const revision = useRef(0);
  const submitInFlight = useRef(false);
  const mounted = useRef(false);
  const refreshStatus = useRef<() => Promise<void>>(async () => {});
  // Re-arms the status poll from a status obtained outside the poll loop (the response to a manual request).
  const rescheduleStatus = useRef<(v: SyncView) => void>(() => {});
  const refresh = useCallback(() => refreshStatus.current(), []);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Promise<void> | undefined;
    let nextAt = 0;
    let blockedUntil = 0;
    let failures = 0;

    function schedule() {
      clearTimeout(timer);
      if (stopped || document.hidden || pending) return;
      timer = setTimeout(() => { void read(); }, Math.min(2_147_483_647, Math.max(0, nextAt - Date.now())));
    }

    function read(force = false): Promise<void> {
      if (pending) return pending;
      if (stopped || document.hidden) return Promise.resolve();
      if (submitInFlight.current) {
        nextAt = Math.max(nextAt, Date.now() + POLL_ACTIVE_MS);
        schedule();
        return Promise.resolve();
      }
      if (Date.now() < (force ? blockedUntil : nextAt)) {
        schedule();
        return Promise.resolve();
      }
      const requestVersion = revision.current;
      pending = api<SyncView>('/leetcode/sync-status').then((status) => {
        if (stopped) return;
        if (requestVersion === revision.current) { apply(status); channel?.postMessage(status); }
        failures = 0;
        blockedUntil = 0;
        nextAt = Date.now() + (requestVersion !== revision.current ? jitter(POLL_ACTIVE_MS) : pollDelayMs(status));
      }).catch((error: unknown) => {
        if (stopped) return;
        failures++;
        const delay = Math.min(120_000, 5_000 * 2 ** Math.min(failures - 1, 5));
        blockedUntil = Date.now() + (error instanceof ApiError && error.status === 429
          ? Math.max(delay, error.retryAfterMs ?? POLL_IDLE_MS) : delay);
        nextAt = blockedUntil;
      }).finally(() => {
        pending = undefined;
        schedule();
      });
      return pending;
    }

    function onVisibility() {
      if (document.hidden) clearTimeout(timer);
      else void read();
    }

    // Another tab just read the status: use it and push this tab's next read out by the same interval.
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
    channel?.addEventListener('message', (event: MessageEvent<SyncView>) => {
      if (stopped || !event.data?.serverTime || submitInFlight.current) return;
      apply(event.data);
      nextAt = Date.now() + pollDelayMs(event.data);
      schedule();
    });
    refreshStatus.current = () => read(true);
    rescheduleStatus.current = (v) => { nextAt = Date.now() + pollDelayMs(v); schedule(); };
    document.addEventListener('visibilitychange', onVisibility);
    void read();
    return () => {
      stopped = true;
      mounted.current = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      channel?.close();
      refreshStatus.current = async () => {};
      rescheduleStatus.current = () => {};
    };
  }, [apply]);

  useEffect(() => {
    if (!view?.nextManualAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [view?.nextManualAt]);
  const busy = !!view?.job;

  const cooldown = view?.nextManualAt ? Math.max(0, Math.ceil((new Date(view.nextManualAt).getTime() - (now + skew)) / 1000)) : 0;

  const request = useCallback(async () => {
    if (submitInFlight.current) return;
    submitInFlight.current = true;
    revision.current++;
    setRequesting(true);
    // Set when the outcome needs a status read. The read runs after submitInFlight clears; reads requested while a submit is
    // in flight are deferred, and that deferral could otherwise wait for the idle poll (about two minutes).
    let check = false;
    try {
      const r = await api<{ accepted: boolean; created?: boolean; sync: SyncView; outcome?: { message?: string } }>('/leetcode/request-sync', { method: 'POST', body: {} });
      if (!mounted.current) return;
      requestedByMe.current = true;
      apply(r.sync);
      rescheduleStatus.current(r.sync);
      if (r.accepted === false) { requestedByMe.current = false; toast.info('Progress updates are unavailable right now.'); }
      else toast.info(r.created === false ? 'An update is already queued.' : 'Update queued. Your progress will refresh when it finishes.');
    } catch (e) {
      if (!mounted.current) return;
      if (e instanceof ApiError && e.status === 429) {
        const d = e.details as { sync?: SyncView; retryAfterSec?: number } | undefined;
        if (d?.sync) { apply(d.sync); rescheduleStatus.current(d.sync); }
        toast.info(`Next update available in ${mmss(d?.retryAfterSec ?? 60)}.`);
      } else if (isUnconfirmed(e)) {
        // The request may have been queued. Read the status (one call, failure path only) before offering another request.
        requestedByMe.current = true;
        toast.info('Couldn’t confirm the update. Checking its status…');
        check = true;
      } else { toast.error(`Unable to update progress. ${errorMessage(e)}`); check = true; }
    } finally {
      // The accepted response already carries the new status ("Update queued"), so no second read is needed.
      submitInFlight.current = false;
      if (mounted.current) setRequesting(false);
      if (check && mounted.current) void refresh();
    }
  }, [apply, refresh, toast]);

  return <SyncCtx.Provider value={{ view, cooldown, busy, requesting, version, request, refresh }}>{children}</SyncCtx.Provider>;
}

/** What the single Update progress control shows. */
function controlState(view: SyncView, cooldown: number, requesting: boolean) {
  if (requesting) return { label: 'Queueing update…', short: 'Queueing…', disabled: true, spin: true };
  if (view.job?.status === 'RUNNING') return { label: 'Updating progress…', short: 'Updating…', disabled: true, spin: true };
  if (view.job) return { label: view.job.delayed ? 'Update delayed' : 'Update queued', short: view.job.delayed ? 'Delayed' : 'Queued', disabled: true, spin: false };
  if (cooldown > 0) return { label: `Next update in ${mmss(cooldown)}`, short: mmss(cooldown), disabled: true, spin: false, clock: true };
  return { label: 'Update progress', short: 'Update', disabled: false, spin: false };
}

/**
 * The one Update progress control (in the student header on every page). Next to it, an info button shows the details:
 * connected account, last update, next automatic update. Unavailable states are shown as plain text, not as errors.
 */
export function UpdateProgress() {
  const { view, cooldown, requesting, request } = useSync();
  const slow = useSlow(requesting);
  if (!view) return null;
  if (!view.syncEnabled) return <span className="hidden text-xs text-fg-subtle sm:inline">Progress updates unavailable</span>;
  if (view.link.state === 'CONSENT_WITHDRAWN') return <ButtonLink href="/student/profile#connected-accounts" variant="secondary" size="sm" icon={<Link2 size={14} aria-hidden />}>Review account</ButtonLink>;
  if (view.link.state !== 'LINKED') return <ButtonLink href="/student/profile#connected-accounts" variant="secondary" size="sm" icon={<Link2 size={14} aria-hidden />}>Connect LeetCode</ButtonLink>;
  if (view.paused) return <span className="text-xs text-fg-subtle">Updates paused</span>;
  const s = controlState(view, cooldown, requesting);
  return (
    <div className="flex items-center">
      {slow && <span role="status" className="mr-2 hidden text-xs text-fg-muted md:inline">{SLOW_TEXT}</span>}
      <Button variant="secondary" size="sm" disabled={s.disabled} onClick={() => void request()}
        icon={s.spin ? <Spinner /> : s.clock ? <Clock size={14} aria-hidden /> : <RefreshCw size={14} aria-hidden />}
        className="rounded-r-none" title={s.label}>
        <span className="hidden sm:inline">{s.label}</span><span className="sm:hidden">{s.short}</span>
      </Button>
      <Popover label="Progress update details" button={<Info size={15} aria-hidden />} variant="secondary" size="sm" className="-ml-px w-8 rounded-l-none px-0">
        <ProgressDetails view={view} cooldown={cooldown} />
      </Popover>
    </div>
  );
}

function ProgressDetails({ view, cooldown }: { view: SyncView; cooldown: number }) {
  return (
    <div className="space-y-3">
      <p className="font-medium text-fg">Progress updates</p>
      <dl className="space-y-1.5 text-[13px]">
        <div className="flex justify-between gap-3"><dt className="text-fg-muted">LeetCode account</dt><dd className="truncate font-medium text-fg">{view.link.username}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-fg-muted">Last updated</dt><dd className="text-fg">{timeAgo(view.lastSuccessAt)}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-fg-muted">Next automatic update</dt><dd className="text-fg">{view.job ? 'In progress' : view.nextAutoSyncAt ? fmtTime(view.nextAutoSyncAt) : 'Not scheduled'}</dd></div>
        {cooldown > 0 && <div className="flex justify-between gap-3"><dt className="text-fg-muted">Next update available in</dt><dd className="tabular-nums text-fg">{mmss(cooldown)}</dd></div>}
        <div className="flex justify-between gap-3"><dt className="text-fg-muted">Current state</dt><dd className="text-fg">{stateText(view)}</dd></div>
        {view.lastJob && <div className="flex justify-between gap-3"><dt className="text-fg-muted">Last result</dt><dd className="text-right text-fg">{outcomeText(view.lastJob)}</dd></div>}
      </dl>
      <p className="text-xs text-fg-subtle">Your progress updates automatically about every {view.autoIntervalMin} minutes. You can also request an update every 10 minutes.</p>
      <Link href="/student/profile#connected-accounts" className="text-xs font-medium text-accent-fg hover:underline">Manage connected account</Link>
    </div>
  );
}

/** Queued, updating, delayed or idle, in words. */
function stateText(view: SyncView) {
  if (view.job?.status === 'RUNNING') return 'Updating progress…';
  if (view.job) return view.job.delayed ? 'Update delayed (waiting for a free slot)' : 'Update queued';
  return 'Idle';
}
function outcomeText(job: NonNullable<SyncView['lastJob']>) {
  const when = job.finishedAt ? ` · ${timeAgo(job.finishedAt)}` : '';
  return job.status === 'SUCCEEDED' ? `Completed · ${verifiedText(job.newlyVerified)}${when}` : `Did not complete. The next automatic update will try again${when}`;
}
/** One quiet line for the home page. Not a second control: it only describes the current state. */
export function ProgressStatusLine() {
  const { view } = useSync();
  if (!view || view.link.state !== 'LINKED') return null;
  const text = view.job ? stateText(view)
    : view.lastSuccessAt ? `Last updated ${timeAgo(view.lastSuccessAt)}` : 'No progress updates yet';
  return <p className="mt-3 text-xs text-fg-subtle" aria-live="polite">{text}</p>;
}

/**
 * Situations the student must know about. Warnings are never hidden: account not found, incomplete history, limited
 * visibility, updates unavailable or paused, or no connected account.
 */
export function ProgressNotices() {
  const { view } = useSync();
  if (!view) return null;
  const out: ReactNode[] = [];
  if (!view.syncEnabled) out.push(<Notice key="off" tone="info" title="Progress updates are not available yet">Keep solving your assigned problems on LeetCode. They are marked Solved once updates are turned on. A problem that isn’t marked Solved yet may still be solved on LeetCode.</Notice>);
  else if (view.link.state === 'CONSENT_WITHDRAWN') out.push(<Notice key="consent" tone="info" title="You have stopped sharing submissions" action={<ButtonLink href="/student/profile#connected-accounts" size="sm" variant="secondary">Review account</ButtonLink>}>CodeEdge is not reading your LeetCode account. Solved problems stay counted.</Notice>);
  else if (view.link.state !== 'LINKED') out.push(<Notice key="link" tone="warn" title="Connect your LeetCode account" action={<ButtonLink href="/student/profile#connected-accounts" size="sm">Connect</ButtonLink>}>CodeEdge marks problems as solved from the accepted submissions on your LeetCode account.</Notice>);
  else if (view.paused) out.push(<Notice key="paused" tone="info" title="Progress updates are paused">Your solved problems stay counted. New solves will be checked when updates resume.</Notice>);
  else {
    if (view.status === 'ACCOUNT_NOT_FOUND') out.push(<Notice key="nf" tone="error" title={`LeetCode could not find “${view.link.username}”`} action={<ButtonLink href="/student/profile#connected-accounts" size="sm" variant="secondary">Fix username</ButtonLink>}>Check the spelling of your LeetCode username.</Notice>);
    if (view.status === 'SUBMISSIONS_UNAVAILABLE') out.push(<Notice key="sv" tone="warn" title="Your submissions are not visible">LeetCode shows activity on this account, but the latest check returned no accepted submissions. Your solved problems stay counted.</Notice>);
    if (view.status === 'PROVIDER_UNAVAILABLE' || view.status === 'RATE_LIMITED' || view.status === 'SYNC_FAILED') out.push(<Notice key="pu" tone="warn" title="Unable to update progress right now">CodeEdge will try again automatically. Your solved problems stay counted.</Notice>);
    if (view.possibleGap) out.push(<Notice key="gap" tone="warn" title="Some submissions may not have been seen">LeetCode only shares your most recent accepted submissions, and the latest check did not overlap with earlier ones. Problems already marked Solved still count. Ask your trainer if a problem you solved is missing.</Notice>);
    if (view.coverage === 'REDUCED') out.push(<Notice key="cov" tone="info" title="Limited view of your submissions">The last check could only see your most recent submissions of every kind, so a few accepted solves may appear later.</Notice>);
  }
  return out.length ? <div className="space-y-3">{out}</div> : null;
}
