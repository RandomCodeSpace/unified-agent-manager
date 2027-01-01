// The prompts UAM sends on its own (a restart's note, the budget's wrap-up) are captions in the details, never the owner's message;
// restarts in a row fold into one; a started Thread's hand-off report is on its card; a turn's follow-ups close it.
import { fireEvent, render, within } from '@testing-library/react';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type ChildThread, type Item, type TurnTiming } from '../../src/api';
import { actionNames, contentOf, openDetails, openerOf, stepsIn, talked, titleOf } from './details';
import { Talk } from './talk';

// These tests draw the transcript without the mock service: no reply has receipts unless a test says so.
beforeEach(() => {
  vi.spyOn(api, 'receipts').mockResolvedValue({});
});

const at = (s: number) => new Date(Date.UTC(2026, 11, 13, 15, 41, 0) + s * 1000).toISOString();
const resumeText =
  'UAM restarted while you were waiting for my answer. Ask the unanswered question again now by calling the same tool that asked it.';
const ask = (id: string, s: number, status: 'failed' | 'pending' = 'failed'): Item => ({
  id,
  kind: 'tool',
  time: at(s),
  tool: {
    name: 'bash',
    status,
    input: '{"command":"deploy --pick"}',
    output:
      status === 'failed'
        ? 'Tool execution was interrupted before a result was recorded. Its effects may be absent or partial.'
        : undefined,
  },
});
const warning = (id: string, s: number): Item => ({
  id,
  kind: 'notice',
  time: at(s),
  text: 'Warning: 1 tool call(s) had no recorded result at resume.',
});
const resume = (n: number, s: number): [Item, TurnTiming] => [
  { id: `r${n}`, kind: 'user', time: at(s), text: resumeText },
  { id: `tr${n}`, user_item_id: `r${n}`, started_at: at(s), state: 'unknown', uam_prompt: 'resume_answer' },
];

/** The steps that tell what UAM did on its own. */
const uamNotes = (root: ParentNode) => stepsIn(root).filter((step) => titleOf(step).startsWith('UAM '));
/** The messages of the owner: each one has Edit. */
async function edited() {
  const messages = [...document.querySelectorAll<HTMLElement>('.nd-talk-user')];
  for (const message of messages) expect(await actionNames(message)).toContain('Edit message');
  return messages.length;
}
/** Whether the text stands in the conversation as words of the owner or of the agent. */
const isSaid = (text: string) => talked().some((words) => words.includes(text));
/** The exact text that the agent got: the step holds it, and shows it only while it is open. */
function exactText(note: HTMLElement) {
  const text = contentOf(note)!.querySelector('pre')!.textContent;
  fireEvent.click(openerOf(note));
  expect(contentOf(note)).toBeNull();
  fireEvent.click(openerOf(note));
  return text;
}

/** The transcript with its details open. What stands only there is not in the conversation before that. */
const show = (items: Item[], turnTimings: TurnTiming[], childThreads: ChildThread[] = []) => {
  const view = render(
    <Talk
      sessionId="s"
      items={items}
      turnTimings={turnTimings}
      childThreads={childThreads}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
      provider="copilot"
      workdir="/w"
      onEdit={() => {}}
    />,
  );
  expect(uamNotes(view.container)).toEqual([]);
  expect(view.queryByRole('region', { name: /^Started thread/ })).toBeNull();
  openDetails(view.container);
  return view;
};

describe("UAM's own prompts", () => {
  const owner: Item = { id: 'u', kind: 'user', time: at(0), text: 'Deploy the relay fix. Ask me first.' };
  const found: Item = { id: 'a', kind: 'assistant', time: at(2), text: 'I found three targets.' };
  const first: TurnTiming = { id: 't0', user_item_id: 'u', started_at: at(0), state: 'unknown' };

  test("a restart's note is one muted caption with no Edit, and its chevron opens the exact text", async () => {
    const [r1, t1] = resume(1, 60);
    const view = show([owner, found, ask('q0', 3), warning('w0', 59), r1, ask('q1', 61, 'pending')], [first, t1]);
    const [note, ...more] = uamNotes(view.container);
    expect(more).toEqual([]);
    expect(titleOf(note)).toBe('UAM restarted · asked the agent to repeat its question');
    // Only the owner's own message has Edit; the note is no bubble.
    expect(await edited()).toBe(1);
    expect(isSaid(resumeText)).toBe(false);
    expect(exactText(note)).toBe(resumeText);
    // The call the restart cut and the CLI's warning about it go: the question is asked again below.
    expect(view.queryByText(/had no result at resume/)).toBeNull();
    expect(view.queryByText(/1 failed/)).toBeNull();
  });

  test('restarts in a row fold into one row with their count, opening to one row per restart', () => {
    const [r1, t1] = resume(1, 60);
    const [r2, t2] = resume(2, 120);
    const [r3, t3] = resume(3, 180);
    const view = show(
      [
        owner,
        found,
        ask('q0', 3),
        warning('w0', 59),
        r1,
        ask('q1', 61),
        warning('w1', 119),
        r2,
        ask('q2', 121),
        warning('w2', 179),
        r3,
        ask('q3', 181, 'pending'),
      ],
      [first, t1, t2, t3],
    );
    const notes = uamNotes(view.container);
    expect(notes).toHaveLength(1);
    expect(titleOf(notes[0])).toMatch(
      /^UAM restarted 3 times while this question waited · asked again each time · last \d{1,2}:44/,
    );
    expect(view.queryByText(/had no result at resume/)).toBeNull();
    expect(view.queryByText(/failed/)).toBeNull();
    expect(view.getByText('I found three targets.')).toBeTruthy();
    const rows = stepsIn(view.container).filter((step) => titleOf(step).startsWith('Restarted.'));
    expect(rows.map(titleOf)).toEqual(Array(3).fill('Restarted. The question was asked again.'));
  });

  test("restart notes stored before their turns were marked as UAM's still fold into one caption, in any wording they had", async () => {
    // Old wording, and no uam_prompt on the turn: the record of a restart before the caption existed.
    const permission: Item = {
      id: 'p1',
      kind: 'user',
      time: at(60),
      text: 'UAM restarted while you were waiting for permission. Check the current state and request fresh permission before continuing. The restart grants no approval. Do not repeat completed actions.',
    };
    const again: Item = { ...permission, id: 'p2', time: at(120) };
    const view = show(
      [owner, found, ask('q0', 3), warning('w0', 59), permission, ask('q1', 61), warning('w1', 119), again],
      [
        first,
        { id: 'tp1', user_item_id: 'p1', started_at: at(60), state: 'unknown' },
        { id: 'tp2', user_item_id: 'p2', started_at: at(120), state: 'unknown' },
      ],
    );
    const notes = uamNotes(view.container);
    expect(notes).toHaveLength(1);
    expect(titleOf(notes[0])).toMatch(/^UAM restarted 2 times while this permission waited/);
    // No owner bubbles for them: only the owner's own message has Edit, and the CLI's restart noise goes.
    expect(await edited()).toBe(1);
    expect(isSaid('request fresh permission')).toBe(false);
    expect(view.queryByText(/failed/)).toBeNull();
  });

  test("the budget's wrap-up is a caption too", async () => {
    const wrap: Item = { id: 'w', kind: 'user', time: at(30), text: 'uam: this Thread reached the spending limit.' };
    const view = show(
      [owner, found, wrap, { id: 'h', kind: 'assistant', time: at(32), text: '## Done\nDeployed.' }],
      [
        { ...first, ended_at: at(10), state: 'completed' },
        { id: 'tw', user_item_id: 'w', started_at: at(30), ended_at: at(35), state: 'completed', uam_prompt: 'wrap' },
      ],
    );
    expect(uamNotes(view.container).map(titleOf)).toEqual([
      'UAM stopped the work at the budget · asked the agent for a handoff',
    ]);
    expect(await edited()).toBe(1);
  });

  test("a Ship's message is a caption with its exact text behind the chevron, and does not join a restart's", async () => {
    const text = 'Ship this work. Commit everything that belongs to it, and nothing else.';
    const [r1, t1] = resume(1, 60);
    const view = show(
      [owner, found, { id: 's', kind: 'user', time: at(30), text }, r1],
      [first, { id: 'ts', user_item_id: 's', started_at: at(30), state: 'cancelled', uam_prompt: 'ship' }, t1],
    );
    const [note, restarted] = uamNotes(view.container);
    expect(titleOf(note)).toBe('UAM ships this thread · asked the agent to commit, push and open the request');
    expect(titleOf(restarted)).toMatch(/^UAM restarted · /);
    expect(isSaid(text)).toBe(false);
    expect(exactText(note)).toBe(text);
    expect(await edited()).toBe(1);
  });
});

describe('hand-off report', () => {
  /** The card of the started thread: the step under its call opens it. */
  const openCard = (view: ReturnType<typeof show>) => {
    fireEvent.click(
      openerOf(stepsIn(view.container).find((step) => titleOf(step) === 'Document the Inventory class')!),
    );
    return view.getByRole('region', { name: 'Started thread Document the Inventory class' });
  };
  const spawn: Item = {
    id: 'call',
    kind: 'tool',
    time: at(1),
    tool: { name: 'uam_create_task', status: 'completed', input: '{"prompt":"go"}' },
  };
  const child: ChildThread = {
    id: 'child',
    name: 'Document the Inventory class',
    call_id: 'call',
    events: [
      { at: at(2), kind: 'started' },
      { at: at(90), kind: 'end', end: 'completed', files: 1 },
      {
        at: at(91),
        kind: 'report',
        report: {
          failed: 1,
          checks: [{ command: 'python3 -m pytest -q tests/', failed: true, detail: 'exit 1' }],
          ahead: 1,
          branch: 'uam/document-the-inventory-class',
          base: 'main',
          merge: 'clean',
        },
      },
    ],
  };
  const items: Item[] = [
    { id: 'u', kind: 'user', time: at(0), text: 'Start a thread' },
    spawn,
    { id: 'a', kind: 'assistant', time: at(3), text: 'Started it.' },
  ];
  const timings: TurnTiming[] = [
    { id: 't', user_item_id: 'u', started_at: at(0), ended_at: at(4), state: 'completed' },
  ];

  test("the card's second line carries the report, a failed check in red, and its third event lists the rows", () => {
    const view = show(items, timings, [child]);
    const card = openCard(view);
    expect(within(card).getByText('Completed')).toBeTruthy();
    const failed = within(card).getByText(/1 check failed/);
    expect(failed.getAttribute('data-tone')).toBe('danger');
    expect(card.textContent).toContain('1 commit ahead of main');
    expect(card.textContent).toContain('merges clean');
    // Passes are never counted: the report lists failed and unverified checks only.
    expect(card.textContent).not.toMatch(/passed/);
    fireEvent.click(within(card).getByRole('button', { name: '3 events' }));
    const list = within(within(card).getByRole('list', { name: 'Events of Document the Inventory class' }));
    const report = list.getAllByRole('listitem')[2];
    expect(report.textContent).toContain('Hand-off report');
    const terms = [...report.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    expect(terms).toEqual([
      ['Checks', 'python3 -m pytest -q tests/ failed, exit 1'],
      ['Commits', '1 ahead of main on uam/document-the-inventory-class'],
      ['Merge', 'Merges into main without conflicts (read-only check)'],
    ]);
  });

  test('a report is no turn event: the card stays Completed, with no report line while a new turn runs', () => {
    const working = { ...child, events: [...child.events, { at: at(120), kind: 'message' as const }] };
    const view = show(items, timings, [working]);
    const card = openCard(view);
    expect(within(card).getByText('Working')).toBeTruthy();
    expect(card.textContent).not.toContain('check failed');
  });
});

describe('a turn with follow-ups', () => {
  test('ends when its last follow-up ends: the final reply gets its receipts', async () => {
    const items: Item[] = [
      { id: 'u', kind: 'user', time: at(0), text: 'Build it' },
      { id: 'a1', kind: 'assistant', time: at(5), text: 'Started the build in the background.' },
      {
        id: 'b',
        kind: 'tool',
        time: at(32),
        tool: { name: 'bash', status: 'failed', input: '{"command":"make t1"}', exit_code: 2 },
      },
      { id: 'a2', kind: 'assistant', time: at(35), text: 'Ran `make t1`.' },
    ];
    const read = vi.spyOn(api, 'receipts').mockResolvedValue({
      a2: { contradicted: [{ kind: 'command', claim: 'make t1', note: 'exit 2', item_id: 'b' }], unrecorded: [] },
    });
    onTestFinished(() => read.mockRestore());
    const view = show(items, [
      { id: 't', user_item_id: 'u', started_at: at(0), ended_at: at(10), state: 'completed' },
      { id: 'f', started_at: at(30), ended_at: at(40), state: 'completed' },
    ]);
    // The end line counts the contradicted claim; its stamp is in the details the line opens.
    await view.findByText('1 claim contradicted');
    expect(within(await view.findByRole('list', { name: 'Receipts' })).getByText(/make t1/)).toBeTruthy();
  });
});
