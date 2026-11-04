import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { parseMessage } from '../src/components/preview/msgParser';
import { MsgPreview, sanitizeMessageHtml } from '../src/components/preview/MsgPreview';
import { makeMessage } from './msg-fixture.cjs';
import { getFileType } from '../src/utils/fileType';

const mocks = vi.hoisted(() => ({ readFileBytes: vi.fn() }));
vi.mock('../src/api/filesystem', () => ({ readFileBytes: mocks.readFileBytes }));
const buffer = (bytes: Uint8Array) => Uint8Array.from(bytes).buffer;
const message = () => parseMessage(buffer(makeMessage()));

describe('MSG decoding', () => {
  it('reads Unicode subject, SMTP addresses, body and attachment names from a compound file', () => {
    const result = message();
    expect(result.subject).toBe('Project update — preview test');
    expect(result.from).toBe('Alex Example <alex@example.test>');
    expect(result.to).toEqual(['Jimmy <jimmy@example.test>']);
    expect(result.body).toContain('Hi Jimmy,');
    expect(result.attachments).toEqual(['Project notes.txt']);
    expect(getFileType({ extension: 'MSG', name: 'MAIL.MSG', is_dir: false } as never).kind).toBe('msg');
  });
  it('reads legacy ANSI code pages and UTF-8 HTML', () => {
    expect(parseMessage(buffer(makeMessage({ ansi: true, subject: 'Café', body: 'Résumé' }))).body).toBe('Résumé');
    const result = parseMessage(buffer(makeMessage({ html: '<meta charset="utf-8"><p>Café — ready</p>' })));
    expect(result.html).toBe(true); expect(result.body).toContain('Café — ready');
  });
  it('extracts ordinary and HTML-encapsulated RTF, excluding font tables', () => {
    const result = parseMessage(buffer(makeMessage({ rtf: '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello\\par Second \\u233? line.}' })));
    expect(result.body).toContain('Hello'); expect(result.body).toContain('Second é line.');
    expect(result.body).not.toContain('Arial'); expect(result.notices).toEqual([]);
    const html = parseMessage(buffer(makeMessage({ rtf: '{\\rtf1\\ansi\\fromhtml1{\\*\\htmltag1 <p>HTML body</p>}}' })));
    expect(html.html).toBe(true); expect(html.body).toContain('<p>HTML body</p>');
    const compressed = parseMessage(buffer(makeMessage({ compressed: true, rtf: '{\\rtf1\\ansi Compressed body\\par Next line}' })));
    expect(compressed.body).toContain('Compressed body'); expect(compressed.body).toContain('Next line');
    expect(compressed.notices).toEqual([]);
  });
  it('bounds body output and rejects corrupt or oversized stream declarations before allocation', () => {
    const long = parseMessage(buffer(makeMessage({ body: 'a'.repeat(600000) })));
    expect(long.body).toHaveLength(512 * 1024); expect(long.notices).toContain('Message body shortened for preview.');
    expect(() => parseMessage(new ArrayBuffer(512))).toThrow();
    const damaged = makeMessage();
    const marker = Buffer.from('__substg1.0_1000001F', 'utf16le');
    const offset = damaged.indexOf(marker); expect(offset).toBeGreaterThan(0);
    damaged.writeUInt32LE(0x7fffffff, offset + 120);
    expect(() => parseMessage(buffer(damaged))).toThrow('Invalid MSG stream size');
  });
  it('removes scripts, tracking images, links, styles and embedded active content', () => {
    const html = sanitizeMessageHtml('<p style="background:url(https://example.test)">Hello <b>Jimmy</b></p><img src="https://example.test/pixel"><script>alert(1)</script><a href="file:///C:/test" onclick="bad()">link</a><svg><a href="x">bad</a></svg><iframe src="x"></iframe><form><input autofocus></form>');
    expect(html).toContain('<b>Jimmy</b>');
    expect(html).not.toMatch(/style=|src=|href=|onclick|<script|<svg|<iframe|<form|<input|<img/);
  });
});

class PreviewWorker {
  static instances: PreviewWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminate = vi.fn(); postMessage = vi.fn();
  constructor() { PreviewWorker.instances.push(this); }
  complete(subject: string) { this.onmessage?.({ data: { message: { ...message(), subject } } }); }
}
beforeEach(() => { PreviewWorker.instances = []; mocks.readFileBytes.mockResolvedValue('AA=='); vi.stubGlobal('Worker', PreviewWorker); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('MSG preview lifecycle', () => {
  it('refreshes in place and ignores results from a previous selection', async () => {
    const view = render(<MsgPreview key="a" path="a.msg" version="1" />);
    await waitFor(() => expect(PreviewWorker.instances).toHaveLength(1));
    act(() => PreviewWorker.instances[0].complete('First message'));
    const scroller = screen.getByLabelText('Email preview'); scroller.scrollTop = 125;
    view.rerender(<MsgPreview key="a" path="a.msg" version="2" />);
    await waitFor(() => expect(PreviewWorker.instances).toHaveLength(2));
    act(() => PreviewWorker.instances[1].complete('Updated message'));
    expect(screen.getByLabelText('Email preview')).toBe(scroller); expect(scroller.scrollTop).toBe(125);
    view.rerender(<MsgPreview key="b" path="b.msg" version="1" />);
    await waitFor(() => expect(PreviewWorker.instances).toHaveLength(3));
    act(() => PreviewWorker.instances[1].complete('Stale message'));
    expect(screen.queryByText('Stale message')).toBeNull();
    expect(screen.queryByText('Updated message')).toBeNull();
    act(() => PreviewWorker.instances[2].complete('Selected message'));
    expect(screen.getByText('Selected message')).toBeTruthy();
    expect(PreviewWorker.instances.every(worker => worker.terminate.mock.calls.length > 0)).toBe(true);
  });
  it('terminates a stalled worker and ignores a late response', async () => {
    vi.useFakeTimers(); render(<MsgPreview path="slow.msg" />);
    await act(async () => { await Promise.resolve(); });
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByRole('alert').textContent).toContain('timed out');
    expect(PreviewWorker.instances[0].terminate).toHaveBeenCalled();
    act(() => PreviewWorker.instances[0].complete('Late response'));
    expect(screen.queryByText('Late response')).toBeNull();
  });
});
