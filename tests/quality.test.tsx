import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createFileNameMatcher, matchesFileName } from '../src/utils/fileFilter';
import { MillerColumns } from '../src/components/explorer/MillerColumns';
import { CodePreview } from '../src/components/preview/CodePreview';
import { useSettingsStore } from '../src/stores/settings';
import { usePreviewStore } from '../src/stores/preview';
import { isModalOpen, useModalScope } from '../src/hooks/useModalScope';
import { useHotkeys } from '../src/hooks/useHotkeys';
import type { FileEntry } from '../src/types';

const mocks = vi.hoisted(() => ({ readDir: vi.fn(), readTextPreview: vi.fn(), saveSettings: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../src/api/filesystem', () => ({ readDir: mocks.readDir, readTextPreview: mocks.readTextPreview }));
vi.mock('../src/api/settings', () => ({ saveSettings: mocks.saveSettings, loadSettings: vi.fn() }));
vi.mock('../src/components/common/FileIcon', () => ({ FileIcon: () => <span /> }));

function entry(path: string, directory = false): FileEntry {
  return { path, name: path.split('\\').pop()!, is_dir: directory, is_hidden: false, is_symlink: false, size: 10, modified: '', created: '', accessed: '', extension: directory ? null : 'txt', readonly: false, children_count: null };
}

beforeEach(() => { vi.clearAllMocks(); });

describe('filename filters', () => {
  it('handles repeated wildcard near-misses without regex backtracking', () => {
    const match = createFileNameMatcher('*a'.repeat(64) + '*z');
    expect(match('a'.repeat(250))).toBe(false);
    expect(match('a'.repeat(250) + 'z')).toBe(true);
    expect(matchesFileName('abc', 'abc*abc')).toBe(false);
    expect(matchesFileName('abcabc', 'abc*abc')).toBe(true);
    expect(matchesFileName('anything', '*****')).toBe(true);
  });
  it('preserves literal and anchored wildcard behavior over short patterns', () => {
    const values = ['', 'a', 'b', 'ab', 'aa', 'ba', 'aba', 'abb', '[a]', 'a.b', 'A?B'];
    const patterns = ['*', 'a', 'a*', '*a', '*a*', 'a*b', '*a*b*', 'a**a', '[a]*', 'a.*', '*?b', '*a*a*b'];
    for (const pattern of patterns) {
      const escaped = pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*');
      const original = new RegExp(`^${escaped}$`, 'i');
      const matcher = createFileNameMatcher(pattern);
      for (const value of values) expect(matcher(value)).toBe(pattern.includes('*') ? original.test(value) : value.toLowerCase().includes(pattern.toLowerCase()));
    }
  });
  it('handles wildcards without interpreting regex syntax', () => {
    expect(matchesFileName('report[1].txt', '*[1].txt')).toBe(true);
    expect(matchesFileName('report1.txt', '*[1].txt')).toBe(false);
    expect(matchesFileName('a+(b).txt', '*+(*')).toBe(true);
    expect(matchesFileName('PHOTO.PNG', '*.png')).toBe(true);
    expect(matchesFileName('hello.txt', 'zzzz')).toBe(false);
  });
});

describe('Columns view', () => {
  const folder = entry('C:\\root\\nested', true);
  const file = entry('C:\\root\\nested\\alpha.txt');
  const props = () => ({ initialPath: 'C:\\root', activeEntries: [folder], selectedPaths: new Set<string>(), filterText: '', refreshToken: 0, renamingPath: null as string | null, onRenameDone: vi.fn(), onNavigate: vi.fn().mockResolvedValue(undefined), onOpenFile: vi.fn(), onSelect: vi.fn(), onContextMenu: vi.fn() });

  it('refreshes retained ancestor columns after a folder move', async () => {
    const moved = entry('C:\\root\\moved-folder', true);
    let rootEntries = [folder, moved];
    mocks.readDir.mockImplementation(async (path: string) => ({ path, entries: path === 'C:\\root' ? rootEntries : [file] }));
    const callbacks = props();
    const view = render(<MillerColumns {...callbacks} activeEntries={rootEntries} />);
    await screen.findByText('moved-folder');
    view.rerender(<MillerColumns {...callbacks} initialPath={folder.path} activeEntries={[file]} />);
    await screen.findByText('alpha.txt');
    rootEntries = [folder];
    view.rerender(<MillerColumns {...callbacks} initialPath={folder.path} activeEntries={[file]} refreshToken={1} />);
    await waitFor(() => expect(screen.queryByText('moved-folder')).toBeNull());
  });

  it('adds a directory column, never adds one for a leaf, and fills remaining width', async () => {
    mocks.readDir.mockImplementation(async (path: string) => ({ path, entries: path === 'C:\\root' ? [folder] : [file] }));
    const callbacks = props();
    const view = render(<MillerColumns {...callbacks} />);
    fireEvent.click(await screen.findByText('nested', { selector: 'span' }));
    expect(callbacks.onNavigate).toHaveBeenCalledWith(folder.path);
    view.rerender(<MillerColumns {...callbacks} initialPath={folder.path} activeEntries={[file]} />);
    fireEvent.click(await screen.findByText('alpha.txt'));
    expect(callbacks.onSelect).toHaveBeenCalled();
    expect(callbacks.onNavigate).toHaveBeenCalledTimes(1);
    const header = [...view.container.querySelectorAll('[title]')].find(node => node.getAttribute('title') === folder.path)!;
    expect((header.parentElement as HTMLElement).style.flex).toBe('1 0 280px');
    expect(view.container.querySelectorAll('[role="option"]').length).toBe(2);
  });

  it('honors active filtering and renders inline rename', async () => {
    mocks.readDir.mockResolvedValue({ path: 'C:\\root', entries: [file] });
    const callbacks = props();
    const view = render(<MillerColumns {...callbacks} activeEntries={[]} filterText="zzzz" />);
    expect(await screen.findByText('No matches')).toBeTruthy();
    expect(screen.queryByText('alpha.txt')).toBeNull();
    view.rerender(<MillerColumns {...callbacks} activeEntries={[file]} renamingPath={file.path} />);
    expect(await screen.findByDisplayValue('alpha.txt')).toBeTruthy();
  });

  it('right-click selects a folder without navigating into it', async () => {
    mocks.readDir.mockResolvedValue({ path: 'C:\\root', entries: [folder] });
    const callbacks = props();
    render(<MillerColumns {...callbacks} />);
    fireEvent.contextMenu(await screen.findByText('nested', { selector: 'span' }));
    await waitFor(() => expect(callbacks.onContextMenu).toHaveBeenCalledOnce());
    expect(callbacks.onNavigate).not.toHaveBeenCalled();
  });

  it('ignores a stale asynchronous directory response', async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.readDir.mockImplementation((path: string) => path === 'C:\\root' ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve({ path, entries: [file] }));
    const callbacks = props();
    const view = render(<MillerColumns {...callbacks} />);
    view.rerender(<MillerColumns {...callbacks} initialPath={folder.path} activeEntries={[file]} />);
    await screen.findByText('alpha.txt');
    resolveOld({ path: 'C:\\root', entries: [folder] });
    await waitFor(() => expect([...view.container.querySelectorAll('[title]')].some(node => node.getAttribute('title') === 'C:\\root')).toBe(false));
  });
});

describe('preview refresh', () => {
  it('clears stale unpinned previews when selection is cleared, but respects pins', () => {
    const file = entry('C:\\first.txt');
    usePreviewStore.setState({ previewEntry: file, panelVisible: true, pinned: false });
    usePreviewStore.getState().followSelection(null);
    expect(usePreviewStore.getState().previewEntry).toBeNull();
    usePreviewStore.setState({ previewEntry: file, pinned: true });
    usePreviewStore.getState().followSelection(null);
    expect(usePreviewStore.getState().previewEntry).toBe(file);
    usePreviewStore.setState({ previewEntry: null, pinned: false });
  });
  it('keeps the scroll element mounted and discloses truncation', async () => {
    mocks.readTextPreview.mockResolvedValueOnce({ content: 'before', truncated: true });
    const view = render(<CodePreview path="C:\\test.txt" language="text" version="1" />);
    const pre = await screen.findByText('before');
    const scroller = pre.parentElement!;
    scroller.scrollTop = 120;
    expect(screen.getByText(/First 512 KiB/)).toBeTruthy();
    let finish!: (value: unknown) => void;
    mocks.readTextPreview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    view.rerender(<CodePreview path="C:\\test.txt" language="text" version="2" />);
    expect(screen.getByText('before').parentElement).toBe(scroller);
    finish({ content: 'after', truncated: false });
    await screen.findByText('after');
    expect(scroller.scrollTop).toBe(120);
  });
});

describe('credentials and command scope', () => {
  it('excludes a dummy credential from export and local persistence', async () => {
    await useSettingsStore.getState().update({ github_pat: 'dummy-regression-token' });
    expect(useSettingsStore.getState().exportSettings()).not.toContain('dummy-regression-token');
    expect(localStorage.getItem('dotfiles-settings')).not.toContain('dummy-regression-token');
    await useSettingsStore.getState().importSettings('{"github_pat":"untrusted-import","theme":"dotfiles-light"}');
    expect(useSettingsStore.getState().settings.github_pat).toBe('dummy-regression-token');
  });

  it('blocks background shortcuts while a dialog is active and restores afterward', () => {
    const action = vi.fn();
    function Fixture({ open }: { open: boolean }) {
      const ref = useModalScope(open, () => {});
      useHotkeys([{ key: 'Delete', handler: action }]);
      return open ? <div ref={ref} role="dialog" aria-modal="true" tabIndex={-1}><button>Dialog control</button></div> : <div />;
    }
    const view = render(<Fixture open />);
    expect(isModalOpen()).toBe(true);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(action).not.toHaveBeenCalled();
    view.rerender(<Fixture open={false} />);
    fireEvent.keyDown(window, { key: 'Delete' });
    expect(action).toHaveBeenCalledOnce();
  });
});
