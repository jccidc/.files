import React from 'react';
import { createRoot } from 'react-dom/client';
import { FlipClock, FlipDigit } from '../src/components/titlebar/Titlebar';
import '../src/theme/tokens.css';

function ClockFixture() {
  return <main style={{ padding: 24, display: 'grid', gap: 18 }}>
    <h1 style={{ fontSize: 20 }}>Clock alignment fixture</h1>
    {['light', 'dark'].map(theme => [100, 140].map(scale => <section key={`${theme}-${scale}`} style={{
      padding: 16, background: theme === 'light' ? '#EDF0F5' : '#191A20',
      color: theme === 'light' ? '#152030' : '#F2F3F7',
      '--deep': theme === 'light' ? '#E4E8EF' : '#22232B',
      '--t1': theme === 'light' ? '#152030' : '#F2F3F7',
      '--t3': theme === 'light' ? '#626C7D' : '#A6ABBC',
      '--accent': '#96BAC0',
    } as React.CSSProperties}>
      <h2 style={{ fontSize: 13, marginBottom: 12 }}>{theme} / {scale}%</h2>
      <div style={{ zoom: scale / 100, display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong>.files</strong><FlipClock />
        <div style={{ display: 'flex', gap: 2 }}>
          {'0123456789'.split('').map(value => <FlipDigit key={value} value={value} prev={value} />)}
        </div>
      </div>
    </section>))}
  </main>;
}
createRoot(document.getElementById('root')!).render(<ClockFixture />);
