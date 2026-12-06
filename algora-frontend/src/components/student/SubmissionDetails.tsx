'use client';
import { ExternalLink } from 'lucide-react';
import { EmptyState, ErrorState, fmtDateTime, Spinner } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { qs } from '@/lib/api';

export interface SubmissionHistory {
  slug: string; label: string; linked: boolean; verified: boolean;
  solvedOn: string | null; verifiedByAlgoraOn: string | null; total: number; note: string;
  submissions: { submissionId: string; status: 'ACCEPTED'; submittedAt: string | null; firstSeenAt: string | null; url: string | null }[];
}

/** "Solved on" only when LeetCode gave a submission time; otherwise the date CodeEdge confirmed the solve. */
export function solvedLabel(e: { solvedOn?: string | null; earliestObservedSolvedAt?: string | null; verifiedByAlgoraOn?: string | null; firstVerifiedAt?: string | null } | null | undefined) {
  const solved = e?.solvedOn ?? e?.earliestObservedSolvedAt ?? null;
  if (solved) return { label: 'Solved on', at: solved };
  const verified = e?.verifiedByAlgoraOn ?? e?.firstVerifiedAt ?? null;
  return verified ? { label: 'Confirmed by CodeEdge on', at: verified } : null;
}

/**
 * Synced accepted submissions for one problem, shown on request (inside the history dialog). Mounted only when opened;
 * reads CodeEdge's database only, never LeetCode. Only fields the provider returns are shown.
 */
export function SubmissionDetails({ slug }: { slug: string }) {
  const h = useApi<SubmissionHistory>(`/student/submissions${qs({ slug })}`);
  if (h.error) return <ErrorState message={h.error} retry={h.reload} />;
  if (!h.data) return <p role="status" className="flex items-center gap-2 text-sm text-fg-muted"><Spinner /> Loading submissions…</p>;
  const d = h.data;
  if (!d.linked) return <p className="text-sm text-fg-muted">Connect your LeetCode account to see synced submissions.</p>;
  if (!d.submissions.length) return <EmptyState compact title="No synced submissions" body={d.verified ? 'This problem is solved and counts. CodeEdge has no individual submission recorded for it.' : 'Accepted submissions appear after your next progress update.'} />;
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-line text-sm">
        {d.submissions.map((s) => (
          <li key={s.submissionId} className="flex items-center justify-between gap-3 py-2">
            <span className="tabular-nums text-fg">{s.submittedAt ? fmtDateTime(s.submittedAt) : `Seen ${fmtDateTime(s.firstSeenAt)}`}</span>
            {s.url
              ? <a className="inline-flex items-center gap-1.5 rounded font-medium text-accent-fg hover:underline focus-visible:outline-2" href={s.url} target="_blank" rel="noopener noreferrer">
                View<ExternalLink size={14} aria-hidden /><span className="sr-only"> submission on LeetCode (opens in a new tab)</span></a>
              : <span className="text-xs text-fg-subtle">No link</span>}
          </li>
        ))}
      </ul>
      {d.total > d.submissions.length && <p className="text-xs text-fg-subtle">Latest {d.submissions.length} of {d.total}.</p>}
    </div>
  );
}
