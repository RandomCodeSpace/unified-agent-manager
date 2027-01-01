// The line at the end of the list on Home and Search. It changes the width of the sidebar, as the line of Nodaic's
// `Workspace` does beside a thread: the same look (`nd-handle`), the same keys, and the same kept number.
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { chooseSideWidth, sideLimits } from './useListRoom';

export function ListEdge({ side }: Readonly<{ side: number }>) {
  const drag = useRef<AbortController>(null);
  useEffect(() => () => drag.current?.abort(), []);
  const { least, most } = sideLimits();

  const press = ({ button, pointerId, clientX, currentTarget }: PointerEvent<HTMLDivElement>) => {
    if (button !== 0 || drag.current) return;
    const line: HTMLElement = currentTarget;
    const ends = new AbortController();
    const { signal } = ends;
    let size = side;
    drag.current = ends;
    line.setPointerCapture(pointerId);
    line.dataset['drag'] = '';
    signal.addEventListener('abort', () => {
      drag.current = null;
      delete line.dataset['drag'];
      line.style.removeProperty('--nd-shift');
      line.setAttribute('aria-valuenow', String(side));
      if (line.hasPointerCapture(pointerId)) line.releasePointerCapture(pointerId);
    });
    // Only the line moves: the list takes the width once, at the end.
    line.addEventListener(
      'pointermove',
      (e) => {
        size = Math.max(least, Math.min(side + e.clientX - clientX, most));
        line.style.setProperty('--nd-shift', `${size - side}px`);
        line.setAttribute('aria-valuenow', String(Math.round(size)));
      },
      { signal },
    );
    line.addEventListener(
      'pointerup',
      () => {
        ends.abort();
        if (size !== side) chooseSideWidth(size);
      },
      { signal },
    );
    for (const lost of ['pointercancel', 'lostpointercapture'] as const)
      line.addEventListener(lost, () => ends.abort(), { signal });
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopImmediatePropagation();
        ends.abort();
      },
      { signal, capture: true },
    );
  };

  const key = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.shiftKey ? 64 : 16;
    const sizes: Record<string, number | undefined> = {
      ArrowLeft: side - step,
      ArrowRight: side + step,
      Home: least,
      End: most,
      Enter: 0,
    };
    const size = sizes[e.key];
    if (size === undefined) return;
    e.preventDefault();
    chooseSideWidth(size && Math.max(least, Math.min(size, most)));
  };

  return (
    /* eslint-disable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/prefer-tag-over-role -- a window splitter takes the pointer and the keyboard */
    <div
      role="separator"
      tabIndex={0}
      aria-label="Threads"
      aria-orientation="vertical"
      aria-valuemin={least}
      aria-valuemax={most}
      aria-valuenow={side}
      title="Drag to resize · Double-click to reset"
      className="nd-handle absolute inset-y-0 left-[calc(var(--list)-4.5px)] w-2"
      data-edge="end"
      onPointerDown={press}
      onMouseDown={(e) => e.preventDefault()}
      onDoubleClick={() => chooseSideWidth(0)}
      onKeyDown={key}
    />
    /* eslint-enable jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/prefer-tag-over-role */
  );
}
