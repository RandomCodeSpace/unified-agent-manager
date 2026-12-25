// When the LLM is engaged and when work runs locally: the open Thread's phase as its live line (r13 A; the transcript
// draws it), background work that ended on the count line, and
// the counts of model calls in flight across the service (the sidebar's Usage and AI button shows them:
// sidebar-foot.test.tsx). Mock: t1 runs a tool locally, t8 waits on the model with one subagent, t6 waits on you, t7
// compacts, and t22's audits run on after its turn ended.
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Item, Phase, SessionDetail, SnapshotData } from '../../src/api';
import { CountLine, liveClock, liveLine, statusLine } from '../../src/components/StatusLine';
import { liveNow } from '../../src/components/transcript/liveLine';
import { initialState, reducer } from '../../src/state';
import { openTask } from './render';

afterEach(() => vi.useRealTimers());

const NOW = Date.parse('2026-10-17T12:00:00Z');
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();
const task = (phase: Phase | undefined, extra: Partial<SessionDetail> = {}) =>
  ({
    id: 't',
    state: 'working',
    items: [],
    interactions: [],
    subagents: [],
    turn_activity: { todos: { known: false }, phase },
    ...extra,
  }) as unknown as SessionDetail;
const tool = (id: string, name: string, status = 'running', extra: Partial<Item['tool']> = {}) =>
  ({ id, kind: 'tool', time: ago(3), tool: { name, status, ...extra } }) as unknown as Item;

/** The count line's exceptional words as drawn, or null with none. */
const shown = () => document.querySelector('[data-count-line] [aria-hidden="true"]')?.textContent ?? null;

describe('the live line', () => {
  test('each phase in words, with one mark: model work breathes, local work turns, you and subagents are still', () => {
    const thought = { id: 'r', kind: 'reasoning', time: ago(10) } as Item;
    expect(liveLine(task({ kind: 'model', since: ago(12), calls: 1 }, { items: [thought] }), false)).toEqual({
      mark: 'dot',
      phase: 'Thinking',
      since: ago(12),
    });
    const writing = task(
      { kind: 'model', since: ago(5), calls: 1 },
      {
        items: [{ id: 'a', kind: 'assistant', time: ago(2) } as Item],
        turn_timings: [
          { id: 'x', state: 'working', started_at: ago(60), output_tokens: 520, generation_ms: 10_000 },
        ] as SessionDetail['turn_timings'],
      },
    );
    // Its clock counts from the model call, as the other phases' do, not from the turn's start.
    expect(liveLine(writing, false)).toEqual({
      mark: 'dot',
      phase: 'Writing the reply',
      since: ago(5),
      detail: '52 tok/s',
    });
    // A newest item from before this call began is the last call's: nothing back yet is a wait.
    expect(
      liveLine(
        task(
          { kind: 'model', since: ago(64), calls: 1 },
          { items: [{ id: 'a', kind: 'assistant', time: ago(90) } as Item] },
        ),
        false,
      ),
    ).toEqual({ mark: 'wait', phase: 'Waiting for the model', since: ago(64) });
    const call = tool('c', 'bash', 'running', {
      tail: [{ text: 'ok' }, { text: '=== RUN   TestRedrawReplaysFocusEvents' }],
    });
    const command = task(
      { kind: 'local', since: ago(41), tool: 'bash', detail: 'go test ./internal/vterm/...' },
      { items: [call] },
    );
    expect(liveLine(command, false)).toEqual({
      mark: 'ring',
      phase: 'Running tests go test ./internal/vterm/...',
      since: ago(41),
    });
    const reads = task(
      { kind: 'local', since: ago(2), tool: 'view', detail: 'redraw_test.go' },
      { items: [tool('1', 'view'), tool('2', 'view'), tool('3', 'view', 'pending')] },
    );
    expect(liveLine(reads, false)?.phase).toBe('Reading 3 files');
    expect(
      liveLine(
        task({ kind: 'local', since: ago(2), tool: 'view', detail: 'redraw_test.go' }, { items: [tool('1', 'view')] }),
        false,
      )?.phase,
    ).toBe('Reading redraw_test.go');
    const you = task(
      { kind: 'waiting', since: ago(72), detail: 'approve bash' },
      {
        state: 'awaiting_permission',
        interactions: [
          {
            id: 'p',
            kind: 'permission',
            title: 'Run shell command',
            detail: 'rm -rf build/',
            state: 'pending',
            time: ago(72),
          },
        ] as SessionDetail['interactions'],
      },
    );
    // The permission card says what is asked and the header which kind waits: the line keeps the wait's clock, never
    // the tool, and does not repeat the kind (V2-07).
    expect(liveLine(you, false)).toEqual({
      mark: 'you',
      phase: 'Waiting on you',
      since: ago(72),
    });
    // Allowed, the thread works again: a waiting phase the service has not replaced yet says nothing more.
    const allowed = {
      ...you,
      state: 'working',
      interactions: you.interactions.map((i) => ({ ...i, state: 'answered' as const })),
    } as SessionDetail;
    expect(liveLine(allowed, false)).toBeNull();
    expect(liveNow(allowed, false)).toMatchObject({ verb: 'Thinking', tone: 'activity' });
    // While the thread still waits (a plan review), it does.
    expect(liveLine({ ...allowed, state: 'awaiting_answer' }, false)?.phase).toBe('Needs answer');
    // A subagent's question waits on you while the main agent works: the line names who asks, not Working.
    const sub = task({ kind: 'model', since: ago(5), calls: 1, subagents: 1 }, {
      state: 'working',
      subagents: [{ id: 'sa', name: 'sales-region', label: 'Sales region analysis', status: 'running' }],
      interactions: [
        {
          id: 'q',
          kind: 'question',
          title: 'Question from Copilot',
          agent_id: 'sa',
          questions: [{ text: 'Which region?', custom: true }],
          state: 'pending',
          time: ago(22),
        },
      ] as SessionDetail['interactions'],
    } as Partial<SessionDetail>);
    expect(liveLine(sub, false)).toEqual({
      mark: 'you',
      phase: 'Waiting on you',
      detail: 'Sales region analysis asks',
      since: ago(22),
    });
    // A read of a background shell counts from the shell's start, as the shell's own row does.
    const read = tool('r', 'read_bash', 'running', { shell_id: '3' });
    const shell = task(
      { kind: 'local', since: ago(45), tool: 'read_bash', detail: '3' },
      {
        items: [read],
        background_tasks: {
          known: true,
          tasks: [{ id: '3', command: 'npm test', status: 'running', started_at: ago(184) }],
        },
      },
    );
    expect(liveLine(shell, false)).toEqual({ mark: 'ring', phase: 'Running read_bash 3', since: ago(184) });
    const agents = task(
      { kind: 'model', since: ago(5), calls: 3, subagents: 3 },
      {
        subagents: [
          { id: 'a', status: 'running' },
          { id: 'b', status: 'running' },
          { id: 'c', status: 'running' },
          { id: 'd', status: 'completed' },
        ] as SessionDetail['subagents'],
      },
    );
    expect(liveLine(agents, false)).toEqual({ mark: 'subagents', phase: 'Waiting on 3 subagents' });
    // A background command running beside them is said too; an ended one is not.
    const shells: SessionDetail['background_tasks'] = {
      known: true,
      tasks: [
        { id: 'x', command: 'sleep 60', status: 'running' },
        { id: 'y', command: 'true', status: 'completed' },
      ],
    };
    expect(liveLine({ ...agents, background_tasks: shells }, false)).toEqual({
      mark: 'subagents',
      phase: 'Waiting on 3 subagents · 1 command running',
    });
    expect(liveLine(task({ kind: 'model', by: 'compaction', since: ago(18), calls: 1 }), false)).toEqual({
      mark: 'dot',
      phase: 'Compacting the conversation',
      since: ago(18),
    });
    // Nothing holds: no live line, so the slot's "Now:" or the intent comes back.
    expect(liveLine(task(undefined), false)).toBeNull();
  });

  test("a subagent's tool mid-turn (a plain local phase) is not the main agent's: with only its task call running, the main agent waits on it", () => {
    const subagents = [{ id: 'a', status: 'running' }] as SessionDetail['subagents'];
    const session = task(
      { kind: 'local', since: ago(41), tool: 'bash', detail: 'go test ./...' },
      { subagents, items: [tool('t', 'task', 'running'), { ...tool('c', 'bash'), agent_id: 'a' } as Item] },
    );
    expect(liveLine(session, false)).toEqual({ mark: 'subagents', phase: 'Waiting on 1 subagent' });
    // A running call of the main agent's own is its work.
    expect(liveLine({ ...session, items: [...session.items, tool('m', 'bash')] }, false)?.phase).toBe(
      'Running tests go test ./...',
    );
  });

  test('the clock reads seconds, then minutes and seconds, then hours and minutes', () => {
    expect([
      liveClock(0),
      liveClock(41_999),
      liveClock(64_000),
      liveClock(605_000),
      liveClock(3_729_000),
      liveClock(-5),
    ]).toEqual(['0s', '41s', '1m 04s', '10m 05s', '1h 02m', '0s']);
  });

  test("the branch sits on the composer's control row with no phase block and no time split (Tools > Usage has it)", async () => {
    await openTask('t1');
    await waitFor(() => expect(document.querySelector('[data-composer-foot] [data-place]')).not.toBeNull());
    expect(document.querySelector('[aria-label^="Time in this thread"]')).toBeNull();
    expect(document.querySelector('[data-phase]')).toBeNull();
    const foot = document.querySelector('[data-composer-foot]')!;
    expect(foot.closest('[class*="@container/toolbar"]')!.querySelector('[aria-label="Stop turn"]')).not.toBeNull();
    expect(foot.textContent).not.toContain('Current branch');
    expect(foot.textContent).not.toContain('Local');
    expect(foot.textContent).not.toContain('Files');
    const place = foot.querySelector('[data-place]')!;
    expect(foot.firstElementChild!.contains(place)).toBe(true);
  });
});

describe('background work once the turn ended', () => {
  const idle = (extra: Partial<SessionDetail>) => task(undefined, { state: 'completed', ...extra });
  const scout = [{ id: 'a', name: 'scout', status: 'running', started_at: ago(31) }] as SessionDetail['subagents'];
  const watcher = {
    id: 'x',
    description: 'Build watcher',
    command: 'make watch',
    status: 'running',
    started_at: ago(61),
  };
  const commands = (...tasks: NonNullable<SessionDetail['background_tasks']>['tasks']) => ({ known: true, tasks });
  const drawn = (session: SessionDetail, left: boolean) => (
    <CountLine
      line={statusLine(session, left, false)}
      session={session}
      counts={{}}
      showCounts
      hidden={false}
      jump={false}
      onJump={() => {}}
      onOpen={() => {}}
    />
  );

  test('the live line names what the turn left running: nothing waits on it', () => {
    expect(liveLine(idle({ subagents: scout, background_tasks: commands(watcher) }), false)).toEqual({
      mark: 'subagents',
      phase: 'In the background: 1 subagent · 1 command',
      since: scout[0].started_at,
    });
    // The clock is the longest one's, whatever zone the times are written in.
    const at = (id: string, started_at?: string) => ({ ...scout[0], id, started_at });
    const zones = [at('a', '2026-12-24T11:20:00Z'), at('b', '2026-12-24T06:25:00-05:00'), at('c', ''), at('d')];
    expect(liveLine(idle({ subagents: zones }), false)?.since).toBe('2026-12-24T11:20:00Z');
    expect(liveLine(idle({ background_tasks: commands(watcher) }), false)?.phase).toBe('In the background: 1 command');
    // A shell its agent waits on is no background command, and an ended one is not running.
    expect(liveLine(idle({ background_tasks: commands({ ...watcher, sync: true }) }), false)).toBeNull();
    expect(liveLine(idle({ background_tasks: commands({ ...watcher, status: 'completed' }) }), false)).toBeNull();
    // Mid-turn the main agent does wait on its subagents.
    const turn = task({ kind: 'model', since: ago(5), calls: 1, subagents: 1 }, { subagents: scout });
    expect(liveLine(turn, false)?.phase).toBe('Waiting on 1 subagent');
  });

  test('work that ends in the background is said on the count line, until the next message of the owner', () => {
    const running = idle({ background_tasks: commands(watcher) });
    const view = render(drawn(running, true));
    // While it runs the transcript says so: the count line says nothing.
    expect(shown()).toBeNull();
    // The provider reports no exit code: a completed command "ended".
    const done = idle({ background_tasks: commands({ ...watcher, status: 'completed', ended_at: ago(0) }) });
    view.rerender(drawn(done, false));
    expect(shown()).toBe('Build watcher ended·1m 1s');
    expect(screen.getByText('Build watcher ended, took 1m 1s', { selector: '.sr-only' })).toBeTruthy();
    // The turn Copilot starts by itself to report it has nothing exceptional to say: the line keeps it.
    view.rerender(drawn({ ...done, state: 'working' }, true));
    expect(shown()).toBe('Build watcher ended·1m 1s');
    view.rerender(drawn(done, false));
    expect(shown()).toBe('Build watcher ended·1m 1s');
    // Once that turn has ended, after the work did, the line clears.
    const reported = {
      ...done,
      turn_timings: [{ id: 'report', state: 'completed', started_at: ago(0), ended_at: ago(-1) }],
    } as SessionDetail;
    view.rerender(drawn(reported, false));
    expect(shown()).toBeNull();
    view.rerender(drawn(done, false));
    // The owner's next message ends it.
    const asked = { ...done, items: [{ id: 'u2', kind: 'user', time: ago(0), text: 'thanks' } as Item] };
    view.rerender(drawn({ ...asked, state: 'working' }, true));
    view.rerender(drawn(asked, false));
    expect(shown()).toBeNull();
  });

  test('a subagent that ends between turns says how: finished, failed or stopped; nothing for one this page never saw running', () => {
    const one = (status: string) =>
      idle({ subagents: [{ ...scout[0], status, ended_at: ago(0) }] as SessionDetail['subagents'] });
    const view = render(drawn(one('completed'), false));
    expect(shown()).toBeNull();
    view.rerender(drawn(idle({ subagents: scout }), true));
    view.rerender(drawn(one('failed'), false));
    expect(shown()).toBe('scout failed·31s');
    view.rerender(drawn(idle({ subagents: scout }), true));
    view.rerender(drawn(one('cancelled'), false));
    expect(shown()).toBe('scout stopped·31s');
    view.rerender(drawn(idle({ subagents: scout }), true));
    view.rerender(drawn(one('completed'), false));
    expect(shown()).toBe('scout finished·31s');
  });
});

describe('the model calls in flight', () => {
  test('follows the snapshot and the model_calls frames', () => {
    const snap = {
      seq: 1,
      projects: [],
      sessions: [],
      session: null,
      model_calls: { threads: 1, subagents: 0, background: 0, local: 0 },
    } as unknown as SnapshotData;
    let state = reducer(initialState, { type: 'snapshot', data: snap });
    expect(state.modelCalls).toEqual({ threads: 1, subagents: 0, background: 0, local: 0 });
    state = reducer(state, {
      type: 'update',
      data: { name: 'model_calls', seq: 2, model_calls: { threads: 0, subagents: 0, background: 1, local: 2 } },
    });
    expect(state.modelCalls).toEqual({ threads: 0, subagents: 0, background: 1, local: 2 });
    // An older service's snapshot carries none.
    expect(
      reducer(state, { type: 'snapshot', data: { ...snap, seq: 3, model_calls: undefined } }).modelCalls,
    ).toBeNull();
  });
});
