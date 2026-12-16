import { useEffect, useState } from 'react';
import { Marked } from 'marked';
import { sanitizePreviewHtml } from '../../utils/previewHtml';
import { readTextPreview } from '../../api/filesystem';

interface Props {
  path: string;
  version?: string;
}

const md = new Marked({ gfm: true, breaks: true });

export function MarkdownPreview({ path, version }: Props) {
  const [html, setHtml] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    readTextPreview(path, 524288)
      .then(async ({ content, truncated }) => {
        if (cancelled) return;
        setTruncated(truncated);
        const result = await md.parse(content);
        if (!cancelled) setHtml(sanitizePreviewHtml(result));
      })
      .catch((e) => { if (!cancelled) setError(String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [path, version]);

  if (loading && html === null) {
    return <div style={{ color: 'var(--t3)', padding: 16, textAlign: 'center' }}>Loading...</div>;
  }

  if (error) {
    return <div style={{ color: 'var(--red)', padding: 16 }}>{error}</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
    {truncated && <div role="status" style={{ padding: 8, fontSize: 12, color: 'var(--t2)' }}>First 512 KiB only</div>}
    <div
      className="markdown-preview"
      style={{ flex: 1, overflow: 'auto', padding: '16px 24px' }}
      dangerouslySetInnerHTML={{ __html: html || '' }}
    />
    </div>
  );
}
