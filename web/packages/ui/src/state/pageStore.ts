// The state of the page, outside React. The reducer (state.ts) stays pure and gets every frame. What it makes is shown to
// React only when something else than a growing text changed: the words of an answer, a thought or an output go to `texts`,
// and only the part that shows this one text draws them, at the pace of Nodaic.

import type { Item, SessionDetail, UpdateData } from '../api';
import { reducer, type Action, type Frame, type State } from '../state.ts';

/** What the store needs of Nodaic's `createTexts`. */
export interface GrowingTexts {
  append: (id: string, part: string) => void;
  set: (id: string, text: string) => void;
  delete: (id: string) => void;
}

export interface PageStore {
  /** What React shows. It is the same object while only texts grow. */
  shown: () => State;
  /** Everything that came, with each text to its last word. */
  now: () => State;
  dispatch: (action: Action) => void;
  /** Calls `change` each time that `shown` is new. Returns how to stop. */
  subscribe: (change: () => void) => () => void;
}

/** The name of the text of an item in `texts`. A subagent's items have names of their own. */
export const textId = (itemId: string, agentId = '') => (agentId ? `${agentId}/${itemId}` : itemId);

type TextFrame = Frame<'delta' | 'tool_output'>;
const isText = (frame: UpdateData): frame is TextFrame => frame.name === 'delta' || frame.name === 'tool_output';

type Items = readonly Item[] | undefined;
/** The lists that can hold a growing item: the transcript on screen, or that of a subagent. */
const listsOf = (state: State, agentId?: string): Items[] =>
  agentId ? [state.agents[agentId]?.items] : [state.detail?.items, state.detail?.recent_items];

function itemOf(state: State, { item_id, agent_id }: TextFrame): Item | undefined {
  for (const items of listsOf(state, agent_id)) {
    // It is nearly always the last one.
    for (let i = (items?.length ?? 0) - 1; i >= 0; i--) if (items![i].id === item_id) return items![i];
  }
}

/** The page draws the start of a text and a way to the rest when it is longer than this (Details, HELD_PREVIEW). */
const PREVIEW = 64 << 10;
const isLong = (item: Item) => (item.text?.length ?? 0) > PREVIEW;

/** The parts of the state that a text frame may change without a part of the page that has to know it. */
const ONLY_COUNTS = new Set<keyof State>([
  'detail',
  'agents',
  'detailSeq',
  'itemSeq',
  'historyItemSeq',
  'bodyVersions',
]);

/**
 * Whether these frames changed nothing in what React shows but the length of texts that it shows already: each text had
 * words before, so its place is on the page, and nothing else of the state is new.
 */
function onlyGrew(shown: State, next: State, frames: readonly UpdateData[]): boolean {
  if (shown.historyRequest || !frames.every(isText)) return false;
  for (const key of Object.keys(next) as (keyof State)[])
    if (next[key] !== shown[key] && !ONLY_COUNTS.has(key)) return false;
  return frames.every((frame) => {
    const lists = listsOf(next, frame.agent_id);
    // An older item left the window to make room.
    if (listsOf(shown, frame.agent_id).some((items, i) => items?.length !== lists[i]?.length)) return false;
    const before = itemOf(shown, frame);
    const after = itemOf(next, frame);
    // An item that is not on the page changes nothing on it.
    if (!before || !after) return !before && !after;
    const growing = frame.name === 'delta' && !!before.partial && before.kind === after.kind;
    return growing && !!before.text?.trim() && isLong(before) === isLong(after);
  });
}

/**
 * The page as the thread `id` sees it: as it was when the thread was last here, while another one is on screen and until
 * its own detail came. A pane that stays ready for it draws nothing then. What a press reads or sends (`now`, `dispatch`)
 * is the page's own.
 */
export function pageOfThread(store: PageStore, id: string): PageStore {
  let last = store.shown();
  return {
    ...store,
    shown: () => {
      const page = store.shown();
      if (page.detail?.id === id) last = page;
      return last;
    },
  };
}

/** The page as it is now, for a part that rests: nothing that comes later reaches it. What a press sends is the page's own. */
export function pageAtRest(store: PageStore): PageStore {
  const last = store.shown();
  return { ...store, shown: () => last, subscribe: () => () => {} };
}

export function createPageStore(first: State, texts: GrowingTexts): PageStore {
  let state = first;
  let shown = first;
  const listeners = new Set<() => void>();
  /** The texts that grow now, as `texts` has them. */
  const known = new Map<string, string>();

  /** Gives `texts` what came for one item: only the new part, when it has the rest. */
  function tell(id: string, text: string) {
    const has = known.get(id);
    if (has === text) return;
    if (has !== undefined && text.startsWith(has)) texts.append(id, text.slice(has.length));
    else texts.set(id, text);
    known.set(id, text);
  }

  /** The items that grow in what came now, and the end of those that grew before. */
  function follow(detail: SessionDetail | null) {
    const growing = new Set<string>();
    const look = (items: Items, agentId?: string) => {
      for (const item of items ?? []) {
        if (!item.partial) continue;
        const id = textId(item.id, agentId);
        growing.add(id);
        tell(id, item.text ?? '');
      }
    };
    look(detail?.items);
    if (detail?.recent_items !== detail?.items) look(detail?.recent_items);
    for (const [agentId, agent] of Object.entries(state.agents)) look(agent.items, agentId);
    for (const id of known.keys()) {
      if (growing.has(id)) continue;
      known.delete(id);
      // The item itself has the whole text now, and React gives it to the part that showed this one.
      texts.delete(id);
    }
  }

  return {
    shown: () => shown,
    now: () => state,
    subscribe: (change) => {
      listeners.add(change);
      return () => void listeners.delete(change);
    },
    dispatch: (action) => {
      const next = reducer(state, action);
      if (next === state) return;
      state = next;
      if (action.type === 'updates' && onlyGrew(shown, next, action.data)) {
        for (const frame of action.data as TextFrame[]) {
          const item = itemOf(next, frame);
          if (item?.partial) tell(textId(item.id, frame.agent_id), item.text ?? '');
        }
        return;
      }
      // The words that wait come with the item that ends them, in one picture.
      follow(next.detail);
      shown = next;
      for (const change of listeners) change();
    },
  };
}
