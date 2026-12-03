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

/** "Solved on" only when LeetCode gave a submission time; otherwise the date Algora verified it. */
export function solvedLabel(e: { solvedOn?: string | null; earliestObservedSolvedAt?: string | null; verifiedByAlgoraOn?: string | null; firstVerifiedAt?: string | null } | null | undefined) {
  const solved = e?.solvedOn ?? e?.earliestObservedSolvedAt ?? null;
  if (solved) return { label: 'Solved on', at: solved };
  const verified = e?.verifiedByAlgoraOn ?? e?.firstVerifiedAt ?? null;
  return verified ? { label: 'Verified by Algora on', at: verified } : null;
}

/**
 * Lazy-loaded per-problem history. Mounted only when the student opens it, and reads Algora's database only: opening it
 * never contacts LeetCode. Only fields the provider actually returns are shown (accepted status and submission time).
 */
export function SubmissionDetails({ slug }: { slug: string }) {
  const h = useApi<SubmissionHistory>(`/student/submissions${qs({ slug })}`);
  if (h.error) return <ErrorState message={h.error} retry={h.reload} />;
  if (!h.data) return <p className="flex items-center gap-2 text-xs text-fg-muted"><Spinner /> Loading submission details…</p>;
  const d = h.data;
  const when = solvedLabel(d);
  return (
    <section aria-label={`Submission details for ${slug}`} className="space-y-2 rounded-md border border-line bg-subtle p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-fg">{d.label}</h3>
        {when && <p className="text-xs text-fg-muted">{when.label} {fmtDateTime(when.at)}</p>}
      </div>
      {!d.linked ? <p className="text-xs text-fg-muted">Connect and share your LeetCode account to see synced submissions.</p>
        : !d.submissions.length ? (
          <EmptyState compact title={d.verified ? 'No individual submissions recorded' : 'No accepted submissions synced yet'}
            body={d.verified ? 'This problem was verified before Algora kept per-submission history, or the submission had no id. It still counts.' : 'Accepted submissions appear here after your next progress update.'} />
        ) : (
          <ul className="divide-y divide-line text-[13px]">
            {d.submissions.map((s) => (
              <li key={s.submissionId} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span className="font-medium text-success-fg">Accepted</span>
                <span className="tabular-nums text-fg-muted">{s.submittedAt ? fmtDateTime(s.submittedAt) : `Seen by Algora ${fmtDateTime(s.firstSeenAt)}`}</span>
                {s.url && <a className="inline-flex items-center gap-1 text-accent-fg hover:underline" href={s.url} target="_blank" rel="noopener noreferrer">
                  View on LeetCode<ExternalLink size={12} aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
                </a>}
              </li>
            ))}
          </ul>
        )}
      {d.total > d.submissions.length && <p className="text-xs text-fg-subtle">Showing the latest {d.submissions.length} of {d.total}.</p>}
      <p className="text-xs text-fg-subtle">{d.note} Language, runtime and memory are not shown because Algora does not receive them.</p>
    </section>
  );
}
