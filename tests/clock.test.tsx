import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { FlipClock, FlipDigit } from '../src/components/titlebar/Titlebar';
import { useSettingsStore } from '../src/stores/settings';

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({}) }));
vi.mock('../src/api/settings', () => ({ saveSettings: vi.fn(), loadSettings: vi.fn() }));
afterEach(() => vi.useRealTimers());

describe('flip clock', () => {
  it('anchors both static and animated halves to the same full-height glyph', () => {
    vi.useFakeTimers();
    const view = render(<FlipDigit value="6" prev="5" />);
    const spans = [...view.container.querySelectorAll('span')];
    expect(spans).toHaveLength(4);
    for (const glyph of spans) {
      expect(glyph.style.height).toBe('20px');
      expect(glyph.style.lineHeight).toBe('20px');
      expect(glyph.style.transform).toBe('');
    }
    expect(spans[0].style.top).toBe('0px');
    expect(spans[1].style.bottom).toBe('0px');
    act(() => vi.advanceTimersByTime(300));
    expect(view.container.querySelectorAll('.clock-flip-leaf')).toHaveLength(0);
  });

  it('handles midnight, 24-hour format, live ticks and timer cleanup', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 8, 24, 23, 59, 59));
    useSettingsStore.setState(state => ({ settings: { ...state.settings, clock_format: '12h' } }));
    const view = render(<FlipClock />);
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('11:59:59 PM');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('12:00:00 AM');
    act(() => useSettingsStore.setState(state => ({ settings: { ...state.settings, clock_format: '24h' } })));
    expect(screen.getByRole('timer').getAttribute('aria-label')).toBe('00:00:00');
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
