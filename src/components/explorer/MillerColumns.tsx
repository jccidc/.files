import { Windowed } from './Windowed';
import { useState, useEffect, useRef, useMemo } from 'react';
import { FileIcon } from '../common/FileIcon';
import { InlineRename } from './InlineRename';
import { useSettingsStore } from '../../stores/settings';
import { readDir } from '../../api/filesystem';
import { createFileNameMatcher } from '../../utils/fileFilter';
import type { FileEntry } from '../../types';

interface MillerColumnsProps {
  initialPath: string;
  activeEntries: FileEntry[];
  unfilteredEntries?: FileEntry[];
  selectedPaths: Set<string>;
  filterText: string;
  refreshToken: number;
  renamingPath: string | null;
  onRenameDone: (name: string | null) => void;
  onNavigate: (path: string) => Promise<void>;
  onOpenFile: (entry: FileEntry) => void;
  onSelect: (entry: FileEntry, event: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
}

interface Column { path: string; entries: FileEntry[]; }
const norm = (path: string) => path.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const parentOf = (path: string) => path.replace(/[\\/][^\\/]+[\\/]?$/, '').replace(/^([a-z]):$/i, '$1:\\');

export function MillerColumns({ initialPath, activeEntries, unfilteredEntries, selectedPaths, filterText, refreshToken, renamingPath, onRenameDone, onNavigate, onOpenFile, onSelect, onContextMenu }: MillerColumnsProps) {
  const [columns, setColumns] = useState<Column[]>([]);
  const [error, setError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const clickRequest = useRef(0);
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const lastRefresh = useRef(refreshToken);
  const showHidden = useSettingsStore(s => s.settings.show_hidden);
  const matchesName = useMemo(() => createFileNameMatcher(filterText), [filterText]);

  useEffect(() => {
    if (lastRefresh.current === refreshToken) return;
    lastRefresh.current = refreshToken;
    let active = true;
    const parents = columnsRef.current.filter(column => norm(column.path) !== norm(initialPath));
    void Promise.all(parents.map(async column => {
      try { return { path: column.path, entries: (await readDir(column.path, showHidden)).entries }; }
      catch { return null; }
    })).then(refreshed => {
      if (!active) return;
      setColumns(previous => previous.map(column => refreshed.find(item => item && norm(item.path) === norm(column.path)) || column));
    });
    return () => { active = false; };
  }, [refreshToken, initialPath, showHidden]);

  useEffect(() => {
    const id = ++request.current;
    setError('');
    const source = unfilteredEntries ? Promise.resolve({entries:unfilteredEntries}) : readDir(initialPath, showHidden);
    source.then(listing => {
      if (id !== request.current) return;
      setColumns(previous => {
        const existing = previous.findIndex(c => norm(c.path) === norm(initialPath));
        const parent = previous.findIndex(c => norm(c.path) === norm(parentOf(initialPath)));
        const depth = existing >= 0 ? existing : parent >= 0 ? parent + 1 : 0;
        return [...previous.slice(0, depth), { path: initialPath, entries: listing.entries }];
      });
    }).catch(e => { if (id === request.current) setError(String(e)); });
    return () => { request.current++; };
  }, [initialPath, showHidden, refreshToken, unfilteredEntries]);

  useEffect(() => {
    scrollRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [columns.length]);

  const select = async (entry: FileEntry, column: Column, event: React.MouseEvent, expand = true) => {
    const id = ++clickRequest.current;
    if (expand && entry.is_dir && !event.ctrlKey && !event.shiftKey) {
      await onNavigate(entry.path);
      return;
    }
    if (norm(column.path) !== norm(initialPath)) await onNavigate(column.path);
    if (id === clickRequest.current) onSelect(entry, event);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {error && <div role="alert" style={{ color: 'var(--red)', padding: 12 }}>{error}</div>}
      <div ref={scrollRef} style={{ display: 'flex', flex: 1, minHeight: 0, overflowX: 'auto', overflowY: 'hidden' }}>
        {columns.map((column, index) => {
          const active = norm(column.path) === norm(initialPath);
          const entries = active ? activeEntries : column.entries.filter(e => matchesName(e.name));
          const nextPath = columns[index + 1]?.path;
          return (
            <Windowed key={column.path} directory={column.path} entries={entries} height={28}
              focus={renamingPath || (active ? selectedPaths.values().next().value : nextPath)}
              empty={<div style={{ padding: 12, color: 'var(--t2)', fontSize: 12 }}>{filterText ? 'No matches' : 'Empty folder'}</div>}
              style={{
              minWidth: 220, width: 280, flex: index === columns.length - 1 ? '1 0 280px' : '0 0 auto',
              resize: index === columns.length - 1 ? 'none' : 'horizontal', overflow: 'auto',
              borderRight: index === columns.length - 1 ? undefined : '1px solid var(--border)',
            }} header={
              <div title={column.path} style={{ padding: '7px 10px', fontSize: 12, fontWeight: 600, color: 'var(--t2)', background: 'var(--deep)', position: 'sticky', zIndex: 1, top: 0, borderBottom: '1px solid var(--border)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {column.path.replace(/.*[\\/]/, '') || column.path}
              </div>
            }>
              {entry => {
                const selected = selectedPaths.has(entry.path) || (nextPath && norm(entry.path) === norm(nextPath));
                return <div key={entry.path} data-filepath={entry.path} data-drop-folder={entry.is_dir ? entry.path : undefined} title={entry.name}
                  role="option" aria-selected={!!selected}
                  onClick={event => { void select(entry, column, event); }}
                  onDoubleClick={() => { if (!entry.is_dir) onOpenFile(entry); }}
                  onContextMenu={event => { event.preventDefault(); void select(entry, column, event, false).then(() => onContextMenu(event, entry)); }}
                  style={{ display: 'flex', alignItems: 'center', gap: 7, padding: '5px 10px', cursor: 'pointer', fontSize: 12, color: 'var(--t1)', background: selected ? 'var(--active)' : undefined, borderLeft: selected ? '2px solid var(--accent)' : '2px solid transparent', userSelect: 'none' }}>
                  <FileIcon entry={entry} size={14} />
                  {renamingPath === entry.path ? <InlineRename entry={entry} onDone={onRenameDone} /> :
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name}</span>}
                  {entry.is_dir && <span aria-hidden="true" style={{ color: 'var(--t2)' }}>›</span>}
                </div>;
              }}
            </Windowed>
          );
        })}
      </div>
    </div>
  );
}
