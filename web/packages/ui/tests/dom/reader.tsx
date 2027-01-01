// The conversation of a thread with the reads of its history, without the rest of the page.
import { useReducer, useRef } from 'react';
import { vi } from 'vitest';
import type { Item, SessionDetail } from '../../src/api';
import { useTaskHistory } from '../../src/components/task/useTaskHistory';
import { initialState, reducer } from '../../src/state';
import { Talk } from './talk';

export const message = (id: string): Item => ({ id, time: '', kind: 'user', text: id });

export function Reader({
  id = 'task',
  items,
  before = '',
  after,
  active = true,
  more,
}: Readonly<{
  id?: string;
  items: Item[];
  before?: string;
  after?: string;
  active?: boolean;
  more?: Partial<SessionDetail>;
}>) {
  const scrollerRef = useRef<HTMLElement>(null);
  const [state, dispatch] = useReducer(reducer, {
    ...initialState,
    selectedId: id,
    detail: {
      id,
      representation: 'compact-v1',
      history: 'loaded',
      history_before: before,
      history_after: after,
      items,
      interactions: [],
      subagents: [],
      ...more,
    } as unknown as SessionDetail,
  });
  const session = { ...state.detail!, history: more?.history ?? 'loaded' } as SessionDetail;
  const history = useTaskHistory({
    session,
    active,
    snapshotSeq: 0,
    historyGeneration: 0,
    historyRequest: state.historyRequest,
    dispatch,
    onHistoryReset: vi.fn(),
    onClearSince: vi.fn(),
  });
  return (
    <div
      data-testid="reader"
      data-history-after={session.history_after ?? ''}
      data-history-before={session.history_before ?? ''}
    >
      <output>{history.jump ? 'Away from the end' : 'At the end'}</output>
      <button type="button" onClick={history.scrollToBottom}>
        Jump to the end
      </button>
      <button type="button" onClick={() => void history.locate('target')}>
        Locate
      </button>
      <button
        type="button"
        onClick={() =>
          void history
            .jumpToMessage('target', { signal: new AbortController().signal })
            .then((ok) => ok && history.conversation.current?.show('target'))
        }
      >
        Go to message
      </button>
      <button
        type="button"
        onClick={() =>
          void history
            .jumpToMessage('here', { signal: new AbortController().signal })
            .then((ok) => ok && history.conversation.current?.show('here'))
        }
      >
        Go to the loaded one
      </button>
      <Talk
        control={history.conversation}
        scroller={scrollerRef}
        label="Conversation"
        memory={id}
        sessionId={id}
        items={session.items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        workdir="/w"
        older={history.older}
        newer={history.newer}
        onAtEndChange={history.onAtEndChange}
        onLatest={session.history_after ? history.scrollToBottom : undefined}
        seeking={history.seeking ? 'Loading earlier messages…' : undefined}
      />
      <p>{history.locateError}</p>
    </div>
  );
}
