import { copyFiles, moveFiles } from '../api/shell';
import { findDragScrollRegion } from './dragAutoScroll';

interface DropZone { navigate?: (path:string)=>Promise<void>; element: HTMLElement; getPath: () => string; getSelection: () => Set<string>; refresh: () => void }
const zones = new Map<string, DropZone>();
let drag: { paths: string[]; x: number; y: number; active: boolean; pointerId: number } | null = null;
let ghost: HTMLDivElement | null = null;
let highlighted: HTMLElement | null = null;
let previousOutline = '';
let previousUserSelect = '';
let suppressClick = false;
let attached = false;
let scrollFrame = 0;
let scrollTime = 0;
let pointer = { x: 0, y: 0 };
const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const parent = (path: string) => normalize(path).replace(/\/[^/]+$/, '');

const origins = new Map<DropZone,string>();
let spring: ReturnType<typeof setTimeout> | undefined;
let entered: {zone:DropZone;path:string;x:number;y:number} | null = null;
function cleanup(commit = false) {
  clearTimeout(spring);
  entered=null;
  if(!commit) for(const [zone,path] of origins) void zone.navigate?.(path);
  origins.clear();
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  scrollFrame = 0; scrollTime = 0;
  if (highlighted) highlighted.style.outline = previousOutline;
  highlighted = null;
  if (ghost) { ghost.remove(); ghost = null; document.body.style.userSelect = previousUserSelect; }
  drag = null;
}

function destination(x: number, y: number): { path: string; element: HTMLElement; zone:DropZone } | null {
  const target = document.elementFromPoint(x, y);
  if (!target || target.closest('[aria-modal="true"], [data-command-menu="true"], input, textarea, button')) return null;
  for (const zone of zones.values()) {
    if (!zone.element.contains(target)) continue;
    if(entered?.zone===zone && Math.hypot(x-entered.x,y-entered.y)<6)
      return {path:entered.path,element:zone.element,zone};
    entered=null;
    const folder = target.closest<HTMLElement>('[data-drop-folder], [data-drop-directory]');
    const path = folder?.getAttribute('data-drop-folder') || folder?.getAttribute('data-drop-directory') || zone.getPath();
    if (!/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) return null;
    return { path, zone, element: folder || zone.element };
  }
  return null;
}

function report(message: string) { window.dispatchEvent(new CustomEvent('dotfiles:op-error', { detail: message })); }

function scrollRegion() {
  for (const zone of zones.values()) {
    const region = findDragScrollRegion(zone.element, pointer.x, pointer.y);
    if (region) return region;
  }
  return null;
}

function highlightDestination() {
  const target = destination(pointer.x, pointer.y);
  const valid = target && drag && !drag.paths.some(path => normalize(target.path) === normalize(path) || normalize(target.path).startsWith(normalize(path) + '/'));
  const next = valid ? target.element : null;
  if (next !== highlighted) {
    clearTimeout(spring);
    if(next?.hasAttribute('data-drop-folder') && target?.zone.navigate && normalize(target.path)!==normalize(target.zone.getPath())) {
      const {zone,path}=target;
      spring=setTimeout(()=>{
        if(!drag?.active||destination(pointer.x,pointer.y)?.path!==path)return;
        if(!origins.has(zone))origins.set(zone,zone.getPath());
        entered={zone,path,...pointer};
        void zone.navigate!(path).then(()=>{
          if(entered?.path===path && normalize(zone.getPath())!==normalize(path))entered=null;
        });
      },700);
    }
    if (highlighted) highlighted.style.outline = previousOutline;
    highlighted = next;
    if (next) { previousOutline = next.style.outline; next.style.outline = '2px solid var(--accent)'; }
  }
}

function autoScroll(time: number) {
  scrollFrame = 0;
  if (!drag?.active) return;
  const region = scrollRegion();
  if (!region?.velocity) { scrollTime = 0; return; }
  const elapsed = scrollTime ? Math.min(40, time - scrollTime) : 16;
  scrollTime = time;
  region.element.scrollTop = Math.max(0, Math.min(region.element.scrollHeight - region.element.clientHeight, region.element.scrollTop + region.velocity * elapsed / 1000));
  highlightDestination();
  scrollFrame = requestAnimationFrame(autoScroll);
}

export function beginLocalDrag(event: Pick<PointerEvent, 'button' | 'clientX' | 'clientY' | 'pointerId' | 'target'>, paths: string[]) {
  if (event.button !== 0 || !paths.length || (event.target instanceof Element && event.target.closest('input, textarea, button, [contenteditable=true]'))) return;
  cleanup();
  suppressClick = false;
  drag = { paths, x: event.clientX, y: event.clientY, pointerId: event.pointerId, active: false };
}

function attach() {
  if (attached) return;
  attached = true;
  document.addEventListener('pointerdown', () => { suppressClick = false; }, true);
  document.addEventListener('click', event => {
    if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  document.addEventListener('dragstart', event => { if (drag) event.preventDefault(); }, true);
  document.addEventListener('pointercancel', ()=>cleanup());
  window.addEventListener('blur', ()=>cleanup());
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && drag) { event.preventDefault(); cleanup(); } });
  document.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active && Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y) < 5) return;
    drag.active = true;
    pointer = { x: event.clientX, y: event.clientY };
    if (!ghost) {
      previousUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';
      window.getSelection()?.removeAllRanges();
      ghost = document.createElement('div');
      ghost.dataset.localDragGhost = 'true';
      ghost.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;padding:5px 10px;background:var(--surface);border:1px solid var(--accent);border-radius:4px;font-size:12px;color:var(--t1)';
      document.body.appendChild(ghost);
    }
    const label = drag.paths.length === 1 ? drag.paths[0].replace(/.*[\\/]/, '') : `${drag.paths.length} items`;
    ghost.textContent = `${event.ctrlKey ? 'Copy' : 'Move'} ${label}`;
    ghost.style.left = `${event.clientX + 12}px`; ghost.style.top = `${event.clientY + 12}px`;
    highlightDestination();
    if (!scrollFrame) scrollFrame = requestAnimationFrame(autoScroll);
    if ((event.clientX <= 8 || event.clientY <= 8 || event.clientX >= window.innerWidth - 8 || event.clientY >= window.innerHeight - 8) && !scrollRegion()) {
      const paths = drag.paths;
      suppressClick = true;
      cleanup();
      void import('../api/dragdrop').then(({ startNativeDrag }) => startNativeDrag(paths)).catch(error => report(`Drag failed: ${String(error)}`));
    }
  });
  document.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const state = drag;
    const target = state.active ? destination(event.clientX, event.clientY) : null;
    if (state.active) suppressClick = true;
    if (!target) { cleanup(); return; }
    const dest = normalize(target.path);
    if (state.paths.some(path => dest === normalize(path) || dest.startsWith(normalize(path) + '/'))) {
      cleanup(); report('A folder cannot be dropped into itself or one of its subfolders.'); return;
    }
    const paths = state.paths.filter(path => parent(path) !== dest);
    cleanup(paths.length > 0);
    if (!paths.length) return;
    const operation = event.ctrlKey ? copyFiles : moveFiles;
    void operation(paths, target.path).catch(error => report(`${event.ctrlKey ? 'Copy' : 'Move'} failed: ${String(error)}`)).finally(() => {
      // Ancestor columns may display either side of the move, so refresh every visible local pane.
      for (const zone of zones.values()) zone.refresh();
    });
  });
}

export function registerLocalDropZone(id: string, zone: DropZone): () => void {
  attach();
  zones.set(id, zone);
  const down = (event: PointerEvent) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-filepath]') : null;
    const path = row?.getAttribute('data-filepath');
    if (!path || !zone.element.contains(row)) return;
    const selection = zone.getSelection();
    beginLocalDrag(event, selection.has(path) && selection.size > 1 ? [...selection] : [path]);
  };
  zone.element.addEventListener('pointerdown', down);
  return () => { zone.element.removeEventListener('pointerdown', down); if (zones.get(id) === zone) zones.delete(id); cleanup(); };
}
