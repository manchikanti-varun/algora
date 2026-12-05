'use client';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import Link from 'next/link';
import { ActionError, Badge, Button, Card, Checkbox, DownloadButton, EmptyState, ErrorState, Grid, InlineSelect, Modal, Notice, Refreshing, StatCard, StatusBadge, Switch, TableSkeleton, Updating, useToast, usePageTitle } from '@/components/ui';
import { useBatch } from '@/components/manage/BatchContext';
import { useAction } from '@/hooks/useAction';
import { useApi } from '@/hooks/useApi';
import { useUrlState } from '@/hooks/useUrlState';
import { api, qs } from '@/lib/api';
import { isAdmin, useAuth } from '@/lib/auth';
import { useStaffBase } from '@/hooks/useStaffBase';
interface Access { batchCourseId: string; course: { _id: string; title: string }; chapters: { chapterId: string; title: string; order: number; feedbackOpen: boolean }[] }
interface Rating { average: number | null; count: number; didNotAttend?: number }
interface Summary {
  chapter: { _id: string; title: string };
  collection: { open: boolean; openedAt: string | null; closedAt: string | null; deleteAvailableAt: string | null };
  responseCount: number;
  ratings: { class: Rating; lab: Rating; confidence: Rating };
  blockers: { key: string; label: string; count: number }[];
  responses: { total: number; page: number; pageSize: number; items: { _id: string; submittedAt: string; classRating: number | null; classAttended: boolean; labRating: number | null; labAttended: boolean; learningFeedback: string; revisit: string; confidence: number; blockers: string[] }[] };
  deletion: { roleAllowed: boolean; canDelete: boolean; availableAt: string | null; reason: 'COLLECTION_OPEN' | 'NEVER_CLOSED' | 'WAITING' | null };
}
/** All wait times are shown in IST regardless of the viewer's timezone. */
const ist = (d: string) => `${new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })} IST`;
const avg = (r: Rating) => (r.average === null ? '—' : r.average.toFixed(2));
export default function Page() {
  const staffBase = useStaffBase();
  const { batch } = useBatch();
  usePageTitle(`Feedback · ${batch.name}`);
  const { user } = useAuth();
  const toast = useToast();
  const access = useApi<{ items: Access[] }>(`/batches/${batch._id}/chapter-access`);
  // Chapter and page live in the URL so reloads, Back and shared links keep the selection.
  const [u, setU] = useUrlState({ chapter: '', page: '1' });
  const pick = u.chapter;
  const page = Math.max(1, Number(u.page) || 1);
  const setPage = (n: number) => setU({ page: String(n) });
  const [includeStudent, setIncludeStudent] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const options = (access.data?.items ?? []).flatMap((bc) => bc.chapters.map((c) => ({ value: `${bc.course._id}:${c.chapterId}`, label: `${bc.course.title} · ${c.title}`, open: c.feedbackOpen })));
  const selected = options.find((o) => o.value === pick) ?? options[0];
  const [courseId, chapterId] = selected?.value.split(':') ?? [];
  const base = selected ? `/batches/${batch._id}/courses/${courseId}/chapters/${chapterId}/feedback` : null;
  // Response data is loaded only for the selected chapter, on demand.
  // Paging keeps the current responses on screen while the next page loads; a different chapter starts from a skeleton.
  const sum = useApi<Summary>(base ? `${base}${qs({ page, pageSize: 25 })}` : null, { keep: true });
  // An unknown outcome is checked against the summary this page already reads.
  const act = useAction({ verify: async () => { await sum.reload(); } });
  const toggling = act.isPending('toggle');
  const busy = act.isPending('delete');
  if (access.error) return <ErrorState message={access.error} retry={access.reload} />;
  if (!access.data) return <TableSkeleton />;
  if (!options.length) return <EmptyState title="No chapters yet" body="Assign a course to this batch to collect session feedback." />;
  const d = sum.data;
  const admin = isAdmin(user);
  function setCollecting(enabled: boolean) {
    void act.run('toggle', async () => { await api(`${base}`, { method: 'PUT', body: { enabled } }); await sum.reload(); },
      () => toast.success(enabled ? 'Feedback collection opened' : 'Feedback collection closed'));
  }
  function remove() {
    void act.run('delete', async () => {
      const r = await api<{ deleted: number }>(`${base}/responses`, { method: 'DELETE', body: { confirm: true } });
      setPage(1); await sum.reload();
      return r;
    }, (r) => { toast.success(`Deleted ${r.deleted} ${r.deleted === 1 ? 'response' : 'responses'}`); setConfirming(false); });
  }
  const exportPath = `${base}/export${qs({ includeStudent: includeStudent ? 'true' : undefined })}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <InlineSelect label="Chapter" value={selected.value} onChange={(v) => setU({ chapter: v, page: '' })} options={options.map(({ value, label }) => ({ value, label }))} className="max-w-full" />
        {d && (batch.status === 'ARCHIVED'
          ? <StatusBadge status={d.collection.open ? 'ACTIVE' : 'INACTIVE'} label={d.collection.open ? 'Collecting feedback' : 'Closed'} />
          : <Switch checked={d.collection.open} disabled={toggling} showLabel label="Collect feedback" onChange={(enabled) => setCollecting(enabled)} />)}
        <Updating active={toggling || sum.updating} label={toggling ? 'Saving…' : 'Updating…'} />
        <Link href={`${staffBase}/batches/${batch._id}/visibility`} className="text-[13px] text-accent-fg hover:underline">Chapter Access</Link>
      </div>
      {act.errorKey === 'toggle' && <ActionError state={act.state} />}
      {sum.error && <ErrorState message={sum.error} retry={sum.reload} />}
      {!d && !sum.error && <TableSkeleton />}
      {d && (<><Refreshing active={sum.updating} className="space-y-4">
        <Grid cols={4}>
          <StatCard label="Responses" value={d.responseCount} />
          <StatCard label="Class rating" value={avg(d.ratings.class)} hint={`${d.ratings.class.count} rated · ${d.ratings.class.didNotAttend ?? 0} didn’t attend`} />
          <StatCard label="Lab / practice rating" value={avg(d.ratings.lab)} hint={`${d.ratings.lab.count} rated · ${d.ratings.lab.didNotAttend ?? 0} didn’t attend`} />
          <StatCard label="Confidence" value={avg(d.ratings.confidence)} hint="1 = still need help, 5 = independent" />
        </Grid>
        <Card title="Practice blockers">
          <ul className="flex flex-wrap gap-2">{d.blockers.map((b) => <li key={b.key}><Badge tone={b.count ? 'warning' : 'neutral'}>{b.label}: {b.count}</Badge></li>)}</ul>
        </Card>
        <Card title="Responses" flush
          actions={<div className="flex flex-wrap items-center gap-3">
            {admin && <Checkbox label="Include roll number and email" checked={includeStudent} onChange={(e) => setIncludeStudent(e.target.checked)} />}
            <DownloadButton path={exportPath}>Download CSV</DownloadButton>
          </div>}>
          {!d.responses.items.length ? <EmptyState compact title="No responses" body={d.collection.open ? 'Responses will appear as students submit.' : 'Nothing to show for this chapter.'} /> : (
            <ul className="divide-y divide-line">
              {d.responses.items.map((r) => (
                <li key={r._id} className="space-y-1 px-4 py-3 text-sm">
                  <p className="text-xs text-fg-subtle">{ist(r.submittedAt)} · Class {r.classAttended ? r.classRating : 'didn’t attend'} · Lab {r.labAttended ? r.labRating : 'didn’t attend'} · Confidence {r.confidence}</p>
                  <p className="whitespace-pre-line text-fg">{r.learningFeedback}</p>
                  {r.revisit && <p className="text-fg-muted">Revisit: {r.revisit}</p>}
                  {r.blockers.length > 0 && <p className="text-fg-muted">Blockers: {r.blockers.join(', ')}</p>}
                </li>
              ))}
            </ul>
          )}
          {d.responses.total > d.responses.pageSize && (
            <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm">
              <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-fg-muted">Page {page} of {Math.ceil(d.responses.total / d.responses.pageSize)}</span>
              <Button size="sm" variant="ghost" disabled={page * d.responses.pageSize >= d.responses.total} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </Card>
        {admin && (
          <Card title="Delete responses">
            <div className="space-y-3">
              <p className="text-sm text-fg-muted">
                {d.deletion.reason === 'COLLECTION_OPEN' ? 'Deletion is unavailable while feedback is open. Close feedback, then wait 24 hours.'
                  : d.deletion.reason === 'NEVER_CLOSED' ? 'Deletion becomes available 24 hours after feedback is closed.'
                  : d.deletion.reason === 'WAITING' && d.deletion.availableAt ? `Deletion becomes available on ${ist(d.deletion.availableAt)}. Download the CSV in the meantime.`
                  : 'Feedback has been closed for over 24 hours. You can delete these responses now.'}
              </p>
              <Button variant="danger" icon={<Trash2 size={15} aria-hidden />} disabled={!d.deletion.canDelete} onClick={() => setConfirming(true)}>Delete responses</Button>
            </div>
          </Card>
        )}
        </Refreshing>
        <Modal open={confirming} onClose={() => !busy && setConfirming(false)} title="Delete these responses permanently?"
          footer={<>
            <DownloadButton path={exportPath} size="md">Download CSV first</DownloadButton>
            <Button variant="secondary" disabled={busy} onClick={() => { setConfirming(false); act.clear(); }}>Cancel</Button>
            <Button variant="danger" loading={busy} disabled={act.check === 'checking'} onClick={() => remove()}>Delete {d.responseCount} {d.responseCount === 1 ? 'response' : 'responses'}</Button>
          </>}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-fg-muted">Batch</dt><dd className="text-fg">{batch.name}</dd>
            <dt className="text-fg-muted">Chapter</dt><dd className="text-fg">{d.chapter.title}</dd>
            <dt className="text-fg-muted">Responses</dt><dd className="text-fg">{d.responseCount}</dd>
          </dl>
          {act.errorKey === 'delete' && <ActionError compact state={act.state} retryable={false} />}
          <Notice tone="warn">Deletion is permanent and cannot be undone. Feedback stays closed afterwards. The chapter, students and enrollment are not affected.</Notice>
        </Modal>
      </>)}
    </div>
  );
}
