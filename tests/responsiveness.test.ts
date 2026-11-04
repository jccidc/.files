import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { getDrives } from '../src/api/filesystem';
import { latestTask } from '../src/utils/latestTask';
import { useExplorerStore } from '../src/stores/explorer';
import { useGitStore } from '../src/stores/git';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const listing = (path: string) => ({ path, entries: [], total_count: 0 });
const repo = (path: string) => ({ is_repo: true, root: path, branch: 'main', ahead: 0, behind: 0, has_remote: false });

beforeEach(() => {
  native.invoke.mockReset();
  useExplorerStore.setState({ tabStates: {}, activeTabId: null });
  useGitStore.setState({ repoInfo: null, files: [], loading: false, error: null });
});

describe('slow native reads', () => {
  it('shares an outstanding drive scan and retries after failure', async () => {
    const first = deferred<unknown[]>();
    native.invoke.mockReturnValueOnce(first.promise).mockResolvedValueOnce([]);
    const a = getDrives();
    const b = getDrives();
    const failed = Promise.allSettled([a, b]);
    await Promise.resolve();
    expect(native.invoke).toHaveBeenCalledTimes(1);
    first.reject(new Error('drive unavailable'));
    expect((await failed).every(r => r.status === 'rejected')).toBe(true);
    expect(await getDrives()).toEqual([]);
    expect(native.invoke).toHaveBeenCalledTimes(2);
  });

  it('keeps only the latest queued request and never publishes a superseded result', async () => {
    const gate = deferred<void>();
    const started: string[] = [];
    const published: string[] = [];
    const run = latestTask(async (value: string, current) => {
      started.push(value);
      if (value === 'slow') await gate.promise;
      if (current()) published.push(value);
    });
    const finished = run('slow');
    await Promise.resolve();
    void run('intermediate');
    void run('latest');
    expect(started).toEqual(['slow']);
    gate.resolve();
    await finished;
    expect(started).toEqual(['slow', 'latest']);
    expect(published).toEqual(['latest']);
    await run('fresh');
    expect(published).toEqual(['latest', 'fresh']);
  });

  it('coalesces a watcher refresh storm into one follow-up read', async () => {
    const first = deferred<ReturnType<typeof listing>>();
    native.invoke.mockReturnValueOnce(first.promise).mockResolvedValueOnce(listing('C:\\test'));
    const store = useExplorerStore.getState();
    store.initTab('refresh', 'C:\\test');
    const finished = store.refresh('refresh');
    await Promise.resolve();
    for (let i = 0; i < 50; i++) void store.refresh('refresh');
    expect(native.invoke).toHaveBeenCalledTimes(1);
    first.resolve(listing('C:\\test'));
    await finished;
    expect(native.invoke).toHaveBeenCalledTimes(2);
    expect(store.getTab('refresh').loading).toBe(false);
    store.removeTab('refresh');
  });

  it('does not let a slow refresh replace a newer navigation', async () => {
    const old = deferred<ReturnType<typeof listing>>();
    native.invoke.mockReturnValueOnce(old.promise).mockResolvedValueOnce(listing('C:\\new'));
    const store = useExplorerStore.getState();
    store.initTab('navigate', 'C:\\old');
    const refresh = store.refresh('navigate');
    await Promise.resolve();
    await store.navigate('navigate', 'C:\\new');
    old.resolve(listing('C:\\old'));
    await refresh;
    expect(store.getTab('navigate').currentPath).toBe('C:\\new');
    expect(store.getTab('navigate').loading).toBe(false);
    store.removeTab('navigate');
  });

  it('can still refresh the current folder after navigation fails', async () => {
    native.invoke.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(listing('C:\\old'));
    const store = useExplorerStore.getState();
    store.initTab('failed', 'C:\\old');
    await store.navigate('failed', 'C:\\offline');
    expect(store.getTab('failed').error).toBe('Error: offline');
    await store.refresh('failed');
    expect(store.getTab('failed').error).toBeNull();
    expect(native.invoke).toHaveBeenCalledTimes(2);
    store.removeTab('failed');
  });

  it('does not recreate a closed tab when its read finishes', async () => {
    const old = deferred<ReturnType<typeof listing>>();
    native.invoke.mockReturnValueOnce(old.promise);
    const store = useExplorerStore.getState();
    store.initTab('closed', 'C:\\old');
    const navigate = store.navigate('closed', 'C:\\slow');
    store.removeTab('closed');
    old.resolve(listing('C:\\slow'));
    await navigate;
    expect(useExplorerStore.getState().tabStates.closed).toBeUndefined();
  });

  it('ignores old Git status after navigating out of a repository', async () => {
    const oldStatus = deferred<unknown>();
    native.invoke.mockImplementation((command: string, args: { path: string }) => {
      if (command === 'git_status') return oldStatus.promise;
      return Promise.resolve(args.path === 'C:\\repo' ? repo(args.path) : { ...repo(''), is_repo: false, root: null });
    });
    const store = useGitStore.getState();
    await store.checkRepo('C:\\repo');
    await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('git_status', { path: 'C:\\repo' }));
    await store.checkRepo('C:\\outside');
    oldStatus.resolve({ ...repo('C:\\repo'), files: [{ path: 'stale.txt', status: 'modified', staged: false }] });
    await Promise.resolve();
    await Promise.resolve();
    expect(useGitStore.getState().repoInfo?.is_repo).toBe(false);
    expect(useGitStore.getState().files).toEqual([]);
    expect(useGitStore.getState().loading).toBe(false);
  });
});
