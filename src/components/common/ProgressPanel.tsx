import { useEffect } from 'react';
import { onFileOpProgress } from '../../api/fileOps';
import { useTransfers, hold, control, dismiss, change } from '../../stores/transfers';

export function ProgressPanel() {
  const { jobs, held } = useTransfers();
  useEffect(() => {
    const subscription = onFileOpProgress((progress) => change(progress.op_id, { progress }));
    return () => {
      void subscription.then((stop) => stop());
    };
  }, []);
  if (!jobs.length && !held) return null;
  return (
    <aside className="file-tools transfer-list" aria-label="Transfers">
      <header>
        <strong>Transfers</strong>
        <button onClick={() => hold(!held)}>{held ? 'Resume queue' : 'Hold queue'}</button>
      </header>
      {jobs.map((job) => {
        const p = job.progress;
        const active = ['Running', 'Paused'].includes(job.phase);
        return (
          <section key={job.id}>
            <header>
              <b>{job.label}</b>
              <span>{job.phase}</span>
            </header>
            <small title={job.dest}>{job.dest}</small>
            {p && (
              <>
                <progress
                  max={p.bytes_total || p.files_total || 1}
                  value={
                    job.phase === 'Complete'
                      ? p.bytes_total || p.files_total || 1
                      : p.bytes_total
                        ? p.bytes_done
                        : p.files_done
                  }
                />
                <small>
                  {p.files_done}/{p.files_total} · {p.current_file}
                </small>
              </>
            )}
            {job.error && <div role="alert">{job.error}</div>}
            {job.phase === 'Cancelled' && <small>Completed items retained.</small>}
            {active && (
              <button onClick={() => void control(job, 'pause')}>
                {job.phase === 'Paused' ? 'Resume' : 'Pause'}
              </button>
            )}
            {active || job.phase === 'Queued' ? (
              <button onClick={() => void control(job, 'cancel')}>Cancel</button>
            ) : (
              <button onClick={() => dismiss(job.id)}>Dismiss</button>
            )}
          </section>
        );
      })}
      <small>Copies are verified before each file is saved.</small>
    </aside>
  );
}
