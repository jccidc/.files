import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppearanceStore } from '../../stores/appearance';

interface SidebarContextMenuProps {
  x: number;
  y: number;
  path: string;
  isDir: boolean;
  onClose: () => void;
  onOpen: (path: string) => void;
  onOpenInTerminal?: (path: string) => void;
  onCopyPath: (path: string) => void;
  onRename?: (path: string) => void;
  onDelete?: (path: string) => void;
  onPinToggle?: (path: string) => void;
  isPinned?: boolean;
  onProperties?: (path: string) => void;
  onNewFolder?: (parentPath: string) => void;
  onNewTerminal?: (path: string) => void;
  onCompress?: (path: string, format: string) => void;
}

interface MenuItem {
  label: string;
  action: () => void;
  separator?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

export function SidebarContextMenu({ x, y, path, isDir, onClose, onOpen, onOpenInTerminal, onCopyPath, onRename, onDelete, onPinToggle, isPinned, onProperties, onNewFolder, onNewTerminal, onCompress }: SidebarContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const place = () => {
      if (!ref.current) return;
      const { width, height } = ref.current.getBoundingClientRect();
      const clamp = (value: number, extent: number, viewport: number) => Math.max(8, Math.min(value, viewport - extent - 8));
      setPosition({
        left: clamp(x, width, window.innerWidth),
        top: clamp(y, height, window.innerHeight),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [x, y]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const escHandler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    requestAnimationFrame(() => {
      document.addEventListener('mousedown', handler);
    });
    document.addEventListener('keydown', escHandler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('keydown', escHandler);
    };
  }, [onClose]);

  const items: MenuItem[] = [];

  items.push({ label: 'Open', action: () => { onOpen(path); onClose(); } });
  if (isDir) items.push({ label: 'Change icon…', action: () => { onClose(); useAppearanceStore.getState().customize(path); } });
  if (isDir && onOpenInTerminal) {
    items.push({ label: 'Open in Terminal', action: () => { onOpenInTerminal(path); onClose(); } });
  }
  items.push({ label: '', action: () => {}, separator: true });

  items.push({ label: 'Copy Path', action: () => { onCopyPath(path); onClose(); } });
  items.push({ label: 'Show in Explorer', action: () => {
    import('../../api/shell').then(({ openInExplorer }) => openInExplorer(path));
    onClose();
  }});

  // Open in Terminal
  if (isDir && onNewTerminal) {
    items.push({ label: 'Open in Terminal', action: () => { onNewTerminal(path); onClose(); } });
  }

  // New Folder
  if (isDir && onNewFolder) {
    items.push({ label: '', action: () => {}, separator: true });
    items.push({ label: 'New Folder', action: () => { onNewFolder(path); onClose(); } });
  }

  // Compress
  if (onCompress) {
    items.push({ label: 'Compress to ZIP', action: () => { onCompress(path, 'zip'); onClose(); } });
    items.push({ label: 'Compress to 7z', action: () => { onCompress(path, '7z'); onClose(); } });
  }

  if (isDir && onPinToggle) {
    items.push({
      label: isPinned ? 'Unpin from Quick Access' : 'Pin to Quick Access',
      action: () => { onPinToggle(path); onClose(); },
    });
  }

  if (onRename || onDelete) {
    items.push({ label: '', action: () => {}, separator: true });
    if (onRename) {
      items.push({ label: 'Rename', action: () => { onRename(path); onClose(); } });
    }
    if (onDelete) {
      items.push({ label: 'Delete', danger: true, action: () => { onDelete(path); onClose(); } });
    }
  }

  // Properties
  if (onProperties) {
    items.push({ label: '', action: () => {}, separator: true });
    items.push({ label: 'Properties', action: () => { onProperties(path); onClose(); } });
  }

  const menuWidth = 200;

  return createPortal(
    <div
      ref={ref}
      data-command-menu="true"
      style={{
        position: 'fixed', left: position.left, top: position.top, zIndex: 1000,
        minWidth: `min(${menuWidth}px, calc(100vw - 16px))`, maxWidth: 'calc(100vw - 16px)',
        maxHeight: 'calc(100vh - 16px)', overflowY: 'auto', boxSizing: 'border-box', overflowWrap: 'anywhere',
        background: 'var(--surface)', border: '1px solid var(--border)',
        borderRadius: 6, padding: '4px 0', boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
      }}
    >
      {items.map((item, i) =>
        item.separator ? (
          <div key={i} style={{ height: 1, background: 'var(--border)', margin: '4px 8px' }} />
        ) : (
          <div
            key={i}
            onClick={item.disabled ? undefined : item.action}
            style={{
              display: 'flex', alignItems: 'center',
              padding: '6px 12px', cursor: item.disabled ? 'default' : 'pointer', fontSize: 12,
              color: item.danger ? 'var(--red)' : 'var(--t1)',
              opacity: item.disabled ? 0.5 : 1,
            }}
            onMouseEnter={(e) => { if (!item.disabled) e.currentTarget.style.background = 'var(--hover)'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
          >
            <span>{item.label}</span>
          </div>
        ),
      )}
    </div>,
    document.body,
  );
}
