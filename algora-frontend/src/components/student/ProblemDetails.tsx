'use client';
import { ExternalLink, Sparkles } from 'lucide-react';
import { Button, ButtonLink, DifficultyBadge, ErrorState, Spinner } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { qs } from '@/lib/api';
export interface ProblemInfo {
  _id: string; title: string; difficulty: 'EASY' | 'MEDIUM' | 'HARD'; url: string;
  problemNumber?: number; topics?: string[]; premium?: true; hints?: true;
}
/**
 * Problem metadata (not submission data), loaded when the dialog opens. Sections without a value are not rendered.
 * Statements, examples and constraints are not copied: the original problem link is the way to read them.
 */
export function ProblemDetails({ problemId, batchCourseId, onOpenHints, onOpenOriginal }: {
  problemId: string; batchCourseId: string; onOpenHints?: () => void; onOpenOriginal?: () => void;
}) {
  const r = useApi<ProblemInfo>(`/student/problems/${problemId}${qs({ batchCourseId })}`);
  if (r.error) return <ErrorState message={r.error} retry={r.reload} />;
  if (!r.data) return <p role="status" className="flex items-center gap-2 text-sm text-fg-muted"><Spinner /> Loading details…</p>;
  const d = r.data;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <DifficultyBadge d={d.difficulty} />
        {d.problemNumber !== undefined && <span className="tabular-nums text-fg-muted">LeetCode #{d.problemNumber}</span>}
        {d.premium && <span className="rounded bg-subtle px-1.5 py-0.5 text-xs text-fg-muted">Premium on LeetCode</span>}
      </div>
      {d.topics && (
        <section aria-labelledby="pd-topics">
          <h3 id="pd-topics" className="mb-1 text-xs font-medium text-fg-subtle">Topics</h3>
          <ul className="flex flex-wrap gap-1">{d.topics.map((t) => <li key={t} className="rounded bg-subtle px-1.5 py-0.5 text-xs text-fg-muted">{t}</li>)}</ul>
        </section>
      )}
      {d.hints && onOpenHints && (
        <section aria-labelledby="pd-hints">
          <h3 id="pd-hints" className="mb-1 text-xs font-medium text-fg-subtle">Hints</h3>
          <Button size="sm" variant="secondary" icon={<Sparkles size={14} aria-hidden />} onClick={onOpenHints}>Open hints in Ask AI</Button>
        </section>
      )}
      <ButtonLink external href={d.url} variant="secondary" size="sm" icon={<ExternalLink size={14} aria-hidden />} onClick={onOpenOriginal}>
        Read the original problem<span className="sr-only"> on LeetCode (opens in a new tab)</span>
      </ButtonLink>
    </div>
  );
}
