import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useExplorerStore } from './explorer';
import { usePanelsStore } from './panels';
import { useLayoutStore } from './layout';
import type { FileEntry, PanelState } from '../types';

export const tools = [
  'Back',
  'Forward',
  'Up',
  'Home',
  'Refresh',
  'Copy',
  'Cut',
  'Paste',
  'Rename',
  'Delete',
  'List',
  'Grid',
  'Columns',
  'Gallery',
  'Tiles',
  'Flat',
  'Treemap',
  'Preview',
  'Sort',
  'Group',
  'Tags',
  'Filter',
  'Appearance',
];
export const sections = ['home', 'folders', 'this-pc', 'recents', 'quick-access', 'sources', 'cloud', 'git'];
export const keyPath = (path: string) => path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
export const uniquePaths = (paths: string[]) => [...new Map(paths.map((p) => [keyPath(p), p])).values()];
export function compareFolders(a: FileEntry[], b: FileEntry[]) {
  const left = new Map(a.map((e) => [e.name.toLowerCase(), e]));
  const right = new Map(b.map((e) => [e.name.toLowerCase(), e]));
  const changes: { name: string; status: string; left?: FileEntry; right?: FileEntry }[] = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const x = left.get(key),
      y = right.get(key);
    const delta = x && y ? Date.parse(x.modified) - Date.parse(y.modified) : 0;
    const status = !x
      ? 'Only B'
      : !y
        ? 'Only A'
        : x.is_dir !== y.is_dir
          ? 'Type differs'
          : x.is_dir
            ? ''
            : delta > 0
              ? 'A newer'
              : delta < 0
                ? 'B newer'
                : x.size !== y.size
                  ? 'Size differs'
                  : '';
    if (status) changes.push({ name: (x || y)!.name, status, left: x, right: y });
  }
  return changes;
}
type Pair = { a: string; b: string; rootA: string; rootB: string };
interface Workbench {
  shelf: string[];
  vertical: boolean;
  bottom: boolean;
  order: string[];
  hidden: string[];
  pair?: Pair;
  error: string;
  open: boolean;
  page: string;
  showWorkspaces: boolean;
}
export const useWorkbench = create<Workbench>()(
  persist(
    (): Workbench => ({
      shelf: [],
      vertical: false,
      bottom: false,
      order: tools,
      hidden: [],
      error: '',
      open: false,
      page: 'Shelf',
      showWorkspaces: true,
    }),
    {
      name: 'dotfiles-workbench',
      partialize: ({ shelf, vertical, bottom, order, hidden, showWorkspaces }) => ({
        shelf,
        vertical,
        bottom,
        order,
        hidden,
        showWorkspaces,
      }),
    },
  ),
);
export function addShelf(paths: string[]) {
  useWorkbench.setState((state) => ({ shelf: uniquePaths([...state.shelf, ...paths]) }));
}
export function relativeTarget(path: string, base: string, other: string) {
  const p = keyPath(path),
    root = keyPath(base);
  if (p !== root && !p.startsWith(root + '\\')) return null;
  const part = path.replace(/\//g, '\\').replace(/\\+$/, '').slice(root.length);
  return other.replace(/\\+$/, '') + (part || (/^[a-z]:\\?$/i.test(other) ? '\\' : ''));
}
export function installSync() {
  const pending = new Map<string, string>();
  return useExplorerStore.subscribe((now, prev) => {
    const { pair } = useWorkbench.getState();
    if (!pair) return;
    for (const source of [pair.a, pair.b]) {
      const target = source === pair.a ? pair.b : pair.a;
      const from = now.tabStates[source],
        to = now.tabStates[target];
      if (!from || !to) {
        useWorkbench.setState({ pair: undefined });
        return;
      }
      if (from.currentPath === prev.tabStates[source]?.currentPath || from.loading) continue;
      if (pending.get(source) === keyPath(from.currentPath)) {
        pending.delete(source);
        continue;
      }
      const path = relativeTarget(
        from.currentPath,
        source === pair.a ? pair.rootA : pair.rootB,
        source === pair.a ? pair.rootB : pair.rootA,
      );
      if (!path) {
        useWorkbench.setState({ pair: undefined, error: 'Browsing unlinked outside the paired roots.' });
        return;
      }
      if (!to.loading && keyPath(to.currentPath) === keyPath(path)) continue;
      pending.set(target, keyPath(path));
      void now.navigate(target, path, true).then(() => {
        if (pending.get(target) !== keyPath(path)) return;
        pending.delete(target);
        if (useExplorerStore.getState().tabStates[target]?.error && useWorkbench.getState().pair === pair)
          useWorkbench.setState({
            pair: undefined,
            error: 'Browsing unlinked. Matching folder unavailable.',
          });
      });
    }
  });
}

export function saveWorkspace(name: string) {
  const layout = useLayoutStore.getState(),
    panels = usePanelsStore.getState().panels;
  const snapshot: Record<string, PanelState> = {};
  const states = useExplorerStore.getState().tabStates;
  for (const id of layout.getPanelIds()) {
    const panel = panels[id];
    if (!panel) continue;
    snapshot[id] = {
      ...panel,
      tabs: panel.tabs.map((tab) => {
        const state = states[tab.id];
        return tab.type === 'explorer' && state
          ? { ...tab, path: state.currentPath, workspaceView: state.viewMode }
          : tab;
      }),
    };
  }
  layout.savePreset(name, snapshot);
}
export function loadWorkspace(i: number) {
  const layout = useLayoutStore.getState(),
    panels = usePanelsStore.getState();
  const preset = layout.presets[i];
  if (!preset) return;
  const restored: Record<string, PanelState> = {};
  for (const [id, panel] of Object.entries(preset.panels)) {
    if (!panel) continue;
    const tabs = panel.tabs.map((tab) => ({ ...tab, id: crypto.randomUUID() }));
    restored[id] = {
      tabs,
      activeTabId: tabs[panel.tabs.findIndex((t) => t.id === panel.activeTabId)]?.id || tabs[0]?.id || null,
    };
  }
  const first = Object.keys(restored)[0];
  if (!first) return;
  // Fresh terminal keys unmount the old PTYs even when reloading the same layout.
  // Only pinned tabs follow the user across workspaces.
  const keep = layout
    .getPanelIds()
    .flatMap((id) => panels.panels[id]?.tabs.filter((t) => t.pinned) || [])
    .map((t) => (t.type === 'terminal' ? { ...t, id: crypto.randomUUID() } : t));
  for (const t of keep) {
    let matched = false;
    for (const panel of Object.values(restored)) {
      const index = panel.tabs.findIndex(
        (x) => !keep.includes(x) && x.type === t.type && x.path === t.path && x.title === t.title,
      );
      if (index < 0) continue;
      if (panel.activeTabId === panel.tabs[index].id) panel.activeTabId = t.id;
      panel.tabs[index] = t;
      matched = true;
      break;
    }
    if (!matched) restored[first].tabs.unshift(t);
  }
  useWorkbench.setState({ pair: undefined });
  usePanelsStore.setState({ panels: restored, focusedPanelId: first });
  layout.loadPreset(i);
  const liveIds = new Set(Object.values(restored).flatMap((panel) => panel.tabs.map((t) => t.id)));
  for (const id of Object.keys(useExplorerStore.getState().tabStates)) {
    if (!liveIds.has(id)) useExplorerStore.getState().removeTab(id);
  }
}
