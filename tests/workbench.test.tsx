import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  addShelf,
  compareFolders,
  relativeTarget,
  useWorkbench,
  saveWorkspace,
  loadWorkspace,
} from '../src/stores/workbench';
import { useExplorerStore } from '../src/stores/explorer';
import { useLayoutStore } from '../src/stores/layout';
import { usePanelsStore } from '../src/stores/panels';
import { useTransfers, control, enqueue, hold } from '../src/stores/transfers';
import { WorkspaceBar } from '../src/components/layout/WorkspaceBar';
import { GalleryView } from '../src/components/explorer/GalleryView';
import type { FileEntry } from '../src/types';
import type { FileOpResult } from '../src/api/fileOps';

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (s: string) => s, invoke: vi.fn() }));
const file = (name: string, size = 2, modified = '2026-03-02T12:00:00'): FileEntry => ({
  path: 'D:\\' + name,
  name,
  size,
  modified,
  is_dir: false,
  is_hidden: false,
  is_symlink: false,
  readonly: false,
  extension: name.split('.').pop()!,
  created: '',
  accessed: '',
  children_count: null,
});
describe('explorer tools', () => {
  beforeEach(() => {
    useWorkbench.setState({ shelf: [] });
    useTransfers.setState({ jobs: [], held: false });
  });
  it('keeps one shelf entry per Windows path', () => {
    addShelf(['D:\\Sub\\File', 'd:/sub/file', 'D:\\Sub\\Other']);
    expect(useWorkbench.getState().shelf).toHaveLength(2);
  });
  it('compares only matching metadata and distinguishes folder and file', () => {
    const changes = compareFolders(
      [file('one'), file('two'), file('a'), file('type')],
      [file('ONE'), file('two', 5), file('b'), { ...file('type'), is_dir: true }],
    );
    expect(changes.map((x) => x.status)).toEqual(['Size differs', 'Only A', 'Type differs', 'Only B']);
  });
  it('maps relative folders without passing the linked root', () => {
    expect(relativeTarget('C:\\DEV\\Foo', 'C:\\dev', 'D:\\')).toBe('D:\\Foo');
    expect(relativeTarget('C:\\dev2', 'C:\\dev', 'D:\\')).toBeNull();
    expect(relativeTarget('C:\\', 'C:\\', 'D:\\')).toBe('D:\\');
  });
  it('restores saved tabs with fresh ids and retains pinned tabs', () => {
    const id = useLayoutStore.getState().getPanelIds()[0];
    const tab = { id: 'tab1', type: 'explorer' as const, title: 'Dev', path: 'D:\\dev', pinned: false };
    usePanelsStore.setState({ panels: { [id]: { activeTabId: tab.id, tabs: [tab] } } });
    useLayoutStore.setState({ presets: [] });
    useExplorerStore.getState().initTab(tab.id, tab.path, 'columns');
    saveWorkspace('work');
    usePanelsStore.setState({
      panels: {
        [id]: {
          activeTabId: 'pin',
          tabs: [{ ...tab, id: 'pin', title: 'Home', path: 'C:\\', pinned: true }],
        },
      },
    });
    loadWorkspace(0);
    const p = usePanelsStore.getState().panels[id];
    expect(p.tabs.map((x) => x.title)).toEqual(['Home', 'Dev']);
    expect(p.tabs[1].workspaceView).toBe('columns');
    expect(p.activeTabId).toBe(p.tabs[1].id);
    expect(p.activeTabId).not.toBe(tab.id);
  });
  it('switches directly and starts fresh terminal sessions even when reopening the active name', () => {
    const id = useLayoutStore.getState().getPanelIds()[0];
    useWorkbench.setState({ open: false, showWorkspaces: true });
    useLayoutStore.setState({ presets: [], activeWorkspace: null });
    const setFolder = (title: string) =>
      usePanelsStore.setState({
        panels: {
          [id]: {
            activeTabId: title,
            tabs: [{ id: title, title, path: 'D:\\' + title, pinned: false, type: 'explorer' }],
          },
        },
      });
    setFolder('A');
    saveWorkspace('Dev');
    setFolder('B');
    const terminal = { id: 't', title: 'Shell', type: 'terminal' as const, path: 'D:\\B', pinned: false };
    usePanelsStore.getState().addTab(id, terminal);
    saveWorkspace('Admin');
    render(<WorkspaceBar />);
    expect(screen.getByText('Admin').getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByText('Dev'));
    expect(usePanelsStore.getState().panels[id].tabs[0].path).toBe('D:\\A');
    expect(screen.getByText('Dev').getAttribute('aria-current')).toBe('true');
    const panel = () => usePanelsStore.getState().panels[id];
    expect(panel().tabs).toHaveLength(1);
    usePanelsStore.getState().addTab(id, terminal);
    fireEvent.click(screen.getByText('Admin'));
    expect(useWorkbench.getState().open).toBe(false);
    expect(panel().tabs).toHaveLength(2);
    const shell = panel().tabs[1];
    expect(shell).toMatchObject({ type: 'terminal', path: 'D:\\B' });
    expect(shell.id).not.toBe('t');
    expect(panel().activeTabId).toBe(shell.id);
    fireEvent.click(screen.getByText('Admin'));
    expect(panel().tabs[1].id).not.toBe(shell.id);
    expect(useWorkbench.getState().open).toBe(false);
    fireEvent.click(screen.getByText('Dev'));
    expect(panel().tabs).toHaveLength(1);
    expect(screen.getByText('Dev').getAttribute('aria-current')).toBe('true');
  });
  it('holds jobs, cancels a queued job without touching disk, and runs remaining jobs serially', async () => {
    const events: string[] = [];
    const result = { cancelled: false, skipped: [] } as unknown as FileOpResult;
    const run = (id: string) =>
      enqueue(id, id, 'D:\\', async () => {
        events.push(id);
        await Promise.resolve();
        events.push('done');
        return result;
      });
    hold(true);
    const a = run('a'),
      b = run('b'),
      c = run('c');
    expect(events).toEqual([]);
    const check = expect(b).rejects.toThrow(/Cancelled/);
    await control(useTransfers.getState().jobs[1], 'cancel');
    await check;
    hold(false);
    await Promise.all([a, c]);
    expect(events).toEqual(['a', 'done', 'c', 'done']);
  });
  it('groups only photos by month and preserves original indices when selecting', () => {
    const click = vi.fn();
    render(
      <GalleryView
        entries={[file('skip.txt'), file('march.jpg'), file('april.png', 3, '2026-04-04T11:30:00')]}
        selectedPaths={new Set()}
        onRowClick={click}
        onDoubleClick={vi.fn()}
        onContextMenu={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText('Photo timeline'));
    expect(screen.getByText('april.png')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Month modified'), { target: { value: '2026-03' } });
    fireEvent.click(screen.getByText('march.jpg'));
    expect(click.mock.calls[0][1]).toBe(1);
    expect(screen.queryByText('skip.txt')).toBeNull();
  });
});
