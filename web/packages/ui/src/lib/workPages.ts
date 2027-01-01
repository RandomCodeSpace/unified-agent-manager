// The pages of the work column: one long list, or the settings of the conversation, in the place of its sections.
import { useSyncExternalStore } from 'react';

/** A page, and what of it a press asked for. */
export type WorkPage =
  /** `message`: the agents of that message ("start" before any). `agent`: this one is open. */
  | { kind: 'agents'; message?: string; agent?: string }
  | { kind: 'commands' }
  /** `turn`: what that turn did to the list, by its timing. */
  | { kind: 'todos'; turn?: string }
  /** `turn`: the asides of that message. */
  | { kind: 'asides'; turn?: string }
  | { kind: 'usage' }
  | { kind: 'setup' };

export const PAGE_TITLE: Record<WorkPage['kind'], string> = {
  agents: 'Agents',
  commands: 'Commands',
  todos: 'Todos',
  asides: 'Asides',
  usage: 'Context and usage',
  setup: 'Agent and MCP servers',
};

/** `n` counts the asks: a page that is asked for again starts anew at what was asked for. */
export interface OpenPage {
  to: WorkPage;
  n: number;
}

/** The page of one thread. It is no state of the thread, so a page that opens in an open column draws nothing else. */
export class WorkPages {
  private page: OpenPage | null = null;
  private asked = 0;
  private listeners = new Set<() => void>();
  readonly now = () => this.page;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  set(to: WorkPage | null) {
    if (!to && !this.page) return;
    this.page = to && { to, n: ++this.asked };
    this.listeners.forEach((listener) => listener());
  }
}

export const useWorkPage = (pages: WorkPages) => useSyncExternalStore(pages.subscribe, pages.now);
