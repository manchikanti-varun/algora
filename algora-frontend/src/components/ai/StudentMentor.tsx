'use client';
import { Bug, ChevronDown, Compass, FlaskConical, History, Info, Lightbulb, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Checkbox, DifficultyBadge, ErrorState, IconButton, Input, Menu, Modal, Notice, Popover, Select, Textarea, useConfirm } from '@/components/ui';
import { cx } from '@/components/ui/format';
import { useApi } from '@/hooks/useApi';
import { api, ApiError, errorMessage, qs } from '@/lib/api';
import { forgetAiKey, readAiDraft, readAiKey, rememberAiDraft, rememberAiKey } from '@/lib/aiDrafts';
import { useAuth } from '@/lib/auth';
import { hintStages, ReplyCard, type Turn } from './MentorParts';

export type Mode = 'Hint' | 'Get started' | 'Debug my code' | 'Failing tests' | 'Compilation error' | 'Runtime error' | 'Time limit' | 'Memory limit' | 'Explain a concept' | 'Review my attempt';
const base = '/student/ai';
const primary: { mode: Mode; label: string; hint: string; icon: typeof Lightbulb }[] = [
  { mode: 'Hint', label: 'Get a hint', hint: 'One small nudge at a time', icon: Lightbulb },
  { mode: 'Get started', label: 'Get started', hint: 'Find a way in', icon: Compass },
  { mode: 'Debug my code', label: 'Debug my code', hint: 'Find where it goes wrong', icon: Bug },
  { mode: 'Failing tests', label: 'Failing tests', hint: 'Explain a wrong answer', icon: FlaskConical },
];
const more: { mode: Mode; label: string; hint: string }[] = [
  { mode: 'Compilation error', label: 'Compilation error', hint: 'Understand a compiler message' },
  { mode: 'Runtime error', label: 'Runtime error', hint: 'Understand a crash' },
  { mode: 'Time limit', label: 'Time limit exceeded', hint: 'Find what is slow' },
  { mode: 'Memory limit', label: 'Memory limit exceeded', hint: 'Find what uses memory' },
  { mode: 'Explain a concept', label: 'Explain a concept', hint: 'Learn it with a small example' },
  { mode: 'Review my attempt', label: 'Review my attempt', hint: 'Check an updated attempt' },
];
const modeLabel = (mode: string) => [...primary, ...more].find((item) => item.mode === mode)?.label ?? mode;
interface Field { name: string; label: string; kind?: 'code' | 'text' | 'area' | 'number'; required?: boolean; max?: number; min?: number; hint?: string }
const question = (label: string, required = false): Field => ({ name: 'question', label, kind: 'area', max: 2000, required });
const code: Field = { name: 'code', label: 'Your code', kind: 'code', required: true };
const errorField = (required: boolean, label = 'Error message'): Field => ({ name: 'error', label: required ? label : `${label} (optional)`, kind: 'area', max: 1500, required });
const fields: Record<Mode, Field[]> = {
  'Hint': [question('Anything specific? (optional)')],
  'Get started': [question('What feels unclear? (optional)')],
  'Debug my code': [code, errorField(false, 'What goes wrong? Error or wrong output'), question('Anything else? (optional)')],
  'Failing tests': [code,
    { name: 'input', label: 'Failing input (optional)', kind: 'area', max: 650 }, { name: 'expected', label: 'Expected output (optional)', kind: 'area', max: 350 }, { name: 'actual', label: 'Your output (optional)', kind: 'area', max: 350 },
    { name: 'passed', label: 'Tests passed (optional)', kind: 'number', min: 0 }, { name: 'total', label: 'Total tests (optional)', kind: 'number', min: 1 },
    { name: 'result', label: 'Result summary (optional)', max: 250 }, question('Anything else? (optional)')],
  'Compilation error': [code, errorField(true, 'Compiler message'), question('Anything else? (optional)')],
  'Runtime error': [code, errorField(true, 'Error or stack trace'), question('Anything else? (optional)')],
  'Time limit': [code, { name: 'constraints', label: 'Known constraints (optional)', kind: 'area', max: 1200 }, { name: 'result', label: 'Result summary (optional)', max: 250 }, question('Anything else? (optional)')],
  'Memory limit': [code, { name: 'constraints', label: 'Known constraints (optional)', kind: 'area', max: 1200 }, { name: 'result', label: 'Result summary (optional)', max: 250 }, question('Anything else? (optional)')],
  'Explain a concept': [question('Which concept?', true)],
  'Review my attempt': [code, question('What should I look at? (optional)')],
};
interface Conversation { _id: string; language: string; level: number; updatedAt?: string; turnCount?: number; turns?: Turn[] }
interface Credits { limit: number; used: number; remaining: number; baseDaily: number; baseSource: 'BATCH_OVERRIDE' | 'GLOBAL'; batchTopUp: number; personalTopUp: number; resetsAt: string; topUpExpiresAt?: string; cost: 1 }
interface Availability {
  enabled: boolean; provider: boolean; remaining: number; credits: Credits; freeHints: Record<string, number[]>; languages: string[]; codeLimit: number;
  problem: { title: string; number?: number; difficulty: 'EASY' | 'MEDIUM' | 'HARD'; course: string; chapter: string };
}
interface Selection { batchCourseId: string; problemId: string }
interface MentorProps { selection: Selection; chapterAvailable: boolean; onAvailabilityChange: () => Promise<void>; initialMode?: Mode }
interface Problem { message: string; code?: string; retry: boolean }

const resetTime = (iso: string) => `${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST`;
const until = (iso: string) => {
  const minutes = Math.max(1, Math.round((+new Date(iso) - Date.now()) / 60000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const historyLabel = (item: Conversation) => [item.language, item.updatedAt && new Date(item.updatedAt).toLocaleDateString(), `${item.turnCount ?? 0} ${item.turnCount === 1 ? 'reply' : 'replies'}`].filter(Boolean).join(' · ');

export default function StudentMentor({ close, ...props }: MentorProps & { close: () => void }) {
  return <Modal open onClose={close} title="Ask AI" wide><Mentor {...props} /></Modal>;
}

function Mentor({ selection, chapterAvailable, onAvailabilityChange, initialMode }: MentorProps) {
  const { user } = useAuth();
  const confirm = useConfirm();
  const query = qs({ ...selection });
  const available = useApi<Availability>(`${base}/availability${query}`);
  const conversations = useApi<{ items: Conversation[] }>(available.data ? `${base}/conversations${query}` : null);
  const [selected, setSelected] = useState<string | null>(null);
  const conversationId = selected === '' ? null : selected ?? conversations.data?.items[0]?._id;
  const conversation = useApi<Conversation>(conversationId ? `${base}/conversations/${conversationId}` : null);
  const [language, setLanguage] = useState('Java');
  const key = `${user?.id}:${selection.batchCourseId}:${selection.problemId}`;
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...readAiDraft(key), ...(initialMode ? { mode: initialMode } : {}) }));
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState<{ mode: string; question?: string } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [appended, setAppended] = useState<{ id: string; turn: Turn; level: number } | null>(null);
  const [credits, setCredits] = useState<Credits | null>(null);
  // After a reply the form folds to help type, consent and send, so the conversation keeps most of the space.
  const [expanded, setExpanded] = useState(true);
  const inFlight = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLFormElement>(null);
  const mode = (draft.mode as Mode | undefined) ?? 'Hint';
  const guide = available.data;
  const access = !!guide?.enabled && chapterAvailable;
  const current = conversation.data;
  const activeLanguage = current?.language ?? conversations.data?.items.find((item) => item._id === conversationId)?.language ?? language;
  const local = appended?.id === conversationId ? appended : null;
  const level = local?.level ?? current?.level ?? 0;
  const turns = useMemo(() => current?.turns ?? [], [current]);
  const shown = useMemo(() => local && !turns.some((turn) => turn.requestKey === local.turn.requestKey) ? [...turns, local.turn] : turns, [local, turns]);
  const wallet = credits ?? guide?.credits;
  const remaining = wallet?.remaining ?? guide?.remaining ?? 0;
  const nextHintFree = mode === 'Hint' && level < 4 && !!guide?.freeHints[activeLanguage]?.includes(level + 1);
  const cost = nextHintFree ? 0 : 1;
  const specs = fields[mode];
  const change = (field: string, value: string) => {
    const next = { ...draft, [field]: value };
    setDraft(next);
    rememberAiDraft(key, next);
  };
  useEffect(() => {
    const element = list.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [shown.length, waiting]);

  const missing = specs.find((spec) => spec.required && !draft[spec.name]?.trim());
  const hintsDone = mode === 'Hint' && level >= 4;
  const needsAi = cost > 0;
  const blocker =
    !access ? 'Ask AI is unavailable for this problem.'
    : hintsDone ? 'You have used all four hints. Try “Review my attempt” next.'
    : needsAi && !guide?.provider ? 'The AI mentor is unavailable right now. Published hints can still work.'
    : needsAi && remaining < 1 ? `You are out of credits for today. They reset at ${resetTime(wallet!.resetsAt)}.`
    : missing ? `Add “${missing.label.replace(/ \(optional\)$/, '')}” to continue.`
    : !consent ? 'Tick the box above to confirm what is shared.' : '';
  const canSend = !busy && !blocker && !conversation.loading && !conversations.loading;

  function fingerprint() {
    return JSON.stringify([mode, ...specs.map((spec) => [spec.name, draft[spec.name]?.trim() ?? ''])]);
  }
  async function send(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (inFlight.current || !canSend) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    const values = Object.fromEntries(specs.filter((spec) => draft[spec.name]?.trim()).map((spec) =>
      [spec.name, spec.kind === 'number' ? Number(draft[spec.name]) : draft[spec.name]!]));
    const print = fingerprint();
    // Retrying the same content reuses the same key, so a lost response or a double click can never be charged twice.
    const requestKey = readAiKey(key, print) ?? crypto.randomUUID();
    rememberAiKey(key, print, requestKey);
    setWaiting({ mode, question: draft.question?.trim() || undefined });
    try {
      let id = conversationId;
      if (!id) {
        const created = await api<Conversation>(`${base}/conversations`, { method: 'POST', body: { ...selection, language } });
        id = created._id;
        setSelected(id);
        void conversations.reload();
      }
      const result = await api<{ turn: Turn; level: number; credits: Credits }>(`${base}/conversations/${id}/messages`, {
        method: 'POST', body: { ...values, mode, consent: true, requestKey },
      });
      forgetAiKey(key);
      setAppended({ id, turn: result.turn, level: result.level });
      setCredits(result.credits);
      const next = { ...draft, question: '' };
      setDraft(next);
      rememberAiDraft(key, next);
      void conversation.reload();
      void conversations.reload();
      setExpanded(false);
    } catch (err) {
      const apiError = err instanceof ApiError ? err : null;
      // Keep the key only when the server may still be working on, or may have saved, this exact request.
      if (!(apiError && (apiError.status === 0 || apiError.unconfirmed || apiError.code === 'AI_BUSY'))) forgetAiKey(key);
      const outOfCredits = apiError?.code === 'AI_LIMIT' && !!(apiError.details as { resetsAt?: string } | undefined)?.resetsAt;
      const retry = !apiError || ![400, 403, 404].includes(apiError.status);
      const reset = wallet ? resetTime(wallet.resetsAt) : 'midnight IST';
      const text = outOfCredits ? `You are out of credits for today. They reset at ${reset}. Published hints are still free.`
        : apiError?.code === 'AI_BUSY' ? 'Your earlier request is still being processed. Wait a moment, then try again.'
        : apiError?.code === 'AI_RATE' ? apiError.message
        : apiError?.status === 409 ? 'That request did not complete. You were not charged. Try again.'
        : `${errorMessage(err)} You were not charged.`;
      setProblem({ message: text, code: outOfCredits ? 'OUT_OF_CREDITS' : apiError?.code, retry: retry && !outOfCredits });
      if ((apiError && [403, 404].includes(apiError.status)) || outOfCredits) {
        setCredits(null);
        void available.reload();
        if (apiError && apiError.status !== 429) void onAvailabilityChange();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
      setWaiting(null);
    }
  }
  async function remove() {
    if (!conversationId || !(await confirm({ title: 'Delete this conversation?', body: 'The replies are removed for good. Credits already used are not refunded.', confirmLabel: 'Delete', danger: true }))) return;
    setBusy(true);
    setProblem(null);
    try { await api(`${base}/conversations/${conversationId}`, { method: 'DELETE' }); setSelected(''); setAppended(null); void conversations.reload(); }
    catch (err) { setProblem({ message: errorMessage(err), retry: false }); }
    finally { setBusy(false); }
  }
  function choose(next: Mode) {
    change('mode', next);
    setProblem(null);
    setExpanded(true);
    requestAnimationFrame(() => composer.current?.querySelector<HTMLElement>('textarea, input')?.focus());
  }

  if (available.error) return <ErrorState message={available.error} retry={available.reload} />;
  if (!guide) return <div role="status" className="space-y-3" aria-label="Loading"><div className="h-6 w-2/3 animate-pulse rounded bg-subtle" /><div className="h-40 animate-pulse rounded-xl bg-subtle" /><div className="h-24 animate-pulse rounded-xl bg-subtle" /></div>;

  const lastTurn = shown.at(-1);
  const followUps = lastTurn && access ? followUpsFor(lastTurn, level, guide.freeHints[activeLanguage] ?? []) : [];
  const low = !!wallet && wallet.remaining <= 2;
  const items = conversations.data?.items ?? [];
  const moreActive = more.find((item) => item.mode === mode);
  const details = mode === 'Failing tests' ? ['passed', 'total', 'result'] : [];
  // Fold only when there is a conversation to show and nothing required is missing.
  const folded = !expanded && shown.length > 0 && !missing;
  const filled = specs.filter((spec) => draft[spec.name]?.trim()).length;

  return (
    <div className="flex h-[min(46rem,calc(100dvh-8rem))] min-h-[24rem] flex-col gap-3">
      <header className="shrink-0 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <h3 className="break-words text-base font-semibold leading-snug">{guide.problem.number ? `#${guide.problem.number} · ` : ''}{guide.problem.title} <DifficultyBadge d={guide.problem.difficulty} /></h3>
            <p className="text-xs text-fg-muted">{guide.problem.course} · {guide.problem.chapter}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral">{activeLanguage}</Badge>
            {access && wallet && <Popover label={`${remaining} of ${wallet.limit} credits left today. How credits work`} variant="ghost" size="xs" align="end" button={
              <span className="flex items-center gap-1.5"><Badge tone={remaining === 0 ? 'danger' : low ? 'warning' : 'accent'}>{remaining} of {wallet.limit} credits left today</Badge><Info size={13} aria-hidden /></span>}>
              <CreditHelp wallet={wallet} />
            </Popover>}
          </div>
        </div>
        {access && wallet && low && <p className="text-xs text-fg-muted" role="status">{remaining === 0 ? 'No credits left.' : `${plural(remaining, 'credit')} left.`} Credits reset at {resetTime(wallet.resetsAt)} (in {until(wallet.resetsAt)}). Published hints are free.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-56"><Select label="Conversation history" labelHidden value={conversationId ?? ''} disabled={busy} onChange={(event) => { setSelected(event.target.value); setProblem(null); setAppended(null); }}
            options={[{ value: '', label: access ? 'New conversation' : 'No conversation selected' }, ...items.map((item) => ({ value: item._id, label: historyLabel(item) }))]} /></div>
          {access && !conversationId && <Select label="Language" labelHidden value={language} onChange={(event) => setLanguage(event.target.value)} className="w-32" options={guide.languages.map((option) => ({ value: option, label: option }))} />}
          {access && conversationId && <Button size="sm" variant="secondary" icon={<Plus size={14} aria-hidden />} disabled={busy} onClick={() => { setSelected(''); setAppended(null); setProblem(null); }}>New</Button>}
          {access && conversationId && <IconButton label="Delete this conversation" icon={<Trash2 size={15} aria-hidden />} disabled={busy} onClick={() => void remove()} />}
        </div>
      </header>

      {!access && <Notice tone="info" className="shrink-0">Ask AI is turned off for this chapter. You can still read your earlier conversations.</Notice>}
      {access && !guide.provider && <Notice tone="warn" className="shrink-0">The AI mentor is unavailable right now. Published hints can still work, and your draft is saved.</Notice>}
      {(conversations.error || conversation.error) && <ErrorState message={conversations.error ?? conversation.error!} retry={() => void (conversation.error ? conversation.reload() : conversations.reload())} />}

      <div ref={list} tabIndex={0} aria-label="Conversation" className="min-h-[8rem] flex-1 space-y-3 overflow-y-auto rounded-xl bg-canvas p-2 sm:p-3">
        {shown.length === 0 && !waiting && (
          <div className="grid h-full place-items-center px-2 text-center">
            <div className="max-w-sm space-y-1">
              <History size={20} className="mx-auto text-fg-subtle" aria-hidden />
              <p className="font-medium text-fg">{access ? 'Work through it one step at a time' : 'No conversations yet'}</p>
              <p className="text-sm text-fg-muted">{access ? 'Pick the kind of help you need below. Share only what is needed. The mentor guides you and does not hand over the solution.' : 'Nothing has been saved for this problem.'}</p>
            </div>
          </div>
        )}
        {shown.map((turn) => (
          <div key={turn.requestKey} className="space-y-2">
            <div className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-accent-soft px-3 py-2 text-sm text-fg">
              <p className="text-xs font-medium text-accent-fg">{modeLabel(turn.mode)}</p>
              {turn.question && <p className="mt-0.5 whitespace-pre-wrap break-words">{turn.question}</p>}
            </div>
            <ReplyCard turn={turn} />
          </div>
        ))}
        {waiting && (
          <div className="space-y-2" role="status" aria-live="polite">
            <div className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-accent-soft px-3 py-2 text-sm"><p className="text-xs font-medium text-accent-fg">{modeLabel(waiting.mode)}</p>{waiting.question && <p className="mt-0.5 whitespace-pre-wrap break-words">{waiting.question}</p>}</div>
            <div className="rounded-xl border border-line bg-surface p-4 text-sm text-fg-muted"><span className="inline-flex items-center gap-2"><span className="size-2 animate-pulse rounded-full bg-accent" aria-hidden />The mentor is reading your request…</span></div>
          </div>
        )}
        {followUps.length > 0 && !waiting && (
          <div className="flex flex-wrap items-center gap-2 pt-1" role="group" aria-label="Suggested next steps">
            <span className="text-xs text-fg-muted">Next:</span>
            {followUps.map((item) => <Button key={item.label} size="sm" variant="secondary" disabled={busy || (item.paid && (remaining < 1 || !guide.provider))} onClick={() => choose(item.mode)}>
              {item.label}<span className="ml-1 text-xs font-normal text-fg-muted">· {item.paid ? '1 credit' : 'Free'}</span></Button>)}
          </div>
        )}
      </div>

      {access && (
        <form ref={composer} onSubmit={(event) => void send(event)} className={cx("shrink-0 space-y-3 overflow-y-auto rounded-xl border border-line bg-surface p-3", folded ? "" : "max-h-[50%] sm:max-h-[55%]")} aria-label="Ask for help">
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Type of help" className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
              {primary.map((item) => { const Icon = item.icon; const on = mode === item.mode; return (
                <button key={item.mode} type="button" aria-pressed={on} disabled={busy} onClick={() => choose(item.mode)} title={item.hint}
                  className={cx('flex h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] font-medium ring-1 ring-inset transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50',
                    on ? 'bg-accent text-white ring-accent' : 'bg-surface text-fg ring-line-strong hover:bg-hover')}><Icon size={14} aria-hidden />{item.label}</button>); })}
            </div>
            <Menu label="More help" variant="secondary" size="md" align="end" button={<span className="flex items-center gap-1.5">{moreActive ? moreActive.label : 'More help'}<ChevronDown size={14} aria-hidden /></span>}
              items={more.map((item) => ({ label: item.label, description: item.hint, onSelect: () => choose(item.mode) }))} />
          </div>
          {mode === 'Hint' && <HintProgress level={level} nextFree={nextHintFree} />}
          {folded ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-subtle px-3 py-2 text-sm">
              <span className="text-fg-muted">{filled ? `${filled} ${filled === 1 ? 'field' : 'fields'} filled from your draft` : 'Add details to make the reply more specific (optional)'}</span>
              <Button size="xs" variant="secondary" aria-expanded={false} onClick={() => setExpanded(true)}>{filled ? 'Edit details' : 'Add details'}</Button>
            </div>
          ) : <div className="space-y-3">
            {specs.filter((spec) => !details.includes(spec.name)).map((spec) => <FieldInput key={`${mode}:${spec.name}`} spec={spec} value={draft[spec.name] ?? ''} limit={spec.kind === 'code' ? guide.codeLimit : spec.max} onChange={(value) => change(spec.name, value)} />)}
            {details.length > 0 && <details className="rounded-lg border border-line px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium text-fg">Test counts and summary (optional)</summary>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                {specs.filter((spec) => details.includes(spec.name)).map((spec) => <FieldInput key={spec.name} spec={spec} value={draft[spec.name] ?? ''} limit={spec.max} onChange={(value) => change(spec.name, value)} />)}
              </div>
            </details>}
            {shown.length > 0 && !missing && <button type="button" aria-expanded onClick={() => setExpanded(false)} className="rounded px-1 text-xs font-medium text-fg-muted hover:text-fg focus-visible:outline-2">Hide details</button>}
          </div>}
          <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} label="I understand my message and code are sent to an AI provider."
            description="Remove passwords, personal details and anything private first." />
          {problem && (
            <Notice tone={problem.code === 'OUT_OF_CREDITS' || problem.code === 'AI_RATE' ? 'warn' : 'error'} action={problem.retry ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void send()}>Try again</Button> : undefined}>
              {problem.message} <span className="text-fg-subtle">Your draft is saved.</span>
            </Notice>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p id="mentor-send-help" className="min-w-0 flex-1 basis-48 text-xs text-fg-muted" aria-live="polite">
              {blocker || (cost === 0 ? 'Published hint. No credit used.' : `${plural(remaining, 'credit')} left today. A failed request costs nothing.`)}
            </p>
            <Button type="submit" loading={busy} loadingText="Sending…" disabled={!canSend} aria-describedby="mentor-send-help" icon={<Send size={14} aria-hidden />}>
              {mode === 'Hint' ? (hintsDone ? 'All hints used' : `Get hint ${level + 1}`) : 'Send'} · {cost === 0 ? 'Free' : '1 credit'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function HintProgress({ level, nextFree }: { level: number; nextFree: boolean }) {
  return (
    <div className="space-y-1" aria-label={`Hint progress: ${level} of 4 used`}>
      <ol className="grid grid-cols-4 gap-1.5">
        {hintStages.map((name, index) => <li key={name} className={cx('rounded-md px-2 py-1 text-center text-[11px] font-medium', index < level ? 'bg-accent text-white' : index === level ? 'bg-accent-soft text-accent-fg ring-1 ring-inset ring-accent-line' : 'bg-subtle text-fg-subtle')}>
          <span className="sr-only">{index < level ? 'Used: ' : index === level ? 'Next: ' : 'Later: '}</span>{index + 1}. {name}</li>)}
      </ol>
      <p className="text-xs text-fg-muted">{level >= 4 ? 'All four hints are used. “Review my attempt” can look at your latest code.' : `Next: ${hintStages[level]} hint${nextFree ? ' (free, published by your trainers)' : ' (1 credit)'}. Each level is more specific.`}</p>
    </div>
  );
}

function FieldInput({ spec, value, limit, onChange }: { spec: Field; value: string; limit?: number; onChange: (value: string) => void }) {
  if (spec.kind === 'code') return (
    <div className="space-y-1">
      <Textarea label={spec.label} value={value} required={spec.required} rows={8} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" maxLength={limit} placeholder="Paste your attempt here"
        className="max-h-72 overflow-auto whitespace-pre font-mono text-[13px] leading-relaxed" onChange={(event) => onChange(event.target.value)} />
      <div className="flex items-center justify-between text-xs text-fg-subtle"><span>{value.length.toLocaleString()} / {limit?.toLocaleString()} characters</span>{value && <button type="button" onClick={() => onChange('')} className="rounded px-1 font-medium text-fg-muted hover:text-fg focus-visible:outline-2">Clear</button>}</div>
    </div>
  );
  if (spec.kind === 'area') return <Textarea label={spec.label} rows={2} value={value} required={spec.required} maxLength={spec.max} onChange={(event) => onChange(event.target.value)}
    className={['error', 'input', 'expected', 'actual', 'constraints'].includes(spec.name) ? 'font-mono text-[13px]' : undefined} />;
  return <Input label={spec.label} type={spec.kind === 'number' ? 'number' : 'text'} min={spec.min} maxLength={spec.max} value={value} onChange={(event) => onChange(event.target.value)} />;
}

function CreditHelp({ wallet }: { wallet: Credits }) {
  return (
    <div className="space-y-2">
      <p className="font-medium text-fg">Credits</p>
      <ul className="list-disc space-y-1 pl-4 text-fg-muted">
        <li>An AI reply costs 1 credit. You see the cost on the send button before you send.</li>
        <li>Published hints, failed requests and reading old conversations are free.</li>
        <li>You have {wallet.limit} credits today ({wallet.used} used). Credits reset at {resetTime(wallet.resetsAt)}.</li>
        <li>The limit is counted for your account across all your batches. {wallet.baseSource === 'BATCH_OVERRIDE' ? 'This batch sets its own daily limit' : 'This batch uses the default daily limit'} ({wallet.baseDaily}).</li>
        {wallet.batchTopUp + wallet.personalTopUp > 0 && <li>Bonus credits: +{wallet.batchTopUp + wallet.personalTopUp} per day{wallet.topUpExpiresAt ? `, until ${new Date(wallet.topUpExpiresAt).toLocaleString()}` : ''}.</li>}
      </ul>
    </div>
  );
}

/** What to offer after a reply. Each action only selects a help type, so the cost is visible before anything is sent. */
function followUpsFor(turn: Turn, level: number, freeLevels: number[]): { label: string; mode: Mode; paid: boolean }[] {
  const out: { label: string; mode: Mode; paid: boolean }[] = [];
  if (turn.mode === 'Hint' && level < 4) out.push({ label: `Show hint ${level + 1}`, mode: 'Hint', paid: !freeLevels.includes(level + 1) });
  if (turn.mode !== 'Review my attempt' && turn.mode !== 'Explain a concept') out.push({ label: 'Review my updated attempt', mode: 'Review my attempt', paid: true });
  if (['Debug my code', 'Review my attempt', 'Get started'].includes(turn.mode)) out.push({ label: 'Check a failing test', mode: 'Failing tests', paid: true });
  if (turn.mode === 'Hint' && level >= 4) out.push({ label: 'Debug my code', mode: 'Debug my code', paid: true });
  return out.slice(0, 3);
}
