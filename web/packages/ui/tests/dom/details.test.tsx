import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { ApiClient, Item, SessionDetail } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { DetailsProvider, useItemBody } from '../../src/components/Details';
import * as mockData from '../../src/mock/data';
import { actionsOf, openDetails, openerOf, stepCalled, stepsIn } from './details';
import { renderApp, sidebar } from './render';
import { OneTurn } from './talk';

/** The button of the turn's one step, once the steps are open. */
const theStep = () => {
  openDetails();
  return openerOf(stepsIn()[0]) as HTMLButtonElement;
};

/** A detail stream the test feeds frames into. */
class FakeEventSource {
  static CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (event: { data: string }) => void>();
  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    this.listeners.set(name, listener);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
  emit(name: string, data: object) {
    act(() => this.listeners.get(name)?.({ data: JSON.stringify(data) }));
  }
}

const session = {
  id: 's1',
  epoch: 'e1',
  representation: 'compact-v1',
  detail_stream: true,
  items: [],
  interactions: [],
  subagents: [],
  history_truncated: false,
  last_submission: null,
} as unknown as SessionDetail;
const row: Item = {
  id: 'tool',
  kind: 'tool',
  time: '2026-10-08T10:00:00Z',
  compact: { has_text: false },
  tool: { name: 'bash', status: 'running', has_input: true, has_output: true },
};
const fakeApi = {
  detailEventsUrl: () => '/api/events/detail',
  auth: async () => ({ authenticated: true }),
  receipts: () => new Promise(() => {}),
} as unknown as ApiClient;
const versions = {};

test('tool progress remains visible with an unloaded body and requests no body', async () => {
  const saved = window.EventSource;
  window.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.opened = [];
  try {
    render(
      <ApiContext.Provider value={fakeApi}>
        <DetailsProvider session={session} active generation={0} versions={versions} onAuthLost={() => {}}>
          <OneTurn items={[{ ...row, tool: { ...row.tool!, progress: 'Waiting for file' } }]} live />
        </DetailsProvider>
      </ApiContext.Provider>,
    );
    openDetails();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('Waiting for file')).toBeTruthy();
    expect(FakeEventSource.opened).toHaveLength(0);
  } finally {
    window.EventSource = saved;
  }
});

function Body() {
  const { body } = useItemBody(row, true);
  return <p data-testid="body">{`${body?.status}:${body?.item?.tool?.output ?? ''}`}</p>;
}

function Harness() {
  return (
    <ApiContext.Provider value={fakeApi}>
      <DetailsProvider session={session} active generation={0} versions={versions} onAuthLost={() => {}}>
        <Body />
      </DetailsProvider>
    </ApiContext.Provider>
  );
}

// The App re-renders the provider on every frame of the main stream. A running command's
// expanded body must stay loaded through that, not fall back to "Details load as you scroll here…".
test('a registered running body stays loaded across a provider re-render after a body_output frame', async () => {
  const saved = window.EventSource;
  window.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.opened = [];
  try {
    const view = render(<Harness />);
    await waitFor(() => expect(FakeEventSource.opened.length).toBe(1));
    const stream = FakeEventSource.opened[0];
    const frame = { epoch: 'e1', session_id: 's1', agent_id: '' };
    stream.emit('body', {
      ...frame,
      seq: 5,
      item: { ...row, compact: undefined, tool: { name: 'bash', status: 'running', input: 'seq 3', output: '1\n' } },
    });
    stream.emit('body_output', { ...frame, seq: 6, item_id: 'tool', kind: 'tool', text: '2\n' });
    // The stream can deliver several chunks between two paints.
    stream.emit('body_output', { ...frame, seq: 7, item_id: 'tool', kind: 'tool', text: '3\n' });
    expect(screen.getByTestId('body').textContent).toBe('loaded:1\n');
    await waitFor(() => expect(screen.getByTestId('body').textContent).toBe('loaded:1\n2\n3\n'));
    view.rerender(<Harness />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    stream.emit('body_output', { ...frame, seq: 8, item_id: 'tool', kind: 'tool', text: '4\n' });
    stream.emit('body_current', { ...frame, seq: 9, item_id: 'tool' });
    expect(screen.getByTestId('body').textContent).toBe('loaded:1\n2\n3\n4\n');
    expect(FakeEventSource.opened.length).toBe(1);
  } finally {
    window.EventSource = saved;
  }
});

// A closed step has its body out of the page at once: it must not turn into a loading notice on the way.
test('a closing compact tool row lets its body go without a loading notice', async () => {
  const saved = window.EventSource;
  window.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.opened = [];
  sessionStorage.clear();
  try {
    const done: Item = { ...row, tool: { ...row.tool!, status: 'completed' } };
    const { container } = render(
      <ApiContext.Provider value={fakeApi}>
        <DetailsProvider session={session} active generation={0} versions={versions} onAuthLost={() => {}}>
          <OneTurn items={[done]} />
        </DetailsProvider>
      </ApiContext.Provider>,
    );
    const toggle = theStep();
    act(() => toggle.click());
    await waitFor(() => expect(FakeEventSource.opened.length).toBe(1));
    FakeEventSource.opened[0].emit('body', {
      epoch: 'e1',
      session_id: 's1',
      agent_id: '',
      seq: 5,
      item: {
        ...done,
        compact: undefined,
        tool: { name: 'bash', status: 'completed', input: 'echo kept', output: 'kept-output' },
      },
    });
    expect(container.textContent).toContain('kept-output');
    act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Details load as you scroll here…');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(container.textContent).not.toContain('kept-output');
  } finally {
    window.EventSource = saved;
  }
});

// A closed thought reads nothing, so it says nothing about loading: the notice belongs to a body
// on its way, as for a subagent's Result.
test('a closed compact thought shows no loading notice and opens no detail stream', async () => {
  const saved = window.EventSource;
  window.EventSource = FakeEventSource as unknown as typeof EventSource;
  FakeEventSource.opened = [];
  sessionStorage.clear();
  try {
    const thought: Item = {
      id: 'think',
      kind: 'reasoning',
      time: '2026-10-08T10:00:00Z',
      compact: { has_text: false, has_reasoning: true },
    };
    const { container } = render(
      <ApiContext.Provider value={fakeApi}>
        <DetailsProvider session={session} active generation={0} versions={versions} onAuthLost={() => {}}>
          <OneTurn items={[thought]} />
        </DetailsProvider>
      </ApiContext.Provider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(theStep().getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).not.toContain('Details load as you scroll here…');
    expect(FakeEventSource.opened).toHaveLength(0);
  } finally {
    window.EventSource = saved;
  }
});

// An open step whose body cannot load because the connection is lost says so; a cached copy shown
// during a Thread switch, also inactive, keeps the scroll wording.
test.each([
  [true, 'Details load when the connection returns…', 'Details load as you scroll here…'],
  [false, 'Details load as you scroll here…', 'Details load when the connection returns…'],
])(
  'an open step on an inactive pane, connection lost %s, says when it loads',
  async (connectionLost, shown, hidden) => {
    const saved = window.EventSource;
    window.EventSource = FakeEventSource as unknown as typeof EventSource;
    FakeEventSource.opened = [];
    sessionStorage.clear();
    try {
      const done: Item = { ...row, tool: { ...row.tool!, status: 'completed' } };
      const { container } = render(
        <ApiContext.Provider value={fakeApi}>
          <DetailsProvider
            session={session}
            active={false}
            connectionLost={connectionLost}
            generation={0}
            versions={versions}
            onAuthLost={() => {}}
          >
            <OneTurn items={[done]} />
          </DetailsProvider>
        </ApiContext.Provider>,
      );
      const step = theStep();
      act(() => step.click());
      expect(await screen.findByText(shown)).toBeTruthy();
      expect(container.textContent).not.toContain(hidden);
      expect(FakeEventSource.opened).toHaveLength(0);
    } finally {
      window.EventSource = saved;
    }
  },
);

// The app keys that wording on its connection: lost (reconnecting or offline) says so, while an ordinary
// Thread switch, also inactive and 'connecting', keeps the scroll wording.
const CONNECTION_TEXT = 'Details load when the connection returns…';
const SCROLL_TEXT = 'Details load as you scroll here…';
/** The end line of the Thread's last turn, which holds the added step: its details button. */
const lastDetails = () => openerOf([...document.querySelectorAll('.nd-talk-turn')].at(-1)!);
function appWithStep() {
  const original = mockData.seed;
  const seed = vi.spyOn(mockData, 'seed').mockImplementation(() => {
    const state = original();
    const task = state.tasks.find((t) => t.id === 't3')!;
    Object.assign(task, { representation: 'compact-v1', detail_stream: true });
    task.items = [
      ...task.items,
      {
        id: 'unloaded-step',
        kind: 'tool',
        time: new Date().toISOString(),
        compact: { has_text: false },
        tool: {
          name: 'bash',
          title: 'Check the unloaded step',
          status: 'completed',
          has_input: true,
          has_output: true,
        },
      },
    ];
    return state;
  });
  onTestFinished(() => seed.mockRestore());
  const view = renderApp('#task=t3');
  const openStep = () => {
    act(() => lastDetails().click());
    const step = openerOf(stepCalled('Ran Check the unloaded step')!);
    act(() => step.click());
  };
  return { ...view, openStep };
}
const shownThread = () => document.querySelector<HTMLElement>('main h1')?.textContent;

test('in the app, an unloaded step opened while the connection is lost says it loads when it returns', async () => {
  const { openStep } = appWithStep();
  await waitFor(() => expect(shownThread()).toBe('Doctor: add terminal line'));
  await waitFor(() => expect(lastDetails()).toBeTruthy());
  // The reconnect never answers, so the connection stays lost.
  window.EventSource = Object.assign(
    function Held() {
      return Object.assign(new EventTarget(), { readyState: 0, onopen: null, onerror: null, close() {} });
    },
    { CONNECTING: 0, OPEN: 1, CLOSED: 2 },
  ) as unknown as typeof EventSource;
  act(() => window.dispatchEvent(new Event('offline')));
  openStep();
  expect(await screen.findByText(CONNECTION_TEXT)).toBeTruthy();
  expect(screen.queryByText(SCROLL_TEXT)).toBeNull();
});

test('in the app, an unloaded step on the cached copy shown during a Thread switch keeps the scroll wording', async () => {
  const { user, openStep } = appWithStep();
  await waitFor(() => expect(shownThread()).toBe('Doctor: add terminal line'));
  await waitFor(() => expect(lastDetails()).toBeTruthy());
  await user.click(
    (await sidebar()).getByRole('button', { name: /^Fix re-attach redraw regression.*unified-agent-manager/ }),
  );
  await waitFor(() => expect(shownThread()).toBe('Fix re-attach redraw regression'));
  // The move back to t3 is never confirmed: its cached copy stays on screen while the page connects.
  const served = window.fetch;
  window.fetch = (input, init) =>
    String(input instanceof Request ? input.url : input).includes('/api/events/watch')
      ? new Promise<Response>(() => {})
      : served(input, init);
  await user.click((await sidebar()).getByRole('button', { name: /^Doctor: add terminal line/ }));
  await waitFor(() => expect(shownThread()).toBe('Doctor: add terminal line'));
  openStep();
  expect(await screen.findByText(SCROLL_TEXT)).toBeTruthy();
  expect(screen.queryByText(CONNECTION_TEXT)).toBeNull();
});

test('a folded message can also load the rest of its text from the service', async () => {
  const text = 'a'.repeat(10000);
  const message: Item = { id: 'long', time: row.time, kind: 'user', clipped: true, text };
  const itemBody = vi.fn(async () => ({
    session_id: session.id,
    epoch: session.epoch,
    item: { ...message, text: text + ' Last words.', clipped: false },
  }));
  const api = { ...fakeApi, itemBody } as unknown as ApiClient;
  const view = render(
    <ApiContext value={api}>
      <DetailsProvider session={session} active generation={0} versions={{}} onAuthLost={() => {}}>
        <OneTurn sessionId={session.id} items={[message]} />
      </DetailsProvider>
    </ApiContext>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  await screen.findByRole('button', { name: 'Show less' });
  expect(itemBody).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  await waitFor(() => expect(view.container.textContent).toContain('Last words.'));
  expect(itemBody).toHaveBeenCalledTimes(1);
});

test('a failed read for Copy reports the error to the reader', async () => {
  const message: Item = { id: 'short', time: row.time, kind: 'user', clipped: true, text: 'First words.' };
  const itemBody = vi.fn().mockRejectedValue(new Error('The record is gone.'));
  const api = { ...fakeApi, itemBody } as unknown as ApiClient;
  const view = render(
    <ApiContext value={api}>
      <DetailsProvider session={session} active generation={0} versions={{}} onAuthLost={() => {}}>
        <OneTurn sessionId={session.id} items={[message]} />
      </DetailsProvider>
    </ApiContext>,
  );
  const menu = await actionsOf(view.container.querySelector('[data-id="short"]')!);
  fireEvent.click(menu.getByRole('menuitem', { name: 'Copy message' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The record is gone.'));
  expect(itemBody).toHaveBeenCalledTimes(1);
});
