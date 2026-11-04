/** Native OLE points are physical client pixels; DOM coordinates include WebView zoom. */
export function resolveExternalDropTarget(root: HTMLElement, position: { x: number; y: number }, currentPath: string, scale = window.devicePixelRatio || 1): string | null {
  const target = document.elementFromPoint(position.x / scale, position.y / scale);
  if (!target || !root.contains(target)) return null;
  if (target.closest('[aria-modal="true"], [data-command-menu="true"], input, textarea, button')) return null;
  const folder = target.closest('[data-drop-folder], [data-drop-directory]');
  return folder && root.contains(folder) ? (folder.getAttribute('data-drop-folder') || folder.getAttribute('data-drop-directory')) : currentPath;
}
