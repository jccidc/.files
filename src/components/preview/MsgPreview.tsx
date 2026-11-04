import { useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import { readFileBytes } from '../../api/filesystem';
import type { MessagePreview } from './msgTypes';
import './MsgPreview.css';

export function sanitizeMessageHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'hr', 'a', 'sub', 'sup'],
    ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  });
}

export function MsgPreview({ path, version }: { path: string; version?: string }) {
  const [message, setMessage] = useState<MessagePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let disposed = false, finished = false;
    let worker: Worker | undefined;
    setLoading(true); setError(null);
    const finish = (message?: MessagePreview, error?: string) => {
      if (disposed || finished) return;
      finished = true; clearTimeout(timer); worker?.terminate();
      if (message) setMessage(message);
      setError(error || null); setLoading(false);
    };
    const timer = setTimeout(() => finish(undefined, 'Message preview timed out. Open it in Outlook.'), 10000);
    readFileBytes(path).then(base64 => {
      if (disposed || finished) return;
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      worker = new Worker(new URL('./msg.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = event => finish(event.data.message, event.data.error);
      worker.onerror = () => finish(undefined, 'Message preview could not load. Open it in Outlook.');
      worker.postMessage(bytes.buffer, [bytes.buffer]);
    }).catch(error => finish(undefined, String(error)));
    return () => { disposed = true; clearTimeout(timer); worker?.terminate(); };
  }, [path, version]);
  const safeHtml = useMemo(() => message?.html ? sanitizeMessageHtml(message.body) : '', [message]);
  const date = message?.date ? new Date(message.date) : null;
  const rows = message ? [
    ['From', message.from], ['To', message.to.join('; ')], ['Cc', message.cc.join('; ')], ['Bcc', message.bcc.join('; ')],
    ['Sent', date && !isNaN(date.getTime()) ? date.toLocaleString() : message.date],
  ] : [];
  return <div className="msg-preview" aria-label="Email preview" aria-busy={loading}>
    {loading && <div className="msg-preview-notice" role="status">{message ? 'Refreshing message…' : 'Loading message…'}</div>}
    {error && <div className="msg-preview-error" role="alert">{message ? 'Refresh failed; showing the previous preview. ' : ''}{error}</div>}
    {message && <>
      <header className="msg-preview-header">
        <h2>{message.subject}</h2>
        <dl>{rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {message.attachments.length > 0 && <section className="msg-preview-attachments" aria-label="Attachments">
          <div>Attachments ({message.attachments.length})</div>
          <ul>{message.attachments.map((name, i) => <li key={i} title={name}>{name}</li>)}</ul>
        </section>}
      </header>
      {message.notices.map(notice => <div key={notice} className="msg-preview-notice">{notice}</div>)}
      <div className="msg-preview-body">
        {!message.body ? <p className="msg-preview-empty">No message body available.</p> : message.html
          ? <div dangerouslySetInnerHTML={{ __html: safeHtml }} />
          : <div className="msg-preview-text">{message.body}</div>}
      </div>
      <div className="msg-preview-footer">Message preview · Images and active content are hidden. Attachment names only.</div>
    </>}
  </div>;
}
