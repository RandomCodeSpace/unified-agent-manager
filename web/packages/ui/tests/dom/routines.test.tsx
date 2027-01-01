import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Routine, type Settings } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { RoutinesView } from '../../src/components/Routines';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { about } from './about';
import { checked, openProjects, pickOption, renderApp, sidebar } from './render';

/** The branch that the folder of the mock's p1 is on. */
const BRANCH = 'feat/web-project-defaults-and-sidebar-revamp';

/** The Routines view alone over the mock service, filtered to one Project or (null) listing every one. */
function Routines({
  scope: initial,
  events,
  scratch,
  on,
}: Readonly<{ scope: string | null; events?: boolean; scratch?: string; on?: Partial<Settings> }>) {
  const [fixture] = useState(seed);
  const projects = scratch
    ? fixture.projects.map((p) => (p.id === scratch ? { ...p, scratch: true } : p))
    : fixture.projects;
  const [scope, setScope] = useState(initial);
  const context: AppContextValue = {
    meta: fixture.meta,
    metaError: null,
    loaded: true,
    settings: { ...fixture.settings, ...(events ? { routine_events: true } : {}), ...on },
    dispatch: () => {},
    narrow: false,
    refreshMeta: () => {},
  };
  return (
    <AppProvider value={context}>
      <RoutinesView
        projects={projects}
        scope={scope}
        onScope={setScope}
        sessions={[]}
        onOpenTask={() => {}}
        onClose={() => {}}
      />
    </AppProvider>
  );
}

function renderRoutines(scope: string | null, events = false, scratch?: string) {
  install();
  return { user: userEvent.setup(), ...render(<Routines scope={scope} events={events} scratch={scratch} />) };
}

type Row = ReturnType<typeof within>;
/** Opens a routine's row menu and picks an entry of it. */
async function choose(user: ReturnType<typeof userEvent.setup>, row: Row, item: string) {
  await user.click(row.getByRole('button', { name: /^Actions for / }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}
const rowOfFilter = async () => within(await screen.findByRole('dialog', { name: 'Project filter' }));
const rowOf = async (name: string) => within(await screen.findByRole('region', { name }));
async function modelMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(document.getElementById('routine-model')!);
  return within(await screen.findByRole('dialog', { name: 'Model and permissions' }));
}
const createButton = (page: Row) => page.getAllByRole('button', { name: 'Create routine' })[0];

describe('routines', () => {
  test('one list orders the next runs before paused routines and shows the latest outcome and mode', async () => {
    renderRoutines(null);
    const list = within(await screen.findByRole('list', { name: 'Routines' }));
    expect(list.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Dependency check',
      'Broken link check',
      'Flaky test sweep',
    ]);
    const row = await rowOf('Dependency check');
    expect(row.getByText(/^Check go.mod/)).toBeTruthy();
    expect(row.getByText(/^Every weekday at 09:00/)).toBeTruthy();
    expect(row.getByText(/^in 15 h/)).toBeTruthy();
    for (const word of ['Finished', 'GPT-5 mini', 'Safe']) expect(row.getByText(word)).toBeTruthy();
    expect(row.queryByLabelText('Daily run limit')).toBeNull();
    const paused = await rowOf('Flaky test sweep');
    for (const word of ['Paused', 'Not run yet', 'Allow all']) expect(paused.getByText(word)).toBeTruthy();
    expect(checked(paused.getByRole('switch'))).toBe('false');
    expect(row.getByRole('button', { name: 'Run now' })).toBeTruthy();
  });

  test('an earlier failure leads the list and its reason takes the place of the prompt', async () => {
    install();
    const list = (await api.allRoutines()).routines;
    const failure = {
      id: 'failed',
      trigger: 'schedule',
      outcome: 'failed',
      at: '2026-01-01',
      reason: 'Missing files',
    } as const;
    list[2].runs = [failure];
    const read = vi.spyOn(api, 'allRoutines').mockResolvedValue({ routines: list });
    onTestFinished(() => read.mockRestore());
    render(<Routines scope={null} />);
    expect((await screen.findAllByRole('heading', { level: 2 }))[0].textContent).toBe('Broken link check');
    expect((await rowOf('Broken link check')).getByText('Missing files')).toBeTruthy();
  });

  test('opening a row puts the editable prompt, limits and history in place without duplicate runs', async () => {
    const { user } = renderRoutines('p1');
    const row = await rowOf('Dependency check');
    expect(screen.getByText('Last runs')).toBeTruthy();
    const name = () => row.getByRole('button', { name: 'Dependency check' });
    expect(name().getAttribute('aria-expanded')).toBe('false');
    await user.click(name());
    expect(name().getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByText('Last runs')).toBeNull();
    expect(row.getByLabelText<HTMLTextAreaElement>('What the agent should do').value).toMatch(
      /^Check go.mod .* open no pull request\.$/,
    );
    expect(row.getByLabelText('Daily run limit')).toHaveProperty('value', '2');
    expect(row.getByLabelText('Stop a run after (minutes)')).toHaveProperty('value', '30');
    expect(checked(row.getByRole('switch', { name: 'Subagents' }))).toBe('false');
    expect(row.getByRole('button', { name: /^Place: Project folder/ })).toBeTruthy();
    expect(within(row.getByRole('list', { name: 'Dependency check runs' })).getAllByRole('listitem')).toHaveLength(4);
    expect(row.getByText('cancelled after the limit of 30 minutes')).toBeTruthy();
    await user.click(name());
    expect(name().getAttribute('aria-expanded')).toBe('false');
    expect(row.queryByRole('list')).toBeNull();
  });

  test('a failed prompt save blocks a run and keeps the words until the retry succeeds', async () => {
    const { user } = renderRoutines('p1');
    const row = await rowOf('Dependency check');
    await user.click(row.getByRole('button', { name: 'Dependency check' }));
    const write = vi.spyOn(api, 'updateRoutine').mockRejectedValueOnce(new Error('offline'));
    const run = vi.spyOn(api, 'runRoutine');
    onTestFinished(() => {
      write.mockRestore();
      run.mockRestore();
    });
    const prompt = row.getByLabelText<HTMLTextAreaElement>('What the agent should do');
    fireEvent.change(prompt, { target: { value: 'Keep these words.' } });
    fireEvent.blur(prompt);
    expect(await row.findByRole('alert')).toHaveProperty('textContent', 'offline');
    await user.click(row.getByRole('button', { name: 'Run now' }));
    await row.findByText(/Save your changes before/);
    expect(run).not.toHaveBeenCalled();
    expect(prompt.value).toBe('Keep these words.');
    await user.click(row.getByRole('button', { name: 'Save changes' }));
    await row.findByText('Saved');
    expect(write).toHaveBeenLastCalledWith('r1', { prompt: 'Keep these words.' });
    expect(row.queryByText('Unsaved changes')).toBeNull();
  });

  test('the row menu has Pause or Resume, Edit, History and Delete; History opens the runs and goes to them', async () => {
    const { user } = renderRoutines('p1');
    const row = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(row.getByRole('button', { name: 'Actions for Dependency check' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual([
      'Run now',
      'Edit',
      'Pause',
      'History',
      'Delete',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'History' }));
    const runs = await row.findByRole('list', { name: 'Dependency check runs' });
    await waitFor(() => expect(document.activeElement).toBe(runs));
    await choose(user, row, 'Pause');
    expect(await row.findByText('Paused')).toBeTruthy();
    await choose(user, row, 'Resume');
    await waitFor(() => expect(row.queryByText('Paused')).toBeNull());
    // Without a run there is no history to go to, and the menu says why.
    const idle = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    await user.click(idle.getByRole('button', { name: 'Actions for Flaky test sweep' }));
    const history = await screen.findByRole('menuitem', { name: 'History' });
    expect(history.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Not run yet', { selector: '[role=menu] *' })).toBeTruthy();
  });

  test('a request that fails says so under its row', async () => {
    const { user } = renderRoutines('p1');
    const row = within(await screen.findByRole('region', { name: 'Dependency check' }));
    const run = vi.spyOn(api, 'runRoutine').mockRejectedValueOnce(new Error('no room'));
    await user.click(row.getByRole('button', { name: 'Run now' }));
    expect((await row.findByRole('alert')).textContent).toContain('no room');
    run.mockRestore();
  });

  test('the projects of Home open a project’s routines with their next run and last outcome', async () => {
    const { user } = renderApp();
    await user.click((await openProjects(user)).getByRole('button', { name: 'Routines of unified-agent-manager' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^Routines/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Project: unified-agent-manager' })).toBeTruthy();
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    // Filtered to one Project: another Project's routines are not listed.
    expect(screen.queryByRole('region', { name: 'Broken link check' })).toBeNull();
    expect(card.getByText(/Every weekday at 09:00/)).toBeTruthy();
    expect(card.getByText('Finished')).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p1');
    const paused = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(paused.getByText('Paused')).toBeTruthy();
    expect(checked(paused.getByRole('switch'))).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Close routines' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('projects'));
  });

  // Whether a firing runs or is skipped is the service's rule (routines_test.go); the mock stands in for it. This checks the
  // row: Run now posts, and each run the reply records shows at once with its outcome and reason.
  test('Run now shows each recorded run on the row, a skip with its reason', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(card.getByRole('button', { name: 'Run now' }));
    await card.findByText('Running');
    await user.click(card.getByRole('button', { name: 'Run now' }));
    expect(await card.findByText(/^Skipped .*: still running$/)).toBeTruthy();
    // Open, the history says it, and the row no longer does.
    await user.click(card.getByRole('button', { name: 'Dependency check' }));
    expect(card.queryByText(/^Skipped .*: still running$/)).toBeNull();
    expect(card.getAllByText('still running')).toHaveLength(2);
  });

  test('a routine uses the shared model and permission menu, without unsupported choices', async () => {
    const { user } = renderRoutines('p1');
    await user.click(await screen.findByRole('button', { name: 'New routine' }));
    const page = await rowOf('New routine');
    expect(await about(user, 'how the runs work')).toMatch(/edits files, and nobody watches/);
    const menu = await modelMenu(user);
    expect(menu.getByRole('listbox', { name: 'Model and permissions' })).toBeTruthy();
    expect(menu.queryByRole('radio', { name: 'Assisted' })).toBeNull();
    expect(checked(menu.getByRole('radio', { name: 'Allow all' }))).toBe('true');
    const autopilot = menu.getByRole('switch', { name: /^Autopilot/ });
    expect(checked(autopilot)).toBe('false');
    expect(await about(user, 'Permissions')).toMatch(/waits for you/);
    await user.click(menu.getByRole('radio', { name: 'Safe' }));
    await user.click(menu.getByRole('radio', { name: 'Allow all' }));
    await user.click(autopilot);
    expect(checked(autopilot)).toBe('true');
    await user.keyboard('{Escape}');
    expect(await about(user, 'how the runs work')).toMatch(/nobody watches.*keeps working, turn after turn/);
    await user.type(page.getByLabelText('What the agent should do'), 'Nightly smoke');
    await user.click(createButton(page));
    const card = await rowOf('Nightly smoke');
    expect(card.getAllByText('Allow all with autopilot')).toHaveLength(1);
    expect(card.getByText(/Every weekday at 09:00/)).toBeTruthy();
  });

  test('a new routine has no subagents until its switch is on, which says what they cost', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    const sent = vi.spyOn(api, 'createRoutine');
    onTestFinished(() => sent.mockRestore());
    const create = async (name: string, on: boolean) => {
      await user.click(screen.getByRole('button', { name: 'New routine' }));
      const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
      const subagents = dialog.getByRole('switch', { name: 'Subagents' });
      expect(checked(subagents)).toBe('false');
      expect(subagents).toHaveProperty('checked', false);
      if (on) {
        await user.click(subagents);
        expect(checked(subagents)).toBe('true');
        expect(await about(user, 'Subagents')).toMatch(/They cost more and use the budget of the run\./);
      }
      await user.type(dialog.getByRole('textbox', { name: 'Name' }), name);
      await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Sweep the flaky tests.');
      await user.click(createButton(dialog));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
      return sent.mock.calls.at(-1)![1];
    };
    expect(await create('Alone', false)).toMatchObject({ name: 'Alone', subagents: false });
    // The switch is off again for the next routine.
    expect(await create('With help', true)).toMatchObject({ name: 'With help', subagents: true });
    expect(await create('Alone again', false)).toMatchObject({ name: 'Alone again', subagents: false });
  });

  test('an edit keeps whether a routine has subagents; its details say only when it has none', async () => {
    install();
    // From a service that does not send the field: its runs always have subagents.
    const old = await api.createRoutine('p1', {
      name: 'Old service',
      prompt: 'Sweep the flaky tests.',
      model: 'gpt-5-mini',
      schedule: { kind: 'daily', time: '09:00' },
      enabled: true,
      mode: 'yolo',
      autopilot: false,
      max_runs_per_day: 1,
      max_minutes: 30,
    });
    expect(old.subagents).toBeUndefined();
    render(<Routines scope="p1" />);
    const user = userEvent.setup();
    const update = vi.spyOn(api, 'updateRoutine');
    onTestFinished(() => update.mockRestore());
    for (const [name, on] of [
      ['Dependency check', false],
      ['Flaky test sweep', true],
      ['Old service', true],
    ] as const) {
      const row = within(await screen.findByRole('region', { name }));
      await user.click(row.getByRole('button', { name }));
      expect(checked(row.getByRole('switch', { name: 'Subagents' })), name).toBe(String(on));
      const prompt = row.getByLabelText('What the agent should do');
      fireEvent.change(prompt, { target: { value: 'An updated prompt.' } });
      fireEvent.blur(prompt);
      await row.findByText('Saved');
      expect(update.mock.calls.at(-1)![1]).toEqual({ prompt: 'An updated prompt.' });
      expect(checked(row.getByRole('switch', { name: 'Subagents' })), name).toBe(String(on));
    }
  });

  test('a new routine has My computer and My browser only by its switches, which show while the features are on', async () => {
    install();
    const { rerender } = render(<Routines scope="p1" />);
    const user = userEvent.setup();
    await screen.findByRole('region', { name: 'Dependency check' });
    const sent = vi.spyOn(api, 'createRoutine');
    onTestFinished(() => sent.mockRestore());
    const switches = ['My computer', 'My browser'] as const;
    const create = async (name: string, shown: readonly string[], press: readonly string[]) => {
      await user.click(screen.getByRole('button', { name: 'New routine' }));
      const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
      for (const label of switches) {
        const toggle = dialog.queryByRole('switch', { name: label });
        expect(checked(toggle), label).toBe(shown.includes(label) ? 'false' : undefined);
        if (!press.includes(label)) continue;
        await user.click(toggle!);
        expect(checked(toggle)).toBe('true');
      }
      // Each switch says what the agent can do with it, and that nobody watches.
      if (shown.includes('My computer'))
        expect(await about(user, 'My computer')).toMatch(
          /commands on your list on your Windows computer.*nobody watches/,
        );
      if (shown.includes('My browser'))
        expect(await about(user, 'My browser')).toMatch(
          /Edge or Chrome on your computer, with your sign-ins.*nobody watches/,
        );
      await user.type(dialog.getByRole('textbox', { name: 'Name' }), name);
      await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Open the page.');
      await user.click(createButton(dialog));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
      return sent.mock.calls.at(-1)![1];
    };
    const none = { my_computer: false, my_browser: false };
    expect(await create('Features off', [], [])).toMatchObject(none);
    rerender(<Routines scope="p1" on={{ my_computer: true, my_browser: true }} />);
    expect(await create('Not pressed', switches, [])).toMatchObject(none);
    expect(await create('Browser', switches, ['My browser'])).toMatchObject({ ...none, my_browser: true });
    // The switches are off again for the next routine.
    expect(await create('Both', switches, switches)).toMatchObject({ my_computer: true, my_browser: true });
    rerender(<Routines scope="p1" on={{ my_computer: true }} />);
    expect(await create('Computer', ['My computer'], ['My computer'])).toMatchObject({ ...none, my_computer: true });
  });

  test('an edit keeps My computer and My browser of a routine, also while the features are off; its details name what a run has', async () => {
    install();
    const { id } = (await api.allRoutines()).routines.find((r) => r.name === 'Dependency check')!;
    await api.updateRoutine(id, { my_computer: true, my_browser: true });
    const { rerender } = render(<Routines scope="p1" />);
    const user = userEvent.setup();
    const update = vi.spyOn(api, 'updateRoutine');
    onTestFinished(() => update.mockRestore());
    const row = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(row.getByRole('button', { name: 'Dependency check' }));
    for (const label of ['My computer', 'My browser']) expect(row.queryByRole('switch', { name: label })).toBeNull();
    await user.click(row.getByRole('switch', { name: 'Subagents' }));
    await row.findByText('Saved');
    expect(update.mock.calls[0][1]).toEqual({ subagents: true });
    rerender(<Routines scope="p1" on={{ my_computer: true, my_browser: true }} />);
    for (const label of ['My computer', 'My browser'])
      expect(checked(row.getByRole('switch', { name: label }))).toBe('true');
    await user.click(row.getByRole('switch', { name: 'My computer' }));
    await row.findByText('Saved');
    expect(update.mock.calls[1][1]).toEqual({ my_computer: false });
    expect(checked(row.getByRole('switch', { name: 'My browser' }))).toBe('true');
    // A routine from before the switches has neither.
    const old = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    await choose(user, old, 'Edit');
    const dialog = old;
    for (const label of ['My computer', 'My browser'])
      expect(checked(dialog.getByRole('switch', { name: label })), label).toBe('false');
  });

  test('a routine’s budget for each run is set in its form, shown on its card, and removed by emptying it', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    const budget = dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }) as HTMLInputElement;
    expect(budget.value).toBe('');
    expect(budget.placeholder).toBe('No limit');
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Capped sweep');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Sweep the flaky tests.');
    await user.type(budget, '7.5');
    await user.click(createButton(dialog));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
    const card = within(await screen.findByRole('region', { name: 'Capped sweep' }));
    await user.click(card.getByRole('button', { name: 'Capped sweep' }));
    const saved = card.getByLabelText<HTMLInputElement>('Budget for each run (AI credits)');
    expect(saved.value).toBe('7.5');
    await user.clear(saved);
    fireEvent.blur(saved);
    await card.findByText('Saved');
    expect((await api.allRoutines()).routines.find((r) => r.name === 'Capped sweep')?.budget).toBeUndefined();
    await user.click(card.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(saved.value).toBe('7.5'));
  });

  // A quota limit is set through the API only; the form's copy of it may be old, so the form never sends it.
  test('saving a routine sends its budget only when the credit limit changed, and then the credits alone', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(card.getByRole('button', { name: 'Dependency check' }));
    await api.updateRoutine('r1', { budget: { credits: 5, quota_percent: 80 } });
    const update = vi.spyOn(api, 'updateRoutine');
    onTestFinished(() => update.mockRestore());
    const prompt = card.getByLabelText('What the agent should do');
    fireEvent.change(prompt, { target: { value: 'Check for outdated packages.' } });
    fireEvent.blur(prompt);
    await card.findByText('Saved');
    expect(update.mock.calls[0][1]).not.toHaveProperty('budget');
    const credit = card.getByLabelText('Budget for each run (AI credits)');
    expect(credit).toHaveProperty('value', '5');
    fireEvent.change(credit, { target: { value: '9' } });
    fireEvent.blur(credit);
    await card.findByText('Saved');
    expect(update.mock.calls[1][1]).toEqual({ budget: { credits: 9 } });
    expect(card.getByText(/Stops at 80%/)).toBeTruthy();
  });

  test('a saved routine keeps its mode, including Safe with Autopilot, through a rename', async () => {
    install();
    await api.updateRoutine('r1', { autopilot: true });
    render(<Routines scope="p1" />);
    const user = userEvent.setup();
    for (const [name, mode, on] of [
      ['Flaky test sweep', 'Allow all', false],
      ['Dependency check', 'Safe', true],
    ] as const) {
      const row = await rowOf(name);
      expect(row.getByText(mode + (on ? ' with autopilot' : ''))).toBeTruthy();
      await choose(user, row, 'Edit');
      const menu = await modelMenu(user);
      expect(checked(menu.getByRole('radio', { name: mode }))).toBe('true');
      expect(checked(menu.getByRole('switch', { name: /^Autopilot/ }))).toBe(String(on));
      await user.keyboard('{Escape}');
      const input = await row.findByLabelText('Name');
      await user.type(input, ' updated{Enter}');
      await row.findByText('Saved');
      expect((await api.allRoutines()).routines.find((r) => r.name === name + ' updated')).toMatchObject({
        mode: on ? 'safe' : 'yolo',
        autopilot: on,
      });
    }
  });

  test('opening the other routine shows its own fields and closes the first', async () => {
    const { user } = renderRoutines('p1');
    const first = await rowOf('Dependency check');
    await choose(user, first, 'Edit');
    expect(first.getByLabelText('Name')).toHaveProperty('value', 'Dependency check');
    const second = await rowOf('Flaky test sweep');
    await choose(user, second, 'Edit');
    expect(second.getByLabelText('Name')).toHaveProperty('value', 'Flaky test sweep');
    expect(first.queryByLabelText('Name')).toBeNull();
  });

  test('Home’s Next routines lists every project’s routines under its name, and closes again', async () => {
    const { user } = renderApp();
    await user.click(await screen.findByRole('button', { name: 'Next routines' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^Routines/ })).toBeTruthy();
    expect(window.location.hash).toBe('#routines');
    for (const name of ['Dependency check', 'Flaky test sweep', 'Broken link check'])
      expect((await rowOf(name)).getByRole('heading', { name })).toBeTruthy();
    // A Project without routines gets no heading.
    expect(screen.queryByRole('region', { name: 'dotfiles' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: /^Routines/ })).toBeNull());
    const button = await screen.findByRole('button', { name: 'Next routines' });
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test('with a project filter, Home opens the routines of that project', async () => {
    localStorage.setItem('uam.projectFilter', JSON.stringify('p3'));
    const { user } = renderApp();
    await user.click(await screen.findByRole('button', { name: 'Next routines' }));
    expect(await screen.findByRole('region', { name: 'Broken link check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p3');
  });

  test('the project filter narrows the list, kept in the URL', async () => {
    const { user } = renderApp('#routines=all');
    await screen.findByRole('region', { name: 'Broken link check' });
    // The filter says its Project in words at every width, not only by an icon.
    const filter = screen.getByRole('button', { name: 'Project: All projects' });
    expect(within(filter).getByText('All projects').className).not.toMatch(/hidden|sr-only/);
    await user.click(filter);
    await user.click((await rowOfFilter()).getByRole('button', { name: /notes-site/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Dependency check' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Broken link check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p3');
    await user.click(screen.getByRole('button', { name: 'Project: notes-site' }));
    await user.click((await rowOfFilter()).getByRole('button', { name: /^All projects/ }));
    expect(await screen.findByRole('region', { name: 'Dependency check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines');
  });

  test('New routine uses the project filter and the title names the target', async () => {
    const { user } = renderRoutines('p3');
    await screen.findByRole('region', { name: 'Broken link check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    expect(dialog.getByRole('button', { name: 'Project: notes-site' })).toBeTruthy();
    expect(dialog.queryByRole('combobox', { name: 'Project' })).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Spell check');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Check the spelling of every page.',
    );
    await user.click(createButton(dialog));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
    expect(await screen.findByRole('region', { name: 'Spell check' })).toBeTruthy();
  });

  test('with Event triggers on, When offers the events; an issue label routine sends its label and says how it is checked', async () => {
    const { user } = renderRoutines('p3', true);
    await screen.findByRole('region', { name: 'Broken link check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Triage new bugs');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Reproduce the issue.');
    const when = dialog.getByRole('combobox', { name: 'When' });
    for (const name of ['When a pull request or merge request opens', 'When a pipeline fails on the default branch'])
      expect(within(when).getByRole('option', { name })).toBeTruthy();
    await pickOption(user, when, 'When an issue gets a label');
    expect(await about(user, 'the event')).toBe(
      "Checked every 5 minutes with gh or glab for this project's repository.",
    );
    expect(dialog.queryByLabelText('At')).toBeNull();
    const create = createButton(dialog);
    expect((create as HTMLButtonElement).disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Label' }), 'bug');
    const sent = vi.spyOn(api, 'createRoutine');
    await user.click(create);
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(sent.mock.calls[0][1].schedule).toEqual({ kind: 'issue_label', label: 'bug' });
    sent.mockRestore();
    const card = within(
      await screen.findByRole('region', {
        name: 'Triage new bugs',
      }),
    );
    expect(card.getByText('When an issue gets the label bug')).toBeTruthy();
    expect(card.getByText('Checked every 5 minutes')).toBeTruthy();
    await choose(user, card, 'Pause');
    expect(await card.findByText('Not checked')).toBeTruthy();
  });

  test('with Event triggers off, When offers only the clock', async () => {
    const { user } = renderRoutines('p3');
    await screen.findByRole('region', { name: 'Broken link check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    const when = within(dialog.getByRole('combobox', { name: 'When' }));
    expect(when.getByRole('option', { name: 'Every few hours' })).toBeTruthy();
    expect(when.queryByRole('option', { name: /When an issue gets a label/ })).toBeNull();
  });

  test('Once takes a date and a time, tomorrow at first, and says what happens when UAM is off then', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    expect(dialog.queryByLabelText('Date')).toBeNull();
    await pickOption(user, dialog.getByRole('combobox', { name: 'When' }), 'Once, on a date');
    expect(await about(user, 'the first run')).toMatch(
      /If UAM is off then, it runs at the next start, up to 12 hours later\./,
    );
    const date = dialog.getByLabelText<HTMLInputElement>('Date');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(date.value.slice(-2)).toBe(String(tomorrow.getDate()).padStart(2, '0'));
    fireEvent.change(date, { target: { value: '2099-12-24' } });
    fireEvent.change(dialog.getByLabelText('At'), { target: { value: '02:00' } });
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Tonight');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Run the long tests.');
    const create = vi.spyOn(api, 'createRoutine');
    await user.click(createButton(dialog));
    const row = within(await screen.findByRole('region', { name: 'Tonight' }));
    expect(create.mock.calls[0][1].schedule).toEqual({ kind: 'once', date: '2099-12-24', time: '02:00' });
    expect(row.getByText(/^Once on .*2099/)).toBeTruthy();
    create.mockRestore();
  });

  test('a one-time routine that is done says how it went, is not Paused, and Edit with a new time sets it again', async () => {
    const ended = (over: Partial<Routine['runs'][0]>): Partial<Routine> => ({
      schedule: { kind: 'once', date: '2026-12-24', time: '02:00' },
      enabled: false,
      next_run: undefined,
      done_run: 'once',
      runs: [
        { id: 'once', at: new Date(2026, 11, 24, 2).toISOString(), trigger: 'schedule', outcome: 'finished', ...over },
      ],
    });
    install();
    const list = (await api.allRoutines()).routines;
    Object.assign(list[0], ended({}));
    Object.assign(list[1], ended({ trigger: 'missed', outcome: 'skipped', reason: 'UAM was off until later' }));
    const read = vi.spyOn(api, 'allRoutines').mockResolvedValue({ routines: list });
    onTestFinished(() => read.mockRestore());
    const user = userEvent.setup();
    render(<Routines scope="p1" />);
    const ran = within(await screen.findByRole('region', { name: 'Dependency check' }));
    expect(ran.getByText(/^Ran .*24/)).toBeTruthy();
    expect(ran.getByText('Finished')).toBeTruthy();
    expect(ran.queryByText('Paused')).toBeNull();
    const missed = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(missed.getByText(/^Missed .*24/)).toBeTruthy();
    // The reason stands once, and nothing else says it was skipped.
    expect(missed.getAllByText(/UAM was off until later/)).toHaveLength(1);
    expect(missed.getByText('Not run yet')).toBeTruthy();
    expect(missed.queryByText(/Skipped/)).toBeNull();
    expect(missed.getByRole('button', { name: 'Run now' })).toHaveProperty('disabled', false);

    await user.click(ran.getByRole('button', { name: /^Actions for / }));
    expect((await screen.findByRole('menuitem', { name: 'Resume' })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('Done. Edit it to set a new time')).toBeTruthy();
    const update = vi.spyOn(api, 'updateRoutine');
    onTestFinished(() => update.mockRestore());
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }));
    const dialog = ran;
    fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2099-01-02' } });
    fireEvent.blur(dialog.getByLabelText('Date'));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ schedule: { kind: 'once', date: '2099-01-02', time: '02:00' } });
    expect(update.mock.calls[0][1]).not.toHaveProperty('enabled');
  });

  test('a rename keeps a one-time routine done, as the service does; a new time sets it again', async () => {
    install();
    const schedule = { kind: 'once', date: '2026-12-24', time: '02:00' } as const;
    await api.updateRoutine('r1', { schedule, enabled: false, done_run: 'rr4' } as Partial<Routine>);
    const user = userEvent.setup();
    render(<Routines scope="p1" />);
    const save = async (name: string, change: (dialog: Row) => Promise<void>) => {
      await choose(user, within(await screen.findByRole('region', { name })), 'Edit');
      const dialog = await rowOf(name);
      await change(dialog);
      fireEvent.blur(dialog.getByLabelText(name.endsWith(' later') ? 'Date' : 'Name'));
      await dialog.findByText('Saved');
    };
    await save('Dependency check', (dialog) => user.type(dialog.getByRole('textbox', { name: 'Name' }), ' later'));
    const row = within(await screen.findByRole('region', { name: 'Dependency check later' }));
    expect(row.getByText(/^Ran /)).toBeTruthy();
    await save('Dependency check later', async (dialog) => {
      fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2099-01-02' } });
    });
    expect(row.getByText(/^Once on .*2099/)).toBeTruthy();
    expect(row.queryByText(/^Ran /)).toBeNull();
  });

  test('with no routines anywhere, the view says what one is and New routine asks for the project', async () => {
    const { user } = renderApp();
    await sidebar();
    for (const id of ['r1', 'r2', 'r3']) await fetch(`/api/routines/${id}`, { method: 'DELETE' });
    await screen.findByText('No routine has a next run.');
    await user.click(screen.getByRole('button', { name: 'Next routines' }));
    expect(await screen.findByRole('heading', { name: 'No routines yet' })).toBeTruthy();
    expect(screen.queryByText(/starts a thread on a schedule/)).toBeNull();
    expect(await about(user, 'Routines')).toMatch(/^A routine starts a thread on a schedule or on an event/);
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    expect(dialog.getByRole('button', { name: /^Project: / })).toBeTruthy();
    // The Project field names where runs start; the subtitle does not repeat it.
    expect(dialog.queryByText(/^Each run starts a thread in/)).toBeNull();
  });

  test('a #routines link opened while the page is open shows the routines', async () => {
    renderApp();
    await sidebar();
    window.location.hash = '#routines=p3';
    expect(await screen.findByRole('button', { name: 'Project: notes-site' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Broken link check' })).toBeTruthy();
  });

  test('Edit project → Routines opens that project’s routines', async () => {
    const { user } = renderApp();
    await user.click((await openProjects(user)).getByRole('button', { name: 'Settings of notes-site' }));
    const page = within(await screen.findByRole('region', { name: 'Edit project' }));
    await user.click(await page.findByRole('button', { name: /^Broken link check/ }));
    expect(await screen.findByRole('button', { name: 'Project: notes-site' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Broken link check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p3');
  });

  test('a routine chooses where its runs work, as New thread does: the Project folder or a new worktree from a branch', async () => {
    const create = vi.spyOn(api, 'createRoutine');
    const update = vi.spyOn(api, 'updateRoutine');
    const { user } = renderRoutines('p1');
    // A routine saved before the choice existed runs in the Project folder.
    const old = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(old.getByRole('button', { name: 'Dependency check' }));
    expect(old.getByRole('button', { name: /^Place: Project folder/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    expect(dialog.getByRole('button', { name: /^Place: Project folder on / })).toBeTruthy();
    expect(dialog.getByText('Project folder')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: /^Place: / }));
    const menu = within(await screen.findByRole('dialog', { name: 'Where each run works' }));
    await waitFor(() => expect(menu.queryByText('Reading branches…')).toBeNull());
    // An unattended run takes the folder as it is and never takes over an existing branch.
    expect(menu.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'origin/mainthe newest commit there',
      `${BRANCH}as the folder has it`,
      `As it is, on ${BRANCH}`,
    ]);
    await user.click(menu.getAllByRole('option')[0]);
    expect(await about(user, 'how the runs work')).toMatch(/gets its own worktree and branch/);
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Nightly smoke');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Run the smoke tests and report failures.',
    );
    await user.click(createButton(dialog));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
    expect(create.mock.calls[0][1].place).toEqual({ mode: 'worktree', base: 'main', remote: true });
    const card = within(await screen.findByRole('region', { name: 'Nightly smoke' }));
    await user.click(card.getByRole('button', { name: 'Nightly smoke' }));
    await user.click(card.getByRole('button', { name: 'Place: New worktree from origin/main' }));
    await user.click(await screen.findByRole('option', { name: /^Project folder / }));
    await card.findByText('Saved');
    expect(update.mock.calls[0][1].place).toEqual({ mode: 'current' });
    expect(card.getByRole('button', { name: /^Place: Project folder/ })).toBeTruthy();
  });

  test('in a project without Git there is no place to choose: a run works in the Project folder', async () => {
    const create = vi.spyOn(api, 'createRoutine');
    const { user } = renderRoutines('p2');
    await user.click(await screen.findByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('region', { name: 'New routine' }));
    expect(dialog.queryByText('Runs in')).toBeNull();
    expect(dialog.queryByRole('button', { name: /^Place: / })).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Tidy');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Tidy the dotfiles.');
    await user.click(createButton(dialog));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][1].place).toEqual({ mode: 'current' });
  });

  test('a No Project routine runs in a new folder for each run; a Project routine keeps the Project folder', async () => {
    install();
    await api.createRoutine('p2', {
      name: 'Tidy',
      prompt: 'Tidy the dotfiles.',
      model: '',
      schedule: { kind: 'daily', time: '09:00' },
      enabled: true,
      mode: 'yolo',
      autopilot: false,
      max_runs_per_day: 1,
      max_minutes: 30,
    });
    render(<Routines scope={null} scratch="p2" />);
    const user = userEvent.setup();
    const scratch = within(await screen.findByRole('region', { name: 'Tidy' }));
    await user.click(scratch.getByRole('button', { name: 'Tidy' }));
    expect(scratch.getByText('New folder for each run')).toBeTruthy();
    const project = within(screen.getByRole('region', { name: 'Dependency check' }));
    await user.click(project.getByRole('button', { name: 'Dependency check' }));
    expect(project.getByRole('button', { name: /^Place: Project folder/ })).toBeTruthy();
  });

  test('Delete stops the schedule immediately and Undo restores the same ID, history and enabled state', async () => {
    const { user, unmount } = renderRoutines('p1');
    const row = await rowOf('Dependency check');
    await choose(user, row, 'Delete');
    const undo = await screen.findByRole('button', { name: /^Undo/ });
    expect(screen.queryByRole('region', { name: 'Dependency check' })).toBeNull();
    expect((await api.allRoutines()).routines[0].enabled).toBe(false);
    await user.click(undo);
    await rowOf('Dependency check');
    const restored = (await api.allRoutines()).routines[0];
    expect(restored).toMatchObject({ id: 'r1', enabled: true });
    expect(restored.runs).toHaveLength(4);
    await choose(user, await rowOf('Flaky test sweep'), 'Delete');
    await screen.findByRole('button', { name: /^Undo/ });
    unmount();
    await waitFor(async () => expect((await api.allRoutines()).routines.some((r) => r.id === 'r2')).toBe(false));
  });

  test('a delete that fails turns the routine on again, and its row says why', async () => {
    const { user } = renderRoutines('p1');
    const refuse = vi.spyOn(api, 'deleteRoutine').mockRejectedValue(new Error('the state file is read-only'));
    onTestFinished(() => refuse.mockRestore());
    const enabled = async () => (await api.allRoutines()).routines.find((r) => r.id === 'r1')!.enabled;
    await choose(user, await rowOf('Dependency check'), 'Delete');
    await screen.findByRole('button', { name: /^Undo/ });
    expect(await enabled()).toBe(false);
    fireEvent(window, new Event('pagehide'));
    const row = await rowOf('Dependency check');
    expect(row.getByRole('alert').textContent).toBe('Not deleted: the state file is read-only');
    expect(checked(row.getByRole('switch'))).toBe('true');
    expect(await enabled()).toBe(true);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    // The next change of the routine ends the message.
    await user.click(row.getByRole('switch'));
    await waitFor(() => expect(row.queryByRole('alert')).toBeNull());
  });

  test('a routine that cannot be turned on again after a failed delete says that it is paused', async () => {
    const { user } = renderRoutines('p1');
    await choose(user, await rowOf('Dependency check'), 'Delete');
    await screen.findByRole('button', { name: /^Undo/ });
    const spies = [vi.spyOn(api, 'deleteRoutine'), vi.spyOn(api, 'updateRoutine')];
    for (const spy of spies) spy.mockRejectedValue(new Error('Could not reach the server'));
    onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
    fireEvent(window, new Event('pagehide'));
    const row = await rowOf('Dependency check');
    expect(row.getByRole('alert').textContent).toBe('Not deleted: Could not reach the server. It stays paused.');
    await waitFor(() => expect(checked(row.getByRole('switch'))).toBe('false'));
  });

  test('a page that closes before Undo ends deletes the routine with a request that outlives it', async () => {
    const { user } = renderRoutines('p1');
    const sent = vi.spyOn(window, 'fetch');
    onTestFinished(() => sent.mockRestore());
    await choose(user, await rowOf('Dependency check'), 'Delete');
    await screen.findByRole('button', { name: /^Undo/ });
    fireEvent(window, new Event('pagehide'));
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        '/api/routines/r1',
        expect.objectContaining({ method: 'DELETE', keepalive: true }),
      ),
    );
    await waitFor(async () => expect((await api.allRoutines()).routines.some((r) => r.id === 'r1')).toBe(false));
  });

  test('what is chosen for a new routine stays before it has words', async () => {
    const { user } = renderRoutines('p1');
    const open = async () => {
      await user.click(await screen.findByRole('button', { name: 'New routine' }));
      return rowOf('New routine');
    };
    const close = (page: Row) => user.click(page.getByRole('button', { name: 'Close new routine' }));
    let page = await open();
    await user.click((await modelMenu(user)).getByRole('radio', { name: 'Safe' }));
    await user.keyboard('{Escape}');
    await user.click(page.getByRole('switch', { name: 'Subagents' }));
    await close(page);
    page = await open();
    expect(checked(page.getByRole('switch', { name: 'Subagents' }))).toBe('true');
    expect(checked((await modelMenu(user)).getByRole('radio', { name: 'Safe' }))).toBe('true');
  });

  test('close and reopen a draft without losing any values, then use the prompt as its name', async () => {
    const { user } = renderRoutines('p1');
    await user.click(await screen.findByRole('button', { name: 'New routine' }));
    const page = await rowOf('New routine');
    await user.type(page.getByLabelText('What the agent should do'), 'Verify local changes');
    await user.click(page.getByRole('switch', { name: 'Subagents' }));
    await user.click(page.getByRole('button', { name: 'Close new routine' }));
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const again = await rowOf('New routine');
    expect(again.getByLabelText('What the agent should do')).toHaveProperty('value', 'Verify local changes');
    expect(checked(again.getByRole('switch', { name: 'Subagents' }))).toBe('true');
    await user.click(createButton(again));
    expect(await rowOf('Verify local changes')).toBeTruthy();
  });
});
