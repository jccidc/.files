import { create } from 'zustand';

export const useAppearanceStore = create<{
  open: boolean;
  folder: { path: string; name: string; kind?: 'folder' | 'repository' } | null;
  show: () => void;
  customize: (path: string, name?: string, kind?: 'folder' | 'repository') => void;
  close: () => void;
}>(set => ({
  open: false, folder: null,
  show: () => set({ open: true, folder: null }),
  customize: (path, name, kind) => set({ open: false, folder: { path, name: name || path.replace(/[\\/]$/, '').split(/[\\/]/).pop() || path, kind } }),
  close: () => set({ open: false, folder: null }),
}));
