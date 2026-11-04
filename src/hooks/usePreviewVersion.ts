import { useEffect, useState } from 'react';
import { onFsChange, unwatchDir, watchDir } from '../api/watcher';

let nextWatcherId = 0;

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/\/\?\//, '').toLowerCase();
}

/** Watch the parent so editor saves that replace the file are detected too. */
export function usePreviewVersion(path: string, modified: string, isDirectory: boolean): string {
  const [revision, setRevision] = useState('');

  useEffect(() => {
    if (isDirectory) return;
    const normalized = normalizePath(path);
    const slash = path.replace(/\\/g, '/').lastIndexOf('/');
    if (slash < 0) return;
    const parent = path.slice(0, slash + 1);
    const id = `preview-${++nextWatcherId}`;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const start = async () => {
      // Listen before watching; each effect owns a unique watcher, including
      // StrictMode's setup/cleanup cycle and rapid file switches.
      unlisten = await onFsChange(id, (event) => {
        if (disposed || !event.paths.some((changed) => normalizePath(changed) === normalized)) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!disposed) setRevision(`${id}-${Date.now()}`);
        }, 300);
      });
      if (disposed) { unlisten(); return; }
      await watchDir(id, parent);
      if (disposed) await unwatchDir(id);
      else setRevision(`${id}-${Date.now()}`); // Close the initial read/watch gap.
    };
    start().catch((error) => {
      unlisten?.();
      if (!disposed) console.warn('Preview file watcher failed:', error);
    });

    return () => {
      disposed = true;
      clearTimeout(timer);
      unlisten?.();
      unwatchDir(id).catch(() => {});
    };
  }, [path, isDirectory]);

  return `${modified}:${revision}`;
}
