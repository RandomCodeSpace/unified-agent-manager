import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { isBehind, joinedWords } from './look';
import { COUNT, log, openSubagentIndex, openTask, openTool, wide, type User } from './render';
import { openDetails } from './details';

describe('subagents', () => {
  /** The sheet is still up, also while a reader over it puts it out of a screen reader's reach. */
  const sheetUp = () =>
    [...document.querySelectorAll('[role="dialog"]')].some(
      (d) => d.querySelector('h2')?.textContent === 'Agents and commands',
    );
  // The strip's sheet: one box for the subagents.
  const sheet = async () => within(await screen.findByRole('dialog', { name: 'Agents and commands' }));
  // The turns' details hold their replies' chips (the live rows left the transcript for the work column).
  const chip = async (user: User, name: RegExp) =>
    waitFor(async () => {
      openDetails(document.querySelector('.nd-conversation-view') ?? document.body);
      return log().getByRole('button', { name });
    });
  // A subagent opens from the strip's sheet: its row's reader, then "Open as conversation".
  const open = async (user: User, row: RegExp) => {
    const index = await openSubagentIndex(user);
    const all = index.queryByRole('button', { name: /^All \d/ });
    if (all && all.getAttribute('aria-pressed') !== 'true') await user.click(all);
    await user.click(index.getByRole('button', { name: row }));
    await asConversation(user);
  };
  /** A row's name alone: its button also says what the subagent does, its counts and its state. */
  const nameOf = (row: HTMLElement) => row.querySelector('.truncate')!.firstChild!.textContent!;
  const flashed = () => document.querySelector<HTMLElement>('[data-nd-flash]');
  // A subagent opens in the Conversation pane: its transcript, under the header's bar.
  const view = async (name: string) => screen.findByRole('region', { name: `Transcript of ${name}` });
  const bar = () => screen.getByRole('group', { name: /^State: / });
  // A row in the sheet opens its reader; the reader's "Open as conversation" shows it in the pane.
  const asConversation = async (user: User) =>
    user.click(await screen.findByRole('button', { name: 'Open as conversation' }));

  // The strip's Subagents tab: subagents by the message that started their reply, filters, and a pick that opens its reader beside the list.
  test("the strip's subagent list groups subagents by their message; a pick reads it beside the list, and Open as conversation shows it in the Conversation pane", async () => {
    const { user } = await openTask('t8');
    // The header has no Subagents button any more: the strip counts them.
    expect(document.querySelector('header')!.textContent).not.toContain('Subagents');
    const index = await openSubagentIndex(user);
    const group = within(
      index.getByRole('region', { name: /^“Audit templates\/post\.html for accessibility problems/ }),
    );
    expect(group.getByRole('button', { name: /^Jump to the subagents of/ })).toBeTruthy();
    // Its turn number stands before the message, for the reference rows' "from turn N": the todo reader's number for the same turn.
    expect(group.getByText('Turn 4')).toBeTruthy();
    // Chips only for the states some subagent is in: none stopped here. It opens on Running while any runs.
    expect(index.getByRole('button', { pressed: true }).textContent).toBe('Running 3');
    expect(index.getAllByRole('button', { pressed: false }).map((b) => b.textContent)).toEqual([
      'Failed 1',
      'Finished 1',
      'All 5',
    ]);
    expect(index.getByRole('button', { name: 'Finished 1' }).getAttribute('data-tone')).toBe('neutral');
    expect(index.getByRole('button', { name: 'All 5' }).getAttribute('data-tone')).toBe('neutral');
    await user.click(index.getByRole('button', { name: 'Failed 1' }));
    expect(index.queryByRole('button', { name: /^Check the heading order/ })).toBeNull();
    await user.click(index.getByRole('button', { name: /^Run the accessibility linter/ }));
    // Its reader opens over the sheet, which stays open, its error whole; the conversation stays.
    const peek = within(await screen.findByRole('dialog', { name: 'Run the accessibility linter' }));
    expect(peek.getByText('axe-core is not installed in this project.')).toBeTruthy();
    expect(sheetUp()).toBe(true);
    expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull();
    await user.click(peek.getByRole('button', { name: 'Open as conversation' }));
    // The pane: its transcript in the Thread's place, the sheet gone, the bar red, the URL its own.
    const transcript = await view('Run the accessibility linter');
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bar().getAttribute('aria-label')).toBe('State: Failed');
    expect(within(bar()).getByText('Failed')).toBeTruthy();
    expect(window.location.hash).toBe('#task=t8&agent=a3');
    // The error is said once, at the end under Error, as what went back to the thread; not again as a result.
    const error = await screen.findByRole('region', { name: 'Error' });
    expect(error.textContent).toContain('axe-core is not installed in this project.');
    expect(error.textContent).toContain('to Accessibility pass on the post template');
    expect(screen.queryByRole('region', { name: 'Result' })).toBeNull();
    // The count line keeps the Thread's agents, as in the Thread; no switcher of its own.
    expect(screen.getByRole('button', { name: COUNT.agents })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Subagents' })).toBeNull();
  });
  test("the sheet opens on its first row: the arrows move at once, a row's reader closes back to that row, and the sheet back to its button", async () => {
    wide();
    const { user } = await openTask('t8');
    const button = await screen.findByRole('button', { name: /Show the subagents$/ });
    const index = await openSubagentIndex(user);
    expect(index.getByText('Esc')).toBeTruthy();
    expect(index.getByText('↑') && index.getByText('↓')).toBeTruthy();
    expect(index.getByText('↵')).toBeTruthy();
    const rows = index.getAllByRole('button', { name: /, (running|failed|finished|idle|stopped)/ });
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(index.getByRole('searchbox', { name: 'Search agents and commands' }));
    // Enter on a row: its reader opens over the sheet, the row marked open.
    rows[1].focus();
    await user.keyboard('{Enter}');
    const name = nameOf(rows[1]);
    const peek = await screen.findByRole('dialog', { name });
    expect(within(peek).getByRole('button', { name: 'Open as conversation' })).toBeTruthy();
    expect(rows[1].getAttribute('aria-expanded')).toBe('true');
    // A press inside the reader is not a press away from the sheet.
    await user.click(within(peek).getByRole('heading', { name }));
    expect(sheetUp()).toBe(true);
    expect(screen.getByRole('dialog', { name })).toBeTruthy();
    // Esc closes the reader alone and focus goes back to the row; Esc again closes the sheet.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(rows[1]));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
  test("with no room beside the sheet, a row's reader opens over the list; Close and Esc return to the row", async () => {
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    expect(index.getByText('Esc')).toBeTruthy();
    expect(index.getByText('↑') && index.getByText('↓')).toBeTruthy();
    expect(index.getByText('↵')).toBeTruthy();
    const rows = index.getAllByRole('button', { name: /, (running|failed|finished|idle|stopped)/ });
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    await user.keyboard('{ArrowDown}{Enter}');
    const name = nameOf(rows[1]);
    const peek = await screen.findByRole('dialog', { name });
    // Focus is in the reader, and the list and its search are out of reach.
    await waitFor(() => expect(peek.contains(document.activeElement)).toBe(true));
    expect(isBehind(screen.getByRole('searchbox', { name: 'Search agents and commands', hidden: true }))).toBe(true);
    await user.click(within(peek).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rows[1]));
    // Esc closes the reader alone: the sheet stays.
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rows[1]));
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
  });
  test('a subagent waiting on the owner says what it needs', async () => {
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
    const index = await openSubagentIndex(user);
    expect(
      index.getByRole('button', {
        name: /^Survey templates for missing alt text and labels Needs permission: Run shell command .*, running$/,
      }),
    ).toBeTruthy();
    expect(
      index.getByRole('button', { name: /^Check contrast of the theme tokens Needs answer 2 runs .*, running$/ }),
    ).toBeTruthy();
    vi.restoreAllMocks();
  });
  test("a Utility name leads the row with the agent's own after it; the footer says where names come from", async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.map((x) => (x.id === 'a3' ? { ...x, label: 'Accessibility lint' } : x));
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: 'All 5' }));
    const row = index.getByRole('button', { name: /^Accessibility lint Run the accessibility linter .*, failed$/ });
    expect(row.textContent).toContain('Accessibility lint Run the accessibility linter');
    // Without a label the row keeps the agent's own name alone.
    expect(index.getByRole('button', { name: /^Check contrast of the theme tokens (?!Check)/ })).toBeTruthy();
    expect(index.getByText('Names from each prompt, Utility model')).toBeTruthy();
    const search = index.getByRole('searchbox', { name: 'Search agents and commands' });
    await user.type(search, 'accessibility lint');
    expect(index.getAllByRole('button', { name: /, (running|finished|failed|stopped)$/ })).toEqual([row]);
    vi.restoreAllMocks();
  });
  test('a slug of the Utility name is not repeated, a background run is an icon, and the reader names the model', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.map((x) =>
      x.id === 'a3'
        ? { ...x, name: 'run-the-accessibility_linter', label: 'Run the Accessibility linter', background: true }
        : x,
    );
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: 'All 5' }));
    const row = index.getByRole('button', { name: /^Run the Accessibility linter in the background .*, failed$/ });
    expect(row.textContent).not.toContain('run-the-accessibility_linter');
    expect(within(row).getByText('in the background').className).toBe('sr-only');
    expect(within(row).getByTitle('In the background')).toBeTruthy();
    await user.click(row);
    const peek = within(await screen.findByRole('dialog', { name: 'Run the Accessibility linter' }));
    expect(peek.getByText(/Claude Haiku 4\.5/)).toBeTruthy();
    vi.restoreAllMocks();
  });
  test('one subagent reads "1 subagent"', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.filter((x) => x.id === 'a3');
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    expect(index.getByRole('searchbox', { name: 'Search agents and commands' }).getAttribute('placeholder')).toBe(
      'Search 1 subagent',
    );
    vi.restoreAllMocks();
  });
  test("a row opens the subagent in the pane; the work column's Agents head opens the sheet on the whole list", async () => {
    wide();
    const { user } = await openTask('t8');
    const opened = async () => {
      const dialog = await screen.findByRole('dialog', { name: 'Agents and commands' });
      expect(within(dialog).getByRole('heading', { name: 'Agents and commands' })).toBeTruthy();
      return dialog;
    };
    const closed = async () => {
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    // A subagent opened in the Conversation pane: Esc goes back to the thread, as Back does.
    await open(user, /^Check contrast of the theme tokens .*, running$/);
    const transcript = await view('Check contrast of the theme tokens');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Transcript of Check contrast of the theme tokens' })).toBeNull(),
    );
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(false);
    expect(window.location.hash).toBe('#task=t8');
    // The column's Agents head: the sheet on the whole list.
    await user.click(screen.getByRole('button', { name: /Show the subagents$/ }));
    const fromStrip = await opened();
    expect(
      within(fromStrip).getByRole('searchbox', { name: 'Search agents and commands' }).getAttribute('placeholder'),
    ).toBe('Search 5 subagents');
    expect(within(fromStrip).queryByRole('button', { name: /^From / })).toBeNull();
    await closed();
  });
  test("the chip in a turn's details opens the same sheet as the column, on the list of its reply until “From … ×” lifts it", async () => {
    const { user } = await openTask('t22');
    await openSubagentIndex(user);
    const fromStrip = (await screen.findByRole('dialog', { name: 'Agents and commands' })).id;
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(await chip(user, /^12 subagents · [\d.]+M tokens · 11 finished · 1 running/));
    const fromChip = await screen.findByRole('dialog', { name: 'Agents and commands' });
    expect(fromChip.id).toBe(fromStrip);
    const filter = within(fromChip).getByRole('button', { name: /^From .*show every message's subagents$/ });
    await user.click(within(fromChip).getByRole('button', { name: 'All 12' }));
    expect(within(fromChip).getAllByRole('button', { name: /, (running|failed|finished)/ })).toHaveLength(12);
    await user.click(filter);
    expect(within(fromChip).queryByRole('button', { name: /^From / })).toBeNull();
  });
  test("an earlier reply's chip opens the sheet on its list; a row opens the subagent, whose Thread crumb leads to where it was spawned", async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user } = await openTask('t22');
    const held = await chip(user, /^12 subagents · [\d.]+M tokens · 11 finished · 1 running/);
    expect(held.getAttribute('aria-expanded')).toBeNull();
    await user.click(held);
    const list = await sheet();
    // It opens on the running one; All shows that reply's rows alone, all of them: the running one first.
    expect(list.getAllByRole('button', { name: /^Audit package / })).toHaveLength(1);
    await user.click(list.getByRole('button', { name: 'All 12' }));
    const rows = list.getAllByRole('button', { name: /^Audit package / });
    expect(rows).toHaveLength(12);
    expect(rows[0].textContent.trim()).toMatch(/Audit package internal\/store .*, running$/);
    await user.click(list.getByRole('button', { name: /^Audit package internal\/web .*, finished$/ }));
    await asConversation(user);
    const transcript = within(await view('Audit package internal/web'));
    // Read as a conversation: what it was asked first, its work, and what went back to the thread at the end, green.
    expect(within(bar()).getByText('Finished')).toBeTruthy();
    const result = await transcript.findByRole('region', { name: 'Result' });
    expect(result.textContent).toContain('returned to');
    const said = result.querySelector('p')!.textContent!;
    expect(said.length).toBeGreaterThan(10);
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
    const { user } = await openTask('t8');
    await open(user, /^Check contrast of the theme tokens .*, running$/);
    const transcript = within(await view('Check contrast of the theme tokens'));
    expect(await transcript.findByText(/is 2\.85:1, below AA/)).toBeTruthy();
    const refused = vi.spyOn(api, 'cancelSubagent').mockRejectedValueOnce(new Error('the provider did not answer'));
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Stop subagent “Check contrast of the theme tokens”?',
    });
    await user.click(within(confirm).getByRole('button', { name: 'Stop subagent' }));
    // The failure stands on the subagent's row: in the strip's sheet, now the live rows are the work column's.
    await openSubagentIndex(user);
    await waitFor(() =>
      expect(document.querySelector('[role="dialog"] [data-subagent-row] [role="alert"]')?.textContent).toBe(
        'Could not stop it: the provider did not answer',
      ),
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    refused.mockRestore();
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop subagent' }));
    // Stopped, it stays open where it was read and says why; the bar has nothing left to stop.
    expect(await transcript.findByText('Stopped by you.')).toBeTruthy();
    expect(within(bar()).queryByRole('button', { name: /^Stop subagent/ })).toBeNull();
    const index = await openSubagentIndex(user);
    const all = index.queryByRole('button', { name: /^All \d/ });
    if (all && all.getAttribute('aria-pressed') !== 'true') await user.click(all);
    expect(
      index.getByRole('button', { name: /^Check contrast of the theme tokens Stopped by you\. 2 runs .*, stopped$/ }),
    ).toBeTruthy();
  });

  test('Stop and its confirmation name a subagent as its row does', async () => {
    const state = mockData.seed();
    const a2 = state.tasks.find((t) => t.id === 't8')!.subagents!.find((s) => s.id === 'a2')!;
    a2.label = 'Contrast Check';
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t8');
    await open(user, /^Contrast Check Check contrast of the theme tokens .*, running$/);
    await view('Contrast Check');
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Contrast Check' }));
    expect(await screen.findByRole('alertdialog', { name: 'Stop subagent “Contrast Check”?' })).toBeTruthy();
  });

  test('a subagent with several runs counts them in its read-only Tools, scoped to it, and lists them under Agent', async () => {
    const { user } = await openTask('t22');
    await user.click(
      (await openSubagentIndex(user)).getByRole('button', { name: /^Audit package internal\/store .*, running$/ }),
    );
    await asConversation(user);
    await view('Audit package internal/store');
    const tools = await openTool(user, 'Usage');
    expect(tools.getByText(/^Read only, Audit package internal\/store/)).toBeTruthy();
    expect(tools.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage', 'Agent']);
    expect(tools.getByText('Runs').nextElementSibling?.textContent).toBe('3');
    await user.click(tools.getByRole('tab', { name: 'Agent' }));
    expect(tools.getByText('Name').nextElementSibling?.textContent).toBe('Audit package internal/store');
    expect(tools.getAllByRole('button', { name: /^Run \d · / }).map((b) => b.textContent)).toEqual([
      'Run 1 · ✓ 2m 0s',
      'Run 2 · ✓ 2m 0s',
      'Run 3 · running',
    ]);
    // A run closes Tools and finds its start in the transcript.
    await user.click(tools.getByRole('button', { name: /^Run 2/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });

  test('picking a run never calls it gone while the transcript can still show it: the first run is the start, a fresh running run the end', async () => {
    const { user } = await openTask('t8');
    await open(user, /^Check contrast of the theme tokens .*, running$/);
    const transcript = await view('Check contrast of the theme tokens');
    await within(transcript).findByText(/is 2\.85:1, below AA/);
    const pick = async (run: RegExp) => {
      const tools = await openTool(user, 'Agent');
      await user.click(tools.getByRole('button', { name: run }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
    };
    await pick(/^Run 2 · /);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
    transcript.scrollTop = 40;
    await pick(/^Run 1 · /);
    await waitFor(() => expect(transcript.scrollTop).toBe(0));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });
  test('a subagent another spawned sits under it; its trail leads back up a level', async () => {
    const { user } = await openTask('t8');
    await open(user, /^Verify store callers .*, running$/);
    await view('Verify store callers');
    // The trail: the Thread, the subagent that spawned it, then this one, current; its type beside the time.
    const trail = within(screen.getByRole('navigation', { name: 'Trail' }));
    expect(trail.getByRole('button', { name: 'Accessibility pass on the post template' })).toBeTruthy();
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
      const index = await openSubagentIndex(user);
      await user.click(index.getByRole('button', { name: /^Audit the remaining packages/ }));
      await asConversation(user);
      const transcript = within(await view('Audit the remaining packages'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(transcript.queryByText('Details load as you scroll here…')).toBeNull();
    } finally {
      seed.mockRestore();
    }
  });

  test('older subagents load from the record on request and open in the pane; where they were spawned is gone, and it says so', async () => {
    const { user } = await openTask('t15');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: 'Show older subagents' }));
    // Their calls are not in the history held here: they wait under "Earlier in the conversation".
    const earlier = within(await index.findByRole('region', { name: 'Earlier in the conversation' }));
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
  test('the sheet lists a reused subagent once, in its first turn, with its runs; each later turn points back to it', async () => {
    // Only full motion lights what a jump lands on; the default one shows no animation.
    localStorage.setItem('uam.motion', 'on');
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    const first = within(index.getByRole('region', { name: /^“Audit every Go and TS package/ }));
    const original = first.getByRole('button', { name: /^Audit package internal\/store .*3 runs .*, running$/ });
    expect(original.textContent).toContain('3 runs');
    // A count is a neutral block (ui/blocks), not a filled pill.
    expect(original.querySelector<HTMLElement>('[title="3 runs"]')!.dataset.tone).toBe('neutral');
    expect(index.getAllByRole('button', { name: /^Audit package internal\/store / })).toHaveLength(1);
    // Run 2 came during turn 2, run 3 runs in turn 3: a reference row in each, never the row itself.
    for (const turn of [/^“Yes, run the rest/, /^“Retry the failed ones/]) {
      expect(
        within(index.getByRole('region', { name: turn })).getByRole('button', {
          name: /^Follow-up to Audit package internal\/store · from turn 1[\d hms]*, (finished|running)\. Show where it started$/,
        }),
      ).toBeTruthy();
    }
    const latest = within(index.getByRole('region', { name: /^“Retry the failed ones/ }));
    await user.click(latest.getByRole('button', { name: /^Follow-up to Audit package internal\/store/ }));
    // The sheet stays: the original row flashes and takes the focus.
    expect(flashed()).toBe(original.closest('[data-subagent-row]'));
    expect(document.activeElement).toBe(original);
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
    // Each row's name has its words apart: what the agent does, its runs and its time.
    const rows = screen.getByRole('dialog', { name: 'Agents and commands' }).querySelectorAll('[data-index-row]');
    expect(rows.length).toBeGreaterThan(3);
    expect([...rows].flatMap(joinedWords)).toEqual([]);
  });

  test("a long reply's list takes a search by name or result; no subagent takes a follow-up", async () => {
    const { user } = await openTask('t22');
    await user.click(await chip(user, /^22 subagents · [\d.]+M tokens · 20 finished · 2 failed/));
    const list = await sheet();
    await user.type(list.getByRole('searchbox', { name: 'Search agents and commands' }), 'TOOL9');
    const idle = await list.findByRole('button', { name: /^Audit package cmd\/tool9 .*, finished$/ });
    expect(list.getAllByRole('button', { name: /^Audit package / })).toHaveLength(1);
    await user.click(idle);
    await asConversation(user);
    expect(within(await view('Audit package cmd/tool9')).queryByRole('textbox')).toBeNull();
    // The composer stays, read-only: no message, its settings locked, a way back to the thread to write.
    expect(screen.getByText('Subagents take no messages.', { exact: false })).toBeTruthy();
    expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(true);
  });

  test('an older message shows three rows, then "N more · Show all"; the newest shows all of its own', async () => {
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: /^All \d/ }));
    const newest = within(index.getByRole('region', { name: /^“Retry the failed ones/ }));
    expect(newest.queryByRole('button', { name: /more · Show all/ })).toBeNull();
    const older = within(index.getByRole('region', { name: /^“Yes, run the rest/ }));
    expect(older.getAllByRole('button', { name: /^Audit package / })).toHaveLength(3);
    await user.click(older.getByRole('button', { name: '19 more · Show all 22' }));
    expect(older.getAllByRole('button', { name: /^Audit package / })).toHaveLength(22);
  });

  test("with a subagent open, the strip's list switches to another one", async () => {
    const { user } = await openTask('t8');
    await open(user, /^Run the accessibility linter .*, failed$/);
    await view('Run the accessibility linter');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: /^Survey templates for missing alt text and labels/ }));
    await asConversation(user);
    expect(await view('Survey templates for missing alt text and labels')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  test("a reply's list offers no older subagents (they would join no reply); the whole list does", async () => {
    const { user } = await openTask('t15');
    await user.click(await chip(user, /^1 subagent · [\d.]+M tokens · 1 finished/));
    const list = await sheet();
    expect(await list.findByRole('button', { name: /^From .*show every message's subagents$/ })).toBeTruthy();
    // Nothing runs: it opens on All.
    expect(list.getByRole('button', { pressed: true }).textContent).toBe('All 1');
    expect(list.queryByRole('button', { name: 'Show older subagents' })).toBeNull();
    await user.click(list.getByRole('button', { name: /^From / }));
    expect(list.getByRole('button', { name: 'Show older subagents' })).toBeTruthy();
  });

  test('with a search and a status filter the first message still shown shows all its rows', async () => {
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    // Finished ones named cmd/tool…: none in the newest message, so the one before it leads, uncapped.
    await user.click(index.getByRole('button', { name: 'Finished 33' }));
    await user.type(index.getByRole('searchbox', { name: 'Search agents and commands' }), 'cmd/tool');
    expect(index.queryByRole('region', { name: /^“Retry the failed ones/ })).toBeNull();
    const first = within(index.getByRole('region', { name: /^“Yes, run the rest/ }));
    expect(first.getAllByRole('button', { name: /^Audit package cmd\/tool/ }).length).toBeGreaterThan(4);
    expect(first.queryByRole('button', { name: /more · Show all/ })).toBeNull();
  });
});

// One mark moves in the pane: the strip's live line (r13 A). The header's state, the running step and everything else are still, in words and colour.
