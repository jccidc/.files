import { Windowed } from './Windowed';
import { useMemo, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { FileIcon } from '../common/FileIcon';
import { InlineRename } from './InlineRename';
import type { FileEntry } from '../../types';

interface GalleryViewProps {
  entries: FileEntry[];
  selectedPaths: Set<string>;
  onRowClick: (entry: FileEntry, idx: number, e: React.MouseEvent) => void;
  onDoubleClick: (entry: FileEntry) => void;
  onContextMenu: (e: React.MouseEvent, entry: FileEntry) => void;
  renamingPath?: string | null;
  onRenameDone?: (newName: string | null) => void;
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '--';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'];

export function GalleryView({
  entries,
  selectedPaths,
  onRowClick,
  onDoubleClick,
  onContextMenu,
  renamingPath,
  onRenameDone,
}: GalleryViewProps) {
  const [timeline, setTimeline] = useState(false);
  const [month, setMonth] = useState('');
  const photos = useMemo(() => {
    const buckets = new Map<string, FileEntry[]>();
    if (timeline)
      for (const item of entries) {
        if (item.is_dir || !IMAGE_EXTS.includes((item.extension || '').toLowerCase())) continue;
        const date = new Date(item.modified);
        const key = Number.isNaN(date.valueOf())
          ? 'Undated'
          : date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key)!.push(item);
      }
    return [...buckets].sort(([a], [b]) => b.localeCompare(a));
  }, [entries, timeline]);
  const period = photos.find(([key]) => key === month) || photos[0];
  const [fallbackIndex, setFocusedIdx] = useState(0);
  const selectedIndex = entries.findIndex((entry) => selectedPaths.has(entry.path));
  const focusedIdx = selectedIndex >= 0 ? selectedIndex : Math.min(fallbackIndex, entries.length - 1);
  const focused = entries[focusedIdx];
  const renamingEntry = renamingPath ? entries.find((en) => en.path === renamingPath) : undefined;

  if (entries.length === 0) {
    return (
      <div style={{ padding: 24, color: 'var(--t3)', textAlign: 'center', flex: 1 }}>Empty directory</div>
    );
  }

  const isImage = focused && IMAGE_EXTS.includes((focused.extension || '').toLowerCase());

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <div className="gallery-nav">
        <button aria-pressed={!timeline} onClick={() => setTimeline(false)}>
          Gallery
        </button>
        <button aria-pressed={timeline} onClick={() => setTimeline(true)}>
          Photo timeline
        </button>
        {timeline && period && (
          <label>
            {' '}
            Modified{' '}
            <select aria-label="Month modified" value={period[0]} onChange={(e) => setMonth(e.target.value)}>
              {photos.map(([key, items]) => (
                <option key={key} value={key}>
                  {key === 'Undated'
                    ? key
                    : new Date(key + '-01T12:00').toLocaleDateString(undefined, {
                        month: 'long',
                        year: 'numeric',
                      })}{' '}
                  ({items.length})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {timeline && !renamingEntry ? (
        period ? (
          <Windowed
            key={period[0]}
            entries={period[1]}
            width={136}
            height={132}
            gap={8}
            focus={focused?.path}
          >
            {(entry) => (
              <div
                key={entry.path}
                data-filepath={entry.path}
                title={entry.name}
                onClick={(e) => onRowClick(entry, entries.indexOf(entry), e)}
                onDoubleClick={() => onDoubleClick(entry)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onContextMenu(e, entry);
                }}
                style={{
                  textAlign: 'center',
                  background: selectedPaths.has(entry.path) ? 'var(--active)' : 'var(--deep)',
                  borderRadius: 6,
                  overflow: 'hidden',
                  padding: 4,
                }}
              >
                <img
                  src={convertFileSrc(entry.path) + '?v=' + encodeURIComponent(entry.modified)}
                  loading="lazy"
                  decoding="async"
                  alt=""
                  style={{ width: '100%', height: 100, objectFit: 'contain' }}
                />
                <div
                  style={{ fontSize: 12, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}
                >
                  {entry.name}
                </div>
              </div>
            )}
          </Windowed>
        ) : (
          <div style={{ padding: 24 }}>No supported photos in this folder.</div>
        )
      ) : (
        <>
          {/* Main preview area */}
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--deep)',
              overflow: 'hidden',
              position: 'relative',
              minHeight: 200,
            }}
          >
            {focused && (
              <div
                style={{
                  textAlign: 'center',
                  padding: 20,
                  width: '100%',
                  height: '100%',
                  minHeight: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {/\.(mp4|webm|mov|m4v|ogv)$/i.test(focused.name) ? (
                  <video
                    controls
                    preload="metadata"
                    style={{ maxWidth: '100%', maxHeight: '100%' }}
                    src={convertFileSrc(focused.path) + '#t=0.1'}
                  />
                ) : isImage ? (
                  <img
                    src={`${convertFileSrc(focused.path)}?v=${encodeURIComponent(focused.modified)}`}
                    alt={focused.name}
                    style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 4 }}
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
                    <FileIcon entry={focused} size={64} />
                    <div style={{ color: 'var(--t1)', fontSize: 16, fontWeight: 500 }}>{focused.name}</div>
                    <div style={{ color: 'var(--t3)', fontSize: 12 }}>
                      {focused.is_dir ? 'Folder' : `${(focused.extension || '').toUpperCase()} File`}
                      {!focused.is_dir && ` — ${formatSize(focused.size)}`}
                    </div>
                  </div>
                )}
              </div>
            )}
            {renamingEntry && onRenameDone && (
              <div
                style={{
                  position: 'absolute',
                  bottom: 12,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 10px',
                  background: 'var(--raised)',
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
                  width: 'min(360px, 80%)',
                }}
              >
                <FileIcon entry={renamingEntry} size={16} />
                <InlineRename entry={renamingEntry} onDone={onRenameDone} />
              </div>
            )}
          </div>

          {/* Thumbnail strip */}
          <Windowed
            entries={entries}
            focus={focused?.path}
            horizontal
            width={60}
            height={60}
            gap={4}
            style={{ flex: '0 0 84px', background: 'var(--surface)', overflowY: 'hidden' }}
          >
            {(entry, idx) => {
              const isFocused = idx === focusedIdx;
              const isImg = IMAGE_EXTS.includes((entry.extension || '').toLowerCase());
              return (
                <div
                  key={entry.path}
                  data-filepath={entry.path}
                  data-drop-folder={entry.is_dir ? entry.path : undefined}
                  onClick={(e) => {
                    setFocusedIdx(idx);
                    onRowClick(entry, idx, e);
                  }}
                  onDoubleClick={() => onDoubleClick(entry)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFocusedIdx(idx);
                    onContextMenu(e, entry);
                  }}
                  style={{
                    width: 60,
                    height: 60,
                    flexShrink: 0,
                    borderRadius: 4,
                    overflow: 'hidden',
                    border: isFocused ? '2px solid var(--accent)' : '2px solid transparent',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: isFocused ? 'var(--active)' : 'var(--raised)',
                  }}
                >
                  {/\.(mp4|webm|mov|m4v|ogv)$/i.test(entry.name) ? (
                    <video
                      muted
                      preload="metadata"
                      style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                      src={convertFileSrc(entry.path) + '#t=0.1'}
                    />
                  ) : isImg ? (
                    <img
                      src={`${convertFileSrc(entry.path)}?v=${encodeURIComponent(entry.modified)}`}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      onError={(e) => {
                        (e.target as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <FileIcon entry={entry} size={24} />
                  )}
                </div>
              );
            }}
          </Windowed>
        </>
      )}
    </div>
  );
}
