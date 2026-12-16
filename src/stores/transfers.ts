import { create } from 'zustand';
import { invoke } from '@tauri-apps/api/core';
import type { FileOpResult, FileOpProgress } from '../api/fileOps';

interface Job {
  id: string;
  label: string;
  dest: string;
  phase: 'Queued' | 'Running' | 'Paused' | 'Complete' | 'Cancelled' | 'Failed';
  progress?: FileOpProgress;
  error?: string;
}
export const useTransfers = create<{ jobs: Job[]; held: boolean }>(() => ({ jobs: [], held: false }));
const pending = new Map<
  string,
  {
    start: () => Promise<FileOpResult>;
    resolve: (value: FileOpResult) => void;
    reject: (reason: unknown) => void;
  }
>();
let running = false;
export function change(id: string, patch: Partial<Job>) {
  useTransfers.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) }));
}
export function dismiss(id: string) {
  useTransfers.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
}
export function hold(held: boolean) {
  useTransfers.setState({ held });
  void pump();
}
async function pump() {
  if (running || useTransfers.getState().held) return;
  const job = useTransfers.getState().jobs.find((j) => j.phase === 'Queued');
  if (!job) return;
  const next = pending.get(job.id)!;
  running = true;
  change(job.id, { phase: 'Running' });
  try {
    const result = await next.start();
    change(job.id, {
      phase: result.cancelled ? 'Cancelled' : 'Complete',
      error: result.skipped.length ? result.skipped.length + ' skipped' : undefined,
    });
    next.resolve(result);
    if (!result.cancelled && !result.skipped.length) setTimeout(() => dismiss(job.id), 3500);
  } catch (e) {
    change(job.id, {
      phase: String(e).includes('Cancelled during preflight') ? 'Cancelled' : 'Failed',
      error: String(e),
    });
    next.reject(e);
  } finally {
    pending.delete(job.id);
    running = false;
    void pump();
  }
}
export function enqueue(id: string, label: string, dest: string, start: () => Promise<FileOpResult>) {
  return new Promise<FileOpResult>((resolve, reject) => {
    pending.set(id, { start, resolve, reject });
    useTransfers.setState((s) => ({ jobs: [...s.jobs, { id, label, dest, phase: 'Queued' }] }));
    void pump();
  });
}
export async function control(job: Job, action: 'pause' | 'cancel') {
  if (job.phase === 'Queued' && action === 'cancel') {
    pending.get(job.id)?.reject(new Error('Cancelled before transfer'));
    pending.delete(job.id);
    change(job.id, { phase: 'Cancelled' });
    return;
  }
  try {
    if (action === 'cancel') await invoke('cancel_file_op', { opId: job.id });
    else {
      const paused = job.phase !== 'Paused';
      await invoke('pause_file_op', { opId: job.id, paused });
      if (useTransfers.getState().jobs.find((j) => j.id === job.id)?.phase === job.phase)
        change(job.id, { phase: paused ? 'Paused' : 'Running' });
    }
  } catch (e) {
    change(job.id, { error: String(e) });
  }
}
