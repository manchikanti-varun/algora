'use client';
import { CheckCircle2, Circle, Lock, RefreshCw } from 'lucide-react';
import { ButtonLink, cx } from '@/components/ui';
import { useSync, type SyncView } from './SyncProvider';
/**
 * One vocabulary for a problem's status on every student page.
 *   solved     CodeEdge confirmed an accepted submission (the existing `verified` flag). Nothing else shows "Solved".
 *   checking   not solved yet and a progress update is queued or running, so it may change shortly
 *   untracked  not solved and CodeEdge cannot currently check (LeetCode not connected, sharing stopped, updates paused or off)
 *   unsolved   not solved, and tracking works
 * Everything here reads the sync status the student shell already polls; nothing sends a request.
 */
export type SolveState = 'solved' | 'checking' | 'untracked' | 'unsolved';
export const solvedCount = (solved: number, total: number) => `${solved} of ${total} solved`;
export function trackingBlocked(view: SyncView | null) {
  return !!view && (!view.syncEnabled || view.link.state !== 'LINKED' || view.paused);
}
export function useSolveState() {
  const { view } = useSync();
  const blocked = trackingBlocked(view);
  const checking = !!view?.job;
  return (verified: boolean): SolveState => (verified ? 'solved' : blocked ? 'untracked' : checking ? 'checking' : 'unsolved');
}
const STYLE: Record<SolveState, { label: string; cls: string; icon: typeof CheckCircle2; hint?: string }> = {
  solved: { label: 'Solved', cls: 'bg-success-soft text-success-fg ring-success-line', icon: CheckCircle2 },
  checking: { label: 'Checking…', cls: 'bg-info-soft text-info-fg ring-info-line', icon: RefreshCw, hint: 'A progress update is running. This changes to Solved if CodeEdge finds an accepted submission.' },
  untracked: { label: 'Not tracked', cls: 'bg-subtle text-fg-muted ring-line', icon: Lock, hint: 'CodeEdge can’t check your LeetCode submissions right now.' },
  unsolved: { label: 'Not solved', cls: 'bg-transparent text-fg-muted ring-line', icon: Circle },
};
/** Status badge. The word carries the meaning; icon and colour reinforce it. */
export function SolveBadge({ state, label, className }: { state: SolveState; label?: string; className?: string }) {
  const s = STYLE[state]; const Icon = s.icon;
  return (
    <span title={s.hint} className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[13px] font-medium leading-none ring-1 ring-inset', s.cls, className)}>
      <Icon size={14} strokeWidth={2.25} aria-hidden className={state === 'checking' ? 'motion-safe:animate-spin' : undefined} />
      {label ?? s.label}
    </span>
  );
}
/** One short line, only when the student must act for solves to be recognised. */
export function TrackingNotice({ className }: { className?: string }) {
  const { view } = useSync();
  if (!view || !trackingBlocked(view)) return null;
  const [text, action] = !view.syncEnabled
    ? ['Progress updates aren’t available yet. Keep solving; problems are marked Solved once updates start.', null]
    : view.link.state === 'CONSENT_WITHDRAWN'
      ? ['You stopped sharing submissions, so new solves aren’t marked.', <ButtonLink key="a" href="/student/profile#connected-accounts" size="sm" variant="secondary">Review</ButtonLink>]
      : view.link.state !== 'LINKED'
        ? ['Connect your LeetCode account so CodeEdge can mark problems as solved.', <ButtonLink key="a" href="/student/profile#connected-accounts" size="sm">Connect LeetCode</ButtonLink>]
        : ['Progress updates are paused. New solves are marked when they resume.', null];
  return (
    <div role="status" className={cx('flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-line bg-warning-soft px-3 py-2 text-[13px] text-fg', className)}>
      <span className="inline-flex items-center gap-2"><Lock size={14} aria-hidden className="shrink-0 text-warning-fg" />{text}</span>
      {action}
    </div>
  );
}
