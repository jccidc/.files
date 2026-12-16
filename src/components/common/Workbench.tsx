import { useLayoutEditor, beginLayout } from '../../stores/layoutEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  useWorkbench,
  tools,
  sections,
  addShelf,
  installSync,
  saveWorkspace,
  loadWorkspace,
  compareFolders,
} from '../../stores/workbench';
import { usePanelsStore } from '../../stores/panels';
import { useLayoutStore } from '../../stores/layout';
import { useSettingsStore } from '../../stores/settings';
import { useExplorerStore } from '../../stores/explorer';
import { useModalScope } from '../../hooks/useModalScope';
import { transferPaths } from '../../api/shell';
import './Workbench.css';

const labels: Record<string, string> = {
  home: 'Home',
  folders: 'Folders',
  'this-pc': 'This PC',
  recents: 'Recent',
  'quick-access': 'Quick Access',
  sources: 'Sources',
  cloud: 'Cloud',
  git: 'Git',
};
function Arrange({
  items,
  hidden,
  change,
}: {
  items: string[];
  hidden: string[];
  change: (order: string[], hidden: string[]) => void;
}) {
  const [source, setSource] = useState<number>();
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const order = items.slice();
    order.splice(to, 0, ...order.splice(from, 1));
    change(order, hidden);
  };
  return (
    <div>
      {items.map((id, i) => (
        <div
          className="work-row"
          key={id}
          draggable
          onDragStart={() => setSource(i)}
          onDragEnd={() => setSource(undefined)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (source != null) move(source, i);
          }}
        >
          <span aria-hidden>⠿</span>
          <label style={{ flex: 1 }}>
            <input
              type="checkbox"
              checked={!hidden.includes(id)}
              onChange={() =>
                change(items, hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id])
              }
            />{' '}
            {labels[id] || id}
          </label>
          <button aria-label={'Move ' + id + ' up'} disabled={!i} onClick={() => move(i, i - 1)}>
            ↑
          </button>
          <button
            aria-label={'Move ' + id + ' down'}
            disabled={i === items.length - 1}
            onClick={() => move(i, i + 1)}
          >
            ↓
          </button>
        </div>
      ))}
    </div>
  );
}
export function Workbench() {
  const { shelf, open, order, hidden, vertical, pair, error, page, showWorkspaces } = useWorkbench();
  const set = useWorkbench.setState;

  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [peer, setPeer] = useState('');
  const [limit, setLimit] = useState(100);
  const close = () => set({ open: false });
  const scope = useModalScope(open, close);
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open && page === 'Workspaces') nameInput.current?.focus();
  }, [open, page]);
  const presets = useLayoutStore((s) => s.presets);
  const tree = useLayoutStore((s) => s.tree);
  const panels = usePanelsStore((s) => s.panels);
  const focused = usePanelsStore((s) => s.focusedPanelId);
  const ids = useMemo(() => useLayoutStore.getState().getPanelIds(), [tree]);
  const local = ids
    .map((id) => panels[id]?.tabs.find((t) => t.id === panels[id]?.activeTabId))
    .filter((t) => t?.type === 'explorer');
  const current = local.find((t) => t?.id === panels[focused || '']?.activeTabId);
  const alternatives = local.filter((t) => t !== current);
  const other = alternatives.find((t) => t?.id === peer) || alternatives[0];
  const a = useExplorerStore((s) => current && s.tabStates[current.id]);
  const b = useExplorerStore((s) => other && s.tabStates[other.id]);
  const valid = !!a && !a.loading && !a.error && /^(?:[a-z]:[\\/]|\\\\)/i.test(a.currentPath);
  const paired = valid && !!b && !b.loading && !b.error && /^(?:[a-z]:[\\/]|\\\\)/i.test(b.currentPath);
  const diff = useMemo(
    () => (open && page === 'Compare' && paired ? compareFolders(a!.entries, b!.entries) : []),
    [open, page, paired, a?.entries, b?.entries],
  );
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const saved = settings.sidebar_section_order || [];
  const sidebar = [...new Set([...sections.filter((x) => !saved.includes(x)), ...saved])].filter((x) =>
    sections.includes(x),
  );
  useEffect(() => installSync(), []);
  useEffect(
    () =>
      usePanelsStore.subscribe((s) => {
        const p = useWorkbench.getState().pair;
        if (
          p &&
          ![p.a, p.b].every((id) =>
            useLayoutStore
              .getState()
              .getPanelIds()
              .some((pid) => s.panels[pid]?.activeTabId === id),
          )
        )
          set({ pair: undefined });
      }),
    [],
  );
  const transfer = async (type: 'move' | 'copy') => {
    if (!valid || busy || !shelf.length) return;
    setBusy(true);
    set({ error: '', open: false });
    try {
      await transferPaths(shelf, a.currentPath, type);
      if (type === 'move') set((s) => ({ shelf: s.shelf.filter((x) => !shelf.includes(x)) }));
    } catch (e) {
      set({ error: String(e) });
    } finally {
      setBusy(false);
      for (const t of local) if (t) void useExplorerStore.getState().refresh(t.id, true);
    }
  };
  if (!open)
    return error ? (
      <aside className="file-tools transfer-list" role="status">
        {error} <button onClick={() => set({ error: '' })}>Dismiss</button>
      </aside>
    ) : null;
  return (
    <div
      className="work-back"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="file-tools work-dialog"
        ref={scope}
        aria-modal="true"
        role="dialog"
        aria-label="Explorer tools"
        tabIndex={-1}
      >
        <header>
          <strong>Explorer tools</strong>
          <button onClick={close} aria-label="Close">
            ×
          </button>
        </header>
        <nav>
          {['Shelf', 'Compare', 'Workspaces', 'Layout'].map((label) => (
            <button
              key={label}
              aria-pressed={page === label}
              onClick={() => {
                set({ page: label });
                set({ error: '' });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
        {error && <p role="alert">{error}</p>}
        <div className="work-body">
          {page === 'Shelf' && (
            <>
              <p>
                Right-click files in different folders and choose Add to Shelf. Then open one destination and
                copy or move them all together.
              </p>
              <button
                disabled={!valid || !a.selectedPaths.size || busy}
                onClick={() => addShelf([...a!.selectedPaths])}
              >
                Add selection ({a?.selectedPaths.size || 0})
              </button>
              <button disabled={!shelf.length || busy} onClick={() => set({ shelf: [] })}>
                Clear shelf
              </button>
              <section>
                {shelf.map((path) => (
                  <div key={path} className="work-row">
                    <span>{path}</span>
                    <button
                      disabled={busy}
                      aria-label={'Remove ' + path}
                      onClick={() => set({ shelf: shelf.filter((x) => x !== path) })}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </section>
              {shelf.length > 0 && (
                <>
                  <p>Destination · {valid ? a.currentPath : 'Choose a local folder'}</p>
                  <button disabled={!valid || busy} onClick={() => void transfer('copy')}>
                    Copy here
                  </button>
                  <button disabled={!valid || busy} onClick={() => void transfer('move')}>
                    Move here
                  </button>
                  <small>Existing names are preserved. Conflicts receive a numbered name.</small>
                </>
              )}
            </>
          )}
          {page === 'Compare' && (
            <>
              {pair && <button onClick={() => set({ pair: undefined })}>Unlink browsing</button>}
              {!current || !other ? (
                <p>Open two local folders using Split right or Split down.</p>
              ) : (
                <>
                  <p>A · {a?.currentPath}</p>
                  <label>
                    B ·{' '}
                    <select value={other.id} onChange={(e) => setPeer(e.target.value)}>
                      {alternatives.map(
                        (t) =>
                          t && (
                            <option key={t.id} value={t.id}>
                              {t.path}
                            </option>
                          ),
                      )}
                    </select>
                  </label>
                  {!paired ? (
                    <p>Choose two accessible local folders.</p>
                  ) : (
                    <>
                      {!pair && (
                        <button
                          onClick={() => {
                            set({
                              pair: {
                                a: current.id,
                                b: other.id,
                                rootA: a!.currentPath,
                                rootB: b!.currentPath,
                              },
                            });
                            close();
                          }}
                        >
                          Link browsing
                        </button>
                      )}
                      <p>
                        {diff.length} differences · Current level only, by name, type, size and modification
                        time. Contents are not compared.
                      </p>
                      {diff.slice(0, limit).map((d) => (
                        <div key={d.name} className="work-row">
                          <span>{d.name}</span>
                          <b style={{ color: 'var(--accent)' }}>{d.status}</b>
                          {([d.left, d.right] as const).map(
                            (e, i) =>
                              e && (
                                <button
                                  key={i}
                                  onClick={() => {
                                    const t = i ? other : current;
                                    useExplorerStore.getState().setSelected(t.id, new Set([e.path]));
                                    usePanelsStore
                                      .getState()
                                      .focusPanel(ids.find((id) => panels[id]?.activeTabId === t.id)!);
                                    close();
                                  }}
                                >
                                  Select {i ? 'B' : 'A'}
                                </button>
                              ),
                          )}
                        </div>
                      ))}
                      {diff.length > limit && (
                        <button onClick={() => setLimit(limit + 100)}>Show more</button>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
          {page === 'Workspaces' && (
            <>
              <p>
                Save your tabs, views and splits under a name. Click a name above the tabs to reopen it.
                Switching replaces unpinned tabs and restarts terminals. Running commands will stop.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (
                    name.trim() &&
                    !presets.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())
                  ) {
                    saveWorkspace(name.trim());
                    setName('');
                    set({ showWorkspaces: true });
                  }
                }}
              >
                <input
                  ref={nameInput}
                  aria-label="Workspace name"
                  placeholder="Workspace name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                />
                <button
                  disabled={
                    !name.trim() || presets.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())
                  }
                >
                  Save workspace
                </button>
              </form>
              <label style={{ display: 'block', margin: '10px 0' }}>
                <input
                  type="checkbox"
                  checked={showWorkspaces}
                  onChange={(e) => set({ showWorkspaces: e.target.checked })}
                />{' '}
                Show workspace bar above tabs
              </label>
              {presets.map((p, i) => (
                <div className="work-row" key={i}>
                  <span>{p.name}</span>
                  <button
                    onClick={() => {
                      loadWorkspace(i);
                      close();
                    }}
                  >
                    {ids.some((id) => panels[id]?.tabs.some((t) => t.type === 'terminal'))
                      ? 'Open and restart terminals'
                      : 'Open'}
                  </button>
                  <button onClick={() => useLayoutStore.getState().deletePreset(i)}>Remove</button>
                </div>
              ))}
            </>
          )}
          {page === 'Layout' && (
            <>
              <button onClick={beginLayout}>Edit on window</button>{' '}
              <label>
                <input type="checkbox" checked={vertical} onChange={() => set({ vertical: !vertical, bottom: false })} />{' '}
                Vertical tabs
              </label>
              <button
                onClick={() => {
                  set({ order: tools, hidden: [], vertical: false, bottom:false });
                  void update({ sidebar_section_order: [], hidden_sidebar_sections: [] });
                }}
              >
                Reset layout
              </button>
              <p>Drag items or use the arrows. Uncheck to hide.</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 22 }}>
                <div>
                  <strong>Toolbar</strong>
                  <Arrange items={order} hidden={hidden} change={(order, hidden) => set({ order, hidden })} />
                </div>
                <div>
                  <strong>Sidebar</strong>
                  <Arrange
                    items={sidebar}
                    hidden={settings.hidden_sidebar_sections || []}
                    change={(order, hidden) =>
                      void update({ sidebar_section_order: order, hidden_sidebar_sections: hidden })
                    }
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={!settings.hidden_sidebar_sections?.includes('github')}
                      onChange={() => {
                        const h = settings.hidden_sidebar_sections || [];
                        void update({
                          hidden_sidebar_sections: h.includes('github')
                            ? h.filter((x) => x !== 'github')
                            : [...h, 'github'],
                        });
                      }}
                    />{' '}
                    GitHub under Cloud
                  </label>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function ToolLayout() {
  const savedOrder = useWorkbench((s) => s.order);
  const savedHidden = useWorkbench((s) => s.hidden);
  const editor = useLayoutEditor(s=>s.draft);
  const order=editor?.toolbar ?? savedOrder;
  const hidden=editor?.hidden ?? savedHidden;
  const custom = tools.some((id, i) => order[i] !== id);
  return (
    <style>
      {tools
        .map(
          (id) =>
            '[data-tool="' +
            id +
            '"]{' +
            (custom ? 'order:' + order.indexOf(id) + ';' : '') +
            (hidden.includes(id) ? 'display:none!important;' : '') +
            '}',
        )
        .join('') + (custom ? '[data-tool-divider]{display:none}[data-tool-overflow]{order:999}' : '')}
    </style>
  );
}
