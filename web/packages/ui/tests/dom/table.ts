// How a test works Nodaic's table: its column menu, its late code and the size that the browser would tell it.
import { act, screen } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

type User = ReturnType<typeof userEvent.setup>;
type Scope = Pick<typeof screen, 'getByRole'>;

export const columnButton = (column: string) => `Sort and filter: ${column}`;
/** The words of the sort items depend on what the column holds. */
export const ascending = /^(Sort A to Z|Smallest first|Oldest first)$/;
export const descending = /^(Sort Z to A|Largest first|Newest first)$/;

/** The table's code comes after the plain table shows. */
export const ready = () => screen.findAllByRole('button', { name: /^Sort and filter: / });

export const open = (user: User, column: string, scope: Scope = screen) =>
  user.click(scope.getByRole('button', { name: columnButton(column) }));

export async function choose(user: User, column: string, choice: string | RegExp, scope: Scope = screen) {
  await open(user, column, scope);
  const sort = choice instanceof RegExp || choice === 'Original order';
  await user.click(screen.getByRole(sort ? 'menuitemradio' : 'menuitem', { name: choice }));
}

const observed = new Set<{ run: () => void }>();

/** happy-dom measures nothing: a test says when the browser would report a size. Call before the first table shows. */
export function stubResize() {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private targets = new Set<Element>();
      private readonly entry: { run: () => void };
      constructor(callback: ResizeObserverCallback) {
        this.entry = {
          run: () =>
            callback(
              [...this.targets].map((target) => ({ target }) as ResizeObserverEntry),
              this as unknown as ResizeObserver,
            ),
        };
        observed.add(this.entry);
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
}

export const resize = () => act(() => observed.forEach(({ run }) => run()));
