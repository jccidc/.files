import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { matchesFileName } from '../../utils/fileFilter';
import { resolveExternalDropTarget } from '../../utils/dropTarget';
import { createPortal } from 'react-dom';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useVirtualScroll } from '../../hooks/useVirtualScroll';
import { useExplorerStore } from '../../stores/explorer';
import { useSettingsStore } from '../../stores/settings';
import { usePanelsStore } from '../../stores/panels';
import { watchDir, unwatchDir, onFsChange } from '../../api/watcher';
import { deleteToTrash, renameFile, resolveShortcut, openFile, fileTypeNames } from '../../api/shell';
import { readDir } from '../../api/filesystem';
import { ContextMenu } from './ContextMenu';
import { InlineRename } from './InlineRename';
import { resolveFolderView, saveFolderView } from '../../stores/folderViews';
import { ConflictDialog } from './ConflictDialog';
import { ThisPcView } from './ThisPcView';
import { RecycleBinView } from './RecycleBinView';
import { MillerColumns } from './MillerColumns';
import { GalleryView } from './GalleryView';
import { TilesView } from './TilesView';
import { FlatView } from './FlatView';
import { TreemapView } from './TreemapView';
import { PropertiesPanel } from './PropertiesPanel';
import { FileGrid } from './FileGrid';
import { BatchRename } from './BatchRename';
import { Toolbar, type GroupBy, type TagFilter } from './Toolbar';
import { QuickPreview } from '../preview/QuickPreview';
import { usePreviewStore } from '../../stores/preview';
import { FileIcon } from '../common/FileIcon';
import { useGitStore } from '../../stores/git';
import type { Tab, FileEntry, TagId } from '../../types';
import { TAG_TYPES } from '../../types';


/** Strip .lnk extension for cleaner display */
function displayName(entry: FileEntry): string {
  if ((entry.extension || '').toLowerCase() === 'lnk') {
    return entry.name.replace(/\.lnk$/i, '');
  }
  return entry.name;
}

function IconChevron({ expanded }: { expanded?: boolean }) {
  return (
    <svg
      width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="var(--t3)" strokeWidth="1.5"
      style={{ transition: 'transform 0.15s', transform: expanded ? 'rotate(90deg)' : 'none' }}
    >
      <polyline points="2,1 6,4 2,7" />
    </svg>
  );
}

function IconSortAsc() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="var(--accent)" stroke="none">
      <polygon points="4,1 7,6 1,6" />
    </svg>
  );
}

function IconSortDesc() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="var(--accent)" stroke="none">
      <polygon points="4,7 7,2 1,2" />
    </svg>
  );
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '--';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

function formatDate(iso: string): string {
  if (!iso) return '--';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '--';
  }
}

function formatDateFull(iso: string): string {
  if (!iso) return '--';
  try {
    const d = new Date(iso);
    return d.toLocaleString();
  } catch {
    return '--';
  }
}

// ---- Hover Tooltip ----

const TOOLTIP_IMG_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif', 'tiff', 'tif']);

function TooltipThumb({ entry }: { entry: FileEntry }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [entry.path]);
  if (failed) return null;
  // convertFileSrc, NOT a hand-built https://asset.localhost URL — on Windows
  // the asset protocol only answers on http://asset.localhost (verified live).
  // ?v=mtime busts WebView2's asset cache when the file is re-saved in place.
  const src = `${convertFileSrc(entry.path)}?v=${encodeURIComponent(entry.modified)}`;
  return (
    <img
      src={src}
      alt=""
      onError={() => setFailed(true)}
      style={{
        display: 'block', maxWidth: 296, maxHeight: 160, objectFit: 'contain',
        borderRadius: 4, marginBottom: 6, background: 'var(--deep)',
      }}
    />
  );
}

function HoverTooltip({ entry, x, y }: { entry: FileEntry; x: number; y: number }) {
  const showThumb = !entry.is_dir && TOOLTIP_IMG_EXTS.has((entry.extension || '').toLowerCase());
  return (
    <div style={{
      position: 'fixed', left: x + 16, top: y - 8, zIndex: 900,
      background: 'var(--raised)', border: '1px solid var(--border)', borderRadius: 6,
      padding: '8px 12px', boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
      pointerEvents: 'none', maxWidth: 320, fontSize: 11,
    }}>
      {showThumb && <TooltipThumb entry={entry} />}
      <div style={{ fontWeight: 500, color: 'var(--t1)', marginBottom: 4, wordBreak: 'break-all' }}>{displayName(entry)}</div>
      <div style={{ color: 'var(--t3)', lineHeight: 1.6 }}>
        {entry.is_dir ? 'Folder' : `${(entry.extension || '').toUpperCase()} File`}
        {!entry.is_dir && <span> -- {formatSize(entry.size)}</span>}
        <br />
        Modified: {formatDateFull(entry.modified)}
        <br />
        Created: {formatDateFull(entry.created)}
        <br />
        Accessed: {formatDateFull(entry.accessed)}
        {entry.readonly && <><br /><span style={{ color: 'var(--yellow)' }}>Read-only</span></>}
        {entry.is_symlink && <><br /><span style={{ color: 'var(--cyan)' }}>Symlink</span></>}
      </div>
    </div>
  );
}

// Extension aliases that are the same real type (merged before type-name lookup)
const EXT_ALIAS: Record<string, string> = { jpeg: 'jpg', tif: 'tiff', htm: 'html' };

// ---- Peek Row (inline folder expand) ----

// ---- Column Cell Renderer ----

const cellStyle: React.CSSProperties = { fontSize: 'var(--file-font-size-sm)', color: 'var(--t3)', padding: '0 var(--density-pad-x)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

function getAgeColor(iso: string): string {
  if (!iso) return 'var(--t3)';
  try {
    const now = Date.now();
    const modified = new Date(iso).getTime();
    const daysAgo = (now - modified) / (1000 * 60 * 60 * 24);
    if (daysAgo < 1) return 'var(--green)';        // Today — fresh green
    if (daysAgo < 7) return 'var(--cyan)';          // This week — cyan
    if (daysAgo < 30) return 'var(--t2)';           // This month — normal
    if (daysAgo < 90) return 'var(--t3)';           // Last quarter — dimmed
    return 'color-mix(in srgb, var(--t3) 60%, transparent)'; // Old — faded
  } catch { return 'var(--t3)'; }
}

function CellValue({ col, entry, gitStatus, folderSize }: { col: ColumnId; entry: FileEntry; gitStatus?: string; folderSize?: number }) {
  switch (col) {
    case 'tag': {
      const fileTags = useSettingsStore.getState().settings.file_tags || {};
      const norm = entry.path.replace(/\\/g, '/');
      const tagId = fileTags[norm] as TagId | undefined;
      if (tagId && TAG_TYPES[tagId]) {
        const tag = TAG_TYPES[tagId];
        return <div style={{ width: 28, textAlign: 'center', fontSize: 14, lineHeight: '28px', cursor: 'default' }} title={tag.label}>{tag.icon}</div>;
      }
      return <div style={{ width: 28 }} />;
    }
    case 'size':
      if (entry.is_dir) {
        if (folderSize !== undefined && folderSize > 0) {
          return <div style={{ ...cellStyle, color: 'var(--t3)', fontStyle: 'italic' }}>{formatSize(folderSize)}</div>;
        }
        return <div style={{ ...cellStyle, opacity: 0.3 }}>--</div>;
      }
      return <div style={cellStyle}>{formatSize(entry.size)}</div>;
    case 'modified':
      return <div style={{ ...cellStyle, color: getAgeColor(entry.modified) }}>{formatDate(entry.modified)}</div>;
    case 'created':
      return <div style={cellStyle}>{formatDate(entry.created)}</div>;
    case 'accessed':
      return <div style={{ ...cellStyle, color: getAgeColor(entry.accessed) }}>{formatDate(entry.accessed)}</div>;
    case 'type':
      return <div style={cellStyle}>{entry.is_dir ? 'Folder' : (entry.extension ? `.${entry.extension}` : '--')}</div>;
    case 'status': {
      const gs = gitStatus;
      if (!gs) return <div style={cellStyle}>--</div>;
      return (
        <div style={{ ...cellStyle, color: gitStatusColors[gs] || 'var(--t3)', fontWeight: 600 }}>
          {gitStatusLetters[gs] || ''} {gs}
        </div>
      );
    }
    default:
      return null;
  }
}

function PeekRow({ entry, selected, colWidths, columns, onClick, onDoubleClick }: {
  entry: FileEntry; selected: boolean; colWidths: string; columns: ColumnDef[];
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
}) {
  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      style={{
        display: 'grid', gridTemplateColumns: colWidths, alignItems: 'center',
        height: 'var(--row-height)', cursor: 'pointer', borderRadius: 2, userSelect: 'none',
        background: selected ? 'var(--active)' : 'transparent',
      }}
      onMouseEnter={(e) => { if (!selected) e.currentTarget.style.background = 'var(--hover)'; }}
      onMouseLeave={(e) => { if (!selected) e.currentTarget.style.background = selected ? 'var(--active)' : 'transparent'; }}
    >
      {columns.filter(c => c.id !== 'name').map((c) => {
        const nameIdx = columns.findIndex(cc => cc.id === 'name');
        const origIdx = columns.findIndex(cc => cc.id === c.id);
        if (origIdx < nameIdx) return <CellValue key={c.id} col={c.id} entry={entry} />;
        return null;
      })}
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--density-gap)', padding: '0 var(--density-pad-x)', paddingLeft: 28, overflow: 'hidden' }}>
        <FileIcon entry={entry} />
        <span style={{
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: entry.is_hidden ? 'var(--t3)' : 'var(--t2)', fontSize: 'var(--file-font-size)',
        }}>
          {displayName(entry)}
        </span>
      </div>
      {columns.filter(c => c.id !== 'name').map((c) => {
        const nameIdx = columns.findIndex(cc => cc.id === 'name');
        const origIdx = columns.findIndex(cc => cc.id === c.id);
        if (origIdx > nameIdx) return <CellValue key={c.id} col={c.id} entry={entry} />;
        return null;
      })}
    </div>
  );
}

// ---- FileRow ----

interface FileRowProps {
  entry: FileEntry;
  selected: boolean;
  even: boolean;
  renaming: boolean;
  peekOpen: boolean;
  peekEnabled: boolean;
  colWidths: string;
  columns: ColumnDef[];
  gitStatus?: string;
  folderSize?: number;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onRenameDone: (newName: string | null) => void;
  onHover: (entry: FileEntry, x: number, y: number) => void;
  onHoverEnd: () => void;
  onPeekToggle: () => void;
  onPointerDragStart: (e: React.PointerEvent) => void;
  domId?: string;
}

const gitStatusColors: Record<string, string> = {
  modified: 'var(--yellow)', added: 'var(--green)', deleted: 'var(--red)',
  renamed: 'var(--cyan)', untracked: 'var(--t3)', conflict: 'var(--red)', typechange: 'var(--purple)',
};
const gitStatusLetters: Record<string, string> = {
  modified: 'M', added: 'A', deleted: 'D', renamed: 'R', untracked: '?', conflict: '!', typechange: 'T',
};

function FileRow({ entry, selected, even, renaming, peekOpen, peekEnabled, colWidths, columns, gitStatus: gs, folderSize, onClick, onDoubleClick, onContextMenu, onRenameDone, onHover, onHoverEnd, onPeekToggle, onPointerDragStart, onMiddleClick, domId }: FileRowProps & { onMiddleClick?: (entry: FileEntry) => void }) {
  return (
    <div
      id={domId}
      role="option"
      aria-selected={selected}
      className={selected ? 'file-row-selected' : undefined}
      data-drop-folder={entry.is_dir ? entry.path : undefined}
      data-filepath={entry.path}
      data-ext={entry.is_dir ? undefined : (entry.extension || '').toLowerCase()}
      onPointerDown={(e) => { if (e.button === 0) onPointerDragStart(e); }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        if (e.button === 1 && entry.is_dir) { e.preventDefault(); onMiddleClick?.(entry); }
        if (e.button === 2) { e.preventDefault(); e.stopPropagation(); onContextMenu(e); }
      }}
      onMouseEnter={(e) => {
        if (!selected) e.currentTarget.style.background = 'var(--hover)';
        onHover(entry, e.clientX, e.clientY);
      }}
      onMouseLeave={(e) => {
        if (!selected) e.currentTarget.style.background = even ? 'transparent' : 'var(--row-alt)';
        onHoverEnd();
      }}
      onMouseMove={(e) => onHover(entry, e.clientX, e.clientY)}
      style={{
        display: 'grid', gridTemplateColumns: colWidths, alignItems: 'center',
        height: 'var(--row-height)',
        background: selected ? 'var(--active)' : even ? 'transparent' : 'var(--row-alt)',
        cursor: 'pointer', borderRadius: 2, userSelect: 'none',
      }}
    >
      {/* Render cells in column order: pre-name columns, then name, then post-name columns */}
      {columns.filter(c => c.id !== 'name').map((c) => {
        const nameIdx = columns.findIndex(cc => cc.id === 'name');
        const origIdx = columns.findIndex(cc => cc.id === c.id);
        if (origIdx < nameIdx) {
          return <CellValue key={c.id} col={c.id} entry={entry} gitStatus={gs} folderSize={entry.is_dir ? folderSize : undefined} />;
        }
        return null;
      })}
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--density-gap)', padding: '0 var(--density-pad-x)', overflow: 'hidden' }}>
        {entry.is_dir && peekEnabled && (
          <span
            onClick={(e) => { e.stopPropagation(); onPeekToggle(); }}
            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, width: 20, height: 20, margin: '-4px 0 -4px -4px', borderRadius: 3 }}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--hover)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            <IconChevron expanded={peekOpen} />
          </span>
        )}
        <FileIcon entry={entry} />
        {renaming ? (
          <InlineRename entry={entry} onDone={onRenameDone} />
        ) : (
          <span className="file-name" style={{
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
            color: entry.is_hidden ? 'var(--t3)' : 'var(--t1)', fontSize: 'var(--file-font-size)',
          }}>
            {displayName(entry)}
            {entry.is_dir && entry.children_count != null && (
              <span style={{ color: 'var(--t3)', fontSize: 'var(--file-font-size-sm)', marginLeft: 6 }}>
                {entry.children_count}
              </span>
            )}
          </span>
        )}
      </div>
      {columns.filter(c => c.id !== 'name').map((c) => {
        const nameIdx = columns.findIndex(cc => cc.id === 'name');
        const origIdx = columns.findIndex(cc => cc.id === c.id);
        if (origIdx > nameIdx) {
          return <CellValue key={c.id} col={c.id} entry={entry} gitStatus={gs} folderSize={entry.is_dir ? folderSize : undefined} />;
        }
        return null;
      })}
    </div>
  );
}

// ---- Sort types ----

type SortField = 'name' | 'size' | 'modified' | 'created' | 'accessed' | 'type';

function sortEntries(entries: FileEntry[], field: SortField, asc: boolean): FileEntry[] {
  const sorted = [...entries];
  sorted.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    let cmp = 0;
    switch (field) {
      case 'name':
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        break;
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'modified':
        cmp = a.modified.localeCompare(b.modified);
        break;
      case 'created':
        cmp = (a.created || '').localeCompare(b.created || '');
        break;
      case 'accessed':
        cmp = (a.accessed || '').localeCompare(b.accessed || '');
        break;
      case 'type':
        cmp = (a.extension || '').localeCompare(b.extension || '');
        break;
    }
    return asc ? cmp : -cmp;
  });
  return sorted;
}

// ---- Column definitions ----

type ColumnId = 'tag' | 'name' | 'size' | 'modified' | 'created' | 'accessed' | 'type' | 'status';

interface ColumnDef {
  id: ColumnId;
  label: string;
  sortField?: SortField;
  defaultWidth: number; // px, 0 = 1fr
  minWidth: number;
  removable: boolean;
}

const ALL_COLUMNS: ColumnDef[] = [
  { id: 'tag',      label: 'Tag',      sortField: undefined,  defaultWidth: 28, minWidth: 28, removable: true },
  { id: 'name',     label: 'Name',     sortField: 'name',     defaultWidth: 0, minWidth: 120, removable: false },
  { id: 'size',     label: 'Size',     sortField: 'size',     defaultWidth: 100, minWidth: 60, removable: true },
  { id: 'modified', label: 'Modified', sortField: 'modified', defaultWidth: 140, minWidth: 80, removable: true },
  { id: 'created',  label: 'Created',  sortField: 'created',  defaultWidth: 140, minWidth: 80, removable: true },
  { id: 'accessed', label: 'Accessed', sortField: 'accessed', defaultWidth: 140, minWidth: 80, removable: true },
  { id: 'type',     label: 'Type',     sortField: 'type',     defaultWidth: 80,  minWidth: 50, removable: true },
  { id: 'status',   label: 'Status',   sortField: undefined,  defaultWidth: 70,  minWidth: 50, removable: true },
];

const DEFAULT_VISIBLE: ColumnId[] = ['tag', 'name', 'size', 'modified'];

// ---- Column Chooser Menu (right-click on header) ----

function ColumnChooserMenu({ x, y, visibleCols, onToggle, onClose }: {
  x: number; y: number;
  visibleCols: ColumnId[];
  onToggle: (id: ColumnId) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handle = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    requestAnimationFrame(() => document.addEventListener('mousedown', handle));
    return () => document.removeEventListener('mousedown', handle);
  }, [onClose]);

  return createPortal(
    <div ref={ref} style={{
      position: 'fixed', left: x, top: y, zIndex: 10000,
      background: 'var(--surface)', border: '1px solid var(--border)',
      borderRadius: 6, padding: '4px 0', minWidth: 160,
      boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
    }}>
      <div style={{ padding: '4px 12px 6px', fontSize: 'var(--file-font-size-sm)', fontWeight: 600, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        Columns
      </div>
      {ALL_COLUMNS.map(col => {
        const checked = visibleCols.includes(col.id);
        return (
          <div
            key={col.id}
            onClick={() => col.removable && onToggle(col.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              padding: '6px 12px', cursor: col.removable ? 'pointer' : 'default',
              fontSize: 'var(--file-font-size)', color: col.removable ? 'var(--t1)' : 'var(--t3)',
            }}
            onMouseEnter={(e) => { if (col.removable) e.currentTarget.style.background = 'var(--hover)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            <span style={{ width: 16, textAlign: 'center', fontSize: 'var(--file-font-size-sm)', color: checked ? 'var(--accent)' : 'var(--t3)' }}>
              {checked ? '\u2713' : ''}
            </span>
            {col.label}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

// ---- Context Menu State ----

interface ContextMenuState {
  x: number;
  y: number;
  entry: FileEntry | null;
}

// ---- Column Resize Handle ----

function ColResizeHandle({ onResize }: { onResize: (delta: number) => void }) {
  const dragging = useRef(false);
  const startX = useRef(0);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragging.current = true;
    startX.current = e.clientX;

    const handleMouseMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const delta = ev.clientX - startX.current;
      startX.current = ev.clientX;
      onResize(delta);
    };

    const handleMouseUp = () => {
      dragging.current = false;
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  return (
    <div
      onMouseDown={handleMouseDown}
      style={{
        position: 'absolute', right: 0, top: 0, bottom: 0, width: 5,
        cursor: 'col-resize', zIndex: 10,
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent)'; }}
      onMouseLeave={(e) => { if (!dragging.current) e.currentTarget.style.background = 'transparent'; }}
    />
  );
}

// Ctrl+V arrives twice: once via the capture keydown handler and once via the
// WebView2 'paste' ClipboardEvent (preventDefault on keydown does not suppress
// it). Module-level so the guard also collapses triggers landing in DIFFERENT
// mounted panels — a per-instance ref lets each panel paste once.
let lastPasteAt = 0;

// ---- Shared drag state (module-level, works across all ExplorerTab instances) ----
// Using pointer events instead of HTML5 drag-drop because WebView2 intercepts
// native drag events and prevents cross-pane drops within the app.

interface DragState {
  paths: string[];
  sourceDir: string;
  startX: number;
  startY: number;
  active: boolean; // true once mouse has moved past threshold
}

let _drag: DragState | null = null;
let _dragGhost: HTMLDivElement | null = null;
const DRAG_THRESHOLD = 5;

// Global listeners (attached once)
let _listenersAttached = false;
// Registry: each ExplorerTab registers its root element + currentPath + refresh callback
const _dropZones = new Map<string, { el: HTMLDivElement; getPath: () => string; refresh: () => void }>();

function _ensureGlobalListeners() {
  if (_listenersAttached) return;
  _listenersAttached = true;

  document.addEventListener('pointermove', (e) => {
    if (!_drag) return;
    const dx = e.clientX - _drag.startX;
    const dy = e.clientY - _drag.startY;
    if (!_drag.active && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    if (!_drag.active) {
      // Suppress text selection and clear any existing selection
      document.body.style.userSelect = 'none';
      window.getSelection()?.removeAllRanges();
    }
    _drag.active = true;

    // Show/move ghost
    if (!_dragGhost) {
      _dragGhost = document.createElement('div');
      _dragGhost.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;padding:4px 10px;background:var(--surface);border:1px solid var(--accent);border-radius:4px;font-size:12px;color:var(--t1);box-shadow:0 4px 12px rgba(0,0,0,0.4);white-space:nowrap;';
      const count = _drag.paths.length;
      _dragGhost.textContent = count === 1
        ? _drag.paths[0].replace(/.*[\\/]/, '')
        : `${count} items`;
      document.body.appendChild(_dragGhost);
    }
    _dragGhost.style.left = `${e.clientX + 12}px`;
    _dragGhost.style.top = `${e.clientY + 12}px`;

    // Highlight drop targets
    for (const [, zone] of _dropZones) {
      const rect = zone.el.getBoundingClientRect();
      const over = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
      zone.el.style.outline = over ? '2px solid var(--accent)' : '';
      zone.el.style.outlineOffset = over ? '-2px' : '';
    }

    // Detect cursor near window edge → switch to native OS drag
    const EDGE = 8;
    const nearEdge = e.clientX <= EDGE || e.clientY <= EDGE ||
      e.clientX >= window.innerWidth - EDGE || e.clientY >= window.innerHeight - EDGE;
    if (nearEdge && _drag.active && !(_drag as any)._nativeDragStarted) {
      ((_drag as any)._nativeDragStarted) = true;
      const paths = [..._drag.paths];
      // Clean up internal drag UI
      if (_dragGhost) { _dragGhost.remove(); _dragGhost = null; }
      for (const [, zone] of _dropZones) {
        zone.el.style.outline = '';
        zone.el.style.outlineOffset = '';
      }
      document.body.style.userSelect = '';
      _drag = null;
      // Trigger native OS drag
      import('./../../api/dragdrop').then(({ startNativeDrag }) => {
        startNativeDrag(paths).catch((err: unknown) => console.error('[.files] Native drag failed:', err));
      });
    }
  });

  document.addEventListener('pointerup', async (e) => {
    document.body.style.userSelect = '';
    if (!_drag || !_drag.active) {
      _drag = null;
      return;
    }

    const paths = _drag.paths;
    const sourceDir = _drag.sourceDir;
    _drag = null;

    // Clean up ghost
    if (_dragGhost) {
      _dragGhost.remove();
      _dragGhost = null;
    }

    // Clear all outlines
    for (const [, zone] of _dropZones) {
      zone.el.style.outline = '';
      zone.el.style.outlineOffset = '';
    }

    // Find which drop zone we're over
    let destDir: string | null = null;

    // Check if we're over a folder row (drop INTO that folder)
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const folderRow = target?.closest?.('[data-drop-folder]') as HTMLElement | null;
    if (folderRow) {
      destDir = folderRow.getAttribute('data-drop-folder');
      // Find which zone this folder is in
      for (const [, zone] of _dropZones) {
        if (zone.el.contains(folderRow)) {
          break;
        }
      }
    }

    // Otherwise check drop zones (pane backgrounds)
    if (!destDir) {
      for (const [, zone] of _dropZones) {
        const rect = zone.el.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          destDir = zone.getPath();
          break;
        }
      }
    }

    if (!destDir) return;

    // Filter: don't move into the same parent directory
    const normDest = destDir.replace(/\\/g, '/').replace(/\/$/, '');
    const validPaths = paths.filter((p) => {
      const parent = p.replace(/\\/g, '/').replace(/\/[^/]+$/, '');
      return parent.replace(/\/$/, '') !== normDest;
    });
    if (validPaths.length === 0) return;

    const { moveFiles, copyFiles } = await import('./../../api/shell');
    if (e.ctrlKey) {
      await copyFiles(validPaths, destDir).catch((err) => window.dispatchEvent(new CustomEvent('dotfiles:op-error', { detail: `Copy failed: ${String(err)}` })));
    } else {
      await moveFiles(validPaths, destDir).catch((err) => window.dispatchEvent(new CustomEvent('dotfiles:op-error', { detail: `Move failed: ${String(err)}` })));
    }

    // Refresh both source and destination zones
    for (const [, zone] of _dropZones) {
      const zPath = zone.getPath().replace(/\\/g, '/').replace(/\/$/, '');
      if (zPath === normDest || zPath === sourceDir.replace(/\\/g, '/').replace(/\/$/, '')) {
        zone.refresh();
      }
    }
  });
}

// ---- Main Component ----

export function ExplorerTab({ tab, panelId }: { tab: Tab; panelId?: string }) {
  const tabId = tab.id;
  const store = useExplorerStore;

  // Initialize tab state
  useEffect(() => {
    store.getState().initTab(tabId, tab.path);
  }, [tabId]);

  // Mark as active when this tab is visible (focused)
  useEffect(() => {
    store.getState().setActiveTab(tabId);
  }, [tabId]);

  // Per-tab state selectors
  const tabState = store((s) => s.tabStates[tabId]);
  const currentPath = tabState?.currentPath ?? 'C:\\';
  const [flatEntries, setFlatEntries] = useState<FileEntry[]>([]);
  const selectedPaths = tabState?.selectedPaths ?? new Set<string>();
  const loading = tabState?.loading ?? false;
  const error = tabState?.error ?? null;
  const viewMode = tabState?.viewMode ?? 'list';
  const entries = viewMode === 'flat' ? flatEntries : (tabState?.entries ?? []);
  const ownsCommands = () => {
    if (!panelId) return store.getState().activeTabId === tabId;
    const panels = usePanelsStore.getState();
    return panels.focusedPanelId === panelId && panels.panels[panelId]?.activeTabId === tabId;
  };

  // Per-tab actions (bound to tabId)
  const navigate = useCallback((path: string) => { setFilterText(''); store.getState().navigate(tabId, path); }, [tabId]);
  const refresh = useCallback(() => store.getState().refresh(tabId), [tabId]);
  const setSelected = useCallback((paths: Set<string>) => store.getState().setSelected(tabId, paths), [tabId]);
  const toggleSelected = useCallback((path: string) => store.getState().toggleSelected(tabId, path), [tabId]);
  const clearSelection = useCallback(() => store.getState().clearSelection(tabId), [tabId]);

  const showTooltips = useSettingsStore((s) => s.settings.show_tooltips);
  const tooltipDelay = useSettingsStore((s) => s.settings.tooltip_delay);
  const peekEnabled = useSettingsStore((s) => s.settings.peek_enabled);
  const showHidden = useSettingsStore((s) => s.settings.show_hidden);
  const [batchRenameOpen, setBatchRenameOpen] = useState(false);
  const [propertiesPath, setPropertiesPath] = useState<string | null>(null);
  const { updateTab: panelUpdateTab, addTab: panelAddTab } = usePanelsStore();
  const followSelection = usePreviewStore((s) => s.followSelection);
  const pinnedPaths = useSettingsStore((s) => s.settings.pinned_paths);
  const fileTags = useSettingsStore((s) => s.settings.file_tags);
  const updateSettings = useSettingsStore((s) => s.update);
  const gitFiles = useGitStore((s) => s.files);
  const gitRepoInfo = useGitStore((s) => s.repoInfo);

  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortAsc, setSortAsc] = useState(true);

  // Apply this folder's remembered sort (or an ancestor's subtree pref), else the global default
  useEffect(() => {
    const s = useSettingsStore.getState().settings;
    const o = resolveFolderView(currentPath);
    setSortField((o?.sort_by ?? s.sort_by ?? 'name') as SortField);
    setSortAsc(o?.sort_asc ?? s.sort_asc ?? true);
  }, [currentPath]);
  const [tooltip, setTooltip] = useState<{ entry: FileEntry; x: number; y: number } | null>(null);
  const previewEntry = usePreviewStore((s) => s.overlayEntry);
  const setPreviewEntry = usePreviewStore((s) => s.setOverlayEntry);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  // Transient message shown when a rename fails, so it no longer just reverts silently
  const [renameError, setRenameError] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  useEffect(() => {
    if (!opError) return;
    const t = setTimeout(() => setOpError(null), 6000);
    return () => clearTimeout(t);
  }, [opError]);
  // Drop zones outside this component report failures through a window event.
  useEffect(() => {
    const h = (e: Event) => setOpError(String((e as CustomEvent).detail));
    window.addEventListener('dotfiles:op-error', h);
    return () => window.removeEventListener('dotfiles:op-error', h);
  }, []);
  // Bumped after a rename so views that fetch their own listing (FlatView) reload
  const [fsVersion, setFsVersion] = useState(0);
  const [peekPaths, setPeekPaths] = useState<Set<string>>(new Set());
  const [peekChildren, setPeekChildren] = useState<Record<string, FileEntry[]>>({});
  // dropHighlight removed -- pointer-event drag system handles visuals globally
  const [filterText, setFilterText] = useState('');
  const [folderSizes, setFolderSizes] = useState<Record<string, number>>({});
  const [groupBy, setGroupBy] = useState<GroupBy>('none');
  // Friendly Explorer-style type names (ext -> "Adobe Acrobat Document") for group headers
  const [typeNames, setTypeNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (groupBy !== 'type') return;
    const missing = [...new Set(
      entries
        .filter((e) => !e.is_dir)
        .map((e) => { const x = (e.extension || '').toLowerCase(); return EXT_ALIAS[x] || x; })
        .filter((x) => x && !(x in typeNames))
    )];
    if (missing.length === 0) return;
    fileTypeNames(missing).then((m) => setTypeNames((prev) => ({ ...prev, ...m }))).catch(() => {});
  }, [groupBy, entries, typeNames]);
  const [tagFilter, setTagFilter] = useState<TagFilter>('all');
  const tooltipTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastClickedIndex = useRef<number>(-1);
  const focusedIndex = useRef<number>(-1);
  const slowClickTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const slowClickPath = useRef<string | null>(null);

  // Column system
  const [visibleCols, setVisibleCols] = useState<ColumnId[]>(() => {
    const saved = useSettingsStore.getState().settings.column_order;
    if (!saved?.length) return DEFAULT_VISIBLE;
    const cols = [...saved] as ColumnId[];
    // Ensure new default columns are present in saved order (migration)
    for (const defCol of DEFAULT_VISIBLE) {
      if (!cols.includes(defCol)) cols.unshift(defCol);
    }
    return cols;
  });
  const [colWidthOverrides, setColWidthOverrides] = useState<Record<string, number>>({});
  const [headerCtxMenu, setHeaderCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [dragColIdx, setDragColIdx] = useState<number | null>(null);
  const [dragOverColIdx, setDragOverColIdx] = useState<number | null>(null);

  const activeColumns = visibleCols.map(id => ALL_COLUMNS.find(c => c.id === id)!);

  const getColWidth = (col: ColumnDef) => colWidthOverrides[col.id] ?? col.defaultWidth;

  const colWidths = activeColumns.map(c => c.defaultWidth === 0 ? `minmax(${c.minWidth}px, 1fr)` : `${getColWidth(c)}px`).join(' ');

  const persistColumnOrder = useCallback((cols: ColumnId[]) => {
    setVisibleCols(cols);
    useSettingsStore.getState().update({ column_order: cols });
  }, []);

  const resizeColumn = (colId: ColumnId, delta: number) => {
    const col = ALL_COLUMNS.find(c => c.id === colId)!;
    setColWidthOverrides(prev => ({
      ...prev,
      [colId]: Math.max(col.minWidth, (prev[colId] ?? col.defaultWidth) + delta),
    }));
  };

  const toggleColumn = (colId: ColumnId) => {
    const next = visibleCols.includes(colId)
      ? visibleCols.filter(id => id !== colId)
      : ALL_COLUMNS.map(c => c.id).filter(id => id === colId || visibleCols.includes(id));
    persistColumnOrder(next);
    setHeaderCtxMenu(null);
  };

  const handleColDragStart = (idx: number, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // Don't start drag from resize handle area (rightmost 5px)
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX > rect.right - 8) return;
    e.preventDefault();
    setDragColIdx(idx);

    const onMove = (ev: PointerEvent) => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      if (!el) { setDragOverColIdx(null); return; }
      const header = (el as HTMLElement).closest('[data-col-idx]') as HTMLElement | null;
      if (header) {
        const overIdx = parseInt(header.dataset.colIdx!, 10);
        setDragOverColIdx(overIdx !== idx ? overIdx : null);
      } else {
        setDragOverColIdx(null);
      }
    };

    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);

      setDragColIdx(current => {
        setDragOverColIdx(overIdx => {
          if (overIdx !== null && current !== null && overIdx !== current) {
            setVisibleCols(prev => {
              const order = [...prev];
              const [moved] = order.splice(current, 1);
              order.splice(overIdx, 0, moved);
              useSettingsStore.getState().update({ column_order: order });
              return order;
            });
          }
          return null;
        });
        return null;
      });
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  };

  // Build git status lookup: filename -> status
  const gitStatusMap = new Map<string, string>();
  if (gitRepoInfo?.is_repo && gitRepoInfo.root) {
    const repoRoot = gitRepoInfo.root.replace(/\\/g, '/').replace(/\/$/, '');
    const curNorm = currentPath.replace(/\\/g, '/').replace(/\/$/, '');
    for (const gf of gitFiles) {
      // gf.path is relative to repo root (forward slashes)
      const absPath = repoRoot + '/' + gf.path;
      // Get just the filename portion for the current directory
      const dirOfFile = absPath.substring(0, absPath.lastIndexOf('/'));
      if (dirOfFile === curNorm) {
        const name = absPath.substring(absPath.lastIndexOf('/') + 1);
        // Prefer showing unstaged status, but if only staged show that
        if (!gitStatusMap.has(name)) gitStatusMap.set(name, gf.status);
      }
    }
  }

  const sortedEntriesRaw = useMemo(() => sortEntries(entries, sortField, sortAsc), [entries, sortField, sortAsc]);
  const tagsMap = fileTags || {};
  const sortedEntries = useMemo(() => sortedEntriesRaw.filter((e) => {
    // Tag filter
    if (tagFilter !== 'all') {
      const norm = e.path.replace(/\\/g, '/');
      const entryTag = tagsMap[norm];
      if (tagFilter === 'any-tagged' && !entryTag) return false;
      if (tagFilter === 'untagged' && entryTag) return false;
      if (tagFilter !== 'any-tagged' && tagFilter !== 'untagged' && entryTag !== tagFilter) return false;
    }
    // Text filter
    if (filterText) {
      return matchesFileName(e.name, filterText);
    }
    return true;
  }), [sortedEntriesRaw, tagFilter, filterText, fileTags]);

  // Group-by logic
  function getGroupKey(entry: FileEntry): string {
    switch (groupBy) {
      case 'type': {
        if (entry.is_dir) return 'File folder';
        const ext = (entry.extension || '').toLowerCase();
        const norm = EXT_ALIAS[ext] || ext;
        if (!norm) return 'File';
        return typeNames[norm] || `${norm.toUpperCase()} File`;
      }
      case 'date': {
        if (!entry.modified) return 'Unknown';
        const d = new Date(entry.modified);
        const now = new Date();
        const diff = now.getTime() - d.getTime();
        const days = diff / (1000 * 60 * 60 * 24);
        if (days < 1) return 'Today';
        if (days < 2) return 'Yesterday';
        if (days < 7) return 'This Week';
        if (days < 30) return 'This Month';
        if (days < 365) return 'This Year';
        return 'Older';
      }
      case 'size': {
        if (entry.is_dir) return 'Folders';
        if (entry.size === 0) return 'Empty';
        if (entry.size < 1024) return 'Tiny (< 1 KB)';
        if (entry.size < 1024 * 1024) return 'Small (< 1 MB)';
        if (entry.size < 100 * 1024 * 1024) return 'Medium (< 100 MB)';
        return 'Large (100 MB+)';
      }
      case 'letter': {
        const first = entry.name[0]?.toUpperCase() || '#';
        return /[A-Z]/.test(first) ? first : '#';
      }
      default:
        return '';
    }
  }

  // Build flat list with peek children and group headers
  const PEEK_VISIBLE = 5;
  type FlatItem = { entry: FileEntry; depth: number; isPeek: boolean; peekParent?: string; groupHeader?: string; sortedIndex?: number };
  const flatList: FlatItem[] = useMemo(() => {
    const list: FlatItem[] = [];
    // When grouping, bucket entries by group key first (keeping the current sort
    // order within each group) so a group can never appear twice. Groups are
    // ordered by their first entry in the current sort.
    let ordered = sortedEntries.map((entry, si) => ({ entry, si }));
    if (groupBy !== 'none') {
      const buckets = new Map<string, { entry: FileEntry; si: number }[]>();
      for (const item of ordered) {
        const gk = getGroupKey(item.entry);
        const b = buckets.get(gk);
        if (b) b.push(item);
        else buckets.set(gk, [item]);
      }
      // Native-style group order: alphabetical for type/letter, natural bucket
      // order for date/size
      const keys = [...buckets.keys()];
      if (groupBy === 'type' || groupBy === 'letter') {
        keys.sort((a, b) => a.localeCompare(b));
      } else if (groupBy === 'date') {
        const order = ['Today', 'Yesterday', 'This Week', 'This Month', 'This Year', 'Older', 'Unknown'];
        keys.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      } else if (groupBy === 'size') {
        const order = ['Folders', 'Large (100 MB+)', 'Medium (< 100 MB)', 'Small (< 1 MB)', 'Tiny (< 1 KB)', 'Empty'];
        keys.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      }
      ordered = keys.flatMap((k) => buckets.get(k)!);
    }
    let lastGroup = '';
    for (const { entry, si } of ordered) {
      if (groupBy !== 'none') {
        const gk = getGroupKey(entry);
        if (gk !== lastGroup) {
          list.push({ entry, depth: 0, isPeek: false, groupHeader: gk });
          lastGroup = gk;
        }
      }
      list.push({ entry, depth: 0, isPeek: false, sortedIndex: si });
      if (peekPaths.has(entry.path) && peekChildren[entry.path]) {
        const children = peekChildren[entry.path];
        for (const child of children) {
          list.push({ entry: child, depth: 1, isPeek: true, peekParent: entry.path });
        }
      }
    }
    return list;
  }, [sortedEntries, groupBy, peekPaths, peekChildren, typeNames]);

  const headerRef = useRef<HTMLDivElement>(null);

  // Virtualize the list when rows are uniform height (no group headers, no open peeks)
  const virtualizable = groupBy === 'none' && peekPaths.size === 0;
  const density = useSettingsStore((s) => s.settings.density);
  const iconScaleSetting = useSettingsStore((s) => s.settings.icon_scale);
  const readRowHeight = () => {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--row-height'));
    return Number.isFinite(v) && v > 0 ? v : 28;
  };
  const [rowHeightPx, setRowHeightPx] = useState(readRowHeight);
  useEffect(() => {
    // rAF so this reads --row-height after useTheme's effect has applied the new density/icon scale
    const id = requestAnimationFrame(() => setRowHeightPx(readRowHeight()));
    return () => cancelAnimationFrame(id);
  }, [density, iconScaleSetting]);
  const virt = useVirtualScroll(virtualizable ? flatList.length : 0, rowHeightPx);

  // Reset scroll position when navigating to a different directory
  useEffect(() => {
    if (virt.containerRef.current) virt.containerRef.current.scrollTop = 0;
  }, [currentPath]);

  // Navigate on mount
  useEffect(() => {
    if (tab.path && tab.path !== currentPath) {
      navigate(tab.path);
    } else if (!entries.length && !loading && !error) {
      navigate(currentPath);
    }
  }, []);

  // Calculate folder sizes in background
  useEffect(() => {
    if (currentPath === 'this-pc' || currentPath === 'recycle-bin') return;
    const folders = entries.filter((e) => e.is_dir).map((e) => e.path);
    if (folders.length === 0) return;
    setFolderSizes({}); // Clear on directory change
    import('../../api/filesystem').then(({ batchFolderSizes }) => {
      batchFolderSizes(folders).then((results: [string, number][]) => {
        const map: Record<string, number> = {};
        for (const [path, size] of results) {
          map[path] = size;
        }
        setFolderSizes(map);
      }).catch(() => {});
    });
  }, [currentPath, entries.length]);

  // Update tab title
  useEffect(() => {
    const segments = currentPath.replace(/\\/g, '/').split('/').filter(Boolean);
    const folderName = segments[segments.length - 1] || currentPath;
    if (panelId) {
      panelUpdateTab(panelId, tab.id, { title: folderName, path: currentPath });
    }
  }, [currentPath]);

  // External drop handler (files dragged from Explorer/other apps INTO .files)
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    import('../../api/dragdrop').then(({ onExternalDrop }) => {
      return onExternalDrop((event) => {
        if (disposed || isModalOpen() || !rootRef.current) return false;
        const destination = resolveExternalDropTarget(rootRef.current, event.position, currentPath);
        if (!destination) return false;
        void (async () => {
          try {
            let saved: string[];
            if (event.token) {
              const { saveVirtualDrop } = await import('../../api/dragdrop');
              saved = await saveVirtualDrop(event.token, destination);
            } else {
              if (event.paths.length === 0) return;
              const { copyFilesWithProgress } = await import('../../api/fileOps');
              const result = await copyFilesWithProgress(crypto.randomUUID(), event.paths, destination, 'rename_all');
              saved = result.created_paths;
              if (result.cancelled) throw new Error('Copy cancelled; completed files remain in the destination');
            }
            // Do not steal selection if the user navigated while the copy ran.
            if (store.getState().tabStates[tabId]?.currentPath === destination) setSelected(new Set(saved));
          } catch (error) { setOpError(`Drop failed: ${String(error)}`); }
          finally { refresh(); }
        })();
        return true;
      });
    }).then((fn) => { if (disposed) fn(); else unlisten = fn; }).catch((error) => {
      if (!disposed) setOpError(`Could not initialize file drops: ${String(error)}`);
    });
    return () => { disposed = true; unlisten?.(); };
  }, [currentPath, tabId, refresh, setSelected]);

  // File watcher (debounced heavily to avoid OneDrive/cloud sync blinking)
  const watcherDebounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const silentRefresh = useCallback(() => useExplorerStore.getState().refresh(tabId, true), [tabId]);

  useEffect(() => {
    // Each registration owns its ID so a delayed old watch cannot replace a new one.
    if (currentPath === 'this-pc' || currentPath === 'recycle-bin' || currentPath.length <= 3) return;
    const id = `explorer-${crypto.randomUUID()}`;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const start = async () => {
      unlisten = await onFsChange(id, () => {
        if (disposed) return;
        clearTimeout(watcherDebounce.current);
        watcherDebounce.current = setTimeout(() => { if (!disposed) void silentRefresh(); }, 1500);
      });
      if (disposed) { unlisten(); return; }
      await watchDir(id, currentPath);
      if (disposed) await unwatchDir(id);
    };
    void start().catch(() => { unlisten?.(); });
    return () => {
      disposed = true;
      clearTimeout(watcherDebounce.current);
      unlisten?.();
      void unwatchDir(id).catch(() => {});
    };
  }, [currentPath, silentRefresh]);

  // Space bar quick preview
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isModalOpen() || e.defaultPrevented || !ownsCommands()) return;
      // Don't hijack space while typing (e.g. inline rename input)
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === ' ' && !filterText && !previewEntry && selectedPaths.size === 1) {
        e.preventDefault();
        const path = [...selectedPaths][0];
        const entry = entries.find((en) => en.path === path);
        if (entry) setPreviewEntry(entry);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedPaths, entries, previewEntry, filterText]);

  // Auto-clear the rename error toast after 5s
  useEffect(() => {
    if (!renameError) return;
    const t = setTimeout(() => setRenameError(null), 5000);
    return () => clearTimeout(t);
  }, [renameError]);

  // Auto-follow: update preview panel when selection changes. Focused panel
  // only — this effect runs in every mounted panel, and an unfocused panel
  // re-running on a refresh would clobber the preview with ITS old selection.
  useEffect(() => {
    if (panelId) {
      const ps = usePanelsStore.getState();
      if (ps.focusedPanelId !== panelId || ps.panels[panelId]?.activeTabId !== tabId) return;
    } else if (store.getState().activeTabId !== tabId) {
      return;
    }
    if (selectedPaths.size === 1) {
      const path = [...selectedPaths][0];
      const entry = entries.find((e) => e.path === path);
      if (entry) followSelection(entry);
    } else if (selectedPaths.size === 0) followSelection(null);
  }, [selectedPaths, entries, followSelection, panelId, tabId]);

  // Keyboard shortcuts: Delete, F2, Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V, Ctrl+Shift+N, Shift+Delete
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isModalOpen()) return;
      // Don't intercept if user is typing in an input/textarea
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      // Shortcuts target the focused panel's active tab ONLY (panels store is
      // the focus authority in split layouts; explorer's activeTabId can go
      // stale -- see Sidebar.tsx). This handler is window-level and one copy
      // runs per mounted panel: without this gate a single Ctrl+V pastes into
      // EVERY panel (the loser then throws a bogus conflict dialog), and
      // Delete/Ctrl+X act on the unfocused panel's selection too.
      if (panelId) {
        const ps = usePanelsStore.getState();
        if (ps.focusedPanelId !== panelId || ps.panels[panelId]?.activeTabId !== tabId) return;
      } else if (store.getState().activeTabId !== tabId) {
        return;
      }

      // Ctrl+A — select all
      if (e.ctrlKey && !e.shiftKey && e.key === 'a') {
        e.preventDefault();
          setSelected(new Set(sortedEntries.map(entry => entry.path)));
        return;
      }

      // Ctrl+C — copy selected to system clipboard. If the user has text
      // highlighted (e.g. in the preview panel), let the native copy handle it
      // instead of hijacking the shortcut for file-copy.
      if (e.ctrlKey && !e.shiftKey && (e.key === 'c' || e.key === 'C')) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (selectedPaths.size > 0) {
          e.preventDefault();
          const paths = [...selectedPaths];
          void copyToClipboard(paths, false);
        }
        return;
      }

      // Ctrl+X — cut selected to system clipboard (skip when text is highlighted,
      // same as Ctrl+C above)
      if (e.ctrlKey && !e.shiftKey && (e.key === 'x' || e.key === 'X')) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (selectedPaths.size > 0) {
          e.preventDefault();
          const paths = [...selectedPaths];
          void copyToClipboard(paths, true);
        }
        return;
      }

      // Ctrl+V — paste with conflict detection + progress
      if (e.ctrlKey && !e.shiftKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        handlePasteWithConflicts();
        return;
      }

      // Ctrl+Z — undo last file operation
      if (e.ctrlKey && !e.shiftKey && e.key === 'z') {
        e.preventDefault();
        import('../../stores/undo').then(async ({ useUndoStore }) => {
          const op = useUndoStore.getState().peek();
          if (!op) return;
          try {
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('undo_file_op', { opId: op.id });
            if (useUndoStore.getState().peek()?.id === op.id) useUndoStore.getState().pop();
            refresh();
          } catch (error) { setOpError(`Undo failed: ${String(error)}`); }
        });
        return;
      }

      // Ctrl+Shift+C — copy path
      if (e.ctrlKey && e.shiftKey && e.key === 'C') {
        if (selectedPaths.size === 1) {
          e.preventDefault();
          navigator.clipboard.writeText(`"${[...selectedPaths][0]}"`);
        }
        return;
      }

      // Ctrl+Shift+N — new folder
      if (e.ctrlKey && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        handleNewFolder();
        return;
      }

      // Shift+Delete — permanent delete (bypass recycle bin)
      if (e.shiftKey && !e.ctrlKey && e.key === 'Delete') {
        if (selectedPaths.size > 0) {
          e.preventDefault();
          const paths = [...selectedPaths];
          // Permanent delete bypasses the Recycle Bin: confirm like RecycleBinView.handleEmpty does.
          if (!confirm(`Permanently delete ${paths.length} item(s)? This cannot be undone.`)) return;
          import('../../api/extras').then(({ permanentDelete }) => {
            permanentDelete(paths).then(() => refresh()).catch((err) => setOpError(`Delete failed: ${String(err)}`));
          });
        }
        return;
      }

      // F11 — toggle fullscreen
      if (e.key === 'F11') {
        e.preventDefault();
        import('../../api/extras').then(({ toggleFullscreen }) => {
          toggleFullscreen().catch(() => {});
        });
        return;
      }

      // Delete — recycle bin
      if (e.key === 'Delete' && selectedPaths.size > 0) {
        e.preventDefault();
        const paths = [...selectedPaths];
        deleteToTrash(paths).then(() => refresh()).catch(() => {});
      }

      // F2 — rename
      if (e.key === 'F2' && selectedPaths.size === 1) {
        e.preventDefault();
        setRenamingPath([...selectedPaths][0]);
      }

      // ArrowUp/ArrowDown -- move selection through the list (active tab only; Shift extends)
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.ctrlKey && !e.altKey && !e.metaKey) {        if (sortedEntries.length === 0) return;
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        let cur = focusedIndex.current;
        if (cur < 0 || cur >= sortedEntries.length || !selectedPaths.has(sortedEntries[cur].path)) {
          cur = sortedEntries.findIndex((en) => selectedPaths.has(en.path));
        }
        const next = cur === -1
          ? (delta === 1 ? 0 : sortedEntries.length - 1)
          : Math.max(0, Math.min(sortedEntries.length - 1, cur + delta));
        if (e.shiftKey) {
          const anchor = lastClickedIndex.current >= 0 && lastClickedIndex.current < sortedEntries.length
            ? lastClickedIndex.current : next;
          const start = Math.min(anchor, next);
          const end = Math.max(anchor, next);
          setSelected(new Set(sortedEntries.slice(start, end + 1).map((en) => en.path)));
        } else {
          setSelected(new Set([sortedEntries[next].path]));
          lastClickedIndex.current = next;
        }
        focusedIndex.current = next;
        // Keep the focused row visible
        const targetPath = sortedEntries[next].path;
        requestAnimationFrame(() => {
          const el = virt.containerRef.current;
          if (!el) return;
          if (virtualizable) {
            const top = next * rowHeightPx;
            if (top < el.scrollTop) el.scrollTop = top;
            else if (top + rowHeightPx > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeightPx - el.clientHeight;
          } else {
            el.querySelector(`[data-filepath="${CSS.escape(targetPath)}"]`)?.scrollIntoView({ block: 'nearest' });
          }
        });
        return;
      }

      // Enter -- open the selected item (active tab only)
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {        if (selectedPaths.size !== 1) return;
        const path = [...selectedPaths][0];
        const entry = entries.find((en) => en.path === path)
          ?? Object.values(peekChildren).flat().find((en) => en.path === path);
        if (entry) {
          e.preventDefault();
          handleDoubleClick(entry);
        }
        return;
      }

      // Shift+F10 / ContextMenu key -- open context menu at the selected row
      if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {        if (selectedPaths.size === 0) return;
        e.preventDefault();
        const path = [...selectedPaths][0];
        const entry = entries.find((en) => en.path === path)
          ?? Object.values(peekChildren).flat().find((en) => en.path === path);
        if (!entry) return;
        const rowEl = virt.containerRef.current?.querySelector(`[data-filepath="${CSS.escape(path)}"]`);
        const rect = rowEl?.getBoundingClientRect();
        setCtxMenu({ x: rect ? rect.left + 60 : 100, y: rect ? rect.bottom : 100, entry });
        return;
      }
    };
    // Use capture phase to intercept before WebView2 eats Ctrl+V
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [selectedPaths, tabId, panelId, sortedEntries, entries, peekChildren, virtualizable, rowHeightPx]);

  // Instant filter: start typing to filter files, Escape to clear
  useEffect(() => {
    let clearTimer: ReturnType<typeof setTimeout>;
    const handler = (e: KeyboardEvent) => {
      if (isModalOpen() || e.defaultPrevented || !ownsCommands()) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // Escape clears filter
      if (e.key === 'Escape' && filterText) {
        e.preventDefault();
        setFilterText('');
        return;
      }

      // Backspace removes last char from filter
      if (e.key === 'Backspace' && filterText) {
        e.preventDefault();
        setFilterText(filterText.slice(0, -1));
        return;
      }

      if (e.key.length !== 1) return; // Only printable characters
      // Space starts Quick Preview, not an invisible filter. Listener order can
      // change after selection updates, so do not rely on preventDefault alone.
      if (e.key === ' ' && !filterText) return;
      e.preventDefault();

      const newFilter = filterText + e.key;
      setFilterText(newFilter);

      // Auto-clear after 3 seconds of no typing
      clearTimeout(clearTimer);
      clearTimer = setTimeout(() => setFilterText(''), 5000);
    };
    window.addEventListener('keydown', handler);
    return () => {
      window.removeEventListener('keydown', handler);
      clearTimeout(clearTimer);
    };
  }, [filterText, sortedEntries, clearSelection, toggleSelected]);

  // Click handler with shift-range and ctrl-toggle
  const handleRowClick = useCallback(
    (entry: FileEntry, index: number, e: React.MouseEvent) => {
      // Clear tooltip on any click
      clearTimeout(tooltipTimer.current);
      setTooltip(null);
      // Mark this tab as active on interaction
      store.getState().setActiveTab(tabId);
      focusedIndex.current = index;
      if (e.shiftKey && lastClickedIndex.current >= 0) {
        const start = Math.min(lastClickedIndex.current, index);
        const end = Math.max(lastClickedIndex.current, index);
        const range = new Set(sortedEntries.slice(start, end + 1).map((en) => en.path));
        if (e.ctrlKey) {
          const merged = new Set(selectedPaths);
          range.forEach((p) => merged.add(p));
          setSelected(merged);
        } else {
          setSelected(range);
        }
      } else if (e.ctrlKey) {
        toggleSelected(entry.path);
        lastClickedIndex.current = index;
      } else {
        // Plain click - select only (rename via right-click or F2)
        clearSelection();
        toggleSelected(entry.path);
        lastClickedIndex.current = index;
      }
    },
    [tabId, sortedEntries, selectedPaths, setSelected, toggleSelected, clearSelection],
  );

  const handleDoubleClick = async (entry: FileEntry) => {
    clearTimeout(slowClickTimer.current);
    slowClickPath.current = null;
    if (entry.is_dir) {
      navigate(entry.path);
      import('../../stores/recents').then(({ useRecentsStore }) => {
        useRecentsStore.getState().addRecentFolder(entry.path);
      });
    } else if (entry.extension?.toLowerCase() === 'lnk') {
      // Resolve Windows shortcut and navigate to target
      try {
        const target = await resolveShortcut(entry.path);
        if (target) navigate(target);
      } catch {}
    } else {
      // Open file with system default application
      try {
        await openFile(entry.path);
        import('../../stores/recents').then(({ useRecentsStore }) => {
          useRecentsStore.getState().addRecentFile(entry.path);
        });
      } catch (e) {
        console.error('Failed to open file:', e);
      }
    }
  };

  const handleSort = (field: SortField) => {
    const asc = sortField === field ? !sortAsc : true;
    setSortField(field);
    setSortAsc(asc);
    // Remember this folder's sort (Explorer-style per-folder memory)
    saveFolderView(currentPath, { sort_by: field, sort_asc: asc });
  };

  const handleHover = (entry: FileEntry, x: number, y: number) => {
    if (!showTooltips) return;
    clearTimeout(tooltipTimer.current);
    tooltipTimer.current = setTimeout(() => setTooltip({ entry, x, y }), tooltipDelay);
  };

  const handleHoverEnd = () => {
    clearTimeout(tooltipTimer.current);
    setTooltip(null);
  };

  const handleRenameDone = async (newName: string | null) => {
    if (newName && renamingPath) {
      try {
        const newPath = await renameFile(renamingPath, newName);
        setSelected(new Set([newPath]));
        setFsVersion((v) => v + 1);
        await refresh();
      } catch (e) {
        // Surface the failure instead of silently reverting to the old name.
        // Strip Rust's leading "…Error: " noise for a cleaner message.
        setRenameError(String(e).replace(/^(Os \{[^}]*\}|.*Error):?\s*/i, '').trim() || String(e));
      }
    }
    setRenamingPath(null);
  };

  // Windows Explorer semantics: right-click selects the target unless it's
  // already part of the selection (so multi-select context actions still work).
  const openCtxMenu = (e: { clientX: number; clientY: number }, entry: FileEntry) => {
    if (!selectedPaths.has(entry.path)) setSelected(new Set([entry.path]));
    setCtxMenu({ x: e.clientX, y: e.clientY, entry });
  };

  // Register this tab as a drop zone
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    _ensureGlobalListeners();
    const el = rootRef.current;
    if (!el) return;
    _dropZones.set(tabId, { el, getPath: () => currentPath, refresh });
    return () => { _dropZones.delete(tabId); };
  }, [tabId, currentPath, refresh]);

  const handleFileDragStart = (e: React.PointerEvent, entry: FileEntry) => {
    // Only start drag on primary button (left click)
    if (e.button !== 0) return;
    // Record drag intent — don't touch selection here (onClick handles that)
    // If the entry is already in the selection, drag all selected; otherwise just this one
    const paths = selectedPaths.has(entry.path) && selectedPaths.size > 1
      ? [...selectedPaths]
      : [entry.path];
    _drag = { paths, sourceDir: currentPath, startX: e.clientX, startY: e.clientY, active: false };
  };

  const handlePeekToggle = async (entry: FileEntry) => {
    const next = new Set(peekPaths);
    if (next.has(entry.path)) {
      next.delete(entry.path);
    } else {
      next.add(entry.path);
      if (!peekChildren[entry.path]) {
        try {
          const listing = await readDir(entry.path, showHidden);
          setPeekChildren((prev) => ({ ...prev, [entry.path]: listing.entries }));
        } catch {}
      }
    }
    setPeekPaths(next);
  };

  const handleTag = (paths: string[], tagId: string | null) => {
    const tags = { ...(useSettingsStore.getState().settings.file_tags || {}) };
    for (const p of paths) {
      const norm = p.replace(/\\/g, '/');
      if (tagId === null || tags[norm] === tagId) {
        delete tags[norm];
      } else {
        tags[norm] = tagId;
      }
    }
    updateSettings({ file_tags: tags });
  };

  const handleCopyPath = (path: string) => navigator.clipboard.writeText(`"${path}"`).catch(() => {});
  const handlePinToggle = (path: string) => {
    const current = pinnedPaths || [];
    if (current.includes(path)) {
      updateSettings({ pinned_paths: current.filter((p) => p !== path) });
    } else {
      updateSettings({ pinned_paths: [...current, path] });
    }
  };
  const isPathPinned = (path: string) => (pinnedPaths || []).includes(path);
  const handleNewTerminal = (cwd: string) => {
    if (panelId) {
      panelAddTab(panelId, { id: crypto.randomUUID(), type: 'terminal', title: 'Terminal', path: cwd, pinned: false });
    }
  };

  const copyToClipboard = async (paths: string[], cut: boolean) => {
    try {
      const { clipboardCopyFiles, clipboardCutFiles } = await import('../../api/clipboard');
      await (cut ? clipboardCutFiles(paths) : clipboardCopyFiles(paths));
      if (cut) store.getState().cutPaths(paths);
      else store.getState().copyPaths(paths);
    } catch (error) { setOpError(`Clipboard failed: ${String(error)}`); }
  };

  const handleNewFolder = useCallback(async () => {
    const { createFolder } = await import('../../api/filesystem');
    const baseName = 'New folder';
    let name = baseName;
    let i = 2;
    // Find unique name
    while (entries.some((e) => e.name === name)) {
      name = `${baseName} (${i++})`;
    }
    try {
      await createFolder(currentPath, name);
      await refresh();
      // Auto-select and start rename on the new folder
      const newPath = currentPath.replace(/\\?$/, '\\') + name;
      setSelected(new Set([newPath]));
      // Small delay to let the refresh finish, then trigger rename
      setTimeout(() => setRenamingPath(newPath), 100);
    } catch (e) {
      console.error('Failed to create folder:', e);
    }
  }, [currentPath, entries, refresh, setSelected]);

  // Conflict dialog state
  const [pendingConflicts, setPendingConflicts] = useState<{ conflicts: any[]; files: string[]; isCut: boolean; fromSys: boolean } | null>(null);
  const [pendingArchive, setPendingArchive] = useState<{ path: string; dest?: string; conflicts: any[] } | null>(null);
  const extractWithConflicts = async (path: string, dest?: string, resolution = 'ask') => {
    try {
      const { extractArchive } = await import('../../api/archive');
      await extractArchive(path, dest, resolution);
      const { useUndoStore } = await import('../../stores/undo');
      useUndoStore.getState().clear();
    } catch (error) {
      const message = String(error);
      if (message.startsWith('EXTRACT_CONFLICT:')) {
        setPendingArchive({ path, dest, conflicts: JSON.parse(message.slice('EXTRACT_CONFLICT:'.length)) });
      } else setOpError(`Extract failed: ${message}`);
    } finally { refresh(); }
  };

  const handlePasteWithConflicts = useCallback(async () => {
    const now = Date.now();
    if (now - lastPasteAt < 500) return;
    lastPasteAt = now;
    let files: string[] = [];
    let isCut = false;
    let fromSys = false;
    try {
      const { clipboardReadFiles } = await import('../../api/clipboard');
      const [clipFiles, clipIsCut] = await clipboardReadFiles();
      if (clipFiles.length > 0) {
        files = clipFiles;
        isCut = clipIsCut;
        fromSys = true;
      }
    } catch {}

    // Fall back to internal clipboard
    if (files.length === 0) {
      const state = store.getState();
      if (state.clipboardPaths.length > 0) {
        files = [...state.clipboardPaths];
        isCut = state.clipboardMode === 'cut';
      }
    }

    if (files.length === 0) return;

    // Check for conflicts
    try {
      const { checkConflicts } = await import('../../api/fileOps');
      const conflicts = await checkConflicts(files, currentPath);
      if (conflicts.length > 0) {
        setPendingConflicts({ conflicts, files, isCut, fromSys });
        return; // Wait for user to resolve via ConflictDialog
      }
    } catch (error) { setOpError(`Unable to check destination: ${String(error)}`); return; }

    // Preserve any destination created after preflight instead of overwriting it.
    executePaste(files, isCut, 'rename_all', fromSys);
  }, [currentPath]);

  const executePaste = useCallback(async (files: string[], isCut: boolean, resolution: string, fromSys: boolean) => {
    const opId = crypto.randomUUID();
    try {
      const { copyFilesWithProgress, moveFilesWithProgress } = await import('../../api/fileOps');
      const result = isCut
        ? await moveFilesWithProgress(opId, files, currentPath, resolution)
        : await copyFilesWithProgress(opId, files, currentPath, resolution);

      // Record for undo
      const { useUndoStore } = await import('../../stores/undo');
      if (result.undo_safe && result.created_paths.length) useUndoStore.getState().push({
        id: opId,
        type: isCut ? 'move' : 'copy',
        description: `${isCut ? 'Moved' : 'Copied'} ${files.length} item(s)`,
        createdPaths: result.created_paths,
        originalSources: result.completed_sources,
        dest: currentPath,
        timestamp: Date.now(),
      });
      else useUndoStore.getState().clear();
      if (result.cancelled) setOpError('Operation cancelled. Completed items remain; clipboard retained.');
      else if (!result.undo_safe) setOpError('Operation completed. Replacements/merges cannot be undone.');

      // Clear the clipboard after a cut-paste (like Explorer) — the sources no
      // longer exist, so a repeat paste would only throw bogus conflict dialogs
      if (isCut && !result.cancelled && result.skipped.length === 0) {
        store.getState().copyPaths([]);
        if (fromSys) {
          const { clipboardClear } = await import('../../api/clipboard');
          clipboardClear().catch(() => {});
        }
      }
    } catch (e) {
      // ProgressPanel shows the failure via the file-op-done event
      console.error('Paste failed:', e);
      setOpError(`Paste failed: ${String(e)}`);
      const { useUndoStore } = await import('../../stores/undo');
      useUndoStore.getState().clear();
    } finally {
      // Refresh either way — a failed move may still have moved some items
      refresh();
    }
  }, [currentPath, refresh]);

  // Ctrl+V paste — WebView2 swallows keydown for Ctrl+V, so listen for the 'paste' event instead
  useEffect(() => {
    const pasteHandler = (e: ClipboardEvent) => {
      if (isModalOpen()) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      // Document-level listener, one copy per mounted panel — only the focused
      // panel's active tab may act, or one keystroke pastes into every panel
      if (panelId) {
        const ps = usePanelsStore.getState();
        if (ps.focusedPanelId !== panelId || ps.panels[panelId]?.activeTabId !== tabId) return;
      } else if (store.getState().activeTabId !== tabId) {
        return;
      }
      e.preventDefault();
      handlePasteWithConflicts();
    };
    document.addEventListener('paste', pasteHandler, true);
    return () => document.removeEventListener('paste', pasteHandler, true);
  }, [handlePasteWithConflicts, panelId, tabId]);

  const colHeaderStyle = (field?: SortField): React.CSSProperties => ({
    padding: 'var(--density-pad-y) var(--density-pad-x)', fontSize: 'var(--file-font-size-sm)', fontWeight: 500,
    color: field && sortField === field ? 'var(--accent)' : 'var(--t3)',
    textAlign: 'left', cursor: field ? 'pointer' : 'default', userSelect: 'none',
    display: 'flex', alignItems: 'center', gap: 4, position: 'relative',
  });

  const rowDomId = (path: string) => `fr-${tabId}-${encodeURIComponent(path)}`;
  // Only reference a row id that is actually mounted: virtualization unmounts
  // off-window rows, and a dangling aria-activedescendant is worse than none.
  const firstSelectedPath = selectedPaths.size > 0 ? selectedPaths.values().next().value : undefined;
  const activeDescendantId = firstSelectedPath &&
    (!virtualizable || flatList.slice(virt.startIndex, virt.endIndex).some((it) => it.entry.path === firstSelectedPath))
    ? rowDomId(firstSelectedPath) : undefined;

  const renderFileRow = (item: FlatItem, i: number) => (
    <FileRow
      key={item.entry.path}
      domId={rowDomId(item.entry.path)}
      entry={item.entry}
      selected={selectedPaths.has(item.entry.path)}
      even={i % 2 === 0}
      renaming={renamingPath === item.entry.path}
      peekOpen={peekPaths.has(item.entry.path)}
      peekEnabled={peekEnabled && item.entry.is_dir}
      colWidths={colWidths}
      columns={activeColumns}
      gitStatus={gitStatusMap.get(item.entry.name)}
      folderSize={item.entry.is_dir ? folderSizes[item.entry.path] : undefined}
      onClick={(e) => handleRowClick(item.entry, item.sortedIndex ?? i, e)}
      onDoubleClick={() => handleDoubleClick(item.entry)}
      onContextMenu={(e) => { e.stopPropagation(); openCtxMenu(e, item.entry); }}
      onRenameDone={handleRenameDone}
      onHover={handleHover}
      onHoverEnd={handleHoverEnd}
      onPeekToggle={() => handlePeekToggle(item.entry)}
      onPointerDragStart={(e) => handleFileDragStart(e, item.entry)}
      onMiddleClick={(entry) => {
        if (panelId) {
          panelAddTab(panelId, {
            id: crypto.randomUUID(),
            type: 'explorer',
            title: entry.name,
            path: entry.path,
            pinned: false,
          });
        }
      }}
    />
  );

  return (
    <div
      ref={rootRef}
      style={{
        display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden',
      }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={(e) => {
        // Focus this tab on any click
        store.getState().setActiveTab(tabId);
        if (e.button === 2) { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, entry: null }); }
      }}
    >
      <Toolbar
        onPaste={handlePasteWithConflicts}
        onCopy={(paths, cut) => { void copyToClipboard(paths, cut); }}
        tabId={tabId}
        onRename={() => { if (selectedPaths.size === 1) setRenamingPath([...selectedPaths][0]); }}
        onDelete={() => {
          if (selectedPaths.size > 0) {
            deleteToTrash([...selectedPaths]).then(() => refresh()).catch(() => {});
          }
        }}
        sortField={sortField}
        sortAsc={sortAsc}
        onSort={(field) => handleSort(field as SortField)}
        filterText={filterText}
        onFilterChange={setFilterText}
        groupBy={groupBy}
        onGroupByChange={setGroupBy}
        tagFilter={tagFilter}
        onTagFilterChange={setTagFilter}
        onSearch={() => window.dispatchEvent(new CustomEvent('open-fuzzy-search'))}
      />

      {/* Column headers with resize handles + right-click to configure */}
      <div
        ref={headerRef}
        style={{
          display: viewMode === 'list' ? 'grid' : 'none', gridTemplateColumns: colWidths,
          borderBottom: '1px solid var(--border)', background: 'var(--base)',
          overflowX: 'hidden',
        }}
        onContextMenu={(e) => e.preventDefault()}
        onMouseDown={(e) => {
          if (e.button === 2) { e.preventDefault(); e.stopPropagation(); setHeaderCtxMenu({ x: e.clientX, y: e.clientY }); }
        }}
      >
        {activeColumns.map((col, idx) => (
          <div
            key={col.id}
            data-col-idx={idx}
            style={{
              ...colHeaderStyle(col.sortField),
              opacity: dragColIdx === idx ? 0.5 : 1,
              borderLeft: dragOverColIdx === idx ? '2px solid var(--accent)' : '2px solid transparent',
              transition: 'opacity 0.15s, border-left-color 0.15s',
            }}
            onClick={() => col.sortField && handleSort(col.sortField)}
            onPointerDown={(e) => handleColDragStart(idx, e)}
            {...((col.id === 'modified' || col.id === 'accessed') ? { title: 'Today = green | This week = cyan | This month = normal | 3 months = dim | Older = faded' } : {})}
          >
            {col.label} {col.sortField && sortField === col.sortField && (sortAsc ? <IconSortAsc /> : <IconSortDesc />)}
            {idx < activeColumns.length - 1 && (
              <ColResizeHandle onResize={(d) => {
                const nextCol = activeColumns[idx + 1];
                if (col.defaultWidth === 0) {
                  // Name column (1fr) -- resize shrinks/grows the next col
                  resizeColumn(nextCol.id, -d);
                } else {
                  resizeColumn(col.id, d);
                  if (nextCol) resizeColumn(nextCol.id, -d);
                }
              }} />
            )}
          </div>
        ))}
      </div>

      {/* Column chooser context menu */}
      {headerCtxMenu && (
        <ColumnChooserMenu
          x={headerCtxMenu.x} y={headerCtxMenu.y}
          visibleCols={visibleCols}
          onToggle={toggleColumn}
          onClose={() => setHeaderCtxMenu(null)}
        />
      )}

      {/* This PC special view */}
      {currentPath === 'this-pc' && (
        <ThisPcView onNavigate={(path) => navigate(path)} />
      )}

      {/* Recycle Bin special view */}
      {currentPath === 'recycle-bin' && (
        <RecycleBinView onNavigate={(path) => navigate(path)} />
      )}

      {/* Instant filter bar */}
      {filterText && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '4px 12px', background: 'var(--deep)',
          borderBottom: '1px solid var(--border)', fontSize: 12,
        }}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="var(--accent)" strokeWidth="1.5">
            <circle cx="5" cy="5" r="4" /><line x1="8" y1="8" x2="11" y2="11" />
          </svg>
          <span style={{ color: 'var(--t3)' }}>Filter:</span>
          <span style={{ color: 'var(--accent)', fontFamily: "'JetBrains Mono', monospace", fontWeight: 500 }}>{filterText}</span>
          <span style={{ color: 'var(--t3)', fontSize: 10 }}>({sortedEntries.length} match{sortedEntries.length !== 1 ? 'es' : ''})</span>
          <span style={{ color: 'var(--t3)', fontSize: 10, marginLeft: 'auto' }}>Esc to clear</span>
        </div>
      )}

      {/* File list */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && loading && viewMode !== 'columns' && <div style={{ padding: 24, color: 'var(--t3)', textAlign: 'center', flex: 1 }}>Loading...</div>}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && error && <div style={{ padding: 24, color: 'var(--red)', textAlign: 'center', flex: 1 }}>{error}</div>}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'list' && (
        <div
          ref={virt.containerRef}
          role="listbox"
          aria-label="Files"
          tabIndex={0}
          aria-activedescendant={activeDescendantId}
          onScroll={(e) => {
            if (virtualizable) virt.onScroll(e);
            if (headerRef.current) headerRef.current.scrollLeft = e.currentTarget.scrollLeft;
          }}
          style={{ flex: 1, overflowY: 'auto', overflowX: 'auto' }}
        >
          {virtualizable ? (
            <div style={{ height: virt.totalHeight, position: 'relative' }}>
              <div style={{ transform: `translateY(${virt.offsetY}px)` }}>
                {flatList.slice(virt.startIndex, virt.endIndex).map((item, vi) => renderFileRow(item, virt.startIndex + vi))}
              </div>
            </div>
          ) : (() => {
            const elements: React.ReactNode[] = [];
            let i = 0;
            while (i < flatList.length) {
              const item = flatList[i];
              // Group header
              if (item.groupHeader) {
                elements.push(
                  <div key={`group-${i}-${item.groupHeader}`} style={{
                    padding: 'var(--density-pad-y) var(--density-pad-x)', fontSize: 'var(--file-font-size-sm)', fontWeight: 600,
                    color: 'var(--accent)', textTransform: 'uppercase',
                    letterSpacing: '0.05em', borderBottom: '1px solid var(--border)',
                    background: 'var(--deep)', position: 'sticky', top: 0, zIndex: 5,
                  }}>
                    {item.groupHeader}
                  </div>
                );
                i++;
                continue;
              }
              if (!item.isPeek) {
                elements.push(renderFileRow(item, i));
                i++;
              } else {
                // Collect consecutive peek rows for this parent into a container
                const parentPath = item.peekParent;
                const peekItems: typeof flatList = [];
                while (i < flatList.length && flatList[i].isPeek && flatList[i].peekParent === parentPath) {
                  peekItems.push(flatList[i]);
                  i++;
                }
                elements.push(
                  <div key={`peek-group-${parentPath}`} style={{
                    borderLeft: '2px solid var(--accent)',
                    marginLeft: 20,
                    marginBottom: 2,
                    background: 'var(--deep)',
                    borderRadius: '0 4px 4px 0',
                    maxHeight: `calc(${PEEK_VISIBLE} * var(--row-height))`,
                    overflowY: peekItems.length > PEEK_VISIBLE ? 'auto' : 'hidden',
                    overscrollBehavior: 'contain',
                  }}>
                    {peekItems.map((pi) => {
                      return (
                        <PeekRow
                          key={`peek-${pi.entry.path}`}
                          entry={pi.entry}
                          colWidths={colWidths}
                          columns={activeColumns}
                          selected={selectedPaths.has(pi.entry.path)}
                          onClick={(e) => {
                            e.stopPropagation();
                            clearSelection();
                            toggleSelected(pi.entry.path);
                            followSelection(pi.entry);
                          }}
                          onDoubleClick={() => handleDoubleClick(pi.entry)}
                        />
                      );
                    })}
                  </div>
                );
              }
            }
            return elements;
          })()}
          {entries.length === 0 && (
            <div style={{ padding: 24, color: 'var(--t3)', textAlign: 'center' }}>Empty directory</div>
          )}
        </div>
      )}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'grid' && (
        <FileGrid
          entries={sortedEntries}
          selectedPaths={selectedPaths}
          onRowClick={handleRowClick}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
          onPointerDragStart={handleFileDragStart}
          renamingPath={renamingPath}
          onRenameDone={handleRenameDone}
          onMiddleClick={(entry) => {
            if (panelId) {
              panelAddTab(panelId, {
                id: crypto.randomUUID(),
                type: 'explorer',
                title: entry.name,
                path: entry.path,
                pinned: false,
              });
            }
          }}
        />
      )}

      {/* Miller Columns */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && viewMode === 'columns' && (
        <MillerColumns
          initialPath={currentPath}
          activeEntries={sortedEntries}
          selectedPaths={selectedPaths}
          filterText={filterText}
          refreshToken={fsVersion}
          renamingPath={renamingPath}
          onRenameDone={handleRenameDone}
          onNavigate={async path => { setFilterText(''); await store.getState().navigate(tabId, path, true); }}
          onOpenFile={handleDoubleClick}
          onSelect={(entry, event) => {
            const index = store.getState().getTab(tabId).entries.findIndex(e => e.path === entry.path);
            if (event.ctrlKey || event.shiftKey) handleRowClick(entry, index, event);
            else setSelected(new Set([entry.path]));
            followSelection(entry);
          }}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
        />
      )}

      {/* Gallery View */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'gallery' && (
        <GalleryView
          entries={sortedEntries}
          selectedPaths={selectedPaths}
          onRowClick={handleRowClick}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
          renamingPath={renamingPath}
          onRenameDone={handleRenameDone}
        />
      )}

      {/* Tiles View */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'tiles' && (
        <TilesView
          entries={sortedEntries}
          selectedPaths={selectedPaths}
          onRowClick={handleRowClick}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
          renamingPath={renamingPath}
          onRenameDone={handleRenameDone}
        />
      )}

      {/* Flat View */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'flat' && (
        <FlatView
          rootPath={currentPath}
          entries={sortedEntries}
          onEntries={setFlatEntries}
          selectedPaths={selectedPaths}
          onRowClick={handleRowClick}
          filterText={filterText}
          onFilterChange={setFilterText}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
          renamingPath={renamingPath}
          onRenameDone={handleRenameDone}
          refreshToken={fsVersion}
        />
      )}

      {/* Treemap View */}
      {currentPath !== 'this-pc' && currentPath !== 'recycle-bin' && !loading && !error && viewMode === 'treemap' && (
        <TreemapView
          rootPath={currentPath}
          onNavigate={navigate}
          onOpenFile={handleDoubleClick}
          onContextMenu={(e, entry) => openCtxMenu(e, entry)}
        />
      )}

      {/* Tooltip */}
      {tooltip && <HoverTooltip entry={tooltip.entry} x={tooltip.x} y={tooltip.y} />}

      {opError && (
        <div role="alert" onClick={() => setOpError(null)} style={{
          position: 'fixed', bottom: 72, left: '50%', transform: 'translateX(-50%)', zIndex: 1600,
          maxWidth: 420, cursor: 'pointer', background: 'var(--surface)', border: '1px solid var(--red, #f87171)',
          borderRadius: 8, padding: '10px 14px', boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          color: 'var(--red, #f87171)', fontSize: 12, lineHeight: 1.4,
        }}>{opError}</div>
      )}
      {/* Rename error toast — click to dismiss, auto-clears after 5s */}
      {renameError && (
        <div
          role="alert"
          onClick={() => setRenameError(null)}
          style={{
            position: 'fixed', bottom: 32, left: '50%', transform: 'translateX(-50%)',
            zIndex: 1600, maxWidth: 420, cursor: 'pointer',
            background: 'var(--surface)', border: '1px solid var(--red, #f87171)',
            borderRadius: 8, padding: '10px 14px', boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
            color: 'var(--red, #f87171)', fontSize: 12, lineHeight: 1.4,
          }}
        >
          Rename failed: {renameError}
        </div>
      )}

      {/* Quick Preview */}
      {previewEntry && (
        <QuickPreview
          entry={previewEntry}
          onClose={() => setPreviewEntry(null)}
          onContextMenu={(e) => openCtxMenu(e, previewEntry)}
        />
      )}

      {/* Batch Rename */}
      {batchRenameOpen && (
        <BatchRename
          entries={entries.filter((e) => selectedPaths.has(e.path))}
          onClose={() => setBatchRenameOpen(false)}
          onDone={() => { setBatchRenameOpen(false); refresh(); }}
        />
      )}

      {/* Context Menu */}
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x} y={ctxMenu.y} entry={ctxMenu.entry}
          onClose={() => setCtxMenu(null)}
          onRename={(entry) => {
            setSelected(new Set([entry.path]));
            setRenamingPath(entry.path);
          }}
          onDelete={(paths) => {
            deleteToTrash(paths).then(() => refresh()).catch((error) => setOpError(`Delete failed: ${String(error)}`));
          }}
          onOpen={(entry) => { if (entry.is_dir) navigate(entry.path); }}
          onCopyPath={handleCopyPath}
          onRefresh={refresh}
          showHidden={showHidden}
          onToggleHidden={() => { updateSettings({ show_hidden: !showHidden }); setTimeout(refresh, 0); }}
          onNewTerminal={handleNewTerminal}
          onNewFolder={handleNewFolder}
          onNewFile={async () => {
            const { createFile } = await import('../../api/filesystem');
            try {
              await createFile(currentPath, 'New Text Document.txt');
              await refresh();
            } catch (e) {
              console.error('Failed to create file:', e);
            }
          }}
          onPreviewInTab={(entry) => {
            if (panelId) {
              panelAddTab(panelId, {
                id: crypto.randomUUID(),
                type: 'preview',
                title: entry.name,
                previewPath: entry.path,
                pinned: false,
              });
            }
          }}
          onPinToQuickAccess={handlePinToggle}
          isPinned={isPathPinned}
          onCut={(paths) => { void copyToClipboard(paths, true); }}
          onCopy={(paths) => { void copyToClipboard(paths, false); }}
          onPaste={() => handlePasteWithConflicts()}
          canPaste={true}
          selectedCount={selectedPaths.size}
          onProperties={(path) => setPropertiesPath(path)}
          gitFileStatus={ctxMenu.entry ? gitStatusMap.get(ctxMenu.entry.name) || null : null}
          onGitStage={gitRepoInfo?.is_repo && gitRepoInfo.root ? (filePath: string) => {
            const getGitRelPath = (p: string, root: string) => {
              const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/$/, '');
              return norm(p).replace(norm(root) + '/', '');
            };
            const relPath = getGitRelPath(filePath, gitRepoInfo.root!);
            useGitStore.getState().stage(gitRepoInfo.root!, [relPath]);
          } : undefined}
          onOpenWith={async (path) => {
            const { openWithDialog } = await import('../../api/contextOps');
            openWithDialog(path);
          }}
          onCompress={async (paths, format) => {
            const { compressArchive } = await import('../../api/archive');
            const firstName = paths[0].replace(/.*[\\/]/, '').replace(/\.[^.]+$/, '');
            const baseName = paths.length > 1 ? 'Archive' : firstName;
            const ext = format === '7z' ? '.7z' : format === 'tar.gz' ? '.tar.gz' : '.zip';
            try {
              // never overwrite an existing archive: probe for a free name
              let name = baseName + ext;
              let i = 2;
              while (entries.some((en) => en.name.toLowerCase() === name.toLowerCase())) {
                name = `${baseName} (${i++})${ext}`;
              }
              const uniqueDest = currentPath.replace(/[\\/]?$/, '\\') + name;
              await compressArchive(paths, uniqueDest, format);
            } catch (e) {
              setOpError(`Compress failed: ${String(e)}`);
            }
            refresh();
          }}
          onExtract={async (path, dest) => {
            // '__current__' means extract into the current directory
            const extractDest = dest === '__current__' ? currentPath : undefined;
            await extractWithConflicts(path, extractDest);
          }}
          onCreateShortcut={async (path) => {
            const { createShortcut } = await import('../../api/contextOps');
            const name = path.replace(/.*[\\/]/, '');
            const shortcutPath = currentPath.replace(/\\?$/, '\\') + name + ' - Shortcut.lnk';
            await createShortcut(path, shortcutPath);
            refresh();
          }}
          selectedPaths={[...selectedPaths]}
          onTag={handleTag}
          currentTags={useSettingsStore.getState().settings.file_tags || {}}
          onGitDiscard={gitRepoInfo?.is_repo && gitRepoInfo.root ? (filePath: string) => {
            const getGitRelPath = (p: string, root: string) => {
              const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/$/, '');
              return norm(p).replace(norm(root) + '/', '');
            };
            const relPath = getGitRelPath(filePath, gitRepoInfo.root!);
            useGitStore.getState().discard(gitRepoInfo.root!, [relPath]);
          } : undefined}
        />
      )}

      {/* Conflict Dialog */}
      {pendingArchive && <ConflictDialog conflicts={pendingArchive.conflicts} onCancel={() => setPendingArchive(null)} onResolve={resolution => {
        const { path, dest } = pendingArchive;
        setPendingArchive(null);
        void extractWithConflicts(path, dest, resolution);
      }} />}
      {pendingConflicts && (
        <ConflictDialog
          conflicts={pendingConflicts.conflicts}
          onResolve={(resolution) => {
            const { files, isCut, fromSys } = pendingConflicts;
            setPendingConflicts(null);
            executePaste(files, isCut, resolution, fromSys);
          }}
          onCancel={() => setPendingConflicts(null)}
        />
      )}

      {/* Properties Panel */}
      {propertiesPath && (
        <PropertiesPanel path={propertiesPath} onClose={() => setPropertiesPath(null)} />
      )}
    </div>
  );
}
import { isModalOpen } from '../../hooks/useModalScope';
