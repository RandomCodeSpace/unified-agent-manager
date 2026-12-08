import type { MindMapConcept } from '../../api';

export const MINDMAP_TABS = ['map', 'inbox', 'rules', 'timeline', 'runs'] as const;
export type MindMapTab = (typeof MINDMAP_TABS)[number];

export type MindMapResource = 'inbox' | 'rules' | 'runs' | 'activity';

/** What the map's side panel shows: one selected concept, or the results of an Ask. */
export type MindMapFocus = { concept: MindMapConcept } | { q: string; hits: MindMapConcept[] };

export interface MindMapToast {
  msg: string;
  actionLabel?: string;
  onAction?: () => void;
}
