'use client';
import { Check, Copy, Gift, Sparkles } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Badge, Disclosure } from '@/components/ui';
import { cx } from '@/components/ui/format';

export type Source = 'PUBLISHED_HINT' | 'POLICY' | 'PROVIDER' | 'SAFETY_FALLBACK';
export interface Answer {
  diagnosis?: string; location?: string; explanation?: string; question?: string; diagnosticTest?: string; nextAction?: string;
  confidence?: string; example?: string;
}
export interface Turn {
  requestKey: string; mode: string; question?: string; answer: Answer; at?: string; source?: Source; credits?: number; hintLevel?: number;
}
export const hintStages = ['Understanding', 'Observation', 'Direction', 'Refinement'];

/** Copies text. Falls back to a hidden textarea inside the open dialog, because content outside a modal dialog cannot take focus. */
async function copyText(text: string, host: HTMLElement | null) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  (host?.closest('dialog') ?? document.body).appendChild(box);
  box.select();
  try { return document.execCommand('copy'); } finally { box.remove(); }
}

export function CopyButton({ text, label = 'Copy code' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const ref = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  async function copy() {
    setState((await copyText(text, ref.current)) ? 'done' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 2000);
  }
  return (
    <button ref={ref} type="button" onClick={() => void copy()} aria-label={label}
      className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2">
      {state === 'done' ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      <span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}</span>
    </button>
  );
}

/** Monospace block with horizontal scroll for long lines and a copy control. */
export function CodeBlock({ code, title }: { code: string; title?: string }) {
  return (
    <figure className="min-w-0 overflow-hidden rounded-lg border border-line bg-subtle">
      <figcaption className="flex items-center justify-between gap-2 border-b border-line px-3 py-1">
        <span className="text-xs font-medium text-fg-muted">{title ?? 'Example'}</span>
        <CopyButton text={code} />
      </figcaption>
      <pre tabIndex={0} aria-label={title ?? 'Code example'} className="max-h-60 overflow-auto p-3 font-mono text-[13px] leading-relaxed text-fg"><code>{code}</code></pre>
    </figure>
  );
}

/** Plain text with `inline code` spans and, defensively, fenced blocks. Anything else is shown as text. */
export function RichText({ text, className }: { text: string; className?: string }) {
  const blocks = text.split(/```[a-z+#]*\n?([\s\S]*?)```/g);
  return (
    <div className={cx('space-y-2 break-words', className)}>
      {blocks.map((part, index) => index % 2 === 1
        ? <CodeBlock key={index} code={part.trim()} />
        : part.trim() && <p key={index} className="whitespace-pre-wrap">{part.split(/(`[^`\n]+`)/g).map((piece, at) => /^`[^`\n]+`$/.test(piece)
          ? <code key={at} className="rounded bg-subtle px-1 py-0.5 font-mono text-[0.85em] text-fg ring-1 ring-inset ring-line">{piece.slice(1, -1)}</code> : piece)}</p>)}
    </div>
  );
}

const confidenceLabel: Record<string, { label: string; tone: 'success' | 'warning' | 'neutral' }> = {
  confirmed: { label: 'Confirmed from your input', tone: 'success' },
  likely: { label: 'Likely cause', tone: 'warning' },
  unknown: { label: 'Need more information', tone: 'neutral' },
};
export const costLabel = (turn: Turn) => turn.source === 'PUBLISHED_HINT' ? 'Free · published hint' : turn.source === 'POLICY' || turn.source === 'SAFETY_FALLBACK' ? 'Free · no credit used'
  : turn.credits === undefined ? 'AI reply' : turn.credits ? `${turn.credits} credit used` : 'Free';

function Section({ label, children }: { label: string; children: ReactNode }) {
  return <div className="space-y-1"><h5 className="text-xs font-semibold uppercase tracking-wide text-fg-subtle">{label}</h5><div className="text-sm text-fg">{children}</div></div>;
}

/** One mentor reply. The next step is the focal point. Technical details sit behind a disclosure. */
export function ReplyCard({ turn }: { turn: Turn }) {
  const a = turn.answer;
  const published = turn.source === 'PUBLISHED_HINT';
  const confidence = a.confidence ? confidenceLabel[a.confidence] : undefined;
  return (
    <article aria-label={`Mentor reply to ${turn.mode}`} className="space-y-3 rounded-xl border border-line bg-surface p-4 shadow-panel">
      <header className="flex flex-wrap items-center gap-2">
        {published
          ? <Badge tone="success"><Gift size={12} aria-hidden /> Published hint · Free</Badge>
          : <Badge tone="accent"><Sparkles size={12} aria-hidden /> AI mentor</Badge>}
        {turn.hintLevel ? <Badge tone="neutral">Hint {turn.hintLevel} of 4 · {hintStages[turn.hintLevel - 1]}</Badge> : null}
        {confidence && <Badge tone={confidence.tone}>{confidence.label}</Badge>}
      </header>
      {a.diagnosis && <p className="text-[15px] font-medium text-fg">{a.diagnosis}</p>}
      {a.location && <Section label="Look at"><code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-[13px] ring-1 ring-inset ring-line">{a.location}</code></Section>}
      {a.explanation && <RichText text={a.explanation} className="text-sm text-fg" />}
      {a.example && <CodeBlock code={a.example} title="Small example" />}
      {a.diagnosticTest && <Section label="Try this check"><RichText text={a.diagnosticTest} /></Section>}
      {a.question && <Section label="Think about"><RichText text={a.question} /></Section>}
      {a.nextAction && (
        <div className="rounded-lg border border-accent-line bg-accent-soft px-3 py-2.5">
          <h5 className="text-xs font-semibold uppercase tracking-wide text-accent-fg">Your next step</h5>
          <RichText text={a.nextAction} className="mt-1 text-sm text-fg" />
        </div>
      )}
      <Disclosure className="!shadow-none" summary={<span className="text-xs font-medium text-fg-muted">Details</span>}>
        <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          <div><dt className="text-fg-subtle">Source</dt><dd className="text-fg">{published ? 'Published by your trainers' : turn.source === 'POLICY' ? 'CodeEdge guidance policy' : 'AI mentor'}</dd></div>
          <div><dt className="text-fg-subtle">Cost</dt><dd className="text-fg">{costLabel(turn)}</dd></div>
          <div><dt className="text-fg-subtle">Help type</dt><dd className="text-fg">{turn.mode}</dd></div>
          {turn.at && <div><dt className="text-fg-subtle">Time</dt><dd className="text-fg">{new Date(turn.at).toLocaleString()}</dd></div>}
        </dl>
      </Disclosure>
    </article>
  );
}
