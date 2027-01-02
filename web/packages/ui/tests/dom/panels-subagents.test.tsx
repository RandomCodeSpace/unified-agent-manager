import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { RUNS_KEPT } from '../../src/lib/subagents';
import * as mockData from '../../src/mock/data';
import { isBehind, joinedWords } from './look';
import { log, openPage, openTask, wide, type User } from './render';
import { openDetails } from './details';

describe('subagents', () => {
  /** The page Agents, which stands in the place of the work column's sections. */
  const page = async () => within(await screen.findByRole('region', { name: 'Agents' }));
  // The turns' details hold their replies' chips (the live rows left the transcript for the work column).
  const chip = async (user: User, name: RegExp) =>
    waitFor(async () => {
      openDetails(document.querySelector('.nd-conversation-view') ?? document.body);
      return log().getByRole('button', { name });
    });
  const FOLD = /^\d+ (finished|stopped)/;
  /** Shows what ended too. */
  const unfold = async (user: User, list: Awaited<ReturnType<typeof page>>) => {
    for (const fold of list.queryAllByRole('button', { name: FOLD, expanded: false })) await user.click(fold);
  };
  // A press opens the agent in its row; "Open the conversation" shows it in the Conversation pane.
  const open = async (user: User, row: RegExp) => {
    const index = await openPage(user, 'Agents');
    await unfold(user, index);
    await user.click(index.getByRole('button', { name: row }));
    await asConversation(user);
    return index;
  };
  const cardOf = (row: HTMLElement) => within(row.closest<HTMLElement>('.nd-row')!);
  const flashed = () => document.querySelector<HTMLElement>('[data-nd-flash]');
  // A subagent opens in the Conversation pane: its transcript, under the header's bar.
  const view = async (name: string) => screen.findByRole('region', { name: `Transcript of ${name}` });
  const bar = () => screen.getByRole('group', { name: /^State: / });
  const asConversation = async (user: User) =>
    user.click(await screen.findByRole('button', { name: 'Open the conversation' }));

  test('the page lists the agents by their message, failed ones first and the ended ones folded; a press opens one in its row, and its conversation in the pane', async () => {
    wide();
    const { user } = await openTask('t8');
    const index = await openPage(user, 'Agents');
    // No window: the conversation stays as it is, beside the page.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isBehind(screen.getByRole('region', { name: 'Conversation' }))).toBe(false);
    const group = within(
      index.getByRole('region', { name: /^“Audit templates\/post\.html for accessibility problems/ }),
    );
    expect(group.getAllByRole('button')[0].textContent).toContain('Go to the message');
    const counts = within(index.getByRole('group', { name: 'Show only' }));
    expect(counts.getAllByRole('button').map((b) => b.textContent)).toEqual(['3 running', '1 failed', '1 ended']);
    const names = () => group.getAllByRole('button', { name: /, (running|failed|finished|stopped)$/ });
    expect(names()[0].textContent.replaceAll(/\s+/g, ' ')).toMatch(
      /^Run the accessibility linter axe-core is not installed in this project\./,
    );
    expect(names()).toHaveLength(4);
    expect(group.getByRole('button', { name: '1 finished', expanded: false })).toBeTruthy();
    // A count shows only these, and again all.
    await user.click(counts.getByRole('button', { name: '1 failed' }));
    expect(names()).toHaveLength(1);
    await user.click(counts.getByRole('button', { name: '1 failed' }));
    expect(names()).toHaveLength(4);
    // The row opens in its place: what it was asked, its error in full, what it used.
    const row = names()[0];
    await user.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    const card = cardOf(row);
    expect(card.getByText('Run axe on the rendered post page and report violations.')).toBeTruthy();
    expect(card.getByText('axe-core is not installed in this project.')).toBeTruthy();
    expect(card.getByText('Claude Haiku 4.5, high effort, 41.8K tokens, 3 steps')).toBeTruthy();
    expect(card.queryByRole('button', { name: /^Stop subagent/ })).toBeNull();
    expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull();
    // One at a time.
    await user.click(names()[1]);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    await user.click(row);
    await user.click(card.getByRole('button', { name: 'Open the conversation' }));
    // The pane: its transcript in the Thread's place, the bar red, the URL its own. The page stays beside it.
    const transcript = await view('Run the accessibility linter');
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    expect(bar().getAttribute('aria-label')).toBe('State: Failed');
    expect(window.location.hash).toBe('#task=t8&agent=a3');
    // The error is said once, at the end under Error, as what went back to the thread; not again as a result.
    const error = await screen.findByRole('region', { name: 'Error' });
    expect(error.textContent).toContain('axe-core is not installed in this project.');
    expect(error.textContent).toContain('to Accessibility pass on the post template');
    expect(within(transcript).queryByRole('region', { name: 'Result' })).toBeNull();
    // The next agent is one press away, and the focus stays in the list.
    await user.click(names()[1]);
    expect(await view('Survey templates for missing alt text and labels')).toBeTruthy();
    expect(document.activeElement).toBe(names()[1]);
  });
  test('the arrow keys go through the page; Escape closes the row, then the search, then the page, and the focus goes back to the head', async () => {
    wide();
    const { user } = await openTask('t8');
    const head = await screen.findByRole('button', { name: /Show every agent$/ });
    const index = await openPage(user, 'Agents');
    expect(document.activeElement).toBe(index.getByRole('button', { name: 'Back' }));
    const rows = index.getAllByRole('button', { name: /, (running|failed|finished|stopped)$/ });
    rows[0].focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard('{Enter}');
    expect(rows[1].getAttribute('aria-expanded')).toBe('true');
    await user.keyboard('{Escape}');
    expect(rows[1].getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(rows[1]);
    const search = index.getByRole('button', { name: 'Search the agents' });
    await user.click(search);
    expect(document.activeElement).toBe(index.getByRole('searchbox', { name: 'Search the agents' }));
    await user.keyboard('contrast{Escape}');
    expect(index.queryByRole('searchbox')).toBeNull();
    expect(document.activeElement).toBe(search);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Back' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(head));
  });
  test('a hidden column opens for the page and closes with it', async () => {
    wide();
    const { user } = await openTask('t22');
    await user.click(await screen.findByRole('button', { name: 'Work column' }));
    const from = await chip(user, /^22 subagents · /);
    await user.click(from);
    await page();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.querySelector('[data-work-column]')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(from));
  });
  test('over the page (a narrow window) the page fills the panel, and Back leads to Work', async () => {
    const { user } = await openTask('t8');
    const index = await openPage(user, 'Agents');
    expect(screen.getByRole('dialog', { name: 'Work' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close work' })).toBeNull();
    await user.click(index.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: 'Close work' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Todos' })).toBeTruthy();
  });
  test('an agent that waits on the owner says what it needs', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    const now = new Date().toISOString();
    t8.interactions = [
      ...t8.interactions,
      {
        id: 'perm-a1',
        kind: 'permission',
        title: 'Run shell command',
        detail: 'npx html-validate templates/',
        state: 'pending',
        time: now,
        agent_id: 'a1',
        options: [{ id: 'once', label: 'Allow once' }],
      },
      { id: 'ask-a2', kind: 'question', title: 'Which contrast level?', state: 'pending', time: now, agent_id: 'a2' },
    ];
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openPage(user, 'Agents');
    expect(
      index.getByRole('button', {
        name: /^Survey templates for missing alt text and labels Needs permission: Run shell command\s*, running$/,
      }),
    ).toBeTruthy();
    expect(
      index.getByRole('button', { name: /^Check contrast of the theme tokens Needs answer\s*, running$/ }),
    ).toBeTruthy();
    vi.restoreAllMocks();
  });
  test("a Utility name leads the row; the agent's own name, its kind and the background are in the opened row, and the foot says where names come from", async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.map((x) =>
      x.id === 'a3' ? { ...x, label: 'Accessibility lint', type: 'explore', background: true } : x,
    );
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openPage(user, 'Agents');
    const row = index.getByRole('button', { name: /^Accessibility lint axe-core .*, failed$/ });
    await user.click(row);
    expect(cardOf(row).getByText('Run the accessibility linter.')).toBeTruthy();
    expect(cardOf(row).getByText(/, kind explore, in the background$/)).toBeTruthy();
    expect(cardOf(row).getByRole('button', { name: 'Copy the agent ID' })).toBeTruthy();
    expect(index.getByText('Names from each prompt, Utility model')).toBeTruthy();
    // A search finds both names, and says so when it finds nothing.
    await user.click(index.getByRole('button', { name: 'Search the agents' }));
    const search = index.getByRole('searchbox', { name: 'Search the agents' });
    await user.type(search, 'accessibility linter');
    expect(index.getAllByRole('button', { name: /, (running|finished|failed|stopped)$/ })).toEqual([row]);
    await user.type(search, 'zzz');
    expect(index.getByText('Nothing matches “accessibility linterzzz”.')).toBeTruthy();
    vi.restoreAllMocks();
  });
  test('Escape in the conversation of an agent goes back to the thread', async () => {
    wide();
    const { user } = await openTask('t8');
    await open(user, /^Check contrast of the theme tokens .*, running$/);
    const transcript = await view('Check contrast of the theme tokens');
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Transcript of Check contrast of the theme tokens' })).toBeNull(),
    );
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(false);
    expect(window.location.hash).toBe('#task=t8');
    await page();
  });
  test("the chip in a turn's details opens the page at its message, unfolded; the Thread crumb of an agent leads to where it was spawned", async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user } = await openTask('t22');
    const held = await chip(user, /^12 subagents · [\d.]+M tokens · 11 finished · 1 running/);
    await user.click(held);
    const list = await page();
    // One of the twelve worked again for a later message, and stands there.
    const first = within(list.getByRole('region', { name: /^“Audit every Go and TS package/ }));
    expect(first.getByRole('button', { name: '11 finished', expanded: true })).toBeTruthy();
    expect(first.getAllByRole('button', { name: /^Audit package / })).toHaveLength(11);
    expect(list.getByRole('button', { name: '20 finished', expanded: false })).toBeTruthy();
    const row = first.getByRole('button', { name: /^Audit package internal\/web .*, finished$/ });
    await user.click(row);
    const said = (await cardOf(row).findByText(/exports? without callers\.$/)).textContent!;
    await asConversation(user);
    const transcript = within(await view('Audit package internal/web'));
    // Read as a conversation: what it was asked first, its work, and what went back to the thread at the end, green.
    expect(within(bar()).getByText('Finished')).toBeTruthy();
    const result = await transcript.findByRole('region', { name: 'Result' });
    expect(result.textContent).toContain('returned to');
    expect(result.querySelector('p')!.textContent).toBe(said);
    // Its last message is that result: drawn once.
    await waitFor(() => expect(transcript.queryByText(/Loading/)).toBeNull());
    expect(transcript.getAllByText(said)).toHaveLength(1);
    expect(transcript.queryByRole('textbox')).toBeNull();
    await user.click(within(bar()).getByRole('button', { name: /^Back to / }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
    // It lands on the step of its call, in the steps of its turn.
    await waitFor(() => expect(flashed()?.textContent).toContain('Audit package internal/web'));
  });
  test('Stop on the bar is confirmed; a failed stop says so, an accepted one waits for the run to end', async () => {
    wide();
    const { user } = await openTask('t8');
    const index = await open(user, /^Check contrast of the theme tokens .*, running$/);
    let transcript = within(await view('Check contrast of the theme tokens'));
    expect(await transcript.findByText(/is 2\.85:1, below AA/)).toBeTruthy();
    const refused = vi.spyOn(api, 'cancelSubagent').mockRejectedValueOnce(new Error('the provider did not answer'));
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Stop subagent “Check contrast of the theme tokens”?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Stop subagent' }));
    // The failure stands in the view, under its bar, and not only in the tip of the button. The row of the
    // subagent beside it does not say it a second time.
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).toBe('Could not stop it: the provider did not answer');
    expect(bar().closest('header')!.nextElementSibling).toBe(failure);
    expect(index.queryByRole('alert')).toBeNull();
    // Back in the thread there is no view that says it: then the row does.
    await user.click(within(bar()).getByRole('button', { name: /^Back to / }));
    expect((await index.findByRole('alert')).textContent).toBe('Could not stop it: the provider did not answer');
    await asConversation(user);
    transcript = within(await view('Check contrast of the theme tokens'));
    refused.mockRestore();
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop subagent' }));
    // Stopped, it stays open where it was read and says why; the bar has nothing left to stop.
    expect(await transcript.findByText('Stopped by you.')).toBeTruthy();
    expect(within(bar()).queryByRole('button', { name: /^Stop subagent/ })).toBeNull();
    // The open row stays in view as it ends, and says why too.
    const row = index.getByRole('button', { name: /^Check contrast of the theme tokens .*, stopped$/ });
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(cardOf(row).getByText('Stopped by you.')).toBeTruthy();
  });

  test('Stop and its confirmation name a subagent as its row does', async () => {
    const state = mockData.seed();
    const a2 = state.tasks.find((t) => t.id === 't8')!.subagents!.find((s) => s.id === 'a2')!;
    a2.label = 'Contrast Check';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t8');
    await open(user, /^Contrast Check .*, running$/);
    await view('Contrast Check');
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Contrast Check' }));
    expect(await screen.findByRole('alertdialog', { name: 'Stop subagent “Contrast Check”?' })).toBeTruthy();
  });

  test('an agent with several runs lists them in its row, with who asked and what each said; a press goes to that place of its conversation', async () => {
    wide();
    const { user } = await openTask('t22');
    const index = await openPage(user, 'Agents');
    // One agent is one row, below the message that it worked for last.
    const rows = index.getAllByRole('button', { name: /^Audit package internal\/store / });
    expect(rows).toHaveLength(1);
    expect(rows[0].closest('section')!.getAttribute('aria-label')).toMatch(/^“Retry the failed ones/);
    await user.click(rows[0]);
    const card = cardOf(rows[0]);
    const runs = () => card.getAllByRole('button', { name: /^(First run|You asked again|The thread asked again), / });
    expect(runs().map((run) => run.textContent.split(',')[0])).toEqual([
      'First run',
      'You asked again',
      'The thread asked again',
    ]);
    expect(await card.findByText('internal/store: 1 exports without callers.')).toBeTruthy();
    expect(card.getByText('internal/store test helpers: 1 export without callers.')).toBeTruthy();
    await user.click(runs()[1]);
    await view('Audit package internal/store');
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });

  test('an agent whose record is full says that runs between are not kept, and a run without its time is no way to anywhere', async () => {
    wide();
    const state = mockData.seed();
    const agent = state.tasks.find((t) => t.id === 't8')!.subagents!.find((s) => s.id === 'a2')!;
    agent.runs = Array.from({ length: RUNS_KEPT }, (_, i) => ({
      trigger: i ? ('agent' as const) : ('spawn' as const),
      status: 'completed' as const,
      started_at: i === 1 ? undefined : new Date(Date.now() - (RUNS_KEPT - i) * 60_000).toISOString(),
    }));
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t8');
    const index = await openPage(user, 'Agents');
    const row = await index.findByRole('button', { name: /^Check contrast of the theme tokens / });
    await user.click(row);
    const card = cardOf(row);
    expect(card.getAllByText('Runs between are not kept.')).toHaveLength(1);
    // The one after the gap has no time, so it is words alone.
    expect(card.getByText('The thread asked again', { exact: true }).closest('button')).toBeNull();
    expect(card.getAllByRole('button', { name: /^The thread asked again, / })).toHaveLength(RUNS_KEPT - 2);
  });

  test('picking a run never calls it gone while the transcript can still show it: the first run is the start, a fresh running run the end', async () => {
    wide();
    const { user } = await openTask('t8');
    const index = await open(user, /^Check contrast of the theme tokens .*, running$/);
    const transcript = await view('Check contrast of the theme tokens');
    await within(transcript).findByText(/is 2\.85:1, below AA/);
    await user.click(index.getByRole('button', { name: /^The thread asked again/ }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
    transcript.scrollTop = 40;
    await user.click(index.getByRole('button', { name: /^First run/ }));
    await waitFor(() => expect(transcript.scrollTop).toBe(0));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });
  test('a subagent another spawned sits under it; its trail leads back up a level', async () => {
    const { user } = await openTask('t8');
    await open(user, /^Verify store callers .*, running$/);
    await view('Verify store callers');
    // The trail: the Thread, the subagent that spawned it, then this one, current; its type beside the time.
    const trail = within(screen.getByRole('navigation', { name: 'Trail' }));
    expect([...document.querySelectorAll('nav[aria-label="Trail"] li')].map((li) => li.textContent)).toEqual([
      'notes-site',
      '',
      'Check contrast of the theme tokens',
      'Verify store callers',
    ]);
    // The way is long: the thread between its ends is behind "…".
    await user.click(trail.getByRole('button', { name: 'Show the levels above' }));
    expect(await screen.findByRole('menuitem', { name: 'Accessibility pass on the post template' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(trail.getByText('Verify store callers').closest('[aria-current="page"]')).toBeTruthy();
    expect(bar().textContent).toContain('task');
    await user.click(trail.getByRole('button', { name: 'Check contrast of the theme tokens' }));
    expect(await view('Check contrast of the theme tokens')).toBeTruthy();
  });
  // A background launch's call is never read, so its transcript must not wait for that body.
  test("a background subagent's transcript does not wait for a call body it never reads", async () => {
    const original = mockData.seed;
    const seed = vi.spyOn(mockData, 'seed').mockImplementation(() => {
      const state = original();
      const task = state.tasks.find((t) => t.id === 't15')!;
      task.subagents = (task.subagents ?? []).map((s) => (s.id === 'a5' ? { ...s, background: true } : s));
      return state;
    });
    try {
      const { user } = await openTask('t15');
      await open(user, /^Audit the remaining packages/);
      const transcript = within(await view('Audit the remaining packages'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(transcript.queryByText('Details load as you scroll here…')).toBeNull();
    } finally {
      seed.mockRestore();
    }
  });

  test('older subagents load from the record on request and open in the pane; where they were spawned is gone, and it says so', async () => {
    const { user } = await openTask('t15');
    const index = await openPage(user, 'Agents');
    await user.click(index.getByRole('button', { name: 'Show older subagents' }));
    // Their calls are not in the history held here: they wait under "Earlier in the conversation".
    const earlier = within(await index.findByRole('region', { name: 'Earlier in the conversation' }));
    await unfold(user, index);
    await user.click(earlier.getByRole('button', { name: /^Audit package batch 2/ }));
    await asConversation(user);
    expect(await view('Audit package batch 2')).toBeTruthy();
    await user.click(within(bar()).getByRole('button', { name: /^Back to / }));
    // Locating pages through the record first; under coverage instrumentation that outlasts the default wait.
    const said = await screen.findAllByText(
      /^Where this subagent was spawned is not in the retained history/,
      {},
      { timeout: 15000 },
    );
    const alert = said.map((node) => node.closest<HTMLElement>('div[role="alert"]')).find(Boolean);
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
  test('the words of each row stand apart for a screen reader, and no subagent takes a message', async () => {
    const { user } = await openTask('t22');
    const index = await openPage(user, 'Agents');
    await user.click(index.getByRole('button', { name: '34 ended' }));
    // The filter shows all that ended.
    const rows = index.getAllByRole('button', { name: /, (finished|stopped)$/ });
    expect(rows).toHaveLength(34);
    expect(rows.flatMap(joinedWords)).toEqual([]);
    await user.click(index.getByRole('button', { name: /^Audit package cmd\/tool9 .*, finished$/ }));
    await asConversation(user);
    expect(within(await view('Audit package cmd/tool9')).queryByRole('textbox')).toBeNull();
    // The composer stays, read-only: no message, its settings locked, a way back to the thread to write.
    expect(screen.getByText('Subagents take no messages.', { exact: false })).toBeTruthy();
    expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(true);
  });
});

// One mark moves in the pane: the strip's live line (r13 A). The header's state, the running step and everything else are still, in words and colour.
