import { useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useSettingsStore } from '../../stores/settings';
import { folderAppearanceKey } from '../../utils/folderAppearance';
import type { FolderAppearance } from '../../types';
import { folderPackRole, iconPackAsset } from '../../theme/iconPacks';

export const FOLDER_COLORS = [['Amber', '#d4a23b'], ['Blue', '#5c92d1'], ['Sage', '#729b83'], ['Rose', '#cb7f89'], ['Terracotta', '#c77a56'], ['Slate', '#8995aa']];
export const FOLDER_SYMBOLS: Record<string, { label: string; path: string }> = {
  folder: { label: 'Folder', path: '' },
  code: { label: 'Code', path: 'm9 8-4 4 4 4m6-8 4 4-4 4' },
  book: { label: 'Docs', path: 'M4 5h6l2 2 2-2h6v14h-6l-2 2-2-2H4V5Zm8 2v14' },
  work: { label: 'Work', path: 'M3 8h18v12H3V8Zm5 0V4h8v4M3 13h18' },
  star: { label: 'Favorite', path: 'm12 3 3 6 6 1-4.5 4.5 1 6-5.5-3-5.5 3 1-6L3 10l6-1 3-6' },
  cloud: { label: 'Cloud', path: 'M7 18a5 5 0 0 1-1-10 6 6 0 0 1 11-2 6 6 0 0 1 0 12H7' },
  image: { label: 'Images', path: 'M3 3h18v18H3V3Zm1 14 6-6 5 5 3-3 3 3M8 7h.01' },
  archive: { label: 'Archive', path: 'M3 4h18v4H3zM5 8v13h14V8M9 12h6' },
};
const RAINBOW = ['#F87171', '#FB923C', '#FACC15', '#4ADE80', '#22D3EE', '#818CF8', '#E879F9'];
export const REPOSITORY_SYMBOLS: Record<string, { label: string; path: string }> = {
  repository: { label: 'Ticket', path: 'M5 3h14v18l-7-4-7 4V3Zm4 4h6M9 10h6' },
  ...FOLDER_SYMBOLS,
};

export function FolderIcon({ path, name, size = 20, appearance, style, variant = 'folder' }: {
  path: string; name: string; size?: number; appearance?: FolderAppearance; style?: string; variant?: 'folder' | 'repository';
}) {
  const settings = useSettingsStore(s => s.settings);
  const [failedImage, setFailedImage] = useState('');
  const custom = appearance || settings.folder_icons?.[folderAppearanceKey(path)];
  let hash = 0;
  for (const c of name) hash = ((hash << 5) - hash + c.charCodeAt(0)) | 0;
  const color = custom?.color || (variant === 'repository' ? 'currentColor' : settings.folder_color || (settings.icon_theme === 'monochrome' ? 'var(--t2)' : settings.rainbow_folders ? RAINBOW[Math.abs(hash) % RAINBOW.length] : 'var(--warm)'));
  const folderStyle = style || settings.folder_style || (settings.icon_theme === 'monochrome' ? 'outline' : 'classic');
  const imagePath = custom?.image_path;
  if (imagePath && imagePath !== failedImage) return <img draggable={false} src={convertFileSrc(imagePath)} alt="" width={size} height={size} onError={() => setFailedImage(imagePath)} style={{ objectFit: 'contain', flexShrink: 0 }} />;
  const packRole = custom?.pack_role || (variant === 'repository' ? 'repository-ticket' : folderPackRole(name));
  const packId = custom?.pack_id || settings.icon_pack;
  const packImage = custom?.pack_id && custom.pack_role ? iconPackAsset(custom.pack_id, custom.pack_role) : !custom && !style ? iconPackAsset(settings.icon_pack, packRole) : undefined;
  if (packImage && packImage !== failedImage) return <img draggable={false} src={packImage} alt="" width={size} height={size} data-icon-pack={packId} data-icon-role={packRole} onError={() => setFailedImage(packImage)} style={{ objectFit: 'contain', flexShrink: 0 }} />;
  if (variant === 'repository' && custom?.symbol !== 'folder') {
    const repositorySymbol = REPOSITORY_SYMBOLS[custom?.symbol as keyof typeof REPOSITORY_SYMBOLS] || REPOSITORY_SYMBOLS.repository;
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}><path d={repositorySymbol.path} /></svg>;
  }
  const symbol = FOLDER_SYMBOLS[custom?.symbol || 'folder'];
  return <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden="true" style={{ flexShrink: 0 }}>
    {folderStyle === 'outline' ? <path d="M2 7a2 2 0 0 1 2-2h6l3 3h9v13H2V7Z" fill="none" stroke={color} strokeWidth="1.8" />
      : folderStyle === 'material' ? <path fill={color} d="M2 6a2 2 0 0 1 2-2h6l3 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6Z" />
      : <><path fill={color} opacity=".65" d="M2 6h9l3 3h9v12H2Z" /><path fill={color} d="M1 10h23l-2 12H3Z" /></>}
    {symbol?.path && <g transform="translate(7 9) scale(.44)" fill="none" stroke={folderStyle === 'outline' ? color : '#fff'} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round"><path d={symbol.path} /></g>}
  </svg>;
}
