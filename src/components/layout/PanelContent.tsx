import { useLayoutEditor } from '../../stores/layoutEditor';
import { useWorkbench } from '../../stores/workbench';
import { usePanelsStore } from '../../stores/panels';
import { useLayoutStore } from '../../stores/layout';
import { ExplorerTab } from '../explorer/ExplorerTab';
import { TerminalTab } from '../terminal/TerminalTab';
import { PreviewRenderer } from '../preview/PreviewRenderer';
import { PanelTabBar } from './PanelTabBar';
import { GitHubBrowser } from '../github/GitHubBrowser';

interface Props {
  panelId: string;
}

export function PanelContent({ panelId }: Props) {
  const placement = useLayoutEditor(s=>s.draft?.placement);
  const savedVertical = useWorkbench(s=>s.vertical);
  const vertical = placement ? placement === 'left' : savedVertical;
  const savedBottom = useWorkbench(s=>s.bottom);
  const bottom = placement ? placement === 'bottom' : savedBottom;
  const panel = usePanelsStore((s) => s.panels[panelId]);
  const closePanel = useLayoutStore((s) => s.closePanel);
  const panelIds = useLayoutStore.getState().getPanelIds();
  const focusPanel = usePanelsStore((s) => s.focusPanel);

  const activeTab = panel?.tabs.find((t) => t.id === panel.activeTabId);
  const canClose = panelIds.length > 1;

  // Auto-close empty panels (when last tab is closed)
  if (panel && panel.tabs.length === 0 && canClose) {
    // Defer to avoid state update during render
    setTimeout(() => closePanel(panelId), 0);
    return null;
  }

  return (
    <div
      onClick={() => focusPanel(panelId)}
      style={{
        display: 'flex', flexDirection: vertical ? 'row' : bottom ? 'column-reverse' : 'column', height: '100%', overflow: 'hidden',
        minWidth: 200, minHeight: 120,
      }}
    >
      <PanelTabBar panelId={panelId} />
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        {activeTab?.type === 'explorer' && (
          <ExplorerTab key={activeTab.id} tab={activeTab} panelId={panelId} />
        )}
        {activeTab?.type === 'github' && activeTab.github && <GitHubBrowser key={activeTab.id} tab={activeTab} panelId={panelId} />}
        {/* Terminals stay mounted while inactive: unmounting kills the pty session */}
        {panel?.tabs.filter((t) => t.type === 'terminal').map((t) => (
          <TerminalTab key={t.id} tab={t} active={t.id === activeTab?.id} />
        ))}
        {activeTab?.type === 'preview' && activeTab.previewPath && (
          <PreviewRenderer
            key={activeTab.id}
            entry={{
              name: activeTab.title,
              path: activeTab.previewPath,
              is_dir: false,
              is_hidden: false,
              is_symlink: false,
              size: 0,
              modified: '',
              created: '',
              accessed: '',
              extension: activeTab.previewPath.split('.').pop() || null,
              readonly: false,
              children_count: null,
            }}
          />
        )}
        {!activeTab && (
          <div style={{
            flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: 'var(--t3)', fontSize: 13,
          }}>
            No open tabs
          </div>
        )}
      </div>
    </div>
  );
}
