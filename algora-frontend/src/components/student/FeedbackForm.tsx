'use client';
import { useEffect, useId, useState } from 'react';
import { ActionError, Button, Checkbox, Modal, Notice, SlowHint, Textarea } from '@/components/ui';
import { useAction } from '@/hooks/useAction';
import { useApi } from '@/hooks/useApi';
import { api } from '@/lib/api';
interface FormInfo { open: boolean; submitted: boolean; revisitOptions: { value: string; label: string; kind: 'PROBLEM' | 'TOPIC' }[] }
type Rating = number | 'DIDNT_ATTEND' | null;
const BLOCKERS = [
  ['NOT_ENOUGH_TIME', 'Not enough time'], ['TOO_DIFFICULT', 'Problems were too difficult'], ['STUCK_NO_HELP', 'I got stuck and couldn’t get help'],
  ['PLATFORM_ISSUE', 'Platform issue'], ['NOTHING', 'Nothing'],
] as const;
const OTHER = '__other__';
function RatingGroup({ legend, value, onChange, allowSkip, labels, error }: {
  legend: string; value: Rating; onChange: (v: Rating) => void; allowSkip?: boolean; labels?: [string, string]; error?: string;
}) {
  const name = useId();
  const item = (v: number | 'DIDNT_ATTEND', text: string) => (
    <label key={String(v)} className={`cursor-pointer rounded-lg border px-3 py-1.5 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:focus-visible]:outline-2 ${value === v ? 'border-accent' : 'border-line-strong'}`}>
      <input type="radio" name={name} className="sr-only" checked={value === v} onChange={() => onChange(v)} />{text}
    </label>
  );
  return (
    <fieldset className="space-y-2" aria-invalid={!!error || undefined}>
      <legend className="text-sm font-medium text-fg">{legend} <span className="text-danger-fg" aria-hidden>*</span></legend>
      <div className="flex flex-wrap gap-2">{[1, 2, 3, 4, 5].map((n) => item(n, String(n)))}{allowSkip && item('DIDNT_ATTEND', 'Didn’t attend')}</div>
      {labels && <p className="flex justify-between text-xs text-fg-muted"><span>1 · {labels[0]}</span><span>5 · {labels[1]}</span></p>}
      {error && <p className="text-xs text-danger-fg" role="alert">{error}</p>}
    </fieldset>
  );
}
/** Student feedback for one chapter. The server resolves identity, enrollment and access; only answers are sent. */
export function FeedbackForm({ chapterId, batchCourseId, open, onClose, onSubmitted, onAlreadySubmitted }: { chapterId: string; batchCourseId: string; open: boolean; onClose: () => void; onSubmitted: () => void; onAlreadySubmitted?: () => void }) {
  const info = useApi<FormInfo>(open ? `/student/chapters/${chapterId}/feedback?batchCourseId=${batchCourseId}` : null);
  const [classRating, setClass] = useState<Rating>(null);
  const [labRating, setLab] = useState<Rating>(null);
  const [text, setText] = useState('');
  const [revisitPick, setPick] = useState('');
  const [custom, setCustom] = useState('');
  const [confidence, setConfidence] = useState<Rating>(null);
  const [blockers, setBlockers] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);
  // Submitting is idempotent on the server. If the answer is lost, the form's own read tells whether the response was stored.
  const action = useAction({ verify: async () => {
    const latest = await api<FormInfo>(`/student/chapters/${chapterId}/feedback?batchCourseId=${batchCourseId}`);
    info.setData(latest);
    return latest.submitted;
  } });
  const busy = action.isPending('submit');
  const toggleBlocker = (key: string, on: boolean) => setBlockers((cur) => (on ? (key === 'NOTHING' ? ['NOTHING'] : [...cur.filter((b) => b !== 'NOTHING'), key]) : cur.filter((b) => b !== key)));
  async function submit() {
    const e: Record<string, string> = {};
    if (classRating === null) e.class = 'Choose a rating';
    if (labRating === null) e.lab = 'Choose a rating';
    if (!text.trim()) e.text = 'Please answer this question';
    if (confidence === null) e.confidence = 'Choose a rating';
    setErrors(e);
    if (Object.keys(e).length) return;
    const revisit = (revisitPick === OTHER ? custom : revisitPick).trim();
    // The answers stay in state on failure, so a retry sends exactly what the student wrote.
    await action.run('submit',
      () => api(`/student/chapters/${chapterId}/feedback`, { method: 'POST', body: { batchCourseId, answers: { classRating, labRating, learningFeedback: text.trim(), ...(revisit ? { revisit } : {}), confidence, blockers } } }),
      () => { setDone(true); onSubmitted(); });
  }
  const finished = done || info.data?.submitted;
  const already = info.data?.submitted === true;
  useEffect(() => { if (already) onAlreadySubmitted?.(); }, [already, onAlreadySubmitted]);
  return (
    <Modal open={open} onClose={onClose} wide title="Session feedback" description="Optional. It does not affect your progress, scores or access."
      footer={finished ? <Button onClick={onClose}>Close</Button> : <>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void submit()} loading={busy} loadingText="Submitting…" disabled={!info.data?.open || action.check === 'checking'}>Submit feedback</Button>
      </>}>
      {info.error ? <Notice tone="error" action={<Button size="sm" variant="secondary" onClick={() => void info.reload()}>Try again</Button>}>{info.error}</Notice>
        : !info.data ? <div role="status"><p className="text-sm text-fg-muted">Loading…</p><SlowHint active /></div> : finished ? (
        <Notice tone="success" title="Feedback submitted">Thank you. You can only submit once for this chapter.</Notice>
      ) : !info.data.open ? <Notice tone="warn">Feedback is closed for this chapter.</Notice> : (
        <form className="space-y-5" onSubmit={(ev) => { ev.preventDefault(); void submit(); }} noValidate>
          <ActionError state={action.state} retryLabel="Submit again" />
          <SlowHint active={busy} />
          <RatingGroup legend="1. How would you rate today’s class?" value={classRating} onChange={setClass} allowSkip error={errors.class} />
          <RatingGroup legend="2. How would you rate today’s lab or practice?" value={labRating} onChange={setLab} allowSkip error={errors.lab} />
          <Textarea required label="3. What helped you learn today, or what’s one thing we should change for the next session?" hint="You can mention a person, example, or activity."
            value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} error={errors.text} />
          <div className="space-y-2">
            <label className="block text-sm font-medium text-fg" htmlFor="fb-revisit">4. Which topic or problem should we revisit? <span className="font-normal text-fg-muted">(optional)</span></label>
            <select id="fb-revisit" value={revisitPick} onChange={(e) => setPick(e.target.value)} className="block w-full rounded-lg border-0 bg-surface px-3 py-2 text-sm ring-1 ring-inset ring-line-strong">
              <option value="">Select one…</option>
              {info.data.revisitOptions.map((o) => <option key={`${o.kind}:${o.value}`} value={o.value}>{o.kind === 'TOPIC' ? `Topic: ${o.label}` : o.label}</option>)}
              <option value={OTHER}>Something else…</option>
            </select>
            {revisitPick === OTHER && <input aria-label="Your topic or problem" maxLength={300} value={custom} onChange={(e) => setCustom(e.target.value)} className="block w-full rounded-lg border-0 bg-surface px-3 py-2 text-sm ring-1 ring-inset ring-line-strong" />}
          </div>
          <RatingGroup legend="5. How confident are you that you can solve a similar problem on your own now?" value={confidence} onChange={setConfidence} labels={['I still need help', 'I can solve it independently']} error={errors.confidence} />
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-fg">6. Did anything make today’s practice harder for you? <span className="font-normal text-fg-muted">(select all that apply)</span></legend>
            {BLOCKERS.map(([key, label]) => <Checkbox key={key} label={label} checked={blockers.includes(key)} onChange={(e) => toggleBlocker(key, e.target.checked)} />)}
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
