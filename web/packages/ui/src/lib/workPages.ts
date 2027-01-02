// The pages of the work column: one long list in the place of its sections. And the popup of the conversation, which
// opens beside what was pressed.
import { useSyncExternalStore } from 'react';

/** A page, and what of it a press asked for. */
export type WorkPage =
  /** `message`: the agents of that message ("start" before any). `agent`: this one is open. */
  | { kind: 'agents'; message?: string; agent?: string }
  | { kind: 'commands' }
  /** `turn`: what that turn did to the list, by its timing. */
  | { kind: 'todos'; turn?: string }
  /** `turn`: the asides of that message. */
  | { kind: 'asides'; turn?: string };

/** The tabs of the popup "Thread details". */
export type PopupTab = 'context' | 'usage' | 'agent' | 'servers';

/** The popup, at one of its tabs. */
export interface ThreadPopup {
  kind: 'details';
  /** Its first one, if the thread does not have this. */
  tab?: PopupTab;
}

/** The popup while it is open: what it stands beside, and what gets the focus back. */
export type OpenPopup = ThreadPopup & Readonly<{ anchor: HTMLElement | null; opener: HTMLElement | null }>;

export const POPUP_TITLE = 'Thread details';

export const PAGE_TITLE: Record<WorkPage['kind'], string> = {
  agents: 'Agents',
  commands: 'Commands',
  todos: 'Todos',
  asides: 'Asides',
};

/** `n` counts the asks: a page that is asked for again starts anew at what was asked for. */
export interface OpenPage<To = WorkPage> {
  to: To;
  n: number;
}

/** The page, or the popup, of one thread. It is no state of the thread, so one that opens draws nothing else. */
export class WorkPages<To = WorkPage> {
  private page: OpenPage<To> | null = null;
  private asked = 0;
  private listeners = new Set<() => void>();
  readonly now = () => this.page;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  set(to: To | null) {
    if (!to && !this.page) return;
    this.page = to && { to, n: ++this.asked };
    this.listeners.forEach((listener) => listener());
  }
}

export const useWorkPage = <To>(pages: WorkPages<To>) => useSyncExternalStore(pages.subscribe, pages.now);
