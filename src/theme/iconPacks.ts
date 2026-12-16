import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import manifest from '../assets/icon-packs/files-icons/manifest.json';

export const ICON_PACK_ROLES = manifest.icons.map((icon) => ({
  role: icon.name,
  category: icon.category,
  label: icon.name
    .split('-')
    .slice(1)
    .join(' ')
    .replace(/^./, (value) => value.toUpperCase()),
}));

const assets = import.meta.glob<string>('../assets/icon-packs/files-icons/*/svg/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});
let localPath = '';
export const ICON_PACKS = manifest.themes.map((theme) => ({
  id: theme.id,
  name: theme.name,
  credit: '.files Icons 1.0.0 by L S \u00b7 MIT',
}));
export async function loadLocalPack() {
  try {
    const path = await invoke<string | null>('local_icon_pack');
    if (!path || localPath) return;
    localPath = path;
    ICON_PACKS.push({ id: 'gladhander', name: 'Gladhander', credit: 'Personal icon pack on this computer' });
  } catch {
    /* The four bundled packs are always available. */
  }
}

export function iconPackAsset(pack: string | undefined, role: string): string | undefined {
  if (pack === 'gladhander' && !localPath) pack = 'material-filled';
  if (!ICON_PACKS.some((item) => item.id === pack)) return undefined;
  if (pack === 'gladhander')
    return ICON_PACK_ROLES.some((icon) => icon.role === role)
      ? convertFileSrc(localPath + '/' + role + '.png')
      : undefined;
  return assets[`../assets/icon-packs/files-icons/${pack}/svg/${role}.svg`];
}

export function folderPackRole(name: string): string {
  const key = name.toLowerCase();
  if (['src', 'source', 'code', 'scripts', 'lib', 'components'].includes(key)) return 'folder-code';
  if (['docs', 'documents', 'documentation'].includes(key)) return 'folder-documents';
  if (['work', 'projects'].includes(key)) return 'folder-work';
  if (['favorites', 'favourites', 'starred'].includes(key)) return 'folder-favorites';
  if (['cloud', 'onedrive', 'dropbox', 'google drive', 'google drive (my drive)'].includes(key))
    return 'folder-cloud';
  if (['pictures', 'images', 'photos', 'screenshots'].includes(key)) return 'folder-pictures';
  if (['archive', 'archives', '_archive', 'backups'].includes(key)) return 'folder-archive';
  return 'folder-default';
}

const fileRoles: Record<string, string[]> = {
  text: ['txt', 'log', 'ini', 'cfg', 'conf', 'env'],
  markdown: ['md', 'mdx', 'markdown'],
  code: [
    'gpc',
    'js',
    'jsx',
    'ts',
    'tsx',
    'mjs',
    'cjs',
    'py',
    'rs',
    'go',
    'c',
    'h',
    'cpp',
    'hpp',
    'cs',
    'java',
    'kt',
    'swift',
    'rb',
    'php',
    'html',
    'htm',
    'css',
    'scss',
    'sass',
    'sh',
    'bash',
    'ps1',
    'bat',
    'cmd',
    'sql',
    'xml',
    'yaml',
    'yml',
    'toml',
    'vue',
    'svelte',
  ],
  json: ['json', 'jsonc', 'jsonl'],
  pdf: ['pdf'],
  word: ['doc', 'docx', 'docm', 'odt', 'rtf'],
  spreadsheet: ['xls', 'xlsx', 'xlsm', 'xlsb', 'csv', 'tsv', 'ods'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'ico', 'avif', 'heic'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'wma', 'opus'],
  video: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'wmv', 'm4v', 'mpeg', 'mpg'],
  zip: ['zip', '7z', 'rar', 'tar', 'gz', 'bz2', 'xz', 'tgz'],
  email: ['msg', 'eml', 'mbox'],
};
const extensions = new Map(
  Object.entries(fileRoles).flatMap(([role, values]) => values.map((ext) => [ext, `file-${role}`] as const)),
);

export function filePackRole(name: string, extension?: string | null): string {
  const ext = (extension || (name.includes('.') ? name.split('.').pop() : '') || '')
    .replace(/^\./, '')
    .toLowerCase();
  if (/^readme(?:\.|$)/i.test(name) && !ext) return 'file-text';
  return extensions.get(ext) || 'file-generic';
}
