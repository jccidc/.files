import { useLayoutEditor, beginLayout } from '../../stores/layoutEditor';
import { useEffect, useRef } from 'react';
import { useLayoutStore } from '../../stores/layout';
import { loadWorkspace, useWorkbench } from '../../stores/workbench';
import './WorkspaceBar.css';

function manage() {
  useWorkbench.setState({ open: true, page: 'Workspaces', error: '' });
}

export function WorkspaceBar() {
  const presets = useLayoutStore((s) => s.presets);
  const active = useLayoutStore((s) => s.activeWorkspace);
  const saved = useWorkbench((s) => s.showWorkspaces);
  const visible = useLayoutEditor(s=>s.draft?.showWorkspaces) ?? saved;
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active, visible, presets]);
  if (!visible) return null;
  return (
    <nav className="workspace-bar" aria-label="Saved workspaces">
      <button
        className="workspace-manage"
        onClick={manage}
        title="Manage workspaces"
        aria-label="Manage workspaces"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          aria-hidden="true"
        >
          <rect x="1.5" y="2" width="13" height="12" rx="2" />
          <path d="M2 6h12M7 6v8" />
        </svg>
        Workspaces
      </button>
      <div
        className="workspace-names"
        ref={strip}
        onWheel={(e) => {
          if (strip.current && !e.deltaX && strip.current.scrollWidth > strip.current.clientWidth)
            strip.current.scrollLeft += e.deltaY;
        }}
      >
        {presets.map((p, i) => {
          const count = Object.values(p.panels).reduce((n, panel) => n + (panel?.tabs.length || 0), 0);
          return (
            <button
              key={p.name}
              aria-current={active === p.name ? 'true' : undefined}
              title={p.name + ' · ' + count + (count === 1 ? ' tab' : ' tabs') + ' · Open saved layout and restart terminals'}
              onClick={() => loadWorkspace(i)}
            >
              {p.name}
            </button>
          );
        })}
      </div>
      <button
        className="workspace-add"
        title="Save current tabs and splits as a workspace"
        aria-label="New workspace"
        onClick={manage}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M2 8h12M8 2v12" />
        </svg>
        {!presets.length && 'Save current layout'}
      </button>
      <button className="workspace-manage" title="Edit layout" aria-label="Edit layout" onClick={beginLayout}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M3 10.5 11.6 2a1.6 1.6 0 0 1 2.3 2.3L5.4 13 2 14zM10 3.7l2.3 2.4" /></svg>
      </button>
    </nav>
  );
}
