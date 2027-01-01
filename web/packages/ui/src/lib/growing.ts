import type { Texts, TextSource } from '@nodaic/ui';
import { createContext, useContext } from 'react';
import type { Item } from '../api';
import { textId } from '../state/pageStore.ts';

/** The page's texts that grow, by `textId`; null where nothing streams, as in a test of one part. */
export const GrowingTexts = createContext<Pick<Texts, 'of'> | null>(null);

/** The text of an item: a source while it grows, so that a new word draws only the part that shows it. */
export function useItemText(item: Pick<Item, 'id' | 'agent_id' | 'text' | 'partial'>): string | TextSource {
  const texts = useContext(GrowingTexts);
  return texts && item.partial ? texts.of(textId(item.id, item.agent_id)) : (item.text ?? '');
}
