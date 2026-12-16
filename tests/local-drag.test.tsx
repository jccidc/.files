import { useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { registerLocalDropZone } from '../src/utils/localDrag';
import { MillerColumns } from '../src/components/explorer/MillerColumns';
import { useSettingsStore } from '../src/stores/settings';
import type { FileEntry } from '../src/types';
import { findDragScrollRegion } from '../src/utils/dragAutoScroll';

const mocks = vi.hoisted(() => ({ move: vi.fn(), copy: vi.fn(), read: vi.fn(), native: vi.fn() }));
vi.mock('../src/api/shell', () => ({ moveFiles: mocks.move, copyFiles: mocks.copy }));
vi.mock('../src/api/filesystem', () => ({ readDir: mocks.read }));
vi.mock('../src/api/dragdrop', () => ({ startNativeDrag: mocks.native }));
vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => path }));
vi.mock('../src/api/settings', () => ({ saveSettings: vi.fn().mockResolvedValue(undefined) }));
const source = 'D:\\root\\source', dest = 'D:\\root\\destination';
const entry = (path: string): FileEntry => ({ path, name: path.split('\\').pop()!, is_dir: true, is_hidden: false, is_symlink: false, size: 0, modified: '', created: '', accessed: '', extension: null, readonly: false, children_count: null });
const unregister: (() => void)[] = [];
let hit: Element | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.move.mockResolvedValue(undefined); mocks.copy.mockResolvedValue(undefined);
  mocks.read.mockResolvedValue({ entries: [entry(source), entry(dest)] });
  useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, icon_pack: 'fluent', folder_icons: {} } });
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit });
});
afterEach(() => { unregister.splice(0).forEach(stop => stop()); hit = null; });
function gesture(row: Element, target: Element, ctrlKey = false) {
  fireEvent.pointerDown(row, { pointerId: 1, button: 0, clientX: 40, clientY: 40 });
  hit = target;
  fireEvent.pointerMove(document, { pointerId: 1, clientX: 100, clientY: 100, ctrlKey });
  fireEvent.pointerUp(document, { pointerId: 1, clientX: 100, clientY: 100, ctrlKey });
}
function zone(path = 'D:\\root', selected = new Set<string>(), navigate?: (path:string)=>Promise<void>) {
  const root = document.createElement('div');
  root.innerHTML = `<div data-filepath="${source}"><img draggable="false"><input value="rename"></div><div data-drop-directory="D:\\other"><span>Background</span><div data-drop-folder="${dest}">Destination</div></div>`;
  document.body.appendChild(root);
  const refresh = vi.fn();
  const stop = registerLocalDropZone(crypto.randomUUID(), { element: root, navigate, getPath: () => path, getSelection: () => selected, refresh });
  unregister.push(() => { stop(); root.remove(); });
  return { root, row: root.firstElementChild!, folder: root.querySelector('[data-drop-folder]')!, background: root.querySelector('span')!, refresh };
}

describe('local folder dragging', () => {
  it('spring-opens after a dwell and restores the initial folder with Escape', async () => {
    vi.useFakeTimers();
    try {
      const navigate=vi.fn().mockResolvedValue(undefined);
      const z=zone('D:\\root',new Set(),navigate);
      fireEvent.pointerDown(z.row,{pointerId:1,button:0,clientX:40,clientY:40});
      hit=z.folder;
      fireEvent.pointerMove(document,{pointerId:1,clientX:110,clientY:110});
      vi.advanceTimersByTime(699);
      expect(navigate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(navigate).toHaveBeenCalledWith(dest);
      fireEvent.keyDown(document,{key:'Escape'});
      expect(navigate).toHaveBeenLastCalledWith('D:\\root');
      expect(mocks.move).not.toHaveBeenCalled();
    } finally {vi.useRealTimers()}
  });
  it('drops into the opened folder even if another row appears under a stationary pointer',()=>{
    vi.useFakeTimers();
    try {
      const z=zone('D:\\root',new Set(),vi.fn().mockResolvedValue(undefined));
      fireEvent.pointerDown(z.row,{pointerId:1,button:0,clientX:40,clientY:40});
      hit=z.folder;
      fireEvent.pointerMove(document,{pointerId:1,clientX:110,clientY:110});
      vi.advanceTimersByTime(710);
      hit=z.background;
      fireEvent.pointerUp(document,{pointerId:1,clientX:110,clientY:110});
      expect(mocks.move).toHaveBeenCalledWith([source],dest);
    } finally {vi.useRealTimers()}
  });
  it('keeps scrolling with a stationary held pointer and stops at the center or cancellation', () => {
    const z = zone();
    const scroller = z.background.parentElement!;
    scroller.style.overflowY = 'auto';
    Object.defineProperties(scroller, { scrollHeight: { value: 1000 }, clientHeight: { value: 300 } });
    z.root.getBoundingClientRect = () => ({ left: 0, right: 500, top: 0, bottom: 400, width: 500, height: 400, x: 0, y: 0, toJSON() {} });
    scroller.getBoundingClientRect = () => ({ left: 0, right: 500, top: 50, bottom: 350, width: 500, height: 300, x: 0, y: 50, toJSON() {} });
    scroller.scrollTop = 400;
    let id = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const request = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++id, callback); return id; });
    const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(key => { frames.delete(key); });
    const frame = (time: number) => { const queued = [...frames.values()]; frames.clear(); queued.forEach(callback => callback(time)); };
    try {
      fireEvent.pointerDown(z.row, { pointerId: 1, button: 0, clientX: 100, clientY: 200 }); hit = z.background;
      fireEvent.pointerMove(document, { pointerId: 1, clientX: 100, clientY: 54 });
      frame(16); const first = scroller.scrollTop; frame(32);
      expect(first).toBeLessThan(400); expect(scroller.scrollTop).toBeLessThan(first);
      fireEvent.pointerMove(document, { pointerId: 1, clientX: 100, clientY: 200 });
      const stopped = scroller.scrollTop; frame(48);
      expect(scroller.scrollTop).toBe(stopped); expect(frames.size).toBe(0);
      fireEvent.pointerMove(document, { pointerId: 1, clientX: 100, clientY: 346 }); frame(64);
      expect(scroller.scrollTop).toBeGreaterThan(stopped);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(frames.size).toBe(0); expect(mocks.move).not.toHaveBeenCalled();
    } finally { request.mockRestore(); cancel.mockRestore(); }
  });
  it('uses the hovered column and stops at scroll limits instead of scrolling another pane', () => {
    const a = zone(), b = zone();
    for (const z of [a, b]) {
      z.root.style.overflowY = 'auto';
      Object.defineProperties(z.root, { scrollHeight: { value: 1000 }, clientHeight: { value: 300 } });
      z.root.getBoundingClientRect = () => ({ left: 0, right: 500, top: 50, bottom: 350, width: 500, height: 300, x: 0, y: 50, toJSON() {} });
    }
    hit = b.background;
    b.root.scrollTop = 200;
    expect(findDragScrollRegion(a.root, 100, 54)).toBeNull();
    expect(findDragScrollRegion(b.root, 100, 54)?.velocity).toBeLessThan(0);
    b.root.scrollTop = 0;
    expect(findDragScrollRegion(b.root, 100, 54)?.velocity).toBe(0);
    b.root.scrollTop = 700;
    expect(findDragScrollRegion(b.root, 100, 346)?.velocity).toBe(0);
  });
  it('moves from an actual column row/icon and suppresses click navigation after the drop', async () => {
    const navigate = vi.fn().mockResolvedValue(undefined);
    const refresh = vi.fn();
    function Harness() {
      const ref = useRef<HTMLDivElement>(null);
      useEffect(() => registerLocalDropZone('columns', { element: ref.current!, getPath: () => 'D:\\root', getSelection: () => new Set(), refresh }), []);
      return <div ref={ref}><MillerColumns initialPath="D:\\root" activeEntries={[entry(source), entry(dest)]} selectedPaths={new Set()} filterText="" refreshToken={0} renamingPath={null} onRenameDone={() => {}} onNavigate={navigate} onOpenFile={() => {}} onSelect={() => {}} onContextMenu={() => {}} /></div>;
    }
    render(<Harness />);
    const sourceRow = (await screen.findByText('source', { selector: 'span' })).closest('[data-filepath]')!;
    const target = screen.getByText('destination', { selector: 'span' });
    expect(sourceRow.querySelector('img')?.draggable).toBe(false);
    gesture(sourceRow.querySelector('img')!, target);
    fireEvent.click(sourceRow);
    await waitFor(() => expect(mocks.move).toHaveBeenCalledWith([source], dest));
    expect(navigate).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
  });
  it('uses the hovered column background instead of the active pane directory', async () => {
    const z = zone('D:\\root\\active');
    gesture(z.row, z.background);
    await waitFor(() => expect(mocks.move).toHaveBeenCalledWith([source], 'D:\\other'));
  });
  it('copies the selection with Ctrl and refreshes both panes', async () => {
    const a = zone('D:\\root', new Set([source, 'D:\\root\\second']));
    const b = zone('D:\\other');
    gesture(a.row, b.background, true);
    await waitFor(() => expect(mocks.copy).toHaveBeenCalledWith([source, 'D:\\root\\second'], 'D:\\other'));
    expect(mocks.move).not.toHaveBeenCalled();
    expect(a.refresh).toHaveBeenCalledOnce(); expect(b.refresh).toHaveBeenCalledOnce();
  });
  it('blocks self/descendant drops and rejects targets outside registered local panes', () => {
    const z = zone();
    z.folder.setAttribute('data-drop-folder', source + '\\child');
    gesture(z.row, z.folder);
    gesture(z.row, document.body);
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.copy).not.toHaveBeenCalled();
  });
  it('cancels cleanly and never drags an inline rename input', () => {
    const z = zone();
    fireEvent.pointerDown(z.row, { pointerId: 1, button: 0, clientX: 40, clientY: 40 }); hit = z.folder;
    fireEvent.pointerMove(document, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(document.querySelector('[data-local-drag-ghost]')).toBeTruthy();
    fireEvent.pointerCancel(document, { pointerId: 1 });
    fireEvent.pointerUp(document, { pointerId: 1, clientX: 100, clientY: 100 });
    expect(document.querySelector('[data-local-drag-ghost]')).toBeNull();
    gesture(z.row.querySelector('input')!, z.folder);
    expect(mocks.move).not.toHaveBeenCalled();
  });
});
