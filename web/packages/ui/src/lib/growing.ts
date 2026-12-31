import { createTexts, type Texts, type TextSource } from '@nodaic/ui';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import type { Item } from '../api';
import { initialState, type State } from '../state.ts';
import { createPageStore, textId, type PageStore } from '../state/pageStore.ts';

/** The page's texts that grow, by `textId`; null where nothing streams, as in a test of one part. */
export const GrowingTexts = createContext<Pick<Texts, 'of'> | null>(null);

/** The state of the page, and its texts that grow outside it. `init` makes the first state. */
export function usePageStore(init: (s: State) => State): {
  state: State;
  store: PageStore;
  dispatch: PageStore['dispatch'];
  texts: Texts;
} {
  const [{ store, texts }] = useState(() => {
    const texts = createTexts();
    return { store: createPageStore(init(initialState), texts), texts };
  });
  const [state, setState] = useState(store.shown);
  // Before the event stream opens (a later layout effect), so no frame is missed.
  useLayoutEffect(() => store.subscribe(setState), [store]);
  return { state, store, dispatch: store.dispatch, texts };
}

/** The text of an item: a source while it grows, so that a new word draws only the part that shows it. */
export function useItemText(item: Pick<Item, 'id' | 'agent_id' | 'text' | 'partial'>): string | TextSource {
  const texts = useContext(GrowingTexts);
  return texts && item.partial ? texts.of(textId(item.id, item.agent_id)) : (item.text ?? '');
}
