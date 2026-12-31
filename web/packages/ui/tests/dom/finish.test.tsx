// The Task pane on reopening and after a turn: the "Since you left" strip and branch evidence (mock t20).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { UamApp } from '@uam/ui';
import { api, newRequestId, type TurnEvidence } from '../../src/api';
import { install } from '../../src/mock/install';
import * as data from '../../src/mock/data';
import { composer, log, openChanges, openFromMenu, openTask, sidebar, wide } from './render';

/** The finished turn's checks in the work column (`wide`): they say the evidence has come. */
const checks = () => screen.findByRole('button', { name: /Show the evidence$/ });

const before = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
/** Marks t20 as last looked at `minutes` ago, as an earlier visit would have. */
const seen = (minutes: number) => localStorage.setItem('uam.looked', JSON.stringify({ t20: before(minutes) }));

describe('since you left', () => {
  test('a Task that changed since the last look says what happened and jumps to the first new item', async () => {
    seen(69.5);
    // Only the conversation scrolls: scrollIntoView would also slide the app's clipped ancestors.
    const into = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    const { user } = await openTask('t20');
    const strip = await screen.findByText(/^Since you left/);
    expect(strip.closest('p')?.textContent).toBe(
      'Since you left (1 h): the agent finished, ran the tests plus 1 other command, and changed 2 files.',
    );
    const scroll = vi.spyOn(Element.prototype, 'scrollTop', 'set');
    await user.click(screen.getByRole('button', { name: 'Jump to where you stopped' }));
    await waitFor(() =>
      expect(scroll.mock.contexts.some((el) => (el as Element).querySelector('[role="log"]'))).toBe(true),
    );
    // The sidebar may bring the opened Thread's row into view; nothing in the conversation uses scrollIntoView.
    expect(into.mock.contexts.filter((el) => !(el as Element).closest('[data-key]'))).toEqual([]);
    expect(screen.queryByText(/^Since you left/)).toBeNull();
    into.mockRestore();
    scroll.mockRestore();
  });

  test('a prompt sent from the composer clears it: the new turn is not part of the last visit', async () => {
    seen(69.5);
    const { user, mock } = await openTask('t20');
    await screen.findByText(/^Since you left/);
    await user.type(composer(), 'Next step');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mock.received.map((r) => r.route)).toEqual(['prompt']));
    await waitFor(() => expect(screen.queryByText(/^Since you left/)).toBeNull());
  });

  test('deciding a card in the conversation clears it too', async () => {
    seen(69.5);
    const state = data.seed();
    state.tasks
      .find((t) => t.id === 't20')!
      .interactions.push({
        id: 'perm-since',
        kind: 'permission',
        title: 'Run shell command',
        detail: 'chmod 0644 ~/sky-dodge.png',
        state: 'pending',
        time: new Date().toISOString(),
        options: [
          { id: 'once', label: 'Allow once' },
          { id: 'deny', label: 'Deny', reject: true },
        ],
      });
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t20');
    await screen.findByText(/^Since you left/);
    const card = within(screen.getByRole('group', { name: 'Run shell command' }));
    await user.click(card.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(screen.queryByText(/^Since you left/)).toBeNull());
  });

  test('a turn that ends while it shows reads the summary again: the agent is no longer still working', async () => {
    seen(69.5);
    const state = data.seed();
    state.tasks.find((t) => t.id === 't20')!.state = 'working';
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    // The service words the summary from the Thread's state at the time of the read.
    const read = api.evidence.bind(api);
    let text = 'the agent is still working and ran 2 commands';
    const evidence = vi.spyOn(api, 'evidence').mockImplementation(async (...args) => {
      const ev = await read(...args);
      return ev.since ? { ...ev, since: { ...ev.since, text } } : ev;
    });
    onTestFinished(() => evidence.mockRestore());
    await openTask('t20');
    const strip = () => screen.queryByText(/^Since you left/)?.closest('p')?.textContent;
    await waitFor(() => expect(strip()).toBe('Since you left (1 h): the agent is still working and ran 2 commands.'));
    text = 'ran 2 commands';
    await api.cancel('t20');
    await waitFor(() => expect(strip()).toBe('Since you left (1 h): ran 2 commands.'));
  });

  test('it can be dismissed, and a Task with nothing new has none', async () => {
    seen(69.5);
    const { user } = await openTask('t20');
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/^Since you left/)).toBeNull();
  });

  test('it counts from the owner’s last look, not from the Task’s last update', async () => {
    // The Task last changed 42 minutes ago; the owner watched it until 30 minutes ago.
    seen(30);
    wide();
    await openTask('t20');
    await checks();
    expect(screen.queryByText(/^Since you left/)).toBeNull();
  });

  test('leaving a Task marks the last look', async () => {
    seen(500);
    const { user } = await openTask('t20');
    const aside = await sidebar();
    await user.click(aside.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await waitFor(() =>
      expect(
        Date.now() -
          Date.parse((JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as Record<string, string>).t20 ?? ''),
      ).toBeLessThan(5000),
    );
  });

  test('a Task never opened in this browser has no strip', async () => {
    wide();
    await openTask('t20');
    await checks();
    expect(screen.queryByText(/^Since you left/)).toBeNull();
  });

  test('a Settings visit is not leaving: what the Task does meanwhile is unseen, and no strip shows on the way back', async () => {
    seen(500);
    const { user } = await openTask('t20');
    await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
    const aside = await sidebar();
    await user.click(aside.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings' });
    const looked = () => (JSON.parse(localStorage.getItem('uam.looked') ?? '{}') as Record<string, string>).t20;
    const left = looked();
    expect(Date.now() - Date.parse(left)).toBeLessThan(5000);
    // The Task takes a message while Settings covers it: its frames do not count as looks.
    await api.prompt('t20', 'Run the tests again', newRequestId());
    await api.cancel('t20');
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(looked()).toBe(left);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull());
    // Kept under Settings, the Thread was not opened again.
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(screen.queryByText(/^Since you left/)).toBeNull();
  });
});

describe('evidence inside Changes', () => {
  test('shows the checks before the claims and marks what nothing backs', async () => {
    const user = userEvent.setup();
    // The work column says how the turn's checks went; they open Changes, where the evidence is.
    wide();
    await openTask('t20');
    const row = await checks();
    expect(row.textContent.replaceAll(/\s+/g, ' ').trim()).toMatch(
      /^Checks: result unknown \d{1,2}:\d\d( [AP]M)?\. Show the evidence$/,
    );
    expect(screen.queryByRole('heading', { name: 'Finished — check the evidence' })).toBeNull();
    expect(log().queryByText('Ran the tests')).toBeNull();
    await user.click(row);
    const card = within(await screen.findByRole('region', { name: 'Finished — check the evidence' }));
    expect(card.queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(card.queryByRole('textbox', { name: 'Commit message' })).toBeNull();
    // The service reads the turn; the card shows its reading once it arrives.
    expect(await card.findByText('2 claims not verified')).toBeTruthy();
    const tests = card.getByText('Ran the tests').closest('li')!;
    expect(tests.textContent).toContain('go test ./internal/vterm/... -run Redraw · exit 0 · 1 package ok · 1s');
    expect(card.getByText('Ran go vet').closest('li')!.textContent).toContain('piped');
    expect(card.getByText(/vterm tests pass/).closest('li')!.textContent).toContain(
      'Backed by go test ./internal/vterm/... -run Redraw · exit 0',
    );
    expect(card.getByText('“go vet is clean.”').closest('li')!.textContent).toContain(
      'Not verified · the last run’s result is unclear',
    );
    expect(card.getByText(/describes the new replay order/).closest('li')!.textContent).toContain(
      'Not verified · no edit to docs/terminal.md in this turn',
    );
    expect(
      within(card.getByText('Changed in this turn').parentElement!).getByText('internal/vterm/redraw_test.go'),
    ).toBeTruthy();

    expect(card.queryByRole('button', { name: 'Ask for changes' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Review changes' })).toBeNull();
    const panel = await screen.findByRole('complementary', { name: 'Changes' });
    expect(within(panel).getByRole('region', { name: 'Finished — check the evidence' })).toBeTruthy();
    // Commit, Push and Pull are the conversation's to ask for, not Changes'.
    expect(within(panel).queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Finished — check the evidence' })).toBeNull();
  });

  test('identical checks share one row with a count, failures first, and every run stays listed', async () => {
    const run = (id: string, outcome: 'pass' | 'fail', exit: number) => ({
      item_id: id,
      kinds: ['test' as const],
      command: `go test ./internal/${id}`,
      outcome,
      exit,
      has_output: true,
    });
    vi.spyOn(api, 'evidence').mockResolvedValue({
      checks: [
        run('a', 'pass', 0),
        run('b', 'pass', 0),
        { ...run('c', 'pass', 0), kinds: ['build'] },
        run('d', 'fail', 1),
        run('e', 'pass', 0),
        run('f', 'pass', 0),
      ],
      claims: [],
      files: [],
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { user } = await openTask('t20');
    await openChanges(user);
    const card = within(await screen.findByRole('region', { name: 'Finished — check the evidence' }));
    const rows = within(card.getAllByRole('list')[0])
      .getAllByRole('listitem')
      .filter((li) => li.querySelector(':scope > * > svg'));
    // The failing run first, then the rest in turn order; a differing outcome or kind keeps its own row.
    expect(rows.map((li) => (li.querySelector('summary') ?? li.querySelector('.nd-list-title'))!.textContent)).toEqual([
      'Ran the tests',
      'Ran the tests ×4',
      'Ran the build',
    ]);
    expect(rows[0].textContent).toContain('go test ./internal/d · exit 1');
    const merged = rows[1].querySelector('details')!;
    expect(merged.open).toBe(false);
    await user.click(card.getByText('Ran the tests ×4'));
    expect(merged.open).toBe(true);
    const runs = within(rows[1]).getAllByRole('listitem');
    expect(runs.map((li) => li.querySelector('code')!.textContent)).toEqual([
      'go test ./internal/a',
      'go test ./internal/b',
      'go test ./internal/e',
      'go test ./internal/f',
    ]);
    for (const li of runs) expect(within(li).getByRole('button', { name: 'Show output' })).toBeTruthy();
  });

  test('a check a subagent ran says so, with its name when known, and opens that subagent’s output', async () => {
    vi.spyOn(api, 'evidence').mockResolvedValue({
      checks: [
        {
          item_id: 's1',
          kinds: ['test'],
          command: 'go test ./...',
          outcome: 'pass',
          exit: 0,
          has_output: true,
          agent_id: 'sa',
          agent_name: 'tester',
        },
        {
          item_id: 's2',
          kinds: ['build'],
          command: 'go build ./...',
          outcome: 'pass',
          exit: 0,
          has_output: false,
          agent_id: 'sb',
        },
      ],
      claims: [],
      files: [],
    });
    const body = vi.spyOn(api, 'itemBody').mockRejectedValue(new Error('The item is gone.'));
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { user } = await openTask('t20');
    await openChanges(user);
    const card = within(await screen.findByRole('region', { name: 'Finished — check the evidence' }));
    const tests = card.getByText('Ran the tests').closest('li')!;
    expect(tests.textContent).toContain('go test ./... · exit 0 · by subagent tester');
    expect(card.getByText('Ran the build').closest('li')!.textContent).toContain(
      'go build ./... · exit 0 · by a subagent',
    );
    await user.click(within(tests).getByRole('button', { name: 'Show output' }));
    // Its output is the subagent's item, read with its agent.
    await waitFor(() => expect(body).toHaveBeenCalledWith('t20', 's1', 'sa', expect.anything()));
  });

  test('Escape and the close button dismiss Changes and give focus back to what opened it', async () => {
    const { user } = await openTask('t20');
    await openChanges(user);
    // From the column's sheet, which closed as Changes opened: focus goes back to the count line's Changes.
    const trigger = document.getElementById('changes-link')!;
    const dialog = await screen.findByRole('dialog', { name: 'Changes' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    // The sheet focuses Refresh, whose tooltip owns Escape. Move to Close first.
    await user.tab();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await openChanges(user);
    await user.click(await screen.findByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('changes-link')));
  });

  test('Show output opens the check’s whole output', async () => {
    const { user } = await openTask('t20');
    await openChanges(user);
    const tests = (await screen.findByText('Ran the tests')).closest('li')!;
    await user.click(within(tests).getByRole('button', { name: 'Show output' }));
    const output = within(await screen.findByRole('dialog', { name: 'Terminal' }));
    expect(await output.findByText(/--- PASS: TestRedrawReplaysFocusEvents/)).toBeTruthy();
    expect(output.getByRole('heading', { level: 2 }).textContent).toContain('go test ./internal/vterm/... -run Redraw');
    expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull();
  });

  test('a chat-only turn has no checks row and opens Changes from the menu', async () => {
    const evidence = vi.spyOn(api, 'evidence');
    const { user } = await openTask('t-chart');
    await waitFor(() => expect(evidence).toHaveBeenCalled());
    // Every read answered and rendered: still no card under the answer.
    await act(async () => {
      await Promise.allSettled(evidence.mock.results.map((r) => r.value as Promise<unknown>));
    });
    expect(log().getByText(/September had/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Finished — check the evidence' })).toBeNull();
    expect(screen.queryByText('No tests, builds or linters ran in this turn.')).toBeNull();
    // No checks, no row for them; Changes still opens from the Thread's menu.
    expect(screen.queryByRole('button', { name: /Show the evidence$/ })).toBeNull();
    await openFromMenu(user, /^Changes/);
    expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
    evidence.mockRestore();
  });

  test('Changes opens at the files with the evidence as one line over them; the Checks row opens it at the evidence', async () => {
    const user = userEvent.setup();
    wide();
    await openTask('t20');
    const row = await checks();
    const evidence = () => screen.findByRole('region', { name: 'Finished — check the evidence' });
    await user.click(await screen.findByRole('button', { name: /^Changes .*Show them$/ }));
    const folded = (await evidence()).querySelector('details')!;
    expect(folded.open).toBe(false);
    expect(folded.querySelector('summary')!.textContent).toBe('EvidenceChecks: result unknown');
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    await waitFor(() => expect(screen.queryByRole('tab')).toBeNull());
    await user.click(row.isConnected ? row : await checks());
    expect((await evidence()).querySelector('details')!.open).toBe(true);
    // Work and back leaves it open; once folded, the row opens it again.
    await user.click(screen.getByRole('tab', { name: 'Work' }));
    await user.click(screen.getByRole('tab', { name: /^Changes/ }));
    const details = (await evidence()).querySelector('details')!;
    expect(details.open).toBe(true);
    details.open = false;
    await user.click(screen.getByRole('tab', { name: 'Work' }));
    await user.click(await checks());
    expect((await evidence()).querySelector('details')!.open).toBe(true);
    // Closed and opened from the menu it is folded, also when another tab stayed open.
    await user.click((await screen.findAllByRole('button', { name: /^Actions for .+\..+/ }))[0]);
    await user.click(await screen.findByRole('menuitem', { name: 'Open file' }));
    await screen.findByRole('tabpanel', { name: 'Files' });
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    await openFromMenu(user, /^Changes/);
    expect((await evidence()).querySelector('details')!.open).toBe(false);
  });

  test('claims with no checks show the claims and one line saying nothing ran, and no empty rows', async () => {
    const { user } = await openTask('t3');
    await openFromMenu(user, /^Changes/);
    const section = await screen.findByRole('region', { name: 'Finished — check the evidence' });
    const card = within(section);
    expect(card.getByText('1 claim not verified')).toBeTruthy();
    expect(card.getByText(/doctor tests pass/).closest('li')!.textContent).toContain(
      'Not verified · no test run in this turn',
    );
    expect(card.getAllByText('No tests, builds or linters ran in this turn.')).toHaveLength(1);
    expect(card.queryByText('Changed in this turn')).toBeNull();
    expect(card.queryByRole('button', { name: 'Review changes' })).toBeNull();
    expect(card.queryByRole('region', { name: 'Commit' })).toBeNull();
    for (const part of section.children) expect(part.textContent?.trim()).not.toBe('');
  });

  test('opening a finished Task reads its evidence once, not again when Changes first lists its files', async () => {
    const evidence = vi.spyOn(api, 'evidence');
    history.replaceState(null, '', '/#task=t20');
    install();
    // Without StrictMode's development double mount: the reads a production page makes.
    render(<UamApp />);
    await waitFor(() => expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && !look)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && !look)).toHaveLength(1);
    evidence.mockRestore();
  });

  test('coming back to a finished Task reads its evidence once more, not twice', async () => {
    const evidence = vi.spyOn(api, 'evidence');
    history.replaceState(null, '', '/#task=t20');
    install();
    render(<UamApp />);
    const user = userEvent.setup();
    await waitFor(() => expect(evidence.mock.calls.some(([id, look]) => id === 't20' && !look)).toBe(true));
    const aside = await sidebar();
    await user.click(aside.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await screen.findByRole('heading', { level: 1, name: 'Fix re-attach redraw regression' });
    evidence.mockClear();
    await user.click(aside.getAllByRole('button', { name: /Replay focus events on re-attach/ })[0]);
    await screen.findByRole('heading', { level: 1, name: 'Replay focus events on re-attach' });
    await new Promise((r) => setTimeout(r, 300));
    // The other read of the same route is "Since you left" (`since`/`until`), from the look that ended on leaving.
    expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && !look)).toHaveLength(1);
    expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && look)).toHaveLength(1);
    evidence.mockRestore();
  });

  test('coming back to a kept Task from another reads its evidence once more, not twice', async () => {
    // As the service streams it: compact snapshots, so a Task left is kept and shown at once on coming back.
    const state = data.seed();
    Object.assign(
      state.tasks.find((t) => t.id === 't20')!,
      { representation: 'compact-v1', detail_stream: true },
    );
    vi.spyOn(data, 'seed').mockReturnValue(state);
    history.replaceState(null, '', '/#task=t20');
    install();
    const Source = window.EventSource;
    onTestFinished(() => {
      window.EventSource = Source;
      vi.restoreAllMocks();
    });
    let epoch = '';
    window.EventSource = class extends Source {
      addEventListener(
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) {
        if (type !== 'snapshot' || typeof listener !== 'function')
          return super.addEventListener(type, listener, options);
        super.addEventListener(
          type,
          (e) => {
            const snapshot = JSON.parse((e as MessageEvent).data);
            epoch ||= snapshot.session?.epoch;
            listener.call(
              this,
              new MessageEvent(type, {
                data: JSON.stringify({ ...snapshot, representation: 'compact-v1', epoch, detail_stream: true }),
              }),
            );
          },
          options,
        );
      }
    };
    const evidence = vi.spyOn(api, 'evidence');
    render(<UamApp />);
    const user = userEvent.setup();
    await waitFor(() => expect(evidence.mock.calls.some(([id, look]) => id === 't20' && !look)).toBe(true));
    const aside = await sidebar();
    await user.click(aside.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await screen.findByRole('heading', { level: 1, name: 'Fix re-attach redraw regression' });
    await new Promise((r) => setTimeout(r, 300));
    evidence.mockClear();
    await user.click(aside.getAllByRole('button', { name: /Replay focus events on re-attach/ })[0]);
    await screen.findByRole('heading', { level: 1, name: 'Replay focus events on re-attach' });
    await new Promise((r) => setTimeout(r, 300));
    // The kept Task is on screen at once and its fresh detail replaces it in place: one view, one read of each.
    expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && !look)).toHaveLength(1);
    expect(evidence.mock.calls.filter(([id, look]) => id === 't20' && look)).toHaveLength(1);
  });

  test('no card flashes while the evidence loads', async () => {
    const real = api.evidence.bind(api);
    const held: (() => void)[] = [];
    let released = false;
    const evidence = vi.spyOn(api, 'evidence').mockImplementation((...args) =>
      released
        ? real(...args)
        : new Promise<TurnEvidence>((resolve, reject) => {
            held.push(() => {
              real(...args).then(resolve, reject);
            });
          }),
    );
    wide();
    await openTask('t20');
    await waitFor(() => expect(held.length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Finished — check the evidence' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Show the evidence$/ })).toBeNull();
    released = true;
    for (const release of held) release();
    expect(await checks()).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Finished — check the evidence' })).toBeNull();
    evidence.mockRestore();
  });

  test('while the Task works, its changed files are in the work column with no checks row, and the head opens Changes', async () => {
    wide();
    const { user } = await openTask('t1');
    expect(screen.queryByRole('heading', { name: 'Finished — check the evidence' })).toBeNull();
    // The count is the Thread's own changed files, never its folder's.
    const head = await screen.findByRole('button', { name: /^Changes \d+ files?\b.*Show them$/ });
    expect(screen.queryByRole('button', { name: /Show the evidence$/ })).toBeNull();
    await user.click(head);
    expect(await screen.findByRole('complementary', { name: 'Changes' })).toBeTruthy();
  });
});
