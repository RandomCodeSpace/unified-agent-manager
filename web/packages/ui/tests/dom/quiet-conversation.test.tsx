// The conversation has only what the owner and the agent say to each other. One line stands for each message of the
// owner: its details have what other agents and UAM did, and each turn that they started.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Item, type Subagent, type TurnTiming } from '../../src/api';
import { openAtTurn } from '../../src/lib/turnTarget';
import * as data from '../../src/mock/data';
import {
  actionNames,
  actionsOf,
  contentOf,
  endWords,
  openDetails,
  openerOf,
  resultOf,
  shownText,
  stepsIn,
  talked,
  titleOf,
  turnOf,
  turnPart,
} from './details';
import { PIECE, layOut, viewOf } from './layout';
import { liveLines, openSearch, sectionRows, renderApp } from './render';
import { Talk } from './talk';

beforeEach(() => void vi.spyOn(api, 'receipts').mockResolvedValue({}));
afterEach(() => vi.restoreAllMocks());

const at = (s: number) => new Date(Date.UTC(2026, 11, 25, 9, 0, 0) + s * 1000).toISOString();
const user = (id: string, s: number, text = id): Item => ({ id, kind: 'user', time: at(s), text });
const said = (id: string, s: number, text = `Text ${id}.`): Item => ({ id, kind: 'assistant', time: at(s), text });
const notice = (id: string, s: number, text: string): Item => ({ id, kind: 'notice', time: at(s), text });
const call = (id: string, s: number, command = 'ls'): Item => ({
  id,
  kind: 'tool',
  time: at(s),
  tool: { name: 'bash', status: 'completed', input: JSON.stringify({ command }) },
});
const edit = (id: string, s: number, path: string): Item => ({
  ...call(id, s),
  tool: { name: 'edit', status: 'completed', input: JSON.stringify({ path }) },
});
/** The record of the turn that the message `id` started, from `from` to `to`; still at work without `to`. */
const turn = (id: string, from: number, to?: number, rest: Partial<TurnTiming> = {}): TurnTiming => ({
  id: `t-${id}`,
  user_item_id: id,
  started_at: at(from),
  ...(to === undefined ? { state: 'working' } : { ended_at: at(to), state: 'completed' }),
  ...rest,
});
const finished = (thread: string, name: string) => ({ woke: [{ thread, name, end: 'finished' as const }] });
const peer = (from: string, from_name: string, reply?: boolean) => ({
  peer: { message: `m-${from}`, from, from_name, reply },
});

type Props = Partial<Parameters<typeof Talk>[0]>;
const page = (items: Item[], turnTimings: TurnTiming[], props: Props = {}) => (
  <Talk
    sessionId="s"
    items={items}
    turnTimings={turnTimings}
    interactions={[]}
    subagents={[]}
    live={false}
    working={false}
    liveCard
    provider="copilot"
    workdir="/w"
    {...props}
  />
);
const show = (...given: Parameters<typeof page>) => {
  const view = render(page(...given));
  return { ...view, redraw: (...next: Parameters<typeof page>) => view.rerender(page(...next)) };
};
/** The lines of the conversation: one for each message of the owner. */
const lines = () => [...document.querySelectorAll('.nd-talk-turn')].map(endWords);
/** What the agent says in the conversation. */
const texts = () => [...document.querySelectorAll('.nd-talk-words')].map(shownText);
/** What a line opens stands before its steps: the sum of several turns, before each of them. */
const waybills = () => screen.getAllByLabelText("This turn's waybill");

/** Opens a thread of `?mock&talk`, `change`d before the page reads it. */
async function talk(change?: (task: data.MockTask) => void) {
  const tasks = data.talkTasks('/home/user/projects/uam');
  change?.(tasks[0]);
  const spy = vi.spyOn(data, 'talkTasks').mockReturnValue(tasks);
  onTestFinished(() => spy.mockRestore());
  const rendered = renderApp('?talk#task=t-talk');
  await screen.findByText('A subagent writes the summary.');
  return rendered;
}

test('a message of the owner has one line for all that followed it, and only the words of the agent above it', async () => {
  await talk();
  expect(texts()).toEqual([
    'The port moved, and the tests pass.',
    'I use port 8080 for the API tests.',
    'The release notes are ready.',
    'The installer check gave no answer, so I run it here.',
    'A subagent writes the summary.',
  ]);
  expect(lines()).toEqual(['11m · 6 subagents, 1 failed · 4 threads']);
  // The turn that runs has its live line in place of its line.
  expect(liveLines()).toHaveLength(1);
  expect(screen.queryByRole('region', { name: /^Started thread/ })).toBeNull();
  // One press shows every turn, in order: why it began and how long it took, then its steps.
  openDetails();
  expect(
    [...document.querySelectorAll('.nd-talk-step')].map(turnOf).filter((key, i, all) => key !== all[i - 1]),
  ).toEqual(['u1', 'u2', 'u3', 'u4', 'u5']);
  expect(turnPart('u1').step.textContent).toMatch(/Your message.*10m/);
  const { step, steps, text } = turnPart('u4');
  // The step of a turn says why it began, and nothing says it a second time.
  expect(titleOf(step)).toMatch(/^Write the release notes finished: The notes are in /);
  expect(step.textContent).toContain('18s');
  expect(steps.map(titleOf).join()).not.toMatch(/Write the release notes finished/);
  expect(text).toContain('The notes are in ');
  // The exchange with another thread is there whole, and the card of a started thread under its call.
  expect(turnPart('u2').text).toContain('Port 8080, as before. Only the preview moved.');
  const started = turnPart('u1').steps.find((one) => titleOf(one) === 'Write the release notes')!;
  fireEvent.click(openerOf(started));
  expect(
    within(contentOf(started)!).getByRole('region', { name: 'Started thread Write the release notes' }),
  ).toBeTruthy();
});

test('the line sums the time that the turns worked and their files, not the time between them', () => {
  const onOpenChanges = vi.fn();
  const use = { input_tokens: 1000, output_tokens: 100 };
  show(
    [
      user('u', 0),
      edit('e1', 1, '/w/a.go'),
      said('a1', 9),
      user('w', 600),
      edit('e2', 601, '/w/a.go'),
      edit('e3', 602, '/w/b.go'),
      said('a2', 619),
    ],
    [turn('u', 0, 10, use), turn('w', 600, 620, { ...finished('t1', 'Notes'), ...use })],
    { onOpenChanges },
  );
  // One other thread has its name and what happened.
  expect(lines()).toEqual(['30s · Notes finished · 2 files']);
  fireEvent.click(screen.getByRole('button', { name: '2 files' }));
  expect(onOpenChanges).toHaveBeenLastCalledWith({ files: ['/w/a.go', '/w/b.go'], latest: true });
  openDetails();
  expect(waybills().map((el) => el.querySelector('dd')?.textContent)).toEqual([
    // The sum of both, above them.
    expect.stringMatching(/^2,?000 in · 200 out/),
    expect.stringMatching(/^1,?000 in · 100 out/),
    expect.stringMatching(/^1,?000 in · 100 out/),
  ]);
});

test('each turn keeps its changes, its copy and its menu in the details', async () => {
  const onBranch = vi.fn();
  const onOpenChanges = vi.fn();
  show(
    [user('u', 0), edit('e1', 1, '/w/a.go'), said('a1', 9), user('w', 600), said('a2', 619)],
    [turn('u', 0, 10), turn('w', 600, 620, finished('t1', 'Notes'))],
    { onBranch, onOpenChanges },
  );
  openDetails();
  for (const id of ['u', 'w']) {
    const menu = await actionsOf(turnPart(id).step);
    expect(menu.getByRole('menuitem', { name: 'Copy message' })).toBeTruthy();
    fireEvent.click(menu.getByRole('menuitem', { name: 'Branch from here' }));
    await waitFor(() => expect(onBranch.mock.lastCall?.[0]).toBe(id));
  }
  expect(resultOf(turnPart('u').step)).toBe('1 file');
  const menu = await actionsOf(turnPart('u').step);
  fireEvent.click(menu.getByRole('menuitem', { name: 'Show these files in Changes' }));
  await waitFor(() => expect(onOpenChanges).toHaveBeenLastCalledWith({ files: ['/w/a.go'], latest: false }));
  expect(resultOf(turnPart('w').step)).toBeUndefined();
  expect(await actionNames(turnPart('w').step)).toEqual(['Copy message', 'Branch from here']);
});

test('while a later turn runs the message field has its steps in place of the line, and the text above stays the same', async () => {
  const items = [user('u', 0), said('a1', 9)];
  const { redraw } = show(items, [turn('u', 0, 10)]);
  expect(lines()).toEqual(['10s']);
  const text = screen.getByText('Text a1.');
  const next = [...items, user('w', 600), said('a2', 605)];
  redraw(next, [turn('u', 0, 10), turn('w', 600, undefined, finished('t1', 'Notes'))], { live: true, working: true });
  expect(lines()).toEqual([]);
  expect(texts()).toEqual(['Text a1.', 'Text a2.']);
  expect(screen.getByRole('button', { name: 'Show the steps' })).toBeTruthy();
  redraw(next, [turn('u', 0, 10), turn('w', 600, 620, finished('t1', 'Notes'))]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Show the steps' })).toBeNull());
  expect(lines()).toEqual(['30s · Notes finished']);
  expect(screen.getByText('Text a1.')).toBe(text);
});

test('a turn that ended early keeps its word at its place, and one that UAM tried again with success says nothing', () => {
  const items = [
    user('u', 0),
    said('a1', 9),
    user('w', 600),
    said('a2', 619),
    notice('e', 620, 'Error: the model is busy'),
    user('r', 650, 'Continue where you stopped; the last turn hit a rate limit.'),
    said('a3', 659),
  ];
  const failed = turn('w', 600, 620, { ...finished('t1', 'Notes'), state: 'failed' });
  const { redraw } = show(items, [turn('u', 0, 10, { state: 'cancelled' }), failed, turn('r', 650, 660)]);
  // The next try is no message of the owner's, and it went well: the failure is only in the details.
  expect(talked()).toEqual(['u', 'Text a1.', 'Stopped', 'Text a2.', 'Text a3.', '40s · Notes finished']);
  openDetails();
  expect(resultOf(turnPart('w').step)).toBe('Failed');
  expect(turnPart('w').text).toContain('the model is busy');
  expect(turnPart('r').text).toContain('tried again');
  // While the next try runs, and when it did not go well either, the first failure stays where it was.
  const failure = ['Text a2.', 'Error: the model is busy', 'Failed', 'Text a3.'];
  for (const state of ['working', 'cancelled', 'failed'] as const) {
    redraw(
      items,
      [turn('u', 0, 10), failed, turn('r', 650, state === 'working' ? undefined : 660, { state })],
      state === 'working' ? { live: true, working: true } : {},
    );
    expect(talked().slice(2, 6), state).toEqual(failure);
  }
  // The last of several tries counts for all of them.
  const third = [
    ...items,
    user('r2', 700, 'Continue where you stopped; the last turn hit a rate limit.'),
    said('a4', 709),
  ];
  redraw(third, [failed, turn('r', 650, 660, { state: 'failed' }), turn('r2', 700, 710)]);
  expect(texts()).toEqual(['Text a1.', 'Text a2.', 'Text a3.', 'Text a4.']);
  expect(talked().join()).not.toMatch(/busy|Failed/);
  // Without another try the word and the reason stay in the conversation.
  redraw(
    [...items.slice(0, 5), user('w2', 650), said('a3', 659)],
    [turn('u', 0, 10), failed, turn('w2', 650, 660, finished('t2', 'Docs'))],
  );
  expect(talked().slice(2, 6)).toEqual(failure);
});

test('a block that begins on an earlier page counts all of it, and keeps its details open when that page comes', () => {
  const whole = [user('u', 0), said('a1', 9), user('w', 600), said('a2', 619)];
  const timings = [
    turn('z', -100, -90),
    turn('u', 0, 10),
    turn('w', 600, 620, finished('t1', 'Notes')),
    turn('next', 900, 910),
  ];
  const { redraw } = show(whole.slice(2), timings);
  expect(lines()).toEqual(['30s · Notes finished']);
  openDetails();
  expect(screen.getByText('1 more turn not loaded yet.')).toBeTruthy();
  redraw(whole, timings);
  expect(lines()).toEqual(['30s · Notes finished']);
  expect(screen.queryByText(/not loaded yet/)).toBeNull();
  expect(texts()).toEqual(['Text a1.', 'Text a2.']);
  expect(turnPart('u').step.dataset.open).toBeTruthy();
});

test('short remarks go into the details once the turn ended with an answer; long and structured texts stay', () => {
  const stay = {
    long: `${'A word and another. '.repeat(16)}End.`,
    code: 'I ran:\n\n```sh\nmake\n```',
    list: 'I found:\n\n- one\n- two',
    table: '| a | b |\n| - | - |\n| 1 | 2 |',
    heading: '## Result\n\nIt works.',
    link: 'See [the guide](docs/guide.md).',
    page: 'It is at https://example.com/report now.',
    facts: '**Status:** fixed\n**Tests:** 4 passed',
    html: 'The report is in `out/report.html`.',
    pdf: 'I wrote it to docs/plan.pdf for you.',
    sheet: 'The numbers are in `usage.csv:12`.',
  };
  // A path to source or notes only names what the agent works on.
  const remark = said('remark', 1, 'I look at `queue.go` and docs/notes.md.\n\nThe tests pass: 4 passed.');
  const items = [
    user('u', 0),
    remark,
    call('c0', 2),
    ...Object.entries(stay).flatMap(([id, text], i) => [said(id, 10 + i * 2, text), call(`c-${id}`, 11 + i * 2)]),
    said('last', 50, 'Done.'),
  ];
  const { redraw } = show(items, [turn('u', 0)], { live: true, working: true });
  /** Words that only this text has. */
  const own = {
    remark: 'I look at',
    long: 'A word and another',
    code: 'I ran:',
    list: 'I found:',
    table: 'ab12',
    heading: 'Result',
    link: 'the guide',
    page: 'example.com/report',
    facts: 'Status',
    html: 'report.html',
    pdf: 'plan.pdf',
    sheet: 'usage.csv',
    last: 'Done.',
  };
  const inConversation = () =>
    texts().map((text) => Object.entries(own).find(([, words]) => text.includes(words))?.[0]);
  // All of them show while the turn runs.
  expect(inConversation()).toEqual(['remark', ...Object.keys(stay), 'last']);
  redraw(items, [turn('u', 0, 60)]);
  expect(inConversation()).toEqual([...Object.keys(stay), 'last']);
  openDetails();
  expect(screen.getByText(/I look at/).closest('.nd-talk-step')).toBeTruthy();
  // A turn that was stopped, or that ends in a call without an answer after it, folds nothing.
  redraw(items, [turn('u', 0, 60, { state: 'cancelled' })]);
  expect(inConversation()).toContain('remark');
  redraw([...items, call('c-end', 55)], [turn('u', 0, 60)]);
  expect(inConversation()).toContain('remark');
});

test('the text that ended a turn stays when the provider goes on later, unless the agent waited for a subagent of the block', () => {
  const followUp = (from: number, to: number): TurnTiming => ({
    id: `f-${from}`,
    started_at: at(from),
    ended_at: at(to),
    state: 'completed',
  });
  const items = [
    user('old', 0),
    call('c-old', 1),
    said('old-answer', 9),
    user('u', 100),
    said('remark', 101),
    call('c', 102),
    said('answer', 109),
    said('later', 301),
  ];
  const timings = [turn('old', 0, 10), turn('u', 100, 110), followUp(300, 302)];
  const agent = (rest: Partial<Subagent>): Subagent =>
    ({ id: 's', name: 's', status: 'completed', ...rest }) as Subagent;
  const both = ['Text old-answer.', 'Text answer.', 'Text later.'];
  // A background command that ends later has no record of a subagent. The remark between the steps folds.
  const { redraw } = show(items, timings);
  expect(texts()).toEqual(both);
  // While the later turn runs nothing changes above it.
  redraw(items, [...timings.slice(0, 2), { ...followUp(300, 302), ended_at: undefined, state: 'working' }], {
    live: true,
    working: true,
  });
  expect(texts()).toEqual(both);
  const wait = ['Text old-answer.', 'Text later.'];
  for (const [subagent, expected] of [
    // Work of an earlier block.
    [agent({ started_at: at(5), ended_at: at(299) }), both],
    // It had ended before the text.
    [agent({ started_at: at(103), ended_at: at(108) }), both],
    // The block started it, and it was still at work: "I wait for the results".
    [agent({ started_at: at(103), ended_at: at(299) }), wait],
    [agent({ started_at: at(103), status: 'running' }), wait],
    // One of an earlier block that the agent started again.
    [
      agent({
        started_at: at(5),
        ended_at: at(299),
        runs: [
          { started_at: at(5), ended_at: at(8), status: 'completed', trigger: 'spawn' },
          { started_at: at(103), ended_at: at(299), status: 'completed', trigger: 'agent' },
        ],
      }),
      wait,
    ],
    // Nobody knows when it worked.
    [agent({}), both],
  ] as const) {
    redraw(items, timings, { subagents: [subagent] });
    expect(texts()).toEqual(expected);
  }
  // With the later text on another page of the history the first one is no remark either.
  redraw(items.slice(0, -1), timings, { identityItems: items });
  expect(texts()).toEqual(both.slice(0, 2));
});

test('a question of another thread is inline, its answer is in the details, and they count as one thread', () => {
  const asked = [user('q', 100, '[uam] A message.\n\n> Which port?'), said('answer', 108, 'Port 8080.')];
  const timing = turn('q', 100, 118, peer('t-docs', 'Write the preview docs'));
  const { redraw } = show(asked, [timing]);
  expect(screen.getByRole('article', { name: 'Thread · Write the preview docs' }).textContent).toContain('Which port?');
  expect(texts()).toEqual([]);
  expect(lines()).toEqual(['Answered Write the preview docs 18s']);
  // The button's name has all of it.
  expect(screen.getByRole('button', { name: 'Answered Write the preview docs 18s' })).toBeTruthy();
  // Beside an answer for the owner it is one of the threads.
  redraw(
    [user('u', 0), said('a', 5), ...asked, user('w', 200), said('b', 205)],
    [turn('u', 0, 10), timing, turn('w', 200, 210, finished('t-notes', 'Notes'))],
  );
  expect(texts()).toEqual(['Text a.', 'Text b.']);
  expect(lines()).toEqual(['38s · 2 threads']);
  openDetails();
  expect(turnPart('q').text).toContain('Port 8080.');
});

test('what the index of the history knows of a turn counts while its rows are on another page', () => {
  // The owner wrote in a turn that another thread began: its answer stays when that message leaves the window.
  const steer: Item = { ...user('s', 104, 'Tell me too.'), delivery: 'steer' };
  const asked = [user('q', 100, '[uam] A message.\n\n> Port?'), steer, said('answer', 108, 'I use port 8080.')];
  const { redraw } = show(asked.slice(2), [turn('q', 100, 118, peer('t-port', 'Move the API'))], {
    identityItems: asked,
  });
  expect(texts()).toEqual(['I use port 8080.']);
  // A turn whose last call came after its last text ended without an answer: nothing of it folds.
  const work = [user('u', 200), said('one', 201), call('c', 202), said('two', 203), call('end', 204)];
  redraw(work.slice(0, 4), [turn('u', 200, 210)], { identityItems: work });
  expect(texts()).toEqual(['Text one.', 'Text two.']);
});

test('a turn counts in one block only when the record of a message between two blocks is missing', () => {
  const use = { output_tokens: 100, input_tokens: 1000 };
  const items = [
    user('u', 0),
    said('a', 9),
    user('w', 100),
    said('b', 109),
    // The service has no record of this one.
    user('lost', 200),
    said('c', 209),
    user('x', 300),
    said('d', 319),
  ];
  show(items, [
    turn('u', 0, 10, use),
    turn('w', 100, 110, { ...finished('t1', 'Notes'), ...use }),
    turn('x', 300, 320, { ...finished('t2', 'Docs'), ...use }),
  ]);
  expect(lines()).toEqual(['20s · Notes finished', '20s · Docs finished']);
  openDetails();
  expect(waybills().map((el) => /· (\d+) out/.exec(el.textContent)?.[1])).toEqual(['200', '100', '100', '100', '100']);
});

test("the files of a turn on another page, and of a turn without an answer, are in the block's sum", () => {
  const changes = (files: number, additions: number) =>
    ({
      changes: { status: 'available', event_id: `e${files}`, files, additions, deletions: 0 },
    }) as Partial<TurnTiming>;
  const items = [
    user('u', 0),
    edit('e1', 1, '/w/a.go'),
    said('a1', 9),
    user('w', 100),
    edit('e2', 101, '/w/b.go'),
    user('x', 200),
    edit('e3', 201, '/w/c.go'),
    said('a3', 209),
  ];
  const timings = [
    turn('u', 0, 10, changes(1, 5)),
    turn('w', 100, 110, { ...finished('t1', 'Notes'), ...changes(2, 7), state: 'cancelled' }),
    turn('x', 200, 210, { ...finished('t1', 'Notes'), ...changes(1, 1) }),
  ];
  const { redraw } = show(items, timings);
  expect(lines()).toEqual(['30s · Notes finished · 4 files +13']);
  // Of the turns on another page only the record is here.
  redraw(items.slice(5), timings);
  expect(lines()).toEqual(['30s · Notes finished · 4 files +13']);
});

test('a prompt of UAM is no message of the owner while its note is still to come', () => {
  const prompt = user(
    'w',
    100,
    '[uam] A thread you started ended its turn. uam started this turn to deliver its note.',
  );
  const note = notice('n', 104, 'uam thread: Thread "Notes" (t1), which you started, ended its turn: completed.');
  show(
    [user('u', 0), said('a', 9), prompt, said('b1', 102), note, said('b2', 109)],
    [turn('u', 0, 10), turn('w', 100, 110, finished('t1', 'Notes'))],
  );
  expect(screen.queryByText(/A thread you started/)).toBeNull();
  openDetails();
  expect(titleOf(turnPart('w').step)).toBe('Notes finished');
  expect(screen.queryByText(/A thread you started/)).toBeNull();
});

test('the answer to a question of this thread is for the owner, as is an answer the owner took part in', () => {
  const items = [user('q', 100, '[uam] A message.\n\n> 8080'), said('answer', 108, 'I use port 8080.')];
  const { redraw } = show(items, [turn('q', 100, 118, peer('t-port', 'Move the API', true))]);
  expect(texts()).toEqual(['I use port 8080.']);
  expect(lines()).toEqual(['18s · Move the API answered']);
  const steer: Item = { ...user('s', 104, 'Tell me too.'), delivery: 'steer' };
  redraw([items[0], steer, items[1]], [turn('q', 100, 118, peer('t-port', 'Move the API'))]);
  expect(texts()).toEqual(['I use port 8080.']);
  expect(screen.getByText('Tell me too.')).toBeTruthy();
});

/** The reader is further up, or at the end again. */
async function read(where: 'up' | 'end') {
  const view = viewOf();
  if (where === 'up') fireEvent.wheel(view, { deltaY: -100 });
  view.scrollTop = where === 'up' ? 0 : view.scrollHeight;
  fireEvent.scroll(view);
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
}

test('nothing folds for a reader who is further up, until the end of the conversation is in view again', async () => {
  layOut(PIECE);
  const items = [user('u', 0), said('remark', 1), call('c', 2), said('last', 50)];
  const { redraw } = show(items, [turn('u', 0)], { live: true, working: true });
  await read('up');
  const remark = screen.getByText('Text remark.');
  redraw(items, [turn('u', 0, 60)]);
  expect(lines()).toEqual(['1m']);
  expect(screen.getByText('Text remark.')).toBe(remark);
  // Also while another thread starts the next turn of the block.
  const woken = [...items, user('w', 100), said('more', 101), call('c2', 102), said('b', 109)];
  redraw(woken, [turn('u', 0, 60), turn('w', 100, 110, finished('t1', 'Notes'))]);
  expect(texts()).toContain('Text remark.');
  await read('end');
  expect(texts()).toEqual(['Text last.', 'Text b.']);
});

test('the words that only name a visual, and a failure that a later try made good, stay for a reader who is further up', async () => {
  layOut(PIECE);
  const page: Item = { ...call('p', 2), tool: { name: 'uam_publish', status: 'completed' } };
  const items = [user('u', 0), page, said('named', 9, 'Published version 2.')];
  const { redraw, unmount } = show(items, [turn('u', 0)], { live: true, working: true });
  await read('up');
  redraw(items, [turn('u', 0, 10)]);
  expect(texts()).toEqual(['Published version 2.']);
  await read('end');
  expect(texts()).toEqual([]);
  unmount();
  const failed = turn('v', 100, 110, { state: 'failed' });
  const tried = [
    user('v', 100),
    said('a', 105),
    notice('e', 109, 'Error: the model is busy'),
    user('r', 150, 'Continue where you stopped; the last turn hit a rate limit.'),
    said('b', 159),
  ];
  const again = show(tried, [failed, turn('r', 150)], { live: true, working: true });
  await read('up');
  again.redraw(tried, [failed, turn('r', 150, 160)]);
  expect(talked()).toEqual(expect.arrayContaining(['Error: the model is busy', 'Failed']));
  await read('end');
  expect(talked().join()).not.toMatch(/busy|Failed/);
});

test('what UAM did is in the details; what the owner must act on stays', () => {
  const notes = {
    kept: { ...notice('kept', 1, 'UAM kept the cache active'), kept_cache: true },
    trail: notice('trail', 2, 'uam place: this folder is now on branch main.'),
    check: notice('check', 3, 'UAM ran `make test` · passed in 41s'),
    resume: notice('resume', 4, 'Warning: 1 tool call(s) had no recorded result at resume.'),
  };
  const act = {
    rounds: notice('rounds', 5, 'UAM ran `make test` · 2 failed · not sent back: its 2 rounds were used'),
    setup: notice('setup', 6, 'UAM ran `make` · exit 1 · the worktree setup failed, and the agent was told'),
    error: notice('error', 7, 'Error: sign in again'),
  };
  show([user('u', 0), ...Object.values(notes), ...Object.values(act), said('a', 9)], [turn('u', 0, 10)]);
  const conversation = talked().join(' ');
  expect(conversation).toContain('its 2 rounds were used');
  expect(conversation).toContain('the worktree setup failed');
  expect(conversation).toContain('sign in again');
  expect(conversation).not.toMatch(/kept the cache|branch main|passed|had no result/);
  openDetails();
  const steps = stepsIn().map((step) => step.textContent);
  for (const words of [/kept the cache/, /branch main/, /passed/, /had no result/])
    expect(
      steps.some((step) => words.test(step)),
      String(words),
    ).toBe(true);
});

test("a setup that failed stays visible also when only the agent's note tells of it", () => {
  const note = notice('n', 1, "uam place: this worktree's setup command `make deps` failed (exit 2).");
  const items = [user('u', 0), note, said('a', 9)];
  const { redraw } = show(items, [turn('u', 0, 10)]);
  const told = () =>
    talked()
      .join(' ')
      .match(/the worktree setup failed/g)?.length;
  expect(told()).toBe(1);
  // With the owner's own line about it the note says nothing.
  const own = notice('own', 1, 'UAM ran `make deps` · exit 2 · the worktree setup failed, and the agent was told');
  redraw([items[0], own, ...items.slice(1)], [turn('u', 0, 10)]);
  expect(told()).toBe(1);
});

test('the end of a subagent is in the details, and the line counts those that ended', () => {
  const agent = (id: string, status: Subagent['status']): Subagent =>
    ({ id, name: id, status, started_at: at(1), ended_at: at(20) }) as Subagent;
  const end = (id: string, s: number): Item => ({ ...notice(`n-${id}`, s, 'done'), subagent_end: { id, name: id } });
  show(
    [user('u', 0), said('a', 5), end('one', 21), end('two', 22), said('b', 25)],
    [turn('u', 0, 10), { id: 'f', started_at: at(21), ended_at: at(26), state: 'completed' }],
    { subagents: [agent('one', 'completed'), agent('two', 'failed')] },
  );
  expect(talked().slice(0, -1)).toEqual(['u', 'Text b.']);
  expect(lines()).toEqual(['26s · 2 subagents, 1 failed']);
});

test.each([
  ['the answer to another thread', 'u2', 'Port 8080, as before.'],
  ['a remark', 'u1', 'One link in the preview guide is broken.'],
])('a search hit in %s opens the details and goes there', async (_, message, words) => {
  await talk();
  const task = data.talkTasks('/w')[0];
  const prompt = task.items.find((i) => i.id === message)!;
  const ended_at = screen.getByText('A subagent writes the summary.') && new Date().toISOString();
  const timing = task.turn_timings!.find((t) => t.user_item_id === message)!;
  expect(screen.queryByText(new RegExp(words))).toBeNull();
  act(() =>
    openAtTurn('t-talk', { message: prompt.text, ended_at: timing.ended_at ?? ended_at } as never, [
      { text: words, match: true },
    ]),
  );
  await waitFor(() => expect(found()?.words).toContain(words));
  expect(found()!.turn).toBe(message);
});

/** The message or step that a jump went to, and the message of its turn. */
function found() {
  const message = document.querySelector('.nd-talk-card[data-nd-flash]')?.closest<HTMLElement>('.nd-talk-user');
  if (message) return { words: message.textContent, turn: message.dataset.id };
  const step = document.querySelector<HTMLElement>('.nd-talk-step[data-nd-flash]');
  return step && { words: `${step.textContent} ${contentOf(step)?.textContent}`, turn: turnOf(step) };
}

/** Has the search open `words` in the turn of the message `id`, and gives the step it goes to. */
async function find(id: string, words: string) {
  const { items, turn_timings } = data.talkTasks('/w')[0];
  const message = items.find((i) => i.id === id)!.text;
  const { ended_at } = turn_timings!.find((t) => t.user_item_id === id)!;
  act(() => openAtTurn('t-talk', { message, ended_at } as never, [{ text: words, match: true }]));
  await waitFor(() => expect(found()?.words).toContain(words));
  return found()!;
}

test('a search hit shows the words themselves, also those under the first line, and also a second time', async () => {
  await talk();
  await find('u2', 'I write it into');
  // The remark is open already when the second search comes.
  await find('u1', 'Three subagents look for places');
  expect((await find('u1', 'One link in the preview guide is broken.')).turn).toBe('u1');
});

test('"Go to" a command in a run of commands opens the run', async () => {
  await talk((task) => {
    const at = task.items.findIndex((i) => i.id === 'b1');
    const time = task.items[at].time;
    const run = (id: string): Item => ({
      ...call(id, 0),
      time,
      ended_at: time,
      tool: { name: 'bash', status: 'completed', display_arg: `go test ./${id}`, tests: { passed: 3, failed: 0 } },
    });
    task.items.splice(at, 0, run('x1'), run('x2'), run('x3'));
  });
  openDetails();
  const run = () => document.querySelector('[data-id="step:x3"]');
  expect(run()).toBeNull();
  const check = within(contentOf(turnPart('u2').step)!);
  fireEvent.click(check.getByRole('button', { name: 'Last check · 3 passed. Show the command' }));
  await waitFor(() => expect(run()).toBeTruthy());
});

test('a streamed token reads neither the records of the turns nor the calls of the turns before it again', () => {
  let reads = 0;
  const counted = <T extends object>(from: T, key: keyof T): T => {
    const value = from[key];
    return Object.defineProperty(from, key, { enumerable: true, get: () => (reads++, value) });
  };
  const turns = Array.from({ length: 50 }, (_, n) => n * 100);
  const items = turns.flatMap((s, n) => [
    user(`u${n}`, s),
    ...[1, 2, 3, 4].map((i) => counted(call(`c${n}-${i}`, s + i), 'tool')),
    said(`a${n}`, s + 9),
  ]);
  // One message of the owner, and 49 turns that other threads began.
  const timings = turns.map((s, n) =>
    counted(turn(`u${n}`, s, n < 49 ? s + 10 : undefined, n ? finished('t', 'Notes') : {}), 'user_item_id'),
  );
  const props = { live: true, working: true, identityItems: items, interactions: [], subagents: [] };
  const { redraw } = show(items, timings, props);
  const token = [...items.slice(0, -1), { ...items.at(-1)!, text: 'One more word.' }];
  reads = 0;
  redraw(token, timings, props);
  expect(screen.getByText('One more word.')).toBeTruthy();
  // Once or twice each, not once for each other one.
  expect(reads).toBeLessThan(600);
});

/** Searches for `words` as the owner does, goes to the hit in the thread of `?mock&talk`, and gives the step it lands on. */
async function pick(words: string) {
  const { user } = renderApp('?talk#task=t1');
  const { box } = await openSearch(user);
  await user.type(box, words);
  const hit = await waitFor(() => {
    const found = sectionRows('In conversations').find((row) =>
      row.textContent.startsWith('Move the preview to its own port'),
    );
    expect(found).toBeTruthy();
    return found!;
  });
  await user.click(hit);
  return waitFor(() => {
    const hit = found();
    expect(hit?.words).toContain(words);
    return hit!;
  });
}

test('a search hit in the details opens them, also when a visible text of the turn has the same word', async () => {
  // The owner's message has "preview" too.
  const step = await pick('preview guide');
  expect(step.words).toContain('One link in the preview guide is broken.');
  expect(step.turn).toBe('u1');
});

test("a search hit in another thread's question goes to the inline message", async () => {
  const step = await pick('Which port does the API');
  expect(step.turn).toBe('u2');
  expect(step.words).toContain('I write it into');
});

test.each(['t4', 't5', 't14', 't20'])('each word of the end of a turn is there once: %s', async (id) => {
  renderApp(`#task=${id}`);
  // How the last turn ended: the notice of an early end with a cause, then the line.
  const words = await waitFor(() => {
    const last = [...document.querySelectorAll('.nd-talk-turn, .nd-talk-news')].at(-1)!.parentElement!;
    const parts = [...last.querySelectorAll<HTMLElement>(':scope > .nd-talk-news, :scope > .nd-talk-turn')];
    const all = parts.map((part) => (part.matches('.nd-talk-turn') ? endWords(part) : part.textContent)).join(' ');
    expect(all).toMatch(/\S/);
    return all;
  });
  for (const said of ['Failed', 'Interrupted', 'No reply', 'Changed', ' files', 'send your message', 'Steps'])
    expect(words.split(said).length - 1, `"${said}" in "${words}"`).toBeLessThanOrEqual(1);
  expect(words).not.toMatch(/\.\./);
  // How it ended says enough: it has no line beside its whole cause.
  if (id === 't5')
    expect(words).toBe('Interrupted: UAM stopped while this turn was running; it was not resumed or resent.');
});

test('the line of an ended turn is a button that opens its steps and closes them', () => {
  const items = [user('u', 0), call('c', 1), said('a', 9)];
  show(items, [turn('u', 0, 10)]);
  const line = screen.getByRole('button', { name: /^10s\s*, details of this turn$/ });
  expect(stepsIn()).toHaveLength(0);
  fireEvent.click(line);
  expect(line.getAttribute('aria-expanded')).toBe('true');
  expect(stepsIn()).toHaveLength(1);
  fireEvent.click(line);
  expect(line.getAttribute('aria-expanded')).toBe('false');
  expect(stepsIn()).toHaveLength(0);
});

test('the end of a budget is no message of the owner, also in a record without its mark', async () => {
  const wrap = 'uam: this Thread reached the spending limit its owner set. Stop here: do not call tools.';
  const view = show(
    [user('u', 0), said('a', 9), user('w', 100, wrap), said('b', 109)],
    [turn('u', 0, 10), turn('w', 100, 110)],
  );
  expect(texts()).toEqual(['Text a.', 'Text b.']);
  expect(lines()).toEqual(['20s']);
  expect(screen.queryByText(/spending limit/)).toBeNull();
  openDetails();
  expect(turnPart('w').text).toContain('stopped the work at the budget');
  view.unmount();
  // The mock has the mark, as a real thread has.
  renderApp('?budget#task=t-handoff');
  await screen.findByText(/Success and error tones moved to/);
  expect(lines()).toHaveLength(1);
  expect(screen.queryByText(/spending limit its owner set/)).toBeNull();
});
