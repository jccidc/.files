import { useState, useEffect, useRef } from 'react';
import {
  cancelFuzzyFind,
  fuzzyFind,
  scopedSearch,
  indexStatus,
  resetIndex,
  type Scope,
  type IndexStatus,
  type SearchResult,
} from '../../api/search';
import { useExplorerStore, useActiveExplorerState } from '../../stores/explorer';

export function FuzzySearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const modalRef = useModalScope(open, onClose);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [searching, setSearching] = useState(false);
  const [limited, setLimited] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const { currentPath, tabId: activeTabId } = useActiveExplorerState();
  const [scope, setScope] = useState<Scope>('tree');
  const [index, setIndex] = useState<IndexStatus>();
  const [clearing, setClearing] = useState(false);
  const [indexError, setIndexError] = useState('');
  const [drive, setDrive] = useState('');
  const [drives, setDrives] = useState<string[]>([]);
  const [exact, setExact] = useState(false);
  const computer = scope === 'computer';
  const scoped = scope !== 'tree' || exact || /(?:^|\s)(?:\w+:|=|\*\.)/.test(query);
  useEffect(() => {
    if (!open || !computer) return;
    let active = true;
    setIndexError('');
    void import('../../api/filesystem')
      .then((api) => api.getDrives())
      .then((rows) => {
        if (active)
          setDrives(rows.filter((d) => d.drive_type === 'fixed' && !d.is_cloud).map((d) => d.letter));
      })
      .catch((e) => setIndexError(String(e)));

    return () => {
      active = false;
    };
  }, [open, computer]);
  const idleComputer = open && computer && !query.trim() && !clearing;
  useEffect(() => {
    if (!idleComputer) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const info = await indexStatus();
        if (!active) return;
        setIndex(info);
        if (info.running) timer = setTimeout(poll, 1200);
      } catch (e) {
        if (active) setIndexError(String(e));
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [idleComputer]);
  const navigate = (path: string, file?: string) => {
    const tid = activeTabId || useExplorerStore.getState().activeTabId;
    if (tid)
      void useExplorerStore
        .getState()
        .navigate(tid, path)
        .then(() => {
          const tab = useExplorerStore.getState().tabStates[tid];
          if (file && tab?.currentPath === path && tab.entries.some((e) => e.path === file))
            useExplorerStore.getState().setSelected(tid, new Set([file]));
        });
  };

  useEffect(() => {
    if (open) {
      setQuery('');
      setResults([]);
      setSelectedIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setResults([]);
    setSelectedIndex(0);
    setLimited(false);
    setError('');
    if (!open || clearing || !query.trim()) {
      setSearching(false);
      return;
    }
    let active = true;
    let started = false;
    setSearching(true);
    let timer: ReturnType<typeof setTimeout>;
    const text = exact ? 'name:"' + query.trim() + '"' : query.trim();
    let checkedCount = -1;
    let checkedRevision = -1;
    let scanning = false;
    let lastResults: SearchResult[] = [];
    const run = async () => {
      if (!active) return;
      try {
        if (computer && started) {
          const progress = await indexStatus();
          if (!active) return;
          if (
            progress.running === scanning &&
            progress.count === checkedCount &&
            (progress.revision ?? 0) === checkedRevision
          ) {
            timer = setTimeout(() => void run(), 1200);
            return;
          }
        }
        started = true;
        const response = await (computer
          ? scopedSearch(currentPath, text, scope, drive || null)
          : scoped
            ? scopedSearch(currentPath, text, scope)
            : fuzzyFind(currentPath, query.trim(), 30));
        if (!active) return;
        const prior = lastResults;
        lastResults = response.results;
        setResults(response.results);
        setSelectedIndex((i) => {
          const match = response.results.findIndex((row) => row.path === prior[i]?.path);
          return match >= 0 ? match : Math.min(i, Math.max(0, response.results.length - 1));
        });
        setLimited(response.limited);
        if (!computer) return;
        // Native status is captured before reading the batches. Even the last
        // in-flight batch gets a final result pass without clearing the list.
        const info = response.index || (await indexStatus());
        if (!active) return;
        setIndex(info);
        if (info.running || info.revision !== undefined) {
          timer = setTimeout(() => void run(), checkedCount === -1 && info.running ? 400 : 1200);
          checkedCount = info.count;
          checkedRevision = info.revision ?? 0;
          scanning = info.running;
        }
      } catch (reason) {
        if (active) setError('Search failed: ' + String(reason));
      } finally {
        if (active) setSearching(false);
      }
    };
    timer = setTimeout(() => void run(), computer ? 65 : 150);
    return () => {
      active = false;
      clearTimeout(timer);
      if (started) void cancelFuzzyFind().catch(() => {});
    };
  }, [open, query, currentPath, scope, exact, drive, clearing]);

  useEffect(() => {
    if (open)
      modalRef.current
        ?.querySelector('[data-result-index="' + selectedIndex + '"]')
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selectedIndex]);
  const handleSelect = (result: SearchResult) => {
    if (result.is_dir) {
      navigate(result.path);
    } else {
      const parent = result.path.substring(0, result.path.lastIndexOf('\\'));
      if (parent) navigate(/^[a-z]:$/i.test(parent) ? parent + '\\' : parent, result.path);
    }
    onClose();
  };

  if (!open) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, Math.min(i + 1, results.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' && results[selectedIndex]) {
      handleSelect(results[selectedIndex]);
    }
  };

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="Find files"
      tabIndex={-1}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999,
        display: 'flex',
        justifyContent: 'center',
        paddingTop: 80,
        background: 'rgba(0,0,0,0.5)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(600px, 90vw)',
          maxHeight: 'min(490px, 78vh)',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: 8,
          overflow: 'hidden',
          boxShadow: '0 16px 48px rgba(0,0,0,0.5)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--border)' }}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="var(--t3)"
            strokeWidth="1.5"
            style={{ marginLeft: 16, flexShrink: 0 }}
          >
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Search files..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              padding: '12px 12px',
              fontSize: 14,
              color: 'var(--t1)',
              outline: 'none',
            }}
          />
          {searching && <span style={{ marginRight: 12, fontSize: 11, color: 'var(--t3)' }}>...</span>}
        </div>
        <div className="finder-scope">
          <div>
            {(
              [
                ['folder', 'Current folder'],
                ['tree', 'Include subfolders'],
                ['computer', 'Entire computer'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                aria-pressed={scope === id}
                onClick={() => {
                  setScope(id);
                  inputRef.current?.focus();
                }}
              >
                {label}
              </button>
            ))}
            <label>
              <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} /> Exact
              name
            </label>
          </div>
          {computer && (
            <>
              <div>
                <select
                  aria-label="Search drive"
                  value={drive}
                  onChange={(e) => {
                    setDrive(e.target.value);
                    inputRef.current?.focus();
                  }}
                >
                  <option value="">All local fixed drives</option>
                  {drives.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
                <small role="status">
                  {indexError ||
                    index?.error ||
                    (index?.running
                      ? 'Searching drives... ' + index.count.toLocaleString() + ' entries checked'
                      : index?.updated
                        ? index.count.toLocaleString() +
                          ' entries' +
                          (index.skipped ? ' / ' + index.skipped + ' skipped' : '')
                        : 'Type a filename to search local drives.')}
                </small>
                {(index?.running || !!index?.count) && (
                  <button
                    disabled={clearing}
                    style={{ marginLeft: 'auto' }}
                    title="Delete the saved filename cache. A new search will recreate it."
                    onClick={() => {
                      setQuery('');
                      setClearing(true);
                      setIndexError('');
                      void resetIndex()
                        .then(indexStatus)
                        .then(setIndex)
                        .catch((e) => setIndexError(String(e)))
                        .finally(() => setClearing(false));
                    }}
                  >
                    {index?.running ? 'Stop & clear' : 'Clear cache'}
                  </button>
                )}
              </div>
            </>
          )}
          {!exact && (
            <small>
              ext:msg dm:7d · folder: PRO · size:&gt;100mb{' '}
              {computer
                ? '· Names from local drives are cached automatically.'
                : '· content:"invoice" (UTF-8 text up to 4 MB)'}
            </small>
          )}
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {results.map((r, i) => (
            <div
              key={r.path}
              data-result-index={i}
              onClick={() => handleSelect(r)}
              onMouseEnter={() => setSelectedIndex(i)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 16px',
                cursor: 'pointer',
                background: i === selectedIndex ? 'var(--active)' : 'transparent',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill={r.is_dir ? 'var(--yellow)' : 'none'}
                stroke={r.is_dir ? 'none' : 'var(--t3)'}
                strokeWidth="1.2"
              >
                {r.is_dir ? (
                  <path d="M1.5 3a1 1 0 011-1H6l1.5 1.5H13.5a1 1 0 011 1V13a1 1 0 01-1 1h-12a1 1 0 01-1-1V3z" />
                ) : (
                  <path d="M4 1.5h5l3.5 3.5V14a1 1 0 01-1 1H4a1 1 0 01-1-1V2.5a1 1 0 011-1z" />
                )}
              </svg>
              <div style={{ flex: 1, overflow: 'hidden' }}>
                <div
                  style={{
                    fontSize: 13,
                    color: 'var(--t1)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {r.name}
                </div>
                <div
                  style={{
                    fontSize: 10,
                    color: 'var(--t3)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {r.path}
                </div>
              </div>
            </div>
          ))}
          {error && (
            <div role="alert" style={{ padding: 16, color: 'var(--red)', fontSize: 13 }}>
              {error}
            </div>
          )}
          {limited && (
            <div role="status" style={{ padding: 16, color: 'var(--t2)', fontSize: 13 }}>
              Search limit reached. Try a more specific name or search inside a smaller folder.
            </div>
          )}
          {query.trim() &&
            !searching &&
            !error &&
            !limited &&
            (!computer || (!!index?.updated && !index.running && !index.error)) &&
            results.length === 0 && (
              <div style={{ padding: 16, color: 'var(--t3)', textAlign: 'center', fontSize: 13 }}>
                No files found
              </div>
            )}
        </div>
        <div style={{ padding: '8px 16px', color: 'var(--t3)', fontSize: 11 }}>
          {scoped ? 'Enter opens the folder · Esc cancels' : 'Fuzzy search up to 5 levels · Esc cancels'}
        </div>
      </div>
    </div>
  );
}
import { useModalScope } from '../../hooks/useModalScope';
