import { useEffect, useRef, useState } from 'react';
import {
  changeDraft,
  finishLayout,
  label,
  reorder,
  resetLayout,
  useLayoutEditor,
  visibility,
  type Item,
} from '../../stores/layoutEditor';
import { useModalScope } from '../../hooks/useModalScope';
import './LayoutEditor.css';

function readItem(node: EventTarget | null): Item | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>('[data-layout-section], [data-layout-toolbar] > [data-tool]');
  if (el?.dataset.layoutSection) return { area: 'sidebar', id: el.dataset.layoutSection };
  if (el?.dataset.tool) return { area: 'toolbar', id: el.dataset.tool };
  return null;
}

export function LayoutEditor() {
  const draft = useLayoutEditor((s) => s.draft);
  const [selected, setSelected] = useState<Item | null>(null);
  const [ghost, setGhost] = useState<{ x: number; y: number; target: Item | null; hide: boolean } | null>(
    null,
  );
  const [notice, setNotice] = useState('');
  const drag = useRef<{ item: Item; x: number; y: number; pointer: number } | null>(null);
  const ref = useModalScope(true, () => finishLayout(false));
  useEffect(() => {
    const body = document.body;
    body.classList.add('editing-layout');
    const inEditor = (e: Event) => e.target instanceof Element && !!e.target.closest('.layout-dock');
    const clear = () => {
      drag.current = null;
      setGhost(null);
    };
    const down = (e: PointerEvent) => {
      if (inEditor(e)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      const item = readItem(e.target);
      if (!item || e.button !== 0) return;
      setSelected(item);
      setNotice('');
      drag.current = { item, x: e.clientX, y: e.clientY, pointer: e.pointerId };
      ref.current?.setPointerCapture(e.pointerId);
    };
    const hit = (e: PointerEvent) => {
      const node = document.elementFromPoint(e.clientX, e.clientY);
      return {
        x: e.clientX,
        y: e.clientY,
        target: readItem(node),
        hide: !!node?.closest('[data-hide-zone]'),
      };
    };
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || d.pointer !== e.pointerId) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) setGhost(hit(e));
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || d.pointer !== e.pointerId) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const { target, hide } = hit(e);
      if (hide) {
        visibility(d.item, true);
        setNotice(label(d.item.id) + ' hidden');
        setSelected(null);
      } else if (target && target.area === d.item.area && target.id !== d.item.id) {
        reorder(d.item, target);
        setNotice(label(d.item.id) + ' moved');
      }
      clear();
    };
    const block = (e: Event) => {
      if (!inEditor(e)) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    };
    const wheel = (e: WheelEvent) => {
      if (
        inEditor(e) ||
        (e.target instanceof Element && e.target.closest('[data-sidebar], [data-layout-toolbar]'))
      )
        return;
      e.preventDefault();
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', clear, true);
    window.addEventListener('blur', clear);
    for (const type of ['click', 'contextmenu', 'dragstart', 'mousedown', 'dblclick'])
      window.addEventListener(type, block, true);
    return () => {
      body.classList.remove('editing-layout');
      window.removeEventListener('wheel', wheel, true);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', clear, true);
      window.removeEventListener('blur', clear);
      for (const type of ['click', 'contextmenu', 'dragstart', 'mousedown', 'dblclick'])
        window.removeEventListener(type, block, true);
    };
  }, [ref]);

  if (!draft) return null;
  const visible = (area: Item['area']) =>
    draft[area].filter((id) => !(area === 'toolbar' ? draft.hidden : draft.hiddenSidebar).includes(id));
  const hidden: Item[] = [
    ...draft.hidden.map((id) => ({ area: 'toolbar' as const, id })),
    ...draft.hiddenSidebar.map((id) => ({ area: 'sidebar' as const, id })),
  ];
  const index = selected ? visible(selected.area).indexOf(selected.id) : -1;
  function shift(delta: number) {
    if (!selected) return;
    const id = visible(selected.area)[index + delta];
    if (id) {
      reorder(selected, { area: selected.area, id });
      setNotice(label(selected.id) + ' moved');
    }
  }
  const selector = (item: Item) =>
    item.area === 'toolbar'
      ? '[data-layout-toolbar] > [data-tool="' + CSS.escape(item.id) + '"]'
      : '[data-layout-section="' + CSS.escape(item.id) + '"]';
  const target = ghost?.target;
  return (
    <section
      className="layout-dock"
      aria-label="Edit layout"
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      ref={ref}
    >
      <style>
        {selected
          ? selector(selected) + '{outline:2px solid var(--accent)!important; outline-offset:-2px}'
          : ''}
        {target && selected?.area === target.area
          ? selector(target) + '{background:color-mix(in srgb,var(--accent) 32%,var(--surface))!important}'
          : ''}
      </style>
      <header>
        <strong>Edit layout</strong>
        <span className="layout-hint">Drag buttons or sidebar sections to move them.</span>
        <button
          className="reset"
          onClick={() => {
            resetLayout();
            setSelected(null);
            setNotice('Default layout preview');
          }}
        >
          Reset
        </button>
        <button onClick={() => finishLayout(false)}>Cancel</button>
        <button className="apply" onClick={() => finishLayout(true)}>
          Done
        </button>
      </header>
      <div className="layout-controls">
        <div>
          <small>Tabs</small>
          <div className="tab-choices">
            {(['top', 'left', 'bottom'] as const).map((pos) => (
              <button
                key={pos}
                aria-pressed={draft.placement === pos}
                onClick={() => changeDraft({ placement: pos })}
              >
                <i className={'place-' + pos} />
                {pos[0].toUpperCase() + pos.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className="arrange">
          <small>Arrange</small>
          <div>
            <select
              aria-label="Select layout item"
              value={selected ? selected.area + ':' + selected.id : ''}
              onChange={(e) => {
                const [area, id] = e.target.value.split(':');
                setSelected(id ? { area: area as Item['area'], id } : null);
                setNotice('');
              }}
            >
              <option value="">Choose an item</option>
              {(['toolbar', 'sidebar'] as const).map((area) => (
                <optgroup key={area} label={area === 'toolbar' ? 'Toolbar' : 'Sidebar'}>
                  {visible(area).map((id) => (
                    <option value={area + ':' + id} key={id}>
                      {label(id)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button aria-label="Move earlier" disabled={index <= 0} onClick={() => shift(-1)}>
              {selected?.area === 'sidebar' ? '↑' : '←'}
            </button>
            <button
              aria-label="Move later"
              disabled={!selected || index >= visible(selected.area).length - 1}
              onClick={() => shift(1)}
            >
              {selected?.area === 'sidebar' ? '↓' : '→'}
            </button>
          </div>
        </div>
        <button
          data-hide-zone
          className={ghost?.hide ? 'drop-active' : ''}
          aria-disabled={!selected}
          onClick={() => {
            if (selected) {
              visibility(selected, true);
              setNotice(label(selected.id) + ' hidden');
              setSelected(null);
            }
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            aria-hidden="true"
          >
            <path d="M1 1l14 14M2 5Q8 -1 15 8L13 10M1 8Q6 16 12 12M7 7a2 2 0 0 0 2 2" />
          </svg>
          {ghost || !selected ? 'Drop here to hide' : 'Hide ' + label(selected.id)}
        </button>
      </div>
      <footer>
        <label>
          <input
            type="checkbox"
            checked={draft.showWorkspaces}
            onChange={() => changeDraft({ showWorkspaces: !draft.showWorkspaces })}
          />{' '}
          Workspace bar
        </label>
        <label>
          <input
            type="checkbox"
            checked={!draft.hiddenSidebar.includes('github')}
            onChange={(e) => visibility({ area: 'sidebar', id: 'github' }, !e.target.checked)}
          />{' '}
          GitHub under Cloud
        </label>
        <span aria-live="polite">{notice}</span>
      </footer>
      {hidden.length > 0 && (
        <div className="restore-list">
          <small>Hidden</small>
          {hidden.map((item) => (
            <button
              key={item.area + item.id}
              title={'Restore ' + item.area + ' item'}
              onClick={() => {
                visibility(item, false);
                setNotice(label(item.id) + ' restored');
              }}
            >
              + {label(item.id)}
              {item.id.toLowerCase() === 'home' ? ' (' + item.area + ')' : ''}
            </button>
          ))}
        </div>
      )}
      {ghost && selected && (
        <span
          className="layout-ghost"
          style={{
            left: Math.min(ghost.x + 13, window.innerWidth - 125),
            top: Math.min(ghost.y + 10, window.innerHeight - 40),
          }}
        >
          {label(selected.id)}
        </span>
      )}
    </section>
  );
}
