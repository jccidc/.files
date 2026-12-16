import { useState, useEffect } from 'react';
import { FileIcon } from '../common/FileIcon';
import { InlineRename } from './InlineRename';
import { useVirtualScroll } from '../../hooks/useVirtualScroll';
import type { FileEntry } from '../../types';

interface FlatViewProps {
  rootPath: string;
  entries: FileEntry[];
  onEntries: (entries: FileEntry[]) => void;
  selectedPaths: Set<string>;
  onRowClick: (entry: FileEntry, index: number, event: React.MouseEvent) => void;
  filterText: string;
  onFilterChange: (value: string) => void;
  onDoubleClick: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  renamingPath?: string | null;
  onRenameDone?: (newName: string | null) => void;
  /** Bumped by the parent after a rename so the flat listing reloads */
  refreshToken?: number;
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '--';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

const ROW_HEIGHT = 24;

export function FlatView({ rootPath, entries: filtered, onEntries, selectedPaths, onRowClick, filterText, onFilterChange, onDoubleClick, onContextMenu, renamingPath, onRenameDone, refreshToken }: FlatViewProps) {
  const [limited, setLimited] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    onEntries([]);
    import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke('search_with_filters', {
        path: rootPath, query: '', fileType: null, minSize: null, maxSize: null,
        modifiedAfter: null, modifiedBefore: null, maxResults: 2000,
      }).then((results: any) => {
        if (cancelled) return;
        setLimited(results.length >= 2000);
        onEntries((results as FileEntry[]).filter((f) => !f.is_dir));
        setLoading(false);
      }).catch(error => { if (!cancelled) { setError(String(error)); setLoading(false); } });
    });
    return () => { cancelled = true; };
  }, [rootPath, refreshToken]);

  const rootNorm = rootPath.replace(/\\/g, '/').replace(/\/$/, '');

  const { startIndex, endIndex, totalHeight, offsetY, containerRef, onScroll } =
    useVirtualScroll(filtered.length, ROW_HEIGHT);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      {/* Filter bar */}
      <div style={{
        padding: '6px 12px', borderBottom: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', gap: 8, background: 'var(--deep)',
      }}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="var(--t3)" strokeWidth="1.5">
          <circle cx="5" cy="5" r="4" /><line x1="8" y1="8" x2="11" y2="11" />
        </svg>
        <input
          type="text"
          placeholder="Filter flat view..."
          value={filterText}
          onChange={(e) => onFilterChange(e.target.value)}
          style={{
            flex: 1, background: 'transparent', border: 'none', outline: 'none',
            color: 'var(--t1)', fontSize: 12, fontFamily: 'inherit',
          }}
        />
        <span style={{ fontSize: 10, color: 'var(--t2)' }}>{filtered.length} files{limited ? ' · Limited to first 2,000 results' : ''}</span>
      </div>

      {/* File list */}
      {error && <div role="alert" style={{ padding: 12, color: 'var(--red)' }}>{error}</div>}
      <div ref={containerRef} onScroll={onScroll} style={{ flex: 1, overflowY: 'auto' }}>
        {loading && <div style={{ padding: 24, color: 'var(--t3)', textAlign: 'center' }}>Scanning files...</div>}
        {!loading && filtered.length > 0 && (
          <div style={{ height: totalHeight, position: 'relative' }}>
            <div style={{ transform: `translateY(${offsetY}px)` }}>
              {filtered.slice(startIndex, endIndex).map((entry, index) => {
                const relPath = entry.path.replace(/\\/g, '/').replace(rootNorm + '/', '');
                const dir = relPath.includes('/') ? relPath.replace(/\/[^/]+$/, '') : '';
                return (
                  <div
                    key={entry.path}
                    data-filepath={entry.path}
                    data-drop-folder={entry.is_dir ? entry.path : undefined}
                    onClick={event => onRowClick(entry, startIndex + index, event)}
                    onDoubleClick={() => onDoubleClick(entry)}
                    onContextMenu={(e) => { e.preventDefault(); onContextMenu(e, entry); }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      height: ROW_HEIGHT, padding: '4px 12px', cursor: 'pointer', fontSize: 12,
                      borderBottom: '1px solid var(--border)',
                      background: selectedPaths.has(entry.path) ? 'var(--active)' : undefined,
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--hover)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = selectedPaths.has(entry.path) ? 'var(--active)' : 'transparent'; }}
                  >
                    <FileIcon entry={entry} size={14} />
                    {renamingPath === entry.path && onRenameDone ? (
                      <InlineRename
                        entry={entry}
                        onDone={onRenameDone}
                        style={{ flex: 'none', width: 300, height: 18, fontFamily: 'inherit' }}
                      />
                    ) : (
                      <span style={{ color: 'var(--t1)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 300 }}>
                        {entry.name}
                      </span>
                    )}
                    {dir && (
                      <span style={{ color: 'var(--t3)', fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                        {dir}
                      </span>
                    )}
                    <span style={{ color: 'var(--t3)', fontSize: 10, flexShrink: 0 }}>{formatSize(entry.size)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {!loading && filtered.length === 0 && (
          <div style={{ padding: 24, color: 'var(--t3)', textAlign: 'center' }}>No files found</div>
        )}
      </div>
    </div>
  );
}
