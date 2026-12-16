import { useEffect, useState } from 'react';
import { resolveBackgroundImage } from '../../utils/backgroundImage';

export function BackgroundImagePreview({ value }: { value: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');

  useEffect(() => {
    setUrl(null);
    setStatus('loading');
    const timer = setTimeout(() => setUrl(resolveBackgroundImage(value)), 400);
    return () => clearTimeout(timer);
  }, [value]);

  if (!value.trim()) return null;
  return (
    <div style={{ marginTop: 8, color: 'var(--t2)', fontSize: 11 }}>
      {url && <img key={url} src={url} alt="Background preview" referrerPolicy="no-referrer"
        onLoad={() => setStatus('loaded')} onError={() => setStatus('error')}
        style={{ width: '100%', height: 100, objectFit: 'cover', borderRadius: 6, display: status === 'loaded' ? 'block' : 'none', marginBottom: 6 }} />}
      <div role="status">
        {!url ? 'Enter a direct HTTPS image URL or an absolute Windows file path.'
          : status === 'error' ? 'Image could not load. Check the address, file, or connection.'
          : status === 'loading' ? 'Loading image…'
          : 'Image loaded. Background appears behind the file list; opacity controls its strength.'}
      </div>
    </div>
  );
}
