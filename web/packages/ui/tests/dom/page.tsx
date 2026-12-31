import type { ReactNode } from 'react';
import { act } from '@testing-library/react';
import { Page } from '../../src/lib/page';
import { initialState, type State } from '../../src/state';
import type { PageStore } from '../../src/state/pageStore';

/** A page around one part, whose state the test sets: the part reads it as on the real page (lib/page.ts). */
export function pageOf(first: Partial<State>) {
  let state: State = { ...initialState, ...first };
  const readers = new Set<() => void>();
  const store: PageStore = {
    shown: () => state,
    now: () => state,
    dispatch: () => {},
    subscribe: (change) => {
      readers.add(change);
      return () => void readers.delete(change);
    },
  };
  const set = (patch: Partial<State>) =>
    act(() => {
      state = { ...state, ...patch };
      for (const read of readers) read();
    });
  const wrapper = ({ children }: Readonly<{ children: ReactNode }>) => <Page value={store}>{children}</Page>;
  return { set, wrapper };
}
