import type { FolderAppearance } from '../types';

export function folderAppearanceKey(path: string): string {
  if (path.startsWith('github://')) return path.replace(/\/$/, '');
  return path.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
}

export function githubFolderPath(repo: string, path: string): string {
  return `github://${repo.toLowerCase()}/${path}`;
}

export function remapFolderIcons(icons: Record<string, FolderAppearance>, from: string, to: string) {
  const source = folderAppearanceKey(from), target = folderAppearanceKey(to);
  const next = { ...icons };
  for (const [key, value] of Object.entries(icons)) {
    if (key === source || key.startsWith(source + '/')) {
      delete next[key];
      next[target + key.slice(source.length)] = value;
    }
  }
  return next;
}
