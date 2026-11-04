import { render } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { TerminalTab } from '../src/components/terminal/TerminalTab';
import type { Tab } from '../src/types';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn().mockResolvedValue(undefined), output: vi.fn() }));
vi.mock('../src/api/terminal', () => ({ spawnPty: mocks.spawn, killPty: mocks.kill, onPtyOutput: mocks.output, writePty: vi.fn() }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  rows = 24; cols = 80;
  loadAddon() {} open() {} dispose() {} write() {} writeln() {} focus() {}
  onData() { return { dispose() {} }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('../src/stores/settings', () => ({ useSettingsStore: (selector: (s: unknown) => unknown) => selector({ settings: { terminal_font_size: 12, terminal_shell: 'powershell' } }) }));

let frames: Map<number, FrameRequestCallback>;
const tab = { id: 'terminal-test', type: 'terminal', path: 'C:\\test', title: 'Terminal' } as Tab;
beforeEach(() => {
  vi.clearAllMocks();
  frames = new Map();
  let next = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  mocks.output.mockResolvedValue(vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it('does not spawn a shell after a tab closes before the startup frame', async () => {
  const unlisten = vi.fn();
  let finishListen!: (value: () => void) => void;
  mocks.output.mockReturnValue(new Promise(resolve => { finishListen = resolve; }));
  const view = render(<TerminalTab tab={tab} active={false} />);
  view.unmount();
  for (const callback of frames.values()) callback(0);
  finishListen(unlisten);
  await Promise.resolve();
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(unlisten).toHaveBeenCalledOnce();
});

it('cleans up a late shell without killing the replacement tab session', async () => {
  let finishSpawn!: () => void;
  mocks.spawn.mockReturnValueOnce(new Promise<void>(resolve => { finishSpawn = resolve; })).mockResolvedValueOnce(undefined);
  const old = render(<TerminalTab tab={tab} active={false} />);
  for (const callback of [...frames.values()]) callback(0);
  frames.clear();
  const oldId = mocks.spawn.mock.calls[0][0];
  old.unmount();
  const replacement = render(<TerminalTab tab={tab} active={false} />);
  for (const callback of [...frames.values()]) callback(0);
  frames.clear();
  const newId = mocks.spawn.mock.calls[1][0];
  expect(newId).not.toBe(oldId);
  finishSpawn();
  await Promise.resolve();
  expect(mocks.kill.mock.calls.every(call => call[0] === oldId)).toBe(true);
  expect(mocks.kill).toHaveBeenCalledTimes(2);
  replacement.unmount();
});
