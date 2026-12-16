import { useRef, useState, useLayoutEffect, type ReactNode, type CSSProperties } from 'react';
import type { FileEntry } from '../../types';

interface Props {
  entries: FileEntry[];
  height: number;
  width?: number;
  gap?: number;
  horizontal?: boolean;
  focus?: string;
  header?: ReactNode;
  directory?: string;
  style?: CSSProperties;
  children: (entry: FileEntry, index: number) => ReactNode;
  empty?: ReactNode;
}

export function Windowed({
  entries,
  height,
  width,
  gap = 0,
  horizontal,
  focus,
  header,
  directory,
  style,
  children,
  empty,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0, pos: 0 });
  const measure = () => {
    const el = ref.current;
    if (el) setBox({ w: el.clientWidth, h: el.clientHeight, pos: horizontal ? el.scrollLeft : el.scrollTop });
  };
  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(measure);
    obs.observe(ref.current!);
    return () => obs.disconnect();
  }, [horizontal]);
  const cols = width && !horizontal ? Math.max(1, Math.floor((box.w + gap) / (width + gap))) : 1;
  const step = (horizontal ? width! : height) + gap;
  const rows = Math.ceil(entries.length / cols);
  const size = (horizontal ? box.w : box.h) || 650;
  const start = Math.max(0, Math.min(Math.floor(box.pos / step), rows - Math.ceil(size / step)) - 5);
  const end = Math.min(rows, start + Math.ceil(size / step) + 11);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (!focus) return;
    const index = entries.findIndex((e) => e.path === focus);
    if (index < 0) return;
    const pos = Math.floor(index / cols) * step;
    const offset = horizontal ? el.scrollLeft : el.scrollTop;
    const extent = horizontal ? el.clientWidth : el.clientHeight - (header ? 30 : 0);
    if (pos < offset || pos + step > offset + extent) {
      const next = pos < offset ? pos : pos + step - extent;
      if (horizontal) el.scrollLeft = next;
      else el.scrollTop = next;
      measure();
    }
  }, [focus, cols, step, entries]);
  return (
    <div
      ref={ref}
      data-drop-directory={directory}
      onScroll={measure}
      style={{ overflow: 'auto', minHeight: 0, minWidth: 0, flex: 1, ...style }}
    >
      {header}
      {!entries.length ? (
        empty
      ) : (
        <div
          style={
            horizontal
              ? { width: step * rows, height: '100%', position: 'relative' }
              : { height: step * rows, position: 'relative' }
          }
        >
          <div
            style={{
              position: 'absolute',
              display: 'grid',
              gap,
              alignItems: 'center',
              ...(horizontal
                ? {
                    left: start * step,
                    top: 0,
                    height: '100%',
                    gridAutoFlow: 'column',
                    gridAutoColumns: width,
                  }
                : {
                    top: start * step,
                    left: 0,
                    right: 0,
                    gridTemplateColumns: width ? 'repeat(' + cols + ', minmax(0,1fr))' : 'minmax(0,1fr)',
                    gridAutoRows: height,
                  }),
            }}
          >
            {entries.slice(start * cols, end * cols).map((e, i) => children(e, start * cols + i))}
          </div>
        </div>
      )}
    </div>
  );
}
