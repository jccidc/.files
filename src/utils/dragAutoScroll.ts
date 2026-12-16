/** Find the nearest vertically scrollable file container under a held drag. */
export function findDragScrollRegion(root: HTMLElement, x: number, y: number): { element: HTMLElement; velocity: number } | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit || !root.contains(hit) || hit.closest('[aria-modal="true"], [data-command-menu="true"], input, textarea, button')) return null;
  const rootRect = root.getBoundingClientRect();
  for (let node: HTMLElement | null = hit instanceof HTMLElement ? hit : hit.parentElement; node && root.contains(node); node = node.parentElement) {
    if (node.scrollHeight <= node.clientHeight + 1 || !/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) continue;
    const rect = node.getBoundingClientRect();
    const top = Math.max(0, rootRect.top, rect.top);
    const bottom = Math.min(window.innerHeight, rootRect.bottom, rect.bottom);
    if (x < Math.max(rootRect.left, rect.left) || x > Math.min(rootRect.right, rect.right) || y < top || y > bottom || bottom <= top) continue;
    const edge = Math.min(48, (bottom - top) / 3);
    const proximity = y < top + edge ? -(1 - (y - top) / edge) : y > bottom - edge ? 1 - (bottom - y) / edge : 0;
    const canScroll = proximity < 0 ? node.scrollTop > 0 : node.scrollTop < node.scrollHeight - node.clientHeight;
    const velocity = proximity && canScroll ? Math.sign(proximity) * (80 + 640 * Math.abs(proximity)) : 0;
    return { element: node, velocity };
  }
  return null;
}
