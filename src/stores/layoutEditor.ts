import { create } from 'zustand';
import { sections, tools, useWorkbench } from './workbench';
import { useSettingsStore } from './settings';

export type Area = 'toolbar' | 'sidebar';
export type Placement = 'top' | 'left' | 'bottom';
export type Item = { area: Area; id: string };
type Draft = {
  toolbar: string[];
  sidebar: string[];
  hidden: string[];
  hiddenSidebar: string[];
  placement: Placement;
  showWorkspaces: boolean;
};
export const sectionNames: Record<string, string> = {
  home: 'Home',
  folders: 'Folders',
  'this-pc': 'This PC',
  recents: 'Recent',
  'quick-access': 'Quick Access',
  sources: 'Sources',
  cloud: 'Cloud',
  git: 'Git',
  github: 'GitHub',
};
export const label = (id: string) => sectionNames[id] || id;
export const useLayoutEditor = create<{ draft: Draft | null }>(() => ({ draft: null }));
export function changeDraft(patch: Partial<Draft>) {
  const { draft } = useLayoutEditor.getState();
  if (draft) useLayoutEditor.setState({ draft: { ...draft, ...patch } });
}
export function beginLayout() {
  const { order, hidden, vertical, bottom, showWorkspaces } = useWorkbench.getState();
  const settings = useSettingsStore.getState().settings;
  const saved = settings.sidebar_section_order || [];
  const merge = (ids: string[], allowed: string[]) => [...new Set(ids.filter((id) => allowed.includes(id)))];
  useWorkbench.setState({ open: false });
  useLayoutEditor.setState({
    draft: {
      toolbar: merge([...order, ...tools], tools),
      sidebar: merge([...sections.filter((id) => !saved.includes(id)), ...saved], sections),
      hidden,
      hiddenSidebar: settings.hidden_sidebar_sections || [],
      placement: vertical ? 'left' : bottom ? 'bottom' : 'top',
      showWorkspaces,
    },
  });
}
export function resetLayout() {
  changeDraft({
    toolbar: tools,
    sidebar: sections,
    hidden: [],
    hiddenSidebar: [],
    placement: 'top',
    showWorkspaces: true,
  });
}
export function finishLayout(save: boolean) {
  const { draft } = useLayoutEditor.getState();
  if (!draft) return;
  if (save) {
    const { toolbar, sidebar, hidden, hiddenSidebar, placement, showWorkspaces } = draft;
    useWorkbench.setState({
      order: toolbar,
      hidden,
      vertical: placement === 'left',
      bottom: placement === 'bottom',
      showWorkspaces,
    });
    void useSettingsStore
      .getState()
      .update({ sidebar_section_order: sidebar, hidden_sidebar_sections: hiddenSidebar });
  }
  useLayoutEditor.setState({ draft: null });
}
export function reorder(item: Item, target: Item) {
  const draft = useLayoutEditor.getState().draft;
  if (!draft || item.area !== target.area || item.id === target.id) return;
  const order = draft[item.area].slice();
  const from = order.indexOf(item.id),
    to = order.indexOf(target.id);
  if (from < 0 || to < 0) return;
  order.splice(to, 0, ...order.splice(from, 1));
  changeDraft({ [item.area]: order });
}
export function visibility(item: Item, hide: boolean) {
  const draft = useLayoutEditor.getState().draft;
  if (!draft) return;
  const key = item.area === 'toolbar' ? 'hidden' : 'hiddenSidebar';
  const ids = draft[key].filter((id) => id !== item.id);
  if (hide) ids.push(item.id);
  changeDraft({ [key]: ids });
}
