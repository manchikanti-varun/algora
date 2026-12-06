'use client';
import { Trophy } from 'lucide-react';
import { Card, EmptyState, ErrorState, Notice, PageHeader } from '@/components/ui';
import { LeaderboardTable } from '@/components/manage/Leaderboard';
import { ContextPicker } from '@/components/student/ContextPicker';
import { useSync } from '@/components/student/SyncProvider';
import { useContextChoice } from '@/components/student/useContextChoice';
import type { Ctx } from '@/components/student/types';
import { useApi } from '@/hooks/useApi';
export default function Page() {
  const { view, version } = useSync();
  const [choice, choose] = useContextChoice();
  // Only the course and batch list is needed for the picker, and a light request provides it. The ranking itself is requested
  // at the same time: with the remembered choice, or without one (the server then uses the first course, as the dashboard does).
  const list = useApi<{ contexts: Ctx[] }>('/student/contexts');
  const contexts = list.data?.contexts;
  const remembered = choice && contexts && !contexts.some((c) => c.batchCourseId === choice) ? contexts[0]?.batchCourseId : choice ?? undefined;
  const selectedId = contexts ? (contexts.some((c) => c.batchCourseId === remembered) ? remembered : contexts[0]?.batchCourseId) : remembered;
  if (list.error) return <ErrorState message={list.error} retry={list.reload} />;
  const selected = contexts?.find((c) => c.batchCourseId === selectedId);
  return (
    <div className="space-y-4">
      <PageHeader title="Leaderboard" subtitle={selected ? `${selected.courseTitle} · ${selected.batchName}` : undefined}
        actions={contexts ? <ContextPicker contexts={contexts} value={selectedId} onChange={choose} /> : undefined} />
      {view && !view.syncEnabled && <Notice tone="warn" title="Rankings only include problems marked Solved">Progress updates are unavailable right now, so rankings may not show your latest LeetCode activity.</Notice>}
      {contexts && !contexts.length ? <Card><EmptyState icon={Trophy} title="No leaderboard yet" body="Rankings appear once you are enrolled in a course." /></Card> : (
        <Card><LeaderboardTable key={`${remembered ?? 'default'}-${version}`} path="/student/leaderboard" query={{ batchCourseId: remembered }} /></Card>
      )}
    </div>
  );
}
