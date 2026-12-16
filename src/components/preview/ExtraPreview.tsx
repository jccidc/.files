import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

export function ExtraPreview({ path, kind }: { path: string; kind: string }) {
  const [data, setData] = useState<string[]>();
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(150);
  useEffect(() => {
    let live = true;
    setData(undefined);
    setError('');
    invoke<string | string[]>(kind, { path })
      .then((v) => {
        if (live) setData(typeof v === 'string' ? [v] : v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [path, kind]);
  if (error || !data)
    return (
      <p role="status" style={{ padding: 20 }}>
        {error || 'Loading preview…'}
      </p>
    );
  if (kind === 'raw_preview')
    return (
      <img
        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        src={'data:image/jpeg;base64,' + data[0]}
        alt="Embedded camera preview"
        onError={() => setError('Embedded image could not be decoded.')}
      />
    );
  const slides = kind === 'slides';
  return (
    <section
      style={{ overflow: 'auto', height: '100%', padding: 16, overflowWrap: 'anywhere', color: 'var(--t1)' }}
    >
      <strong>
        {slides ? 'Slide text' : 'Archive contents'} · {data.length > 10000 ? 'First 10,000' : data.length}
      </strong>
      {data.slice(0, limit).map((v, i) =>
        slides ? (
          <article
            key={i}
            style={{
              background: 'var(--surface)',
              whiteSpace: 'pre-wrap',
              padding: 16,
              marginTop: 12,
              border: '1px solid var(--border)',
              borderRadius: 8,
            }}
          >
            <small>Slide {i + 1}</small>
            <p>{v.trim() || 'No slide text'}</p>
          </article>
        ) : (
          <div
            key={i}
            style={{ padding: '5px 0', borderBottom: '1px solid var(--border)', contentVisibility: 'auto' }}
          >
            {v}
          </div>
        ),
      )}
      {limit < Math.min(10000, data.length) && (
        <button style={{ padding: 8, color: 'var(--accent)' }} onClick={() => setLimit(limit + 150)}>
          Show more
        </button>
      )}
    </section>
  );
}
