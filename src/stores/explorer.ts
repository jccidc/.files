import { create } from 'zustand';
import { latestTask } from '../utils/latestTask';
import type { FileEntry } from '../types';
import { readDir } from '../api/filesystem';
import { copyFiles, moveFiles } from '../api/shell';
import { useSettingsStore } from './settings';
import { resolveFolderView, saveFolderView } from './folderViews';

export type ViewMode = 'list' | 'grid' | 'columns' | 'gallery' | 'tiles' | 'flat' | 'treemap';

export interface TabExplorerState {
  currentPath: string;
  entries: FileEntry[];
  selectedPaths: Set<string>;
  loading: boolean;
  error: string | null;
  viewMode: ViewMode;
  history: string[];
  historyIndex: number;
  canGoBack: boolean;
  canGoForward: boolean;
}

const DEFAULT_TAB_STATE: TabExplorerState = {
  currentPath: 'C:\\',
  entries: [],
  selectedPaths: new Set(),
  loading: false,
  error: null,
  viewMode: 'list',
  history: ['C:\\'],
  historyIndex: 0,
  canGoBack: false,
  canGoForward: false,
};

// Per-folder remembered view (or subtree pref from an ancestor), else the global default
function viewModeFor(path: string): ViewMode {
  const settings = useSettingsStore.getState().settings;
  return (resolveFolderView(path)?.view ?? settings.default_view ?? 'list') as ViewMode;
}

function createTabState(initialPath?: string): TabExplorerState {
  const path = initialPath || 'C:\\';
  return { ...DEFAULT_TAB_STATE, currentPath: path, history: [path], selectedPaths: new Set(), viewMode: viewModeFor(path) };
}

interface ExplorerStore {
  tabStates: Record<string, TabExplorerState>;
  activeTabId: string | null;
  clipboardPaths: string[];
  clipboardMode: 'copy' | 'cut' | null;

  // Tab lifecycle
  initTab: (tabId: string, initialPath?: string, mode?:ViewMode) => void;
  removeTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;

  // Per-tab actions
  navigate: (tabId: string, path: string, preserveView?: boolean) => Promise<void>;
  refresh: (tabId: string, silent?: boolean) => Promise<void>;
  setSelected: (tabId: string, paths: Set<string>) => void;
  toggleSelected: (tabId: string, path: string) => void;
  selectAll: (tabId: string) => void;
  clearSelection: (tabId: string) => void;
  setViewMode: (tabId: string, mode: ViewMode) => void;
  goBack: (tabId: string) => Promise<void>;
  goForward: (tabId: string) => Promise<void>;
  goUp: (tabId: string) => Promise<void>;
  goHome: (tabId: string) => Promise<void>;

  // Global clipboard
  copyPaths: (paths: string[]) => void;
  cutPaths: (paths: string[]) => void;
  paste: (tabId: string) => Promise<void>;

  // Helper
  getTab: (tabId: string) => TabExplorerState;
}

export const useExplorerStore = create<ExplorerStore>((set, get) => {
  const getTabState = (tabId: string): TabExplorerState =>
    get().tabStates[tabId] ?? DEFAULT_TAB_STATE;

  const updateTab = (tabId: string, patch: Partial<TabExplorerState>) => {
    set((s) => ({
      tabStates: {
        ...s.tabStates,
        [tabId]: { ...(s.tabStates[tabId] ?? createTabState()), ...patch },
      },
    }));
  };

  const SPECIAL_PATHS = ['this-pc', 'recycle-bin'];

  // Per-tab load sequence. Two navigations can be in flight at once (enter a
  // slow folder, hit Up before it lists): whichever readDir resolves LAST used
  // to win and stamp currentPath. Only the newest request may commit.
  const loadSeq = new Map<string, number>();
  const refreshJobs = new Map<string, (silent?: boolean) => Promise<void>>();

  const loadPath = async (tabId: string, path: string, preserveView = false) => {
    const seq = (loadSeq.get(tabId) ?? 0) + 1;
    loadSeq.set(tabId, seq);
    // Special virtual paths don't load a directory
    if (SPECIAL_PATHS.includes(path)) {
      updateTab(tabId, { currentPath: path, entries: [], selectedPaths: new Set(), loading: false, error: null });
      return;
    }
    const showHidden = useSettingsStore.getState().settings.show_hidden;
    updateTab(tabId, { loading: true, error: null, viewMode: preserveView ? getTabState(tabId).viewMode : viewModeFor(path) });
    try {
      const listing = await readDir(path, showHidden, true);
      if (loadSeq.get(tabId) !== seq || !get().tabStates[tabId]) return;
      updateTab(tabId, {
        currentPath: listing.path,
        entries: listing.entries,
        selectedPaths: new Set(),
        loading: false,
      });
    } catch (e) {
      if (loadSeq.get(tabId) !== seq || !get().tabStates[tabId]) return;
      updateTab(tabId, { error: String(e), loading: false });
    }
  };

  // The path the tab is AT or heading TO. currentPath lags until readDir
  // resolves; relative moves (Up) must start from the requested target.
  const targetPath = (tab: TabExplorerState): string =>
    tab.history[tab.historyIndex] ?? tab.currentPath;

  return {
    tabStates: {},
    activeTabId: null,
    clipboardPaths: [],
    clipboardMode: null,

    initTab: (tabId, initialPath, mode) => {
      const existing = get().tabStates[tabId];
      if (!existing) {
        const initial = createTabState(initialPath);
        if (mode) initial.viewMode = mode;
        set((s) => ({
          tabStates: { ...s.tabStates, [tabId]: initial },
          activeTabId: s.activeTabId || tabId,
        }));
      }
    },

    removeTab: (tabId) => {
      loadSeq.delete(tabId);
      refreshJobs.delete(tabId);
      set((s) => {
        const { [tabId]: _, ...rest } = s.tabStates;
        return {
          tabStates: rest,
          activeTabId: s.activeTabId === tabId
            ? Object.keys(rest)[0] || null
            : s.activeTabId,
        };
      });
    },

    setActiveTab: (tabId) => set({ activeTabId: tabId }),

    navigate: async (tabId, path, preserveView = false) => {
      const tab = getTabState(tabId);
      const newHistory = tab.history.slice(0, tab.historyIndex + 1);
      newHistory.push(path);
      const newIndex = newHistory.length - 1;
      updateTab(tabId, {
        history: newHistory,
        historyIndex: newIndex,
        canGoBack: newIndex > 0,
        canGoForward: false,
      });
      await loadPath(tabId, path, preserveView);
    },

    refresh: async (tabId, silent = false) => {
      if (!refreshJobs.has(tabId)) {
        const refresh = latestTask(async (quiet: boolean, isCurrent) => {
          const tab = get().tabStates[tabId];
          if (!tab || SPECIAL_PATHS.includes(tab.currentPath) || (tab.loading && targetPath(tab) !== tab.currentPath)) return;
          const path = tab.currentPath;
          const seq = (loadSeq.get(tabId) ?? 0) + 1;
          loadSeq.set(tabId, seq);
          const current = () => isCurrent() && loadSeq.get(tabId) === seq && !!get().tabStates[tabId];
          if (!quiet) updateTab(tabId, { loading: true, error: null });
          try {
            const listing = await readDir(path, useSettingsStore.getState().settings.show_hidden, true);
            if (current()) updateTab(tabId, { entries: listing.entries, loading: false });
          } catch (e) {
            if (current()) updateTab(tabId, { ...(!quiet ? { error: String(e) } : {}), loading: false });
          }
        });
        refreshJobs.set(tabId, (quiet = false) => refresh(quiet));
      }
      await refreshJobs.get(tabId)!(silent);
    },

    goBack: async (tabId) => {
      const tab = getTabState(tabId);
      if (tab.historyIndex <= 0) return;
      const newIndex = tab.historyIndex - 1;
      updateTab(tabId, {
        historyIndex: newIndex,
        canGoBack: newIndex > 0,
        canGoForward: newIndex < tab.history.length - 1,
      });
      await loadPath(tabId, tab.history[newIndex]);
    },

    goForward: async (tabId) => {
      const tab = getTabState(tabId);
      if (tab.historyIndex >= tab.history.length - 1) return;
      const newIndex = tab.historyIndex + 1;
      updateTab(tabId, {
        historyIndex: newIndex,
        canGoBack: newIndex > 0,
        canGoForward: newIndex < tab.history.length - 1,
      });
      await loadPath(tabId, tab.history[newIndex]);
    },

    goUp: async (tabId) => {
      const tab = getTabState(tabId);
      const from = targetPath(tab);
      let parent = from.replace(/\\[^\\]+\\?$/, '') || 'C:\\';
      if (/^[A-Za-z]:$/.test(parent)) parent += '\\';
      if (parent !== from) {
        await get().navigate(tabId, parent);
      }
    },

    goHome: async (tabId) => {
      const tab = getTabState(tabId);
      const match = tab.currentPath.match(/^([A-Z]:\\Users\\[^\\]+)/i);
      const home = match ? match[1] : 'C:\\Users\\Public';
      await get().navigate(tabId, home);
    },

    setSelected: (tabId, paths) => updateTab(tabId, { selectedPaths: paths }),

    toggleSelected: (tabId, path) => {
      const tab = getTabState(tabId);
      const next = new Set(tab.selectedPaths);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      updateTab(tabId, { selectedPaths: next });
    },

    selectAll: (tabId) => {
      const tab = getTabState(tabId);
      updateTab(tabId, { selectedPaths: new Set(tab.entries.map((e) => e.path)) });
    },

    clearSelection: (tabId) => updateTab(tabId, { selectedPaths: new Set() }),

    setViewMode: (tabId, mode) => {
      updateTab(tabId, { viewMode: mode });
      // Remember this folder's view (Explorer-style per-folder memory)
      saveFolderView(getTabState(tabId).currentPath, { view: mode });
    },

    copyPaths: (paths) => set({ clipboardPaths: paths, clipboardMode: 'copy' }),
    cutPaths: (paths) => set({ clipboardPaths: paths, clipboardMode: 'cut' }),

    paste: async (tabId) => {
      const { clipboardPaths, clipboardMode } = get();
      const tab = getTabState(tabId);
      if (!clipboardPaths.length || !clipboardMode) return;
      try {
        if (clipboardMode === 'copy') {
          await copyFiles(clipboardPaths, tab.currentPath);
        } else {
          await moveFiles(clipboardPaths, tab.currentPath);
          set({ clipboardPaths: [], clipboardMode: null });
        }
        await get().refresh(tabId);
      } catch (e) {
        updateTab(tabId, { error: String(e) });
      }
    },

    getTab: (tabId) => getTabState(tabId),
  };
});

/**
 * Hook to get the active (focused) tab's explorer state.
 * Used by Sidebar, StatusBar, GitPanel, etc. that don't have a specific tabId.
 */
export function useActiveExplorerState(): TabExplorerState & { tabId: string | null } {
  const activeTabId = useExplorerStore((s) => s.activeTabId);
  const tabState = useExplorerStore((s) =>
    s.activeTabId ? s.tabStates[s.activeTabId] ?? DEFAULT_TAB_STATE : DEFAULT_TAB_STATE,
  );
  return { ...tabState, tabId: activeTabId };
}
