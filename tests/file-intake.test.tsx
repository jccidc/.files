import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContextMenu } from '../src/components/explorer/ContextMenu';
import { InlineRename } from '../src/components/explorer/InlineRename';
import { resolveExternalDropTarget } from '../src/utils/dropTarget';
import { onExternalDrop } from '../src/api/dragdrop';
import type { FileEntry } from '../src/types';

const bridge = vi.hoisted(() => ({ listeners: new Map<string, (event: any) => void>(), invoke: vi.fn().mockResolvedValue(undefined), stop: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge.invoke }));
vi.mock('@crabnebula/tauri-plugin-drag', () => ({ startDrag: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async (name, callback) => { bridge.listeners.set(name, callback); return bridge.stop; }) }));
const file = { path: 'C:\\mail\\message.msg', name: 'message.msg', is_dir: false, extension: 'msg' } as FileEntry;

describe('context-menu commands', () => {
  it('opens a working rename input directly, while background F2 remains blocked', () => {
    const renamed = vi.fn();
    const keyboard = vi.fn();
    window.addEventListener('keydown', keyboard);
    function Fixture() {
      const [menu, setMenu] = useState(true);
      const [renaming, setRenaming] = useState(false);
      return <>{menu && <ContextMenu x={0} y={0} entry={file} onClose={() => setMenu(false)} onOpen={vi.fn()}
        onRename={entry => { expect(entry).toBe(file); setRenaming(true); }} onDelete={vi.fn()}
        onCopyPath={vi.fn()} onRefresh={vi.fn()} onNewTerminal={vi.fn()} />}
        {renaming && <InlineRename entry={file} onDone={renamed} />}</>;
    }
    render(<Fixture />);
    fireEvent.click(screen.getByText('Rename'));
    expect(keyboard).not.toHaveBeenCalled();
    const input = screen.getByDisplayValue('message.msg') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionEnd).toBe('message'.length);
    fireEvent.change(input, { target: { value: 'saved email.msg' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(renamed).toHaveBeenCalledExactlyOnceWith('saved email.msg');
    window.removeEventListener('keydown', keyboard);
  });

  it('deletes explicit selected paths without synthesizing a shortcut', () => {
    const deleted = vi.fn();
    render(<ContextMenu x={0} y={0} entry={file} onClose={vi.fn()} onOpen={vi.fn()} onRename={vi.fn()} onDelete={deleted}
      onCopyPath={vi.fn()} onRefresh={vi.fn()} onNewTerminal={vi.fn()} selectedPaths={[file.path, 'C:\\mail\\second.msg']} />);
    fireEvent.click(screen.getByText('Delete'));
    expect(deleted).toHaveBeenCalledWith([file.path, 'C:\\mail\\second.msg']);
  });
});

describe('external drop routing', () => {
  it('uses the hovered pane and folder, converting physical pixels at 140% zoom', () => {
    const view = render(<><div data-testid="left" /><div data-testid="right"><div data-drop-directory={'D:\\parent'}><span data-testid="background" /><div data-drop-folder={'D:\\child'}><span data-testid="file" /></div></div></div></>);
    document.elementFromPoint = vi.fn(() => screen.getByTestId('file'));
    expect(resolveExternalDropTarget(screen.getByTestId('left'), { x: 280, y: 140 }, 'C:\\left', 1.4)).toBeNull();
    expect(resolveExternalDropTarget(screen.getByTestId('right'), { x: 280, y: 140 }, 'D:\\right', 1.4)).toBe('D:\\child');
    expect(document.elementFromPoint).toHaveBeenCalledWith(200, 100);
    document.elementFromPoint = vi.fn(() => screen.getByTestId('background'));
    expect(resolveExternalDropTarget(screen.getByTestId('right'), { x: 0, y: 0 }, 'D:\\right')).toBe('D:\\parent');
    view.unmount();
  });

  it('dispatches each drop once and discards virtual staging when no pane accepts it', async () => {
    const first = vi.fn(() => false), second = vi.fn(() => true), third = vi.fn(() => true);
    const stops = await Promise.all([onExternalDrop(first), onExternalDrop(second), onExternalDrop(third)]);
    const payload = { paths: [], token: 'fixture-only', position: { x: 10, y: 20 } };
    bridge.listeners.get('external-file-drop')!({ payload });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).not.toHaveBeenCalled();
    stops[1](); stops[2]();
    bridge.listeners.get('external-file-drop')!({ payload });
    expect(bridge.invoke).toHaveBeenCalledWith('discard_virtual_drop', { token: 'fixture-only' });
    stops[0]();
  });
});
