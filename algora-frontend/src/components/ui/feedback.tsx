'use client';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, type LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { Button } from './button';
import { cx } from './format';
import { SlowHint } from './async';

export const Skeleton = ({ className, style }: { className?: string; style?: CSSProperties }) => <div className={cx('animate-pulse rounded-md bg-subtle', className)} style={style} aria-hidden />;
/**
 * Page-shaped placeholders. The shell (navigation, header) stays visible around them, and each variant reserves roughly the
 * space of the page it stands in for, so content does not jump when it arrives. After a noticeable wait they say so.
 *   dashboard: title + metric tiles + panel (default)
 *   list:      breadcrumb + title + progress + a card of rows (student course and chapter pages)
 *   detail:    breadcrumb + title + tabs + panel (admin batch, course and student pages)
 */
export function PageSkeleton({ variant = 'dashboard', rows = 6, label = 'Loading' }: { variant?: 'dashboard' | 'list' | 'detail'; rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} aria-busy className="space-y-6">
      {variant === 'dashboard' ? (
        <>
          <div className="space-y-2"><Skeleton className="h-3 w-32" /><Skeleton className="h-7 w-64" /></div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[84px]" />)}</div>
          <Skeleton className="h-64" />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="space-y-2.5"><Skeleton className="h-3 w-40" /><Skeleton className="h-9 w-72 max-w-full" /><Skeleton className="h-4 w-48" /></div>
            {variant === 'list' && <div className="w-56 space-y-1.5"><Skeleton className="ml-auto h-3 w-28" /><Skeleton className="h-2.5" /></div>}
          </div>
          {variant === 'detail' && <div className="flex gap-4 border-b border-line pb-2">{[64, 72, 68, 96, 72].map((w, i) => <Skeleton key={i} className="h-5" style={{ width: w }} />)}</div>}
          <div className="rounded-xl border border-line bg-surface">
            {variant === 'list' && <div className="border-b border-line px-4 py-2.5"><Skeleton className="h-9" /></div>}
            <div className="divide-y divide-line">
              {Array.from({ length: rows }, (_, i) => (
                <div key={i} className="space-y-2 px-4 py-3.5"><div className="flex justify-between gap-4"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-4 w-20" /></div>{variant === 'list' && <Skeleton className="h-2" />}</div>
              ))}
            </div>
          </div>
        </>
      )}
      <SlowHint active />
    </div>
  );
}
export const TableSkeleton = ({ rows = 5 }: { rows?: number }) => (
  <div role="status" aria-label="Loading" aria-busy className="space-y-2 p-1">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-9" />)}<SlowHint active className="px-1" /></div>
);
export const EmptyState = ({ title, body, action, icon: Icon, compact }: { title: string; body?: ReactNode; action?: ReactNode; icon?: LucideIcon; compact?: boolean }) => (
  <div className={cx('flex flex-col items-center text-center', compact ? 'px-4 py-6' : 'px-6 py-12')}>
    {Icon && <span className="mb-3 grid h-10 w-10 place-items-center rounded-full bg-subtle text-fg-subtle"><Icon size={18} aria-hidden /></span>}
    <p className="text-sm font-medium text-fg">{title}</p>
    {body && <div className="mt-1 max-w-sm text-sm text-fg-muted">{body}</div>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const ErrorState = ({ message, retry, title = 'Something went wrong' }: { message: string; retry?: () => void; title?: string }) => (
  <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-danger-line bg-danger-soft px-4 py-3 text-sm">
    <div className="flex items-start gap-2.5">
      <AlertCircle size={16} className="mt-0.5 shrink-0 text-danger-fg" aria-hidden />
      <div><p className="font-medium text-danger-fg">{title}</p><p className="mt-0.5 text-fg-muted">{message}</p></div>
    </div>
    {retry && <Button variant="secondary" size="sm" onClick={retry}>Try again</Button>}
  </div>
);

type NoticeTone = 'info' | 'warn' | 'error' | 'success';
const noticeTone: Record<NoticeTone, { cls: string; icon: LucideIcon; iconCls: string }> = {
  info: { cls: 'border-info-line bg-info-soft', icon: Info, iconCls: 'text-info-fg' },
  warn: { cls: 'border-warning-line bg-warning-soft', icon: AlertTriangle, iconCls: 'text-warning-fg' },
  error: { cls: 'border-danger-line bg-danger-soft', icon: AlertCircle, iconCls: 'text-danger-fg' },
  success: { cls: 'border-success-line bg-success-soft', icon: CheckCircle2, iconCls: 'text-success-fg' },
};
/** Inline callout. Use for state the user must know about, not for routine explanations. */
export const Notice = ({ tone = 'info', title, children, action, className }: { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) => {
  const t = noticeTone[tone]; const Icon = t.icon;
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cx('flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3 text-sm', t.cls, className)}>
      <Icon size={16} className={cx('mt-0.5 shrink-0', t.iconCls)} aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium text-fg">{title}</p>}
        {children && <div className={cx('text-fg-muted', title ? 'mt-0.5' : '')}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};
