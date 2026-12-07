'use client';
import { useState } from 'react';
import { Copy, UserCheck } from 'lucide-react';
import {
  Badge, Button, Card, Combobox, DataTable, DownloadButton, EmptyState, ErrorState, fmtDate, Grid, InlineSelect, Notice, Pagination,
  SearchInput, StatCard, TableSkeleton, Textarea, usePageTitle, useToast,
} from '@/components/ui';
import { useBatch } from '@/components/manage/BatchContext';
import { useDebouncedUrlText } from '@/components/manage/Filters';
import { useApi } from '@/hooks/useApi';
import { useUrlState } from '@/hooks/useUrlState';
import { api, errorMessage, qs } from '@/lib/api';
import { isAdmin, useAuth } from '@/lib/auth';
import { ROLE_ORIGINS } from '@/lib/nav';
import { loadColleges } from '@/lib/options';
interface Row { _id: string; fullName: string; rollNumber: string | null; college: string | null; status: 'PENDING' | 'ENROLLED'; requestedAt: string | null; enrolledAt: string | null }
interface List { counts: { pending: number; enrolled: number }; total: number; page: number; pageSize: number; items: Row[] }
interface RollSummary { enrolled: string[]; alreadyEnrolled: string[]; unmatched: string[]; invalid: string[]; duplicates: string[] }
const STATUSES = [{ value: '', label: 'All statuses' }, { value: 'PENDING', label: 'Pending Approval' }, { value: 'ENROLLED', label: 'Enrolled' }];
const PAGE_SIZE = 25;
/** Super Admin: the batch's registration link, its access requests, and approvals. */
export default function Page() {
  const { user } = useAuth();
  if (!isAdmin(user)) return <Card><EmptyState title="This page is not available" body="Access requests are approved by the Super Admin." /></Card>;
  return <AccessRequests />;
}
function AccessRequests() {
  const { batch } = useBatch();
  usePageTitle(`Access Requests · ${batch.name}`);
  const toast = useToast();
  const [f, set] = useUrlState({ q: '', collegeId: '', status: '', page: '1' });
  const [text, setText] = useDebouncedUrlText(f.q, (q) => set({ q, page: '' }));
  const page = Math.max(1, Number(f.page) || 1);
  const filters = { q: f.q, collegeId: f.collegeId, status: f.status };
  const list = useApi<List>(`/batches/${batch._id}/access-requests${qs({ ...filters, page, pageSize: PAGE_SIZE })}`, { keep: true });
  const link = useApi<{ code: string; open: boolean }>(`/batches/${batch._id}/access-requests/link`);
  const [busy, setBusy] = useState<string | null>(null);
  const [rolls, setRolls] = useState('');
  const [summary, setSummary] = useState<RollSummary | null>(null);
  const ro = batch.status === 'ARCHIVED';
  // A selection belongs to the rows on screen: a new search, filter or page starts a fresh one.
  const view = `${f.q}|${f.collegeId}|${f.status}|${page}`;
  const [selection, setSelection] = useState<{ view: string; ids: Set<string> }>({ view, ids: new Set() });
  const selected = selection.view === view ? selection.ids : new Set<string>();
  const setSelected = (ids: Set<string> | ((s: Set<string>) => Set<string>)) => setSelection({ view, ids: typeof ids === 'function' ? ids(selected) : ids });
  const joinUrl = link.data ? `${ROLE_ORIGINS.student ?? (typeof window === 'undefined' ? '' : window.location.origin)}/student/join/${link.data.code}` : '';
  const pendingOnPage = (list.data?.items ?? []).filter((r) => r.status === 'PENDING');
  async function approve(ids: string[], key: string) {
    if (busy || !ids.length) return;
    setBusy(key);
    try {
      const r = await api<{ summary: Record<string, number> }>(`/batches/${batch._id}/access-requests/approve`, { method: 'POST', body: { studentIds: ids } });
      const n = r.summary.ENROLLED ?? 0;
      toast.success(n === 1 ? 'Student approved and enrolled' : `${n} students approved and enrolled`);
      setSelected(new Set());
      await list.reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  async function approveRolls() {
    if (busy || !rolls.trim()) return;
    setBusy('rolls');
    try {
      setSummary(await api<RollSummary>(`/batches/${batch._id}/access-requests/approve-rolls`, { method: 'POST', body: { rollNumbers: rolls } }));
      setRolls('');
      await list.reload();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOnPage = pendingOnPage.length > 0 && pendingOnPage.every((r) => selected.has(r._id));
  const toolbar = (
    <>
      <SearchInput value={text} onChange={setText} placeholder="Name or roll number" label="Name or roll number" />
      <Combobox label="College" value={f.collegeId} onChange={(collegeId) => set({ collegeId, page: '' })} load={loadColleges} emptyLabel="All colleges" />
      <InlineSelect label="Status" value={f.status} onChange={(status) => set({ status, page: '' })} options={STATUSES} />
      <Button size="sm" icon={<UserCheck size={15} aria-hidden />} disabled={ro || !selected.size} loading={busy === 'selected'} loadingText="Approving…"
        onClick={() => void approve([...selected], 'selected')}>Approve selected{selected.size ? ` (${selected.size})` : ''}</Button>
      <DownloadButton path={`/batches/${batch._id}/access-requests/export${qs(filters)}`} loadingText="Downloading…" disabled={!list.data || list.data.total === 0}>Download Students</DownloadButton>
    </>
  );
  return (
    <div className="space-y-6">
      <Card title="Registration link" description="Share this one link with the whole class. Students sign in with Google, complete their profile and request access.">
        {link.error ? <ErrorState message={link.error} retry={link.reload} /> : !link.data ? <p className="text-sm text-fg-muted">Loading link…</p> : (
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-subtle px-3 py-2 text-[13px] text-fg" title={joinUrl}>{joinUrl}</code>
            <Button size="sm" variant="secondary" icon={<Copy size={15} aria-hidden />}
              onClick={() => void navigator.clipboard.writeText(joinUrl).then(() => toast.success('Link copied'), () => toast.error('Copy failed. Select the link and copy it.'))}>Copy link</Button>
            {!link.data.open && <Notice tone="warn" className="w-full">This batch is not accepting new requests (it is completed or archived).</Notice>}
          </div>
        )}
      </Card>
      <Grid cols={2}>
        <StatCard label="Pending Approval" value={list.data?.counts.pending ?? '…'} tone={list.data?.counts.pending ? 'warn' : 'default'} />
        <StatCard label="Enrolled" value={list.data?.counts.enrolled ?? '…'} tone="good" />
      </Grid>
      <Card title="Approve & Enroll by roll number" description="Paste roll numbers, one per line or separated by commas. Registered students are enrolled in this batch.">
        <div className="space-y-3">
          <Textarea label="Roll numbers" labelHidden value={rolls} onChange={(e) => setRolls(e.target.value)} rows={4} placeholder={'22AG1A0501\n22AG1A0502'} disabled={ro} />
          <Button onClick={() => void approveRolls()} disabled={ro || !rolls.trim()} loading={busy === 'rolls'} loadingText="Approving…">Approve &amp; Enroll</Button>
          {summary && <RollResult summary={summary} />}
        </div>
      </Card>
      {ro && <Notice tone="warn">This batch is archived, so requests cannot be approved.</Notice>}
      <Card flush>
        {list.error ? <div className="p-4"><ErrorState message={list.error} retry={list.reload} /></div> : (
          <>
            <DataTable updating={list.updating} toolbar={toolbar} caption="Access requests" columnsKey="access-requests" rows={list.data?.items ?? []} rowKey={(r) => r._id}
              empty={!list.data ? <TableSkeleton /> : <EmptyState title={f.q || f.collegeId || f.status ? 'No students match these filters' : 'No requests yet'}
                body={f.q || f.collegeId || f.status ? undefined : 'Students appear here after they request access with the registration link.'} />}
              columns={[
                { key: 'select', name: 'Select', header: <input type="checkbox" aria-label="Select all pending students on this page" className="h-4 w-4" checked={allOnPage} disabled={ro || !pendingOnPage.length}
                    onChange={() => setSelected(allOnPage ? new Set() : new Set(pendingOnPage.map((r) => r._id)))} />,
                  cell: (r) => r.status === 'PENDING' ? <input type="checkbox" aria-label={`Select ${r.fullName}`} className="h-4 w-4" checked={selected.has(r._id)} disabled={ro} onChange={() => toggle(r._id)} /> : null },
                { key: 'name', header: 'Student', cell: (r) => <div><p className="font-medium text-fg">{r.fullName}</p><p className="text-xs tabular-nums text-fg-subtle">{r.rollNumber ?? '—'}</p></div> },
                { key: 'college', header: 'College', optional: true, cell: (r) => r.college ?? '—' },
                { key: 'status', header: 'Status', cell: (r) => r.status === 'ENROLLED' ? <Badge tone="success">Enrolled</Badge> : <Badge tone="warning">Pending Approval</Badge> },
                { key: 'when', header: 'Requested', optional: true, cell: (r) => (r.requestedAt ? fmtDate(r.requestedAt) : '—') },
                { key: 'actions', header: 'Actions', cell: (r) => r.status === 'PENDING'
                  ? <Button size="xs" disabled={ro} loading={busy === r._id} loadingText="Approving…" onClick={() => void approve([r._id], r._id)}>Approve</Button> : null },
              ]} />
            {list.data && <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={(p) => set({ page: String(p) })} />}
          </>
        )}
      </Card>
    </div>
  );
}
function RollResult({ summary }: { summary: RollSummary }) {
  const line = (label: string, items: string[], tone: 'success' | 'neutral' | 'warning' | 'danger', note?: string) => items.length ? (
    <div className="space-y-1">
      <p className="text-sm font-medium text-fg"><Badge tone={tone}>{items.length}</Badge> {label}</p>
      {note && <p className="text-xs text-fg-muted">{note}</p>}
      <p className="break-words font-mono text-xs text-fg-muted">{items.join(', ')}</p>
    </div>
  ) : null;
  return (
    <div role="status" className="space-y-3 rounded-lg border border-line bg-subtle p-4">
      {line('Enrolled', summary.enrolled, 'success')}
      {line('Already enrolled', summary.alreadyEnrolled, 'neutral')}
      {line('Not registered yet', summary.unmatched, 'warning', 'Nothing was reserved. These students register with the link and request access; approve them here afterwards.')}
      {line('Not a valid roll number (10 letters or digits)', summary.invalid, 'danger')}
      {line('Listed more than once (counted once)', summary.duplicates, 'neutral')}
      {!summary.enrolled.length && !summary.alreadyEnrolled.length && !summary.unmatched.length && !summary.invalid.length && <p className="text-sm text-fg-muted">No roll numbers found.</p>}
    </div>
  );
}
