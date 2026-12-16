import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FuzzySearch } from '../src/components/common/FuzzySearch';
import type { SearchResponse } from '../src/api/search';

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  scoped: vi.fn(),
  status: vi.fn(),
  clear: vi.fn(),
  cancel: vi.fn(),
  root: 'D:\\fixture',
  navigate: vi.fn(),
}));
vi.mock('../src/api/search', () => ({
  fuzzyFind: mocks.find,
  scopedSearch: mocks.scoped,
  indexStatus: mocks.status,
  resetIndex: mocks.clear,
  cancelFuzzyFind: mocks.cancel,
}));
vi.mock('../src/api/filesystem', () => ({
  getDrives: async () => [{ drive_type: 'fixed', letter: 'C:\\', is_cloud: false }],
}));
vi.mock('../src/stores/explorer', () => ({
  useActiveExplorerState: () => ({ currentPath: mocks.root, tabId: 'fixture' }),
  useExplorerStore: { getState: () => ({ navigate: mocks.navigate }) },
}));
const response = (name: string, limited = false): SearchResponse => ({
  results: [{ name, path: `D:\\fixture\\${name}`, is_dir: false, score: 1 }],
  limited,
});
async function type(query: string) {
  fireEvent.change(screen.getByPlaceholderText('Search files...'), { target: { value: query } });
  await act(async () => {
    vi.advanceTimersByTime(150);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.status.mockResolvedValue({ running: false, count: 0, updated: 0, drives: [], skipped: 0 });
  mocks.root = 'D:\\fixture';
  mocks.cancel.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('file finder lifecycle', () => {
  it('searches without a setup step and refreshes an unchanged query as batches arrive', async () => {
    const partial = { running: true, updated: 0, count: 10, drives: ['C:\\'], skipped: 0 };
    const ready = { ...partial, running: false, updated: 123, count: 999 };
    mocks.status
      .mockResolvedValueOnce({ ...partial, running: false, count: 0 })
      .mockResolvedValueOnce({ ...partial, count: 40 })
      .mockResolvedValueOnce(ready);
    mocks.scoped
      .mockResolvedValueOnce({ results: [], limited: false, index: partial })
      .mockResolvedValueOnce({ ...response('first.txt'), index: { ...partial, count: 40 } })
      .mockResolvedValueOnce({ ...response('last.txt'), index: ready });
    render(<FuzzySearch open onClose={() => {}} />);
    fireEvent.click(screen.getByText('Entire computer'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mocks.scoped).not.toHaveBeenCalled();
    expect(screen.queryByText(/Build index/i)).toBeNull();
    fireEvent.change(screen.getByLabelText('Search drive'), { target: { value: 'C:\\' } });
    await type('txt');
    expect(mocks.scoped).toHaveBeenCalledWith(mocks.root, 'txt', 'computer', 'C:\\');
    expect(screen.queryByText('No files found')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(401);
    });
    expect(screen.getByText('first.txt')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1201);
    });
    expect(screen.getByText('last.txt')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(mocks.scoped).toHaveBeenCalledTimes(3);
  });
  it('updates a completed search after a filesystem event without typing again', async () => {
    const cached = { running: false, count: 20, updated: 123, drives: [], skipped: 0, revision: 2 };
    const changed = { ...cached, revision: 3 };
    mocks.status.mockResolvedValueOnce(cached).mockResolvedValueOnce(changed).mockResolvedValue(changed);
    mocks.scoped
      .mockResolvedValueOnce({ ...response('before.txt'), index: cached })
      .mockResolvedValueOnce({ ...response('after.txt'), index: changed });
    render(<FuzzySearch open onClose={() => {}} />);
    fireEvent.click(screen.getByText('Entire computer'));
    await type('txt');
    expect(screen.getByText('before.txt')).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(screen.getByText('after.txt')).toBeTruthy();
    expect(mocks.scoped).toHaveBeenCalledTimes(2);
  });
  it('offers to stop an existing scan before typing a new query', async () => {
    mocks.status.mockResolvedValueOnce({ running: true, count: 20, updated: 0, drives: [], skipped: 0 });
    render(<FuzzySearch open onClose={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByText('Entire computer'));
    });
    expect(screen.getByText('Stop & clear')).toBeTruthy();
    expect(mocks.scoped).not.toHaveBeenCalled();
  });
  it('stops and clears without immediately restarting the drive scan', async () => {
    const status = { running: true, count: 23, updated: 0, drives: [], skipped: 0 };
    mocks.scoped.mockResolvedValueOnce({ ...response('hit.txt'), index: status });
    mocks.clear.mockResolvedValueOnce(undefined);
    mocks.status.mockResolvedValueOnce({ ...status, running: false, count: 0 });
    render(<FuzzySearch open onClose={() => {}} />);
    fireEvent.click(screen.getByText('Entire computer'));
    await type('hit');
    fireEvent.click(screen.getByText('Stop & clear'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(mocks.clear).toHaveBeenCalledOnce();
    expect(mocks.scoped).toHaveBeenCalledOnce();
    expect(screen.queryByText('hit.txt')).toBeNull();
  });
  it('sends operators to scoped search and quotes exact names including spaces', async () => {
    mocks.scoped.mockResolvedValue(response('note.msg'));
    render(<FuzzySearch open onClose={() => {}} />);
    await type('ext:msg dm:7d');
    expect(mocks.scoped).toHaveBeenCalledWith(mocks.root, 'ext:msg dm:7d', 'tree');
    fireEvent.click(screen.getByText('Current folder'));
    fireEvent.click(screen.getByLabelText('Exact name'));
    await type('my note.msg');
    expect(mocks.scoped).toHaveBeenLastCalledWith(mocks.root, 'name:"my note.msg"', 'folder');
    expect(mocks.find).not.toHaveBeenCalled();
  });
  it('cancels superseded scans and ignores late results', async () => {
    let first!: (value: SearchResponse) => void, second!: (value: SearchResponse) => void;
    mocks.find
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            first = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            second = resolve;
          }),
      );
    render(<FuzzySearch open onClose={() => {}} />);
    await type('old');
    await type('new');
    expect(mocks.cancel).toHaveBeenCalledOnce();
    await act(async () => second(response('new.txt')));
    await act(async () => first(response('old.txt')));
    expect(screen.getByText('new.txt')).toBeTruthy();
    expect(screen.queryByText('old.txt')).toBeNull();
  });

  it('never starts a debounced query after the dialog closes', async () => {
    const view = render(<FuzzySearch open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('Search files...'), { target: { value: 'pending' } });
    view.rerender(<FuzzySearch open={false} onClose={() => {}} />);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(mocks.find).not.toHaveBeenCalled();
  });

  it('cancels running queries on clear, root change and close without showing late errors', async () => {
    let reject!: (reason: string) => void;
    mocks.find.mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const view = render(<FuzzySearch open onClose={() => {}} />);
    await type('one');
    await type('');
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    await act(async () => reject('old failure'));
    expect(screen.queryByRole('alert')).toBeNull();
    await type('two');
    mocks.root = 'D:\\other';
    view.rerender(<FuzzySearch open onClose={() => {}} />);
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    expect(mocks.find).toHaveBeenLastCalledWith('D:\\other', 'two', 30);
    view.rerender(<FuzzySearch open={false} onClose={() => {}} />);
    expect(mocks.cancel).toHaveBeenCalledTimes(3);
  });

  it('distinguishes scan limits and failures from no matches', async () => {
    mocks.find
      .mockResolvedValueOnce({ results: [], limited: true })
      .mockRejectedValueOnce('Folder unavailable');
    render(<FuzzySearch open onClose={() => {}} />);
    await type('limited');
    expect(screen.getByRole('status').textContent).toContain('Search limit reached');
    expect(screen.queryByText('No files found')).toBeNull();
    await type('error');
    expect(screen.getByRole('alert').textContent).toContain('Folder unavailable');
    expect(screen.queryByText('No files found')).toBeNull();
  });
});
