'use client';
import { AlertCircle, Download, RotateCw } from 'lucide-react';
import { useLinkStatus } from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useAction, type ActionState } from '@/hooks/useAction';
import { download } from '@/lib/api';
import { Button, Spinner, type Size, type Variant } from './button';
import { cx } from './format';
/**
 * Shared loading, slow and failure states. Everything here is local timers and state: no component in this file sends a
 * request on its own. Reads happen only when the user presses a button (download, retry, check again).
 */
/** How long before a pending load or action says it is slow. */
export const SLOW_MS = 4_000;
export const SLOW_TEXT = 'This is taking longer than usual.';
/** True once `active` has stayed true for `ms`. Resets as soon as `active` turns false. */
export function useSlow(active: boolean, ms = SLOW_MS) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) { setSlow(false); return; } // eslint-disable-line react-hooks/set-state-in-effect
    const t = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(t);
  }, [active, ms]);
  return active && slow;
}
/** "This is taking longer than usual." after a noticeable wait. Renders nothing before that. */
export function SlowHint({ active, className }: { active: boolean; className?: string }) {
  const slow = useSlow(active);
  return slow ? <p role="status" className={cx('text-[13px] text-fg-muted', className)}>{SLOW_TEXT}</p> : null;
}
/**
 * Inline "Updating…" next to a table or panel whose results are being refreshed. The old results stay on screen.
 * The live region is always mounted (empty when idle) so the change is announced and nothing shifts.
 */
export function Updating({ active, label = 'Updating…', className }: { active: boolean; label?: string; className?: string }) {
  const slow = useSlow(active);
  return (
    <span role="status" aria-live="polite" className={cx('inline-flex min-h-5 items-center gap-1.5 text-[13px] text-fg-muted', className)}>
      {active && <><Spinner className="h-3 w-3" />{label}{slow && <span className="text-fg-subtle"> {SLOW_TEXT}</span>}</>}
    </span>
  );
}
/** Wraps results that are being refreshed: dims them slightly and marks them busy, without hiding or moving them. */
export const Refreshing = ({ active, children, className }: { active: boolean; children: ReactNode; className?: string }) => (
  <div aria-busy={active || undefined} className={cx('transition-opacity', active && 'opacity-60', className)}>{children}</div>
);
/**
 * Error for a failed action, shown next to the control. For an unknown outcome it first reports the check of the current
 * state, then offers a retry. `retryLabel` defaults to "Try again".
 */
export function ActionError({ state, retryLabel = 'Try again', retryable = true, className, compact }: {
  state: Pick<ActionState, 'error' | 'unconfirmed' | 'check' | 'retry' | 'recheck'>; retryLabel?: string; retryable?: boolean; className?: string; compact?: boolean;
}) {
  if (!state.error) return null;
  const { unconfirmed, check } = state;
  const body = !unconfirmed ? state.error
    : check === 'checking' ? 'Checking whether it was saved…'
    : check === 'checked' ? 'The latest state is shown. If your change is missing, try again.'
    : check === 'failed' ? 'We couldn’t check the current state either. Check your connection, then check again.'
    : 'Reload the page to see the current state before trying again.';
  return (
    <div role="alert" className={cx('flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-danger-line bg-danger-soft text-sm', compact ? 'px-3 py-2' : 'px-4 py-3', className)}>
      <AlertCircle size={16} className="shrink-0 text-danger-fg" aria-hidden />
      <p className="min-w-0 flex-1">
        {unconfirmed && <span className="font-medium text-danger-fg">Couldn’t confirm the update. </span>}
        <span className="text-fg-muted">{body}</span>
      </p>
      {check === 'checking' && <Spinner className="text-fg-muted" />}
      {state.recheck && <Button size="sm" variant="secondary" onClick={state.recheck}>Check again</Button>}
      {retryable && state.retry && <Button size="sm" variant="secondary" icon={<RotateCw size={14} aria-hidden />} onClick={state.retry}>{retryLabel}</Button>}
    </div>
  );
}
/**
 * Downloads through the authenticated proxy. The button says "Preparing download…" until the file is ready, and a failure is
 * reported right next to it with the button itself as the retry.
 */
export function DownloadButton({ path, children, variant = 'secondary', size = 'sm', icon, className, disabled, loadingText = 'Preparing download…' }: {
  path: string; children: ReactNode; variant?: Variant; size?: Size; icon?: ReactNode; className?: string; disabled?: boolean; loadingText?: string;
}) {
  const a = useAction();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button variant={variant} size={size} className={className} disabled={disabled} icon={icon ?? <Download size={15} aria-hidden />}
        loading={a.isPending('download')} loadingText={loadingText} onClick={() => void a.run('download', () => download(path))}>{children}</Button>
      {a.error && <span role="alert" className="text-[13px] text-danger-fg">Download failed: {a.error}</span>}
    </span>
  );
}
/** For downloads started from a menu item: state plus an inline status to place next to the menu button. */
export function useDownload() {
  const a = useAction();
  const start = (key: string, path: string) => void a.run(key, () => download(path));
  const status = (
    <span role="status" aria-live="polite" className="text-[13px]">
      {a.pending ? <span className="inline-flex items-center gap-1.5 text-fg-muted"><Spinner className="h-3 w-3" />Preparing download…</span>
        : a.error ? <span className="text-danger-fg">Download failed: {a.error} Try again from the menu.</span> : null}
    </span>
  );
  return { start, pending: a.pending, isPending: a.isPending, error: a.error, status };
}
/**
 * Immediate feedback for a `<Link>` whose route is not prefetched (dynamic routes with prefetch={false} wait for the server
 * before the next page can render). Must be rendered inside the Link. Always mounted at a fixed size and toggled by opacity,
 * so it never shifts layout; it reads Next's own navigation state and sends nothing.
 */
export function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span aria-hidden className={cx('inline-block size-3.5 shrink-0 rounded-full border-2 border-current border-t-transparent transition-opacity',
        pending ? 'animate-spin opacity-70' : 'opacity-0', className)} />
      {pending && <span className="sr-only" role="status">Opening…</span>}
    </>
  );
}
/** A navigation icon that turns into a spinner of the same size while its Link is pending. */
export function LinkIcon({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending
    ? <><Spinner className="shrink-0" /><span className="sr-only" role="status">Opening…</span></>
    : <>{children}</>;
}
