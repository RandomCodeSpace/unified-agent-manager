// The history window's spacers: rows that leave the window keep the height they had on screen.
import { render } from '@testing-library/react';
import { createRef } from 'react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { HistoryAnchor } from '../../src/components/HistoryAnchor';

/** Lays rows out from their `data-top` and `data-h`, and the window down to its lowest row. */
function layout() {
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.top) return new DOMRect(0, Number(this.dataset.top), 800, Number(this.dataset.h));
    if (this.hasAttribute('data-history-window')) {
      const rows = [...this.querySelectorAll<HTMLElement>('[data-top]')];
      return new DOMRect(0, 0, 800, Math.max(0, ...rows.map((r) => Number(r.dataset.top) + Number(r.dataset.h))));
    }
    return new DOMRect(0, 0, 800, 600);
  });
  onTestFinished(() => rect.mockRestore());
}

function Rows({ rows }: Readonly<{ rows: [string, number, number][] }>) {
  return rows.map(([id, top, h]) => (
    <div key={id} data-history-anchor={id} data-top={top} data-h={h}>
      {id}
    </div>
  ));
}

test('a row dropped below the window keeps its own height when the last kept row folds away', () => {
  layout();
  const scroller = createRef<HTMLDivElement>();
  const view = (ids: string[], rows: [string, number, number][]) => (
    <div ref={scroller}>
      <HistoryAnchor
        scroller={scroller}
        firstItem={ids[0]}
        lastItem={ids.at(-1)}
        itemIds={ids}
        knownIds={['x', 'a', 'b', 'c']}
      >
        <Rows rows={rows} />
      </HistoryAnchor>
    </div>
  );
  const { rerender } = render(
    view(
      ['a', 'b', 'c'],
      [
        ['a', 0, 100],
        ['b', 100, 100],
        ['c', 200, 1000],
      ],
    ),
  );
  // An older page arrives: c leaves the window, and b no longer renders as a row of its own.
  rerender(
    view(
      ['x', 'a', 'b'],
      [
        ['x', 0, 100],
        ['a', 100, 100],
      ],
    ),
  );
  expect(document.querySelector<HTMLElement>('[data-history-bottom-spacer]')!.style.height).toBe('1000px');
});

test('items that arrive past an unchanged window do not scan its rows; a removed item still does', () => {
  layout();
  const scroller = createRef<HTMLDivElement>();
  const rows: [string, number, number][] = [
    ['a', 0, 100],
    ['b', 100, 100],
  ];
  const view = (known: string[]) => (
    <div ref={scroller}>
      <HistoryAnchor scroller={scroller} firstItem="a" lastItem="b" itemIds={['a', 'b']} knownIds={known}>
        <Rows rows={rows} />
      </HistoryAnchor>
    </div>
  );
  const { rerender } = render(view(['a', 'b', 'c']));
  const scan = vi.spyOn(scroller.current!, 'querySelectorAll');
  // A turn adds items below the window the reader has scrolled up to.
  rerender(view(['a', 'b', 'c', 'd']));
  rerender(view(['a', 'b', 'c', 'd', 'e']));
  expect(scan).not.toHaveBeenCalled();
  // An item leaves the index: the window anchors again.
  rerender(view(['a', 'b', 'e']));
  expect(scan).toHaveBeenCalled();
});
