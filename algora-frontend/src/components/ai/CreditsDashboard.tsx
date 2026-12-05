'use client';
import { useState, type FormEvent } from 'react';
import { BarList, Badge, Button, Card, Combobox, DataTable, DescriptionList, EmptyState, ErrorState, Grid, Input, Notice, Select, StatCard, StatusBadge, Textarea, useConfirm, useToast } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { api, errorMessage, qs } from '@/lib/api';
import { loadBatches } from '@/lib/options';

const base = '/ai/management/credits';
const modes = ['Hint', 'Get started', 'Debug my code', 'Failing tests', 'Compilation error', 'Runtime error', 'Time limit', 'Memory limit', 'Explain a concept', 'Review my attempt'];
interface Row { credits: number; replies: number; paid: number; free: number; other: number; students?: number }
interface Key {
  id: string; name: string; masked?: string; model?: string; plan: string; enabled: boolean; active: boolean; cooling: boolean; circuitReason?: string;
  requests: number; succeeded: number; failed: number; rateLimited: number; failoversServed: number; tokens: number; averageLatencyMs: number | null; lastSuccess: string | null; lastFailureAt: string | null;
}
interface Summary {
  range: { from: string; to: string };
  credits: { consumed: number; repliesDelivered: number; freeHints: number; safetyReplies: number; activeStudents: number };
  byMode: (Row & { mode: string })[]; byBatch: (Row & { batchId: string; name: string })[]; byChapter: (Row & { chapterId: string; title: string })[]; daily: (Row & { day: string })[];
  provider: { requests: number; succeeded: number; failed: number; rateLimited: number; failovers: number; failureRate: number | null; replyFailureRate: number | null; averageLatencyMs: number | null;
    tokens: { input: number; output: number; total: number; callsWithoutUsage: number; source: string } };
  keys: Key[]; staff: { requests: number; failed: number; tokens: number; note: string };
}
const num = (value?: number | null) => (value ?? 0).toLocaleString();
const pct = (value: number | null | undefined) => value == null ? 'No data' : `${(value * 100).toFixed(value && value < 0.1 ? 1 : 0)}%`;
const when = (value?: string | null) => value ? new Date(value).toLocaleString() : '—';
const istDay = (back: number) => new Date(Date.now() + 330 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);

/** Student credits and provider usage, side by side but counted separately. Built from counts only: no code, prompts or replies. */
export function CreditsDashboard() {
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ from: istDay(6), to: istDay(0) }));
  const [query, setQuery] = useState<Record<string, string>>(draft);
  const [batchName, setBatchName] = useState('');
  const chapters = useApi<{ items: { id: string; title: string }[] }>(draft.batchId ? `${base}/chapters${qs({ batchId: draft.batchId })}` : null);
  const data = useApi<Summary>(`${base}/summary${qs(query)}`, { keep: true });
  const apply = (event: FormEvent) => { event.preventDefault(); setQuery(draft); };
  const s = data.data;
  return <div className="space-y-4">
    <Card title="Filters" description="Dates are India calendar days. Credits reset at midnight IST.">
      <form onSubmit={apply} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Input label="From" type="date" value={draft.from ?? ''} max={draft.to || undefined} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
        <Input label="To" type="date" value={draft.to ?? ''} min={draft.from || undefined} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        <Combobox label="Batch" labelHidden={false} value={draft.batchId ?? ''} selectedLabel={batchName} load={loadBatches} emptyLabel="All batches" placeholder="All batches"
          onChange={(id, option) => { setBatchName(option?.label ?? ''); setDraft({ ...draft, batchId: id, chapterId: '' }); }} />
        <Select label="Chapter" value={draft.chapterId ?? ''} disabled={!draft.batchId} onChange={(e) => setDraft({ ...draft, chapterId: e.target.value })}
          options={[{ value: '', label: draft.batchId ? 'All chapters' : 'Choose a batch first' }, ...(chapters.data?.items ?? []).map((item) => ({ value: item.id, label: item.title }))]} />
        <Select label="Help type" value={draft.mode ?? ''} onChange={(e) => setDraft({ ...draft, mode: e.target.value })} options={[{ value: '', label: 'All' }, ...modes.map((mode) => ({ value: mode, label: mode }))]} />
        <div className="sm:col-span-2 lg:col-span-5"><Button type="submit" loading={data.loading && !!s}>Apply filters</Button></div>
      </form>
    </Card>
    {data.error ? <ErrorState message={data.error} retry={data.reload} /> : !s ? <p role="status" className="text-sm text-fg-muted">Loading usage…</p> : <>
      <section aria-labelledby="credit-heading" className="space-y-3">
        <h2 id="credit-heading" className="text-sm font-semibold text-fg">Student credits</h2>
        <Grid cols={4}>
          <StatCard label="Credits consumed" value={num(s.credits.consumed)} hint="One per saved AI reply" />
          <StatCard label="AI replies delivered" value={num(s.credits.repliesDelivered)} />
          <StatCard label="Free published hints" value={num(s.credits.freeHints)} hint="No provider call" />
          <StatCard label="Active students" value={num(s.credits.activeStudents)} hint={s.credits.safetyReplies ? `${num(s.credits.safetyReplies)} free safety replies` : undefined} />
        </Grid>
      </section>
      <section aria-labelledby="provider-heading" className="space-y-3">
        <h2 id="provider-heading" className="text-sm font-semibold text-fg">Provider usage <span className="font-normal text-fg-muted">(counted separately from credits)</span></h2>
        <Grid cols={4}>
          <StatCard label="Provider requests" value={num(s.provider.requests)} hint={s.provider.failovers ? `${num(s.provider.failovers)} failover ${s.provider.failovers === 1 ? 'attempt' : 'attempts'}` : 'Includes retries and failovers'} />
          <StatCard label="Reported tokens" value={num(s.provider.tokens.total)} hint={`${num(s.provider.tokens.input)} in · ${num(s.provider.tokens.output)} out`} />
          <StatCard label="Failure rate" value={pct(s.provider.failureRate)} tone={s.provider.failureRate && s.provider.failureRate > 0.2 ? 'bad' : 'default'} hint={`${num(s.provider.failed)} failed of ${num(s.provider.requests)} calls`} />
          <StatCard label="Average latency" value={s.provider.averageLatencyMs == null ? 'No data' : `${num(s.provider.averageLatencyMs)} ms`} hint="Per provider call" />
        </Grid>
        <p className="text-xs text-fg-subtle">{s.provider.tokens.source}{s.provider.tokens.callsWithoutUsage ? ` ${num(s.provider.tokens.callsWithoutUsage)} ${s.provider.tokens.callsWithoutUsage === 1 ? 'call' : 'calls'} had no usage report.` : ''} Spend is not estimated here because the provider does not report it.</p>
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Credits by help type"><BarList items={s.byMode.map((row) => ({ key: row.mode, label: row.mode, value: row.credits, sub: row.free ? `${row.free} free` : undefined }))} empty="No Ask AI replies for these filters" /></Card>
        <Card title="Credits by day"><BarList items={s.daily.map((row) => ({ key: row.day, label: row.day, value: row.credits, sub: row.free ? `${row.free} free` : undefined }))} empty="No Ask AI replies for these filters" /></Card>
      </div>
      <Card title="Batches" description="Highest credit use first." flush>
        <DataTable caption="Credits by batch" rows={s.byBatch} rowKey={(row) => row.batchId} empty={<EmptyState compact title="No usage for these filters" />} columns={[
          { key: 'name', header: 'Batch', cell: (row) => <span className="font-medium">{row.name}</span> },
          { key: 'credits', header: 'Credits', align: 'right', cell: (row) => num(row.credits) },
          { key: 'free', header: 'Free hints', align: 'right', optional: true, cell: (row) => num(row.free) },
          { key: 'students', header: 'Students', align: 'right', optional: true, cell: (row) => num(row.students) },
        ]} />
      </Card>
      {query.batchId && <Card title="Chapters" flush>
        <DataTable caption="Credits by chapter" rows={s.byChapter} rowKey={(row) => row.chapterId} empty={<EmptyState compact title="No usage for these filters" />} columns={[
          { key: 'title', header: 'Chapter', cell: (row) => <span className="font-medium">{row.title}</span> },
          { key: 'credits', header: 'Credits', align: 'right', cell: (row) => num(row.credits) },
          { key: 'free', header: 'Free hints', align: 'right', optional: true, cell: (row) => num(row.free) },
          { key: 'students', header: 'Students', align: 'right', optional: true, cell: (row) => num(row.students) },
        ]} />
      </Card>}
      <Card title="API key health" description="Masked labels only. Counts cover the selected dates and include failed calls and failovers." flush>
        <DataTable caption="Student AI key health" rows={s.keys} rowKey={(row) => row.id} empty={<EmptyState compact title="No student AI keys saved" />} columns={[
          { key: 'key', header: 'Key', cell: (row) => <div className="min-w-40"><p className="font-medium">{row.name}</p><p className="text-xs text-fg-muted">{row.masked ?? 'Masked'} · {row.model}</p></div> },
          { key: 'state', header: 'State', cell: (row) => row.cooling ? <Badge tone="warning">Cooling down</Badge> : !row.enabled ? <StatusBadge status="INACTIVE" label="Disabled" /> : row.active ? <StatusBadge status="ACTIVE" label="Primary" /> : <Badge tone="neutral">Backup</Badge> },
          { key: 'requests', header: 'Calls', align: 'right', cell: (row) => num(row.requests) },
          { key: 'failed', header: 'Failed', align: 'right', cell: (row) => `${num(row.failed)}${row.rateLimited ? ` (${num(row.rateLimited)} limited)` : ''}` },
          { key: 'failovers', header: 'Served as failover', align: 'right', optional: true, cell: (row) => num(row.failoversServed) },
          { key: 'tokens', header: 'Tokens', align: 'right', optional: true, cell: (row) => num(row.tokens) },
          { key: 'latency', header: 'Latency', align: 'right', optional: true, cell: (row) => row.averageLatencyMs == null ? '—' : `${num(row.averageLatencyMs)} ms` },
          { key: 'last', header: 'Last success / failure', optional: true, cell: (row) => <span className="text-xs text-fg-muted">{when(row.lastSuccess)} / {when(row.lastFailureAt)}</span> },
        ]} />
      </Card>
      <Card title="Staff teaching preparation" description="Reported separately. It never uses or counts toward student credits.">
        <DescriptionList cols={3} items={[{ label: 'Provider calls', value: num(s.staff.requests) }, { label: 'Failed calls', value: num(s.staff.failed) }, { label: 'Reported tokens', value: num(s.staff.tokens) }]} />
      </Card>
    </>}
  </div>;
}

interface Policy { globalDaily: number; resetsAt: string; rule: string; batches: { batchId: string; name: string; baseDaily: number; baseSource: string; batchTopUp: number; effectiveDaily: number; topUpExpiresAt?: string }[] }
interface Grant { id: string; scope: 'USER' | 'BATCH'; credits: number; reason: string; expiresAt: string; status: string; affected?: number; batch?: { name: string }; student?: { name: string; rollNumber: string }; createdBy?: string }
interface Preview { affected: number; sample: { name: string; rollNumber: string }[]; credits: number; expiresAt: string; currentDaily?: number; newDaily?: number; note: string; batchName?: string }
/** Value for a datetime-local input: the local wall-clock time, not UTC. */
const inDays = (days: number) => { const at = new Date(Date.now() + days * 86_400_000); return new Date(+at - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

/** Effective limits per batch plus temporary top-ups with a preview before saving. */
export function CreditLimits() {
  const policy = useApi<Policy>(`${base}/policy`);
  const grants = useApi<{ items: Grant[] }>(`${base}/grants?status=all`);
  const toast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState(() => ({ scope: 'BATCH', rollNumber: '', batchId: '', credits: '5', expires: inDays(3), reason: '' }));
  const [bounds] = useState(() => ({ min: inDays(0), max: inDays(31) }));
  const [batchName, setBatchName] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const body = () => ({
    scope: form.scope, credits: Number(form.credits), reason: form.reason, expiresAt: new Date(form.expires).toISOString(),
    ...(form.scope === 'USER' ? { rollNumber: form.rollNumber.trim() } : { batchId: form.batchId }),
  });
  const edit = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setPreview(null); setError(''); };
  async function check(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { setPreview(await api<Preview>(`${base}/grants/preview`, { method: 'POST', body: body() })); }
    catch (err) { setPreview(null); setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      await api(`${base}/grants`, { method: 'POST', body: { ...body(), confirmAffected: preview.affected } });
      toast.success('Top-up added');
      setPreview(null);
      setForm({ ...form, reason: '', rollNumber: '' });
      await Promise.all([grants.reload(), policy.reload()]);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }
  async function revoke(grant: Grant) {
    if (!(await confirm({ title: 'End this top-up now?', body: 'Students lose the extra credits immediately. Credits already used stay counted.', confirmLabel: 'End top-up', danger: true }))) return;
    try { await api(`${base}/grants/${grant.id}`, { method: 'DELETE' }); toast.success('Top-up ended'); await Promise.all([grants.reload(), policy.reload()]); }
    catch (err) { toast.error(errorMessage(err)); }
  }
  return <div className="space-y-4">
    <Card title="Daily credit limits" description="The default is set in Student settings (“Daily credits per student”). A batch can override it in Batch controls.">
      {policy.error ? <ErrorState message={policy.error} retry={policy.reload} /> : !policy.data ? <p role="status" className="text-sm text-fg-muted">Loading…</p> : <>
        <Notice tone="info">{policy.data.rule} Credits reset at {new Date(policy.data.resetsAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST.</Notice>
        <div className="-mx-5 mt-4 border-t border-line">
          <DataTable caption="Effective daily credits by batch" rows={policy.data.batches} rowKey={(row) => row.batchId} columns={[
            { key: 'name', header: 'Batch', cell: (row) => <span className="font-medium">{row.name}</span> },
            { key: 'base', header: 'Base limit', align: 'right', cell: (row) => `${row.baseDaily} · ${row.baseSource === 'BATCH_OVERRIDE' ? 'batch override' : 'default'}` },
            { key: 'top', header: 'Active top-up', align: 'right', cell: (row) => row.batchTopUp ? `+${row.batchTopUp}` : '—' },
            { key: 'eff', header: 'Effective per student', align: 'right', cell: (row) => <span className="font-semibold tabular-nums">{row.effectiveDaily}</span> },
          ]} />
        </div>
      </>}
    </Card>
    <Card title="Add a temporary top-up" description="Adds extra credits to the daily limit until it expires. Student top-ups apply in every batch.">
      <form onSubmit={check} className="grid gap-3 sm:grid-cols-2">
        <Select label="Who gets it" value={form.scope} onChange={(e) => edit({ scope: e.target.value })} options={[{ value: 'BATCH', label: 'Every student in a batch' }, { value: 'USER', label: 'One student' }]} />
        {form.scope === 'USER'
          ? <Input label="Student roll number" value={form.rollNumber} maxLength={10} required onChange={(e) => edit({ rollNumber: e.target.value.toUpperCase() })} />
          : <Combobox label="Batch" labelHidden={false} value={form.batchId} selectedLabel={batchName} load={loadBatches} placeholder="Choose a batch" onChange={(id, option) => { setBatchName(option?.label ?? ''); edit({ batchId: id }); }} />}
        <Input label="Extra credits per day" type="number" min={1} max={100} required value={form.credits} onChange={(e) => edit({ credits: e.target.value })} />
        <Input label="Expires" type="datetime-local" required value={form.expires} min={bounds.min} max={bounds.max} hint="Up to 31 days from now, in your local time." onChange={(e) => edit({ expires: e.target.value })} />
        <div className="sm:col-span-2"><Textarea label="Reason (kept in the audit log)" required minLength={5} maxLength={200} rows={2} value={form.reason} onChange={(e) => edit({ reason: e.target.value })} /></div>
        <div className="sm:col-span-2"><Button type="submit" variant="secondary" loading={busy && !preview} disabled={form.scope === 'BATCH' && !form.batchId}>Preview who is affected</Button></div>
      </form>
      {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
      {preview && <div className="mt-4 space-y-3 rounded-lg border border-accent-line bg-accent-soft p-4">
        <p className="text-sm font-medium text-fg">{preview.affected} {preview.affected === 1 ? 'student gets' : 'students get'} +{preview.credits} credits a day until {new Date(preview.expiresAt).toLocaleString()}.</p>
        {preview.currentDaily !== undefined && <p className="text-sm text-fg-muted">Batch limit goes from {preview.currentDaily} to {preview.newDaily} a day.</p>}
        <p className="text-xs text-fg-muted">{preview.note}</p>
        {preview.sample.length > 0 && <p className="text-xs text-fg-muted">Includes: {preview.sample.map((student) => `${student.name} (${student.rollNumber})`).join(', ')}{preview.affected > preview.sample.length ? ` and ${preview.affected - preview.sample.length} more` : ''}.</p>}
        <div className="flex flex-wrap gap-2"><Button onClick={() => void save()} loading={busy}>Confirm top-up</Button><Button variant="ghost" onClick={() => setPreview(null)}>Cancel</Button></div>
      </div>}
    </Card>
    <Card title="Top-ups" flush>
      {grants.error ? <ErrorState message={grants.error} retry={grants.reload} /> : <DataTable caption="Credit top-ups" rows={grants.data?.items ?? []} rowKey={(row) => row.id} empty={<EmptyState compact title="No top-ups yet" />} columns={[
        { key: 'who', header: 'Applies to', cell: (row) => row.scope === 'BATCH' ? <span>{row.batch?.name ?? 'Batch'} <span className="text-xs text-fg-muted">({row.affected ?? '?'} students)</span></span> : <span>{row.student?.name} <span className="text-xs text-fg-muted">{row.student?.rollNumber}</span></span> },
        { key: 'credits', header: 'Extra per day', align: 'right', cell: (row) => `+${row.credits}` },
        { key: 'expires', header: 'Expires', cell: (row) => new Date(row.expiresAt).toLocaleString() },
        { key: 'reason', header: 'Reason', optional: true, cell: (row) => <span className="whitespace-normal text-xs text-fg-muted">{row.reason}{row.createdBy ? ` · ${row.createdBy}` : ''}</span> },
        { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE'} label={row.status === 'ACTIVE' ? 'Active' : row.status === 'REVOKED' ? 'Ended' : 'Expired'} /> },
        { key: 'action', header: 'Action', align: 'right', cell: (row) => row.status === 'ACTIVE' ? <Button size="xs" variant="secondary" onClick={() => void revoke(row)}>End now</Button> : null },
      ]} />}
    </Card>
  </div>;
}
