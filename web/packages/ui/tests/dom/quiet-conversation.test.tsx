// The conversation has only what the owner and the agent say to each other. One line stands for each message of the
// owner: its details have what other agents and UAM did, and each turn that they started.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Item, type Subagent, type TurnTiming } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { openAtTurn } from '../../src/lib/turnTarget';
import * as data from '../../src/mock/data';
import { openDetails, shownText, titleOf } from './details';
import { liveLines, openSearch, sectionRows, renderApp } from './render';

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

type Props = Partial<Parameters<typeof Transcript>[0]>;
const page = (items: Item[], turnTimings: TurnTiming[], props: Props = {}) => (
  <Transcript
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
const lines = () =>
  [...document.querySelectorAll<HTMLElement>('[data-turn-end]')].map((line) => {
    // Its words, then, after a point, the button that opens the files.
    const [words, , files] = line.firstElementChild!.firstElementChild!.children;
    return shownText(words) + (files ? ` | ${shownText(files)}` : '');
  });
/** What the agent says in the conversation. */
const texts = () =>
  [...document.querySelectorAll<HTMLElement>('[data-turn-part] [data-reply-text]')].map((el) => el.textContent);
/** The part of the open details for the turn that the message `id` started. */
const details = (id: string) => document.querySelector<HTMLElement>(`[data-turn-inner="${id}"]`)!;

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
  expect([...document.querySelectorAll<HTMLElement>('[data-turn-inner]')].map((el) => el.dataset.turnInner)).toEqual([
    'u1',
    'u2',
    'u3',
    'u4',
    'u5',
  ]);
  expect(shownText(details('u1'))).toMatch(/^Your message · 10m/);
  // The step that says why a turn began is its head: nothing says it a second time.
  const head = details('u4').querySelector<HTMLElement>('li.nd-work')!;
  expect(titleOf(head)).toMatch(/^Write the release notes finished: The notes are in /);
  expect(head.querySelector('.nd-work-time')!.textContent).toBe('18s');
  expect(within(details('u4')).getAllByText(/Write the release notes/)).toHaveLength(1);
  // The exchange with another thread is there whole, and the card of a started thread under its call.
  expect(details('u2').textContent).toContain('Port 8080, as before. Only the preview moved.');
  expect(within(details('u1')).getByRole('region', { name: 'Started thread Write the release notes' })).toBeTruthy();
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
  expect(lines()).toEqual(['30s · Notes finished | 2 files']);
  fireEvent.click(screen.getByRole('button', { name: '2 files' }));
  expect(onOpenChanges).toHaveBeenLastCalledWith({ files: ['/w/a.go', '/w/b.go'], latest: true });
  openDetails();
  const sums = screen.getAllByLabelText("This turn's waybill");
  expect(sums.map((el) => el.querySelector('dd')?.textContent)).toEqual([
    expect.stringMatching(/^1,?000 in · 100 out/),
    expect.stringMatching(/^1,?000 in · 100 out/),
    // The sum of both, under them.
    expect.stringMatching(/^2,?000 in · 200 out/),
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
    expect(within(details(id)).getByRole('button', { name: 'Copy message' })).toBeTruthy();
    fireEvent.click(within(details(id)).getByRole('button', { name: 'Turn actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Branch from here' }));
    await waitFor(() => expect(onBranch.mock.lastCall?.[0]).toBe(id));
  }
  fireEvent.click(within(details('u')).getByRole('button', { name: '1 file' }));
  expect(onOpenChanges).toHaveBeenLastCalledWith({ files: ['/w/a.go'], latest: false });
  expect(within(details('w')).queryByRole('button', { name: /^\d+ files?\b/ })).toBeNull();
});

test('while a later turn runs the live line stands where the line was, and the text above stays the same', () => {
  const items = [user('u', 0), said('a1', 9)];
  const { redraw } = show(items, [turn('u', 0, 10)]);
  expect(lines()).toEqual(['10s']);
  const text = screen.getByText('Text a1.');
  const next = [...items, user('w', 600), said('a2', 605)];
  redraw(next, [turn('u', 0, 10), turn('w', 600, undefined, finished('t1', 'Notes'))], { live: true, working: true });
  expect(lines()).toEqual([]);
  const live = document.querySelector('[data-live-line]')!;
  expect(screen.getByText('Text a2.').compareDocumentPosition(live)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  redraw(next, [turn('u', 0, 10), turn('w', 600, 620, finished('t1', 'Notes'))]);
  expect(document.querySelector('[data-live-line]')).toBeNull();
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
  const stopped = screen.getByText('Stopped');
  expect(stopped.closest('[data-turn-part]')?.getAttribute('data-turn-part')).toBe('u');
  // The next try is no message of the owner's, and it went well: the failure is only in the details.
  expect(screen.queryByText(/Failed|the model is busy|Continue where you stopped/)).toBeNull();
  expect(lines()).toEqual(['40s · Notes finished']);
  openDetails();
  expect(within(details('w')).getByText('Failed')).toBeTruthy();
  expect(within(details('w')).getByText(/the model is busy/)).toBeTruthy();
  expect(within(details('r')).getByText(/tried again/)).toBeTruthy();
  // While the next try runs, and when it did not go well either, the first failure stays where it was.
  const reason = () => document.querySelector('[data-turn-part="w"]')!.textContent;
  for (const state of ['working', 'cancelled', 'failed'] as const) {
    redraw(
      items,
      [turn('u', 0, 10), failed, turn('r', 650, state === 'working' ? undefined : 660, { state })],
      state === 'working' ? { live: true, working: true } : {},
    );
    expect(reason().trim()).toMatch(/the model is busy\s*Failed$/);
  }
  // The last of several tries counts for all of them.
  const third = [
    ...items,
    user('r2', 700, 'Continue where you stopped; the last turn hit a rate limit.'),
    said('a4', 709),
  ];
  redraw(third, [failed, turn('r', 650, 660, { state: 'failed' }), turn('r2', 700, 710)]);
  expect(reason()).toBe('Text a2.');
  expect(document.querySelector('[data-turn-part="r"]')!.textContent).toBe('Text a3.');
  // Without another try the word and the reason stay in the conversation.
  redraw(
    [...items.slice(0, 5), user('w2', 650), said('a3', 659)],
    [turn('u', 0, 10), failed, turn('w2', 650, 660, finished('t2', 'Docs'))],
  );
  const part = document.querySelector<HTMLElement>('[data-turn-part="w"]')!;
  expect(part.textContent).toContain('the model is busy');
  expect(part.textContent.trim()).toMatch(/Failed$/);
});

test('a block that begins on an earlier page counts all of it, and keeps its rows when that page comes', () => {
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
  const text = screen.getByText('Text a2.');
  redraw(whole, timings);
  expect(lines()).toEqual(['30s · Notes finished']);
  expect(screen.queryByText(/not loaded yet/)).toBeNull();
  expect(screen.getByText('Text a2.')).toBe(text);
  // Its details stay open.
  expect(details('u')).toBeTruthy();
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
  const inConversation = () =>
    [...document.querySelectorAll<HTMLElement>('[data-turn-part] [data-reply-text]')].map(
      (el) => el.dataset.historyAnchor,
    );
  // All of them show while the turn runs.
  expect(inConversation()).toEqual(['remark', ...Object.keys(stay), 'last']);
  redraw(items, [turn('u', 0, 60)]);
  expect(inConversation()).toEqual([...Object.keys(stay), 'last']);
  openDetails();
  expect(screen.getByText(/I look at/).closest('[data-note]')).toBeTruthy();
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

test('a question of another thread and its answer are only in the details, and count as one thread', () => {
  const asked = [user('q', 100, '[uam] A message.\n\n> Which port?'), said('answer', 108, 'Port 8080.')];
  const timing = turn('q', 100, 118, peer('t-docs', 'Write the preview docs'));
  const { redraw } = show(asked, [timing]);
  expect(texts()).toEqual([]);
  expect(lines()).toEqual(['Answered Write the preview docs · 18s']);
  // What was said is in the button's name, once.
  const line = screen.getByRole('button', {
    name: /^Answered Write the preview docs · 18s\s*\. Show this turn's details$/,
  });
  // Nothing of the line says it beside the button.
  const beside = line.closest('[data-turn-end]')!.firstElementChild!.cloneNode(true) as Element;
  for (const part of beside.querySelectorAll('button, [aria-hidden="true"]')) part.remove();
  expect(beside.textContent).toBe('');
  // Beside an answer for the owner it is one of the threads.
  redraw(
    [user('u', 0), said('a', 5), ...asked, user('w', 200), said('b', 205)],
    [turn('u', 0, 10), timing, turn('w', 200, 210, finished('t-notes', 'Notes'))],
  );
  expect(texts()).toEqual(['Text a.', 'Text b.']);
  expect(lines()).toEqual(['38s · 2 threads']);
  openDetails();
  expect(details('q').textContent).toContain('Port 8080.');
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
  expect(screen.getAllByLabelText("This turn's waybill").map((el) => /· (\d+) out/.exec(el.textContent)?.[1])).toEqual([
    '100',
    '100',
    '200',
    '100',
    '100',
  ]);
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
  expect(lines()).toEqual(['30s · 4 files +13 · Notes finished']);
  // Of the turns on another page only the record is here.
  redraw(items.slice(5), timings);
  expect(lines()).toEqual(['30s · 4 files +13 · Notes finished']);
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
  expect(shownText(details('w'))).toMatch(/^Notes finished/);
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

test('nothing folds for a reader who is further up, until the end of the conversation is in view again', () => {
  const items = [user('u', 0), said('remark', 1), call('c', 2), said('last', 50)];
  const { redraw } = show(items, [turn('u', 0)], { live: true, working: true });
  redraw(items, [turn('u', 0)], { live: true, working: true, atEnd: false });
  const remark = screen.getByText('Text remark.');
  redraw(items, [turn('u', 0, 60)], { atEnd: false });
  expect(lines()).toEqual(['1m']);
  expect(screen.getByText('Text remark.')).toBe(remark);
  // Also while another thread starts the next turn of the block.
  const woken = [...items, user('w', 100), said('more', 101), call('c2', 102), said('b', 109)];
  const timings = [turn('u', 0, 60), turn('w', 100, 110, finished('t1', 'Notes'))];
  redraw(woken, timings, { atEnd: false });
  expect(texts()).toContain('Text remark.');
  redraw(woken, timings, { atEnd: true });
  expect(texts()).toEqual(['Text last.', 'Text b.']);
});

test('the words that only name a visual, and a failure that a later try made good, stay for a reader who is further up', () => {
  const page: Item = { ...call('p', 2), tool: { name: 'uam_publish', status: 'completed' } };
  const items = [user('u', 0), page, said('named', 9, 'Published version 2.')];
  const { redraw } = show(items, [turn('u', 0)], { live: true, working: true, atEnd: false });
  redraw(items, [turn('u', 0, 10)], { atEnd: false });
  expect(texts()).toEqual(['Published version 2.']);
  redraw(items, [turn('u', 0, 10)]);
  expect(texts()).toEqual([]);
  const failed = turn('v', 100, 110, { state: 'failed' });
  const tried = [
    user('v', 100),
    said('a', 105),
    notice('e', 109, 'Error: the model is busy'),
    user('r', 150, 'Continue where you stopped; the last turn hit a rate limit.'),
    said('b', 159),
  ];
  redraw(tried, [failed, turn('r', 150)], { live: true, working: true });
  redraw(tried, [failed, turn('r', 150)], { live: true, working: true, atEnd: false });
  redraw(tried, [failed, turn('r', 150, 160)], { atEnd: false });
  expect(screen.getByText(/the model is busy/)).toBeTruthy();
  expect(screen.getByText('Failed')).toBeTruthy();
  redraw(tried, [failed, turn('r', 150, 160)]);
  expect(screen.queryByText(/the model is busy|Failed/)).toBeNull();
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
  const conversation = document.querySelector('[data-turn-part]')!.textContent;
  expect(conversation).toContain('its 2 rounds were used');
  expect(conversation).toContain('the worktree setup failed');
  expect(conversation).toContain('sign in again');
  expect(conversation).not.toMatch(/kept the cache|branch main|passed|had no result/);
  openDetails();
  const steps = within(screen.getByRole('list', { name: 'Steps' }));
  for (const words of [/kept the cache/, /branch main/, /^passed$/, /had no result/])
    expect(steps.getAllByText(words).length).toBeGreaterThan(0);
});

test("a setup that failed stays visible also when only the agent's note tells of it", () => {
  const note = notice('n', 1, "uam place: this worktree's setup command `make deps` failed (exit 2).");
  const items = [user('u', 0), note, said('a', 9)];
  const { redraw } = show(items, [turn('u', 0, 10)]);
  const told = () =>
    document.querySelector('[data-turn-part]')!.textContent.match(/the worktree setup failed/g)?.length;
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
  expect(document.querySelector('[data-arrival]')).toBeNull();
  expect(texts()).toEqual(['Text b.']);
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
  await waitFor(() => expect(document.querySelector('[data-nd-flash]')?.textContent).toContain(words));
  expect(document.querySelector('[data-nd-flash]')!.closest('[data-turn-inner]')?.getAttribute('data-turn-inner')).toBe(
    message,
  );
});

/** Has the search open `words` in the turn of the message `id`, and gives the text of the row it goes to. */
async function find(id: string, words: string) {
  const { items, turn_timings } = data.talkTasks('/w')[0];
  const message = items.find((i) => i.id === id)!.text;
  const { ended_at } = turn_timings!.find((t) => t.user_item_id === id)!;
  act(() => openAtTurn('t-talk', { message, ended_at } as never, [{ text: words, match: true }]));
  await waitFor(() => expect(document.querySelector('[data-nd-flash]')?.textContent).toContain(words));
  return document.querySelector<HTMLElement>('[data-nd-flash]')!;
}

test('a search hit shows the words themselves, also those under the first line, and also a second time', async () => {
  await talk();
  await find('u2', 'I write it into');
  // The remark is open already when the second search comes.
  await find('u1', 'Three subagents look for places');
  const row = await find('u1', 'One link in the preview guide is broken.');
  expect(row.closest('[data-turn-inner]')?.getAttribute('data-turn-inner')).toBe('u1');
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
  expect(document.getElementById('item-x3')).toBeNull();
  fireEvent.click(within(details('u2')).getByRole('button', { name: 'Last check · 3 passed. Show the command' }));
  await waitFor(() => expect(document.getElementById('item-x3')).toBeTruthy());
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

/** Searches for `words` as the owner does, goes to the hit in the thread of `?mock&talk`, and gives the row it lands on. */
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
    const row = document.querySelector<HTMLElement>('[data-nd-flash]');
    expect(row).toBeTruthy();
    return row!;
  });
}

test('a search hit in the details opens them, also when a visible text of the turn has the same word', async () => {
  // The owner's message has "preview" too.
  const row = await pick('preview guide');
  expect(row.textContent).toContain('One link in the preview guide is broken.');
  expect(row.closest('[data-turn-inner]')?.getAttribute('data-turn-inner')).toBe('u1');
});

test("a search hit in another thread's question opens all of its text", async () => {
  const row = await pick('Which port does the API');
  expect(row.closest('[data-turn-inner]')?.getAttribute('data-turn-inner')).toBe('u2');
  expect(row.textContent).toContain('I write it into');
});

/** What a screen reader hears of a line: the names of its buttons, and the words beside them. */
function heard(line: HTMLElement): string {
  const copy = line.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
  copy.querySelectorAll('[aria-label]').forEach((el) => el.replaceWith(` ${el.getAttribute('aria-label')} `));
  return copy.textContent;
}

test.each(['t4', 't5', 't14', 't20'])('each word of the line is heard once: %s', async (id) => {
  renderApp(`#task=${id}`);
  // How the last turn ended: the notice of an early end with a cause, then the line.
  const end = await waitFor(() => {
    const block = [...document.querySelectorAll<HTMLElement>('[data-reply]')].at(-1);
    const parts = block
      ? [...block.querySelectorAll<HTMLElement>('.nd-notice, [data-turn-end]')]
      : [...document.querySelectorAll<HTMLElement>('[role="log"] .nd-notice')].slice(-1);
    expect(parts.map((part) => part.textContent).join('')).toMatch(/\S/);
    const all = document.createElement('div');
    all.append(...parts.map((part) => part.cloneNode(true)));
    return all;
  });
  const words = heard(end);
  for (const said of ['Failed', 'Interrupted', 'No reply', 'Changed', ' files', 'send your message', 'Steps'])
    expect(words.split(said).length - 1, `"${said}" in "${words}"`).toBeLessThanOrEqual(1);
  expect(words).not.toMatch(/\.\./);
  // How it ended says enough: it has no line, and no details, beside its whole cause.
  if (id === 't5') {
    expect(words).toBe('Interrupted: UAM stopped while this turn was running; it was not resumed or resent. ');
  } else expect(words).toContain(`this turn's details`);
});

test('the name of the line says what a press does', () => {
  const items = [user('u', 0), call('c', 1), said('a', 9)];
  const { redraw } = show(items, [turn('u', 0)], { live: true, working: true });
  const line = () => document.querySelector<HTMLElement>('[data-turn-steps] > :first-child .nd-turn-line')!;
  const named = (name: RegExp) => expect(screen.getByRole('button', { name })).toBe(line());
  named(/^Thinking\s*\. Show the steps so far$/);
  fireEvent.click(line());
  named(/^Thinking\s*\. Hide the steps so far$/);
  redraw(items, [turn('u', 0, 10)]);
  named(/^10s\s*\. Hide this turn's details$/);
  fireEvent.click(line());
  named(/^10s\s*\. Show this turn's details$/);
});

test('a turn in the details shows its copy with its own row, beside the words and not over them', async () => {
  await talk();
  openDetails();
  const actions = (id: string) =>
    within(details(id))
      .getAllByRole('button', { name: 'Copy message' })[0]
      .closest<HTMLElement>('.nd-work-actions, .nd-turn-actions')!;
  for (const id of ['u1', 'u2', 'u3', 'u4', 'u5']) {
    // At the end of its row, not of one that holds other turns: Nodaic shows them when the pointer or the focus is there.
    expect(actions(id).parentElement!.matches('li[data-actions], .nd-turn-row')).toBe(true);
    expect(actions(id).closest('[data-turn-inner]')).toBe(details(id));
  }
  // On a phone the row of another thread has its words and its time alone.
  expect(within(actions('u2')).getByRole('button', { name: 'Copy message' }).closest('.max-sm\\:hidden')).toBeTruthy();
  expect(within(actions('u1')).getByRole('button').closest('.max-sm\\:hidden')).toBeNull();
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
  expect(within(details('w')).getByText(/stopped the work at the budget/)).toBeTruthy();
  view.unmount();
  // The mock has the mark, as a real thread has.
  renderApp('?budget#task=t-handoff');
  await screen.findByText(/Success and error tones moved to/);
  expect(document.querySelectorAll('[data-reply]')).toHaveLength(1);
  expect(screen.queryByText(/spending limit its owner set/)).toBeNull();
});
