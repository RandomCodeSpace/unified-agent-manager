// The thread in the main pane while another one is on its way: it is drawn no more, and it stops asking the service.
import { act, render } from '@testing-library/react';
import { useRef, type ComponentProps } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionDetail, SessionSummary } from '../../src/api';
import { ThreadPane } from '../../src/components/app/ThreadPane';
import { DetailsProvider, useDetailAgent } from '../../src/components/Details';
import { Page } from '../../src/lib/page';
import { initialState } from '../../src/state';
import { createPageStore } from '../../src/state/pageStore';

const streams: { url: string; closed: boolean }[] = [];
beforeEach(() => {
  streams.length = 0;
  vi.stubGlobal(
    'EventSource',
    class {
      static readonly CLOSED = 2;
      readonly stream: (typeof streams)[number];
      constructor(url: string) {
        streams.push((this.stream = { url, closed: false }));
      }
      addEventListener() {}
      close() {
        this.stream.closed = true;
      }
    },
  );
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const summary = (id: string) => ({ id, project_id: 'p1', name: id, state: 'completed' }) as unknown as SessionSummary;
const detail = {
  ...summary('t1'),
  representation: 'compact-v1',
  epoch: 'e1',
  detail_stream: true,
  items: [],
  interactions: [],
  subagents: [],
} as unknown as SessionDetail;

test('the stream of an open subagent closes as another thread is chosen, and the thread that is left is not drawn', () => {
  const store = createPageStore(
    {
      ...initialState,
      loaded: true,
      connection: 'connected',
      sessions: ['t1', 't2'].map(summary),
      selectedId: 't1',
      detail,
    },
    { append: () => {}, set: () => {}, delete: () => {} },
  );
  let drawn = 0;
  function Subagent() {
    useDetailAgent('a1', true);
    return null;
  }
  function Task() {
    drawn++;
    return <Subagent />;
  }
  const none = () => {};
  function Pane() {
    const props = {
      views: { DetailsProvider, Task },
      live: { resetHistory: none, onSessionUpdate: none, onInteractionUpdate: none },
      onAuthLost: none,
      changes: { expanded: false, expand: none, cover: none },
      changesRequest: null,
      terminal: { terminalProject: null, toggleTerminal: none },
      leading: null,
      agentView: null,
      onSubagent: none,
      focusTask: useRef(null),
    } as unknown as ComponentProps<typeof ThreadPane>;
    return <ThreadPane {...props} />;
  }
  render(
    <Page value={store}>
      <Pane />
    </Page>,
  );
  act(() => vi.runOnlyPendingTimers());
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({ closed: false, url: expect.stringContaining('a1') });
  drawn = 0;
  act(() => store.dispatch({ type: 'select', id: 't2' }));
  expect(streams).toHaveLength(1);
  expect(streams[0].closed).toBe(true);
  expect(drawn).toBe(0);
});
