import { PLATFORM_LABELS, jobTarget } from '@/lib/format';
import type { JobSummary } from '@/lib/types';
import { ListSkeleton } from '../ui/Skeleton';

const VISIBLE_JOBS = 12;

type Props = {
  jobs: JobSummary[];
  loading: boolean;
  onOpen: (jobId: string) => void;
  onDelete: (job: JobSummary) => void;
  onDeleteAll: () => void;
};

/** The "Recent jobs" panel: open a past run or delete it. */
export function HistoryCard({ jobs, loading, onOpen, onDelete, onDeleteAll }: Props) {
  return (
    <section className="tile span-4 history" aria-labelledby="history-title">
      <div className="history__head">
        <div>
          <h2 className="card-title" id="history-title">Recent jobs</h2>
          <p className="card-sub">Open a past run to see its results.</p>
        </div>
        <button type="button" className="btn btn--danger btn--small" hidden={loading || jobs.length === 0} onClick={onDeleteAll}>Delete all</button>
      </div>
      <div className="history__list" data-list="">
        {loading && <ListSkeleton />}
        {!loading && jobs.length === 0 && <p style={{ color: 'var(--text-faint)', fontSize: '0.85rem' }}>No jobs yet — start one above.</p>}
        {jobs.slice(0, VISIBLE_JOBS).map((job) => (
          <div className="history-item" key={job.id} onClick={() => onOpen(job.id)}>
            <span className={`history-item__platform ${job.platform}`}>{PLATFORM_LABELS[job.platform] ?? job.platform}</span>
            <span className="history-item__url">{jobTarget(job)}</span>
            <span className="history-item__status">
              {job.scrapedCount}/{job.totalDiscovered || '?'} · {job.status}
              {job.failedCount > 0 && <> · <span style={{ color: 'var(--danger)' }}>{job.failedCount} failed</span></>}
            </span>
            <button
              type="button"
              className="history-item__delete"
              title="Delete this job"
              aria-label="Delete this job"
              onClick={(event) => { event.stopPropagation(); onDelete(job); }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
