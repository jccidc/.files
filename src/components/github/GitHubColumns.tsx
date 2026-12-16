import { useEffect, useRef, useState } from 'react';
import { githubListDirectory, type GitHubEntry } from '../../api/github';
import { FileIcon } from '../common/FileIcon';
import { githubFolderPath } from '../../utils/folderAppearance';

interface Column { path: string; entries?: GitHubEntry[]; error?: string }

export function GitHubColumns({ pat, repo, branch, path, entries, loading, error, filter, selected, revision, onSelect, onContextMenu, onRetry }: {
  pat: string; repo: string; branch: string; path: string; entries: GitHubEntry[]; loading: boolean; error: string;
  filter: string; selected: GitHubEntry | null; revision: number;
  onSelect: (entry: GitHubEntry, parent: string) => void;
  onContextMenu: (entry: GitHubEntry, x: number, y: number) => void;
  onRetry: () => void;
}) {
  const [ancestors, setAncestors] = useState<Column[]>([]);
  const cache = useRef(new Map<string, GitHubEntry[]>());
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => { cache.current.clear(); }, [pat, repo, branch, revision]);
  useEffect(() => {
    let active = true;
    const parts = path.split('/').filter(Boolean);
    const paths = parts.map((_, i) => parts.slice(0, i).join('/'));
    setAncestors(paths.map(parent => ({ path: parent, entries: cache.current.get(parent) })));
    paths.forEach(parent => {
      if (cache.current.has(parent)) return;
      githubListDirectory(pat, repo, parent, branch).then(items => {
        if (!active) return;
        cache.current.set(parent, items);
        setAncestors(previous => previous.map(column => column.path === parent ? { path: parent, entries: items } : column));
      }).catch(reason => {
        if (active) setAncestors(previous => previous.map(column => column.path === parent ? { path: parent, error: String(reason) } : column));
      });
    });
    return () => { active = false; };
  }, [pat, repo, branch, path, revision]);
  useEffect(() => { if (container.current) container.current.scrollLeft = container.current.scrollWidth; }, [path, ancestors.length]);
  const columns = [...ancestors, { path, entries: loading ? undefined : entries, error }];
  return <div className="gh-columns" ref={container} aria-label="Repository columns">
    {columns.map((column, index) => {
      const items = column.entries?.filter(entry => index < columns.length - 1 || entry.name.toLowerCase().includes(filter.toLowerCase()));
      const nextPath = columns[index + 1]?.path;
      return <section className="gh-column" key={column.path} aria-label={column.path || 'Repository root'}>
        <header>{column.path.split('/').pop() || repo.split('/').pop()}</header>
        {column.error ? <div className="gh-empty" role="alert">{column.error}<button onClick={onRetry}>Retry</button></div>
          : !items ? <div className="gh-empty" role="status">Loading files…</div>
          : <div role="listbox" aria-label={`Files in ${column.path || 'repository root'}`}>{items.map((entry, entryIndex) => <button
            key={entry.path} role="option" aria-selected={entry.path === nextPath || selected?.path === entry.path}
            onClick={() => onSelect(entry, column.path)}
            onContextMenu={e => { e.preventDefault(); if (entry.type === 'dir') onContextMenu(entry, e.clientX, e.clientY); }}
            onKeyDown={e => {
              if (e.shiftKey && e.key === 'F10') { e.preventDefault(); const rect = e.currentTarget.getBoundingClientRect(); if (entry.type === 'dir') onContextMenu(entry, rect.left, rect.bottom); }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                e.preventDefault(); e.stopPropagation();
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, entryIndex + (e.key === 'ArrowDown' ? 1 : -1)));
                (e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
                if (items[next].type !== 'dir') onSelect(items[next], column.path);
              }
            }} title={entry.name}>
            <FileIcon entry={{ name: entry.name, path: githubFolderPath(repo, entry.path), is_dir: entry.type === 'dir', is_hidden: entry.name.startsWith('.'), is_symlink: entry.type === 'symlink', size: entry.size, modified: '', created: '', accessed: '', extension: entry.name.includes('.') ? entry.name.split('.').pop() || null : null, readonly: true, children_count: null }} size={18} />
            <span>{entry.name}</span>{entry.type === 'dir' && <span aria-hidden="true">›</span>}
          </button>)}{!items.length && <div className="gh-empty">{filter && index === columns.length - 1 ? 'No matching files.' : 'This folder is empty.'}</div>}
          {items.length >= 1000 && <div className="gh-notice">Listing limited to 1,000 entries.</div>}</div>}
      </section>;
    })}
  </div>;
}
