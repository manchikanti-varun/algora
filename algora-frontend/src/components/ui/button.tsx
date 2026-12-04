'use client';
import Link from 'next/link';
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import { LinkIcon } from './async';
import { cx } from './format';

export type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'subtle';
export type Size = 'xs' | 'sm' | 'md';
const variants: Record<Variant, string> = {
  primary: 'bg-accent text-white hover:bg-accent-hover shadow-[inset_0_1px_0_rgb(255_255_255/0.12)]',
  secondary: 'bg-surface text-fg ring-1 ring-inset ring-line-strong hover:bg-hover',
  danger: 'bg-danger-action text-white hover:brightness-90',
  ghost: 'text-fg-muted hover:bg-hover hover:text-fg',
  subtle: 'bg-subtle text-fg hover:bg-hover',
};
const sizes: Record<Size, string> = {
  xs: 'h-7 px-2 text-xs gap-1',
  sm: 'h-8 px-2.5 text-[13px] gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
};
export const buttonClass = (variant: Variant = 'primary', size: Size = 'md', className?: string) =>
  cx('inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-lg font-medium active:brightness-95 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:pointer-events-none disabled:opacity-50',
    sizes[size], variants[variant], className);

export const Spinner = ({ className }: { className?: string }) => (
  <span className={cx('inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent', className)} aria-hidden />
);

/** Present-progressive labels for common actions, so every pending button says what it is doing ("Save" → "Saving…"). */
const PENDING: [RegExp, string][] = [
  [/^save\b/i, 'Saving…'], [/^publish\b/i, 'Publishing…'], [/^unpublish\b/i, 'Unpublishing…'], [/^submit\b/i, 'Submitting…'],
  [/^create\b/i, 'Creating…'], [/^delete\b/i, 'Deleting…'], [/^remove\b/i, 'Removing…'], [/^add\b/i, 'Adding…'],
  [/^update\b/i, 'Updating…'], [/^approve\b/i, 'Approving…'], [/^reject\b/i, 'Rejecting…'], [/^suspend\b/i, 'Suspending…'],
  [/^reactivate\b/i, 'Reactivating…'], [/^finali[sz]e\b/i, 'Finalizing…'], [/^confirm\b/i, 'Confirming…'], [/^import\b/i, 'Importing…'],
  [/^preview\b/i, 'Loading preview…'], [/^send\b/i, 'Sending…'], [/^enrol+\b/i, 'Enrolling…'], [/^assign\b/i, 'Assigning…'],
  [/^archive\b/i, 'Archiving…'], [/^restore\b/i, 'Restoring…'], [/^resume\b/i, 'Resuming…'], [/^pause\b/i, 'Pausing…'],
  [/^(download|export)\b/i, 'Preparing download…'], [/^(show|hide) all\b/i, 'Updating…'], [/^merge\b/i, 'Merging…'],
  [/^cancel session\b/i, 'Cancelling…'], [/^request\b/i, 'Sending request…'], [/^(ask|prepare|generate)\b/i, 'Working…'],
];
const textOf = (n: ReactNode): string | null => {
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) { const parts = n.map(textOf); return parts.every((x) => x !== null) ? parts.join('') : null; }
  return null;
};
export const pendingLabel = (children: ReactNode): string | null => {
  const t = textOf(children)?.trim();
  return t ? PENDING.find(([re]) => re.test(t))?.[1] ?? null : null;
};
/**
 * `loading` disables the button, shows a spinner and switches the label to `loadingText` (or the derived "Saving…" style
 * label) at once, so the click is acknowledged before the request returns. Screen readers hear the new label.
 */
export function Button({ variant = 'primary', size = 'md', loading, loadingText, icon, className, children, disabled, type = 'button', ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; loadingText?: ReactNode; icon?: ReactNode }) {
  const busyLabel = loading ? loadingText ?? pendingLabel(children) : null;
  return (
    <>
      <button type={type} className={buttonClass(variant, size, className)} disabled={disabled || loading} aria-busy={loading || undefined} {...p}>
        {loading ? <Spinner /> : icon}
        {busyLabel ?? children}
      </button>
      {/* Absolutely positioned (sr-only), so it never takes a flex or grid slot. Present while pending so the change is announced. */}
      {loading && <span className="sr-only" role="status">{busyLabel ?? 'Working…'}</span>}
    </>
  );
}
/** Icon-only button. `label` is required: it is the accessible name and the tooltip. */
export function IconButton({ label, icon, variant = 'ghost', size = 'sm', className, ...p }:
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label: string; icon: ReactNode; variant?: Variant; size?: Size }) {
  const square = { xs: 'h-7 w-7', sm: 'h-8 w-8', md: 'h-10 w-10' }[size];
  return (
    <button type="button" aria-label={label} title={label}
      className={cx(buttonClass(variant, size), 'px-0!', square, className)} {...p}>
      {icon}
    </button>
  );
}

/** Icon-only external link (opens in a new tab). `label` is the accessible name and the tooltip. */
export const IconLink = ({ label, href, icon, variant = 'ghost', size = 'sm', className, onClick }: {
  label: string; href: string; icon: ReactNode; variant?: Variant; size?: Size; className?: string; onClick?: () => void;
}) => {
  const square = { xs: 'h-7 w-7', sm: 'h-8 w-8', md: 'h-10 w-10' }[size];
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`${label} (opens in a new tab)`} title={label} onClick={onClick}
      className={cx(buttonClass(variant, size), 'px-0!', square, className)}>{icon}</a>
  );
};
export const ButtonLink = ({ href, children, variant = 'primary', size = 'md', icon, className, external, prefetch, ...p }:
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { href: string; children: ReactNode; variant?: Variant; size?: Size; icon?: ReactNode; external?: boolean; prefetch?: boolean }) =>
  external
    ? <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass(variant, size, className)} {...p}>{icon}{children}</a>
    : <Link href={href} prefetch={prefetch} className={buttonClass(variant, size, className)} {...p}>{icon && <LinkIcon>{icon}</LinkIcon>}{children}</Link>;
