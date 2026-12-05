'use client';
import { useState } from 'react';
import { BarList, Button, Card, DataTable, DescriptionList, EmptyState, ErrorState, Grid, InlineSelect, Notice, StatCard, StatusBadge, Switch, TableSkeleton, usePageTitle, useToast } from '@/components/ui';
import { useBatch } from '@/components/manage/BatchContext';
import { useAction } from '@/hooks/useAction';
import { useApi } from '@/hooks/useApi';
import { api, qs } from '@/lib/api';
interface Row { credits: number; replies: number; paid: number; free: number; students: number }
interface Usage {
  credits: { consumed: number; repliesDelivered: number; freeHints: number; safetyReplies: number; activeStudents: number };
  enrolledStudents: number; byMode: (Row & { mode: string })[]; byChapter: (Row & { chapterId: string })[]; daily: (Row & { day: string })[];
  policy: { baseDaily: number; baseSource: 'BATCH_OVERRIDE' | 'GLOBAL'; globalDaily: number; batchTopUp: number; effectiveDaily: number; topUpExpiresAt?: string; resetsAt: string; rule: string };
}
interface Access {
  batchCourseId: string; status: string; course: { _id: string; title: string };
  chapters: { chapterId: string; title: string; isVisible: boolean; studentAiEnabled: boolean; aiAvailability: string }[];
}
const effective: Record<string, string> = {
  AVAILABLE: 'Available', CHAPTER_HIDDEN: 'Chapter hidden', CHAPTER_DISABLED: 'Ask AI off', CONTEXT_INACTIVE: 'Batch or course unavailable',
  GLOBAL_DISABLED: 'Off for everyone', BATCH_UNAVAILABLE: 'Batch AI off or outside its schedule', PUBLISHED_HINTS_ONLY: 'Published hints only', NO_AI_SOURCE: 'No provider or hints',
};
/** India calendar day, `back` days ago. The server also counts credit days in India time. */
const istDay = (back: number) => new Date(Date.now() + 330 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);
const ranges: Record<string, number> = { today: 0, week: 6, month: 29 };
export default function Page() {
  const { batch } = useBatch();
  usePageTitle(`Ask AI · ${batch.name}`);
  const toast = useToast();
  const [range, setRange] = useState('week');
  const [window, setWindow] = useState(() => ({ from: istDay(6), to: istDay(0) }));
  const usage = useApi<Usage>(`/ai/batch-usage/${batch._id}${qs(window)}`, { keep: true });
  const access = useApi<{ items: Access[] }>(`/batches/${batch._id}/chapter-access`);
  const act = useAction({ verify: async () => { await access.reload(); }, onError: (_key, message, unconfirmed) => toast.error(unconfirmed ? 'Couldn’t confirm the change. Chapter access was reloaded: check it before trying again.' : message) });
  const run = (key: string, fn: () => Promise<unknown>, ok: string) => act.run(key, async () => { await fn(); await Promise.all([access.reload(), usage.reload()]); }, () => toast.success(ok));
  const editable = batch.status !== 'ARCHIVED';
  const pick = (value: string) => { setRange(value); setWindow({ from: istDay(ranges[value]), to: istDay(0) }); };
  if (usage.error) return <ErrorState message={usage.error} retry={usage.reload} />;
  if (!usage.data || !access.data) return <TableSkeleton />;
  const u = usage.data;
  const byChapter = new Map(u.byChapter.map((row) => [row.chapterId, row]));
  const policy = u.policy;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-fg-muted">Ask AI helps students with problems in this batch. Usage below counts credits and replies only. It never includes student code, questions or the mentor’s replies.</p>
        <div className="w-40 shrink-0"><InlineSelect label="Period" value={range} onChange={pick} options={[{ value: 'today', label: 'Today' }, { value: 'week', label: 'Last 7 days' }, { value: 'month', label: 'Last 30 days' }]} /></div>
      </div>
      <Card title="Daily credits" description="Each student gets this many AI replies a day.">
        <DescriptionList cols={4} items={[
          { label: 'Daily credits per student', value: <span className="text-lg font-semibold tabular-nums">{policy.effectiveDaily}</span> },
          { label: 'Base limit', value: `${policy.baseDaily} (${policy.baseSource === 'BATCH_OVERRIDE' ? 'set for this batch' : 'default for all batches'})` },
          { label: 'Active top-up', value: policy.batchTopUp ? `+${policy.batchTopUp} until ${policy.topUpExpiresAt ? new Date(policy.topUpExpiresAt).toLocaleString() : 'it expires'}` : 'None' },
          { label: 'Resets', value: `${new Date(policy.resetsAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST every day` },
        ]} />
        <p className="mt-3 text-xs text-fg-subtle">{policy.rule} A Super Admin can change the limit or add a temporary top-up.</p>
      </Card>
      <Grid cols={4}>
        <StatCard label="Credits used" value={u.credits.consumed.toLocaleString()} hint="One per AI reply" />
        <StatCard label="AI replies" value={u.credits.repliesDelivered.toLocaleString()} />
        <StatCard label="Free published hints" value={u.credits.freeHints.toLocaleString()} hint="No credit used" />
        <StatCard label="Active students" value={`${u.credits.activeStudents} / ${u.enrolledStudents}`} hint="Used Ask AI in this period" />
      </Grid>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Most-used help"><BarList items={u.byMode.map((row) => ({ key: row.mode, label: row.mode, value: row.replies, sub: `${row.credits} ${row.credits === 1 ? 'credit' : 'credits'}` }))} empty="No Ask AI activity in this period" /></Card>
        <Card title="Credits by day"><BarList items={u.daily.map((row) => ({ key: row.day, label: row.day, value: row.credits, sub: row.free ? `${row.free} free` : undefined }))} empty="No credits used in this period" /></Card>
      </div>
      {access.data.items.length === 0 ? <EmptyState title="No courses assigned" body="Assign a course to turn Ask AI on for its chapters." /> : access.data.items.map((bc) => {
        const on = bc.chapters.filter((chapter) => chapter.studentAiEnabled).length;
        const editableCourse = editable && bc.status === 'ACTIVE';
        const bulk = (enabled: boolean) => run(`bulk-${bc.batchCourseId}`, () => api(`/batches/${batch._id}/chapter-access/student-ai/bulk`, { method: 'POST', body: { courseId: bc.course._id, all: true, enabled } }), enabled ? 'Ask AI enabled for all chapters' : 'Ask AI disabled for all chapters');
        return (
          <Card key={bc.batchCourseId} flush={bc.chapters.length > 0} title={<span>{bc.course.title} <span className="text-xs font-normal text-fg-muted">Ask AI on for {on} of {bc.chapters.length} chapters</span></span>}
            actions={editableCourse && bc.chapters.length > 0 && <>
              <Button size="sm" variant="secondary" loading={act.isPending(`bulk-${bc.batchCourseId}`)} disabled={on === bc.chapters.length} onClick={() => void bulk(true)}>Turn on for all</Button>
              <Button size="sm" variant="secondary" loading={act.isPending(`bulk-${bc.batchCourseId}`)} disabled={on === 0} onClick={() => void bulk(false)}>Turn off for all</Button>
            </>}>
            {!bc.chapters.length ? <p className="text-sm text-fg-muted">This course has no chapters yet.</p> : (
              <DataTable caption={`${bc.course.title} Ask AI by chapter`} rows={bc.chapters} rowKey={(chapter) => chapter.chapterId} columns={[
                { key: 'chapter', header: 'Chapter', cell: (chapter) => <span className="font-medium text-fg">{chapter.title}</span> },
                { key: 'ask', header: 'Ask AI', cell: (chapter) => editableCourse
                  ? <Switch checked={chapter.studentAiEnabled} disabled={act.isPending(`ai-${chapter.chapterId}`)} showLabel label={`Ask AI for ${chapter.title}`}
                    onChange={(enabled) => void run(`ai-${chapter.chapterId}`, () => api(`/batches/${batch._id}/courses/${bc.course._id}/chapters/${chapter.chapterId}/student-ai`, { method: 'PUT', body: { enabled } }), enabled ? 'Ask AI enabled' : 'Ask AI disabled')} />
                  : <StatusBadge status={chapter.studentAiEnabled ? 'ACTIVE' : 'INACTIVE'} /> },
                { key: 'status', header: 'Status for students', cell: (chapter) => <StatusBadge status={chapter.aiAvailability === 'AVAILABLE' ? 'ACTIVE' : chapter.aiAvailability === 'CHAPTER_DISABLED' ? 'INACTIVE' : 'WARNING'} label={effective[chapter.aiAvailability] ?? chapter.aiAvailability} /> },
                { key: 'credits', header: 'Credits used', cell: (chapter) => <span className="tabular-nums">{byChapter.get(chapter.chapterId)?.credits ?? 0}</span> },
                { key: 'free', header: 'Free hints', optional: true, cell: (chapter) => <span className="tabular-nums">{byChapter.get(chapter.chapterId)?.free ?? 0}</span> },
                { key: 'students', header: 'Students', optional: true, cell: (chapter) => <span className="tabular-nums">{byChapter.get(chapter.chapterId)?.students ?? 0}</span> },
              ]} />
            )}
          </Card>
        );
      })}
      {!editable && <Notice tone="info">This batch is archived, so Ask AI settings are read-only.</Notice>}
    </div>
  );
}
