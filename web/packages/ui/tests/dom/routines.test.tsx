import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Routine, type Settings } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { RoutinesView } from '../../src/components/Routines';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { renderApp, sidebar } from './render';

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
/** The fact a routine's open details give under `label`. */
const fact = (row: Row, label: string) => row.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;

describe('routines', () => {
  test('a Project is one card with one row per routine: what it does, when, how it went and what it runs with', async () => {
    renderRoutines(null);
    const card = await screen.findByRole('region', { name: 'unified-agent-manager' });
    const rows = within(within(card).getByRole('list')).getAllByRole('region');
    expect(rows.map((r) => within(r).getByRole('heading').textContent)).toEqual([
      'Dependency check',
      'Flaky test sweep',
    ]);
    const [on, paused] = rows.map((r) => within(r));
    expect(on.getByText(/^Every weekday at 09:00/)).toBeTruthy();
    expect(on.getByText(/^Next in 15 h/)).toBeTruthy();
    expect(on.getByText('Finished')).toBeTruthy();
    expect(on.getByText('GPT-5 mini · Safe')).toBeTruthy();
    expect(on.getByText(/^Check go\.mod/)).toBeTruthy();
    expect(on.queryByText('Paused')).toBeNull();
    expect(paused.getByText('Paused')).toBeTruthy();
    expect(paused.getByText('Allow all')).toBeTruthy();
    expect(paused.getByText('No next run')).toBeTruthy();
    expect(paused.getByText('Not run yet')).toBeTruthy();
    // On the row itself: Run now and the menu. The limits, the place and the runs are in the details.
    expect(on.getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual([
      'Dependency check',
      'Run now',
      'Actions for Dependency check',
    ]);
    expect(on.queryByText(/runs a day/)).toBeNull();
  });

  test('a press on the row opens its details and history in place, and closes them', async () => {
    const { user } = renderRoutines('p1');
    const row = within(await screen.findByRole('region', { name: 'Dependency check' }));
    const name = row.getByRole('button', { name: 'Dependency check' });
    expect(name.getAttribute('aria-expanded')).toBe('false');
    await user.click(name);
    expect(name.getAttribute('aria-expanded')).toBe('true');
    expect(fact(row, 'Prompt')).toMatch(/^Check go\.mod .* open no pull request\.$/);
    // The prompt is there once: in full under the row, not also cut on it.
    expect(row.getAllByText(/^Check go\.mod/)).toHaveLength(1);
    expect(fact(row, 'Limits')).toBe('At most 2 runs a day, stopped after 30 min, without subagents');
    expect(fact(row, 'Runs in')).toBe('Project folder');
    const runs = within(row.getByRole('list', { name: 'Dependency check runs' }));
    expect(runs.getAllByRole('listitem')).toHaveLength(4);
    expect(runs.getByText('cancelled after the limit of 30 minutes')).toBeTruthy();
    await user.click(name);
    expect(name.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() => expect(row.queryByRole('list', { name: 'Dependency check runs' })).toBeNull());
  });

  test('the row menu has Pause or Resume, Edit, History and Delete; History opens the runs and goes to them', async () => {
    const { user } = renderRoutines('p1');
    const row = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(row.getByRole('button', { name: 'Actions for Dependency check' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toEqual([
      'Pause',
      'Edit',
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

  test('Search opens a project’s routines with their next run and last outcome', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const search = side.getByRole('button', { name: 'Search threads' });
    await user.click(search);
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Routines of unified-agent-manager' }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Routines' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Project: unified-agent-manager' })).toBeTruthy();
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    // Filtered to one Project: another Project's routines are not listed.
    expect(screen.queryByRole('region', { name: 'Broken link check' })).toBeNull();
    expect(card.getByText(/Every weekday at 09:00/)).toBeTruthy();
    expect(card.getByText('Finished')).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p1');
    const paused = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(paused.getByText('Paused')).toBeTruthy();
    expect(paused.getByText('No next run')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close routines' }));
    await waitFor(() => expect(document.activeElement).toBe(search));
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

  test('Allow all has the shield it has in the composer', async () => {
    renderRoutines('p1');
    const row = within(await screen.findByRole('region', { name: 'Flaky test sweep' }));
    expect(row.getByText('Allow all').querySelector('svg')!.getAttribute('class')).toContain('lucide-shield');
  });

  test('a new routine is Allow all without Autopilot; Autopilot is a choice, with the risk spelled out', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    expect((dialog.getByRole('radio', { name: 'Allow all' }) as HTMLElement).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByText(/edit files while unattended.*spending limits still apply/)).toBeTruthy();
    const autopilot = dialog.getByRole('switch', { name: 'Autopilot' });
    expect(autopilot.getAttribute('aria-checked')).toBe('false');
    expect(dialog.getByText(/one turn: it ends when the agent first stops/)).toBeTruthy();
    expect(dialog.queryByText(/High risk/)).toBeNull();
    await user.click(dialog.getByRole('radio', { name: 'Safe' }));
    expect(dialog.getByText(/waits for you/)).toBeTruthy();
    expect(dialog.queryByText(/edit files while unattended/)).toBeNull();
    await user.click(dialog.getByRole('radio', { name: 'Allow all' }));
    await user.click(autopilot);
    expect(autopilot.getAttribute('aria-checked')).toBe('true');
    expect(
      dialog.getByText(
        /High risk\. The run keeps working, turn after turn, until the thread is done or the time limit stops it\. Nobody is there to stop it sooner\. Allow all approves eligible permission requests automatically\./,
      ),
    ).toBeTruthy();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Nightly smoke');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Run the smoke tests and report failures.',
    );
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    const card = within(await screen.findByRole('region', { name: 'Nightly smoke' }));
    expect(card.getByText('Allow all with autopilot')).toBeTruthy();
    expect(card.getAllByText(/Allow all with autopilot/)).toHaveLength(1);
    expect(card.getByText(/Every weekday at 09:00/)).toBeTruthy();
  });

  test('a new routine has no subagents until its switch is on, which says what they cost', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    const sent = vi.spyOn(api, 'createRoutine');
    onTestFinished(() => sent.mockRestore());
    const create = async (name: string, on: boolean) => {
      await user.click(screen.getByRole('button', { name: 'New routine' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
      const subagents = dialog.getByRole('switch', { name: 'Subagents' });
      expect(subagents.getAttribute('aria-checked')).toBe('false');
      expect(dialog.getByText('The agent does all the work itself.')).toBeTruthy();
      expect(dialog.queryByText(/They cost more/)).toBeNull();
      if (on) {
        await user.click(subagents);
        expect(subagents.getAttribute('aria-checked')).toBe('true');
        expect(dialog.getByText(/They cost more and use the budget of the run\./)).toBeTruthy();
        expect(dialog.queryByText('The agent does all the work itself.')).toBeNull();
      }
      await user.type(dialog.getByRole('textbox', { name: 'Name' }), name);
      await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Sweep the flaky tests.');
      await user.click(dialog.getByRole('button', { name: 'Create routine' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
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
      const says = () => fact(row, 'Limits')!.endsWith(', without subagents');
      expect(says(), name).toBe(!on);
      await choose(user, row, 'Edit');
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
      expect(dialog.getByRole('switch', { name: 'Subagents' }).getAttribute('aria-checked'), name).toBe(String(on));
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
      expect(update.mock.calls.at(-1)![1], name).toHaveProperty('subagents', on);
      expect(says(), name).toBe(!on);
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
      const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
      for (const label of switches) {
        const toggle = dialog.queryByRole('switch', { name: label });
        expect(toggle?.getAttribute('aria-checked'), label).toBe(shown.includes(label) ? 'false' : undefined);
        if (!press.includes(label)) continue;
        await user.click(toggle!);
        expect(toggle!.getAttribute('aria-checked')).toBe('true');
      }
      // Each switch says what the agent can do with it, and that nobody watches.
      expect(dialog.queryByText(/runs the commands on your list on your Windows computer/) !== null).toBe(
        press.includes('My computer'),
      );
      expect(dialog.queryByText(/uses the Edge or Chrome on your computer, with your sign-ins/) !== null).toBe(
        press.includes('My browser'),
      );
      await user.type(dialog.getByRole('textbox', { name: 'Name' }), name);
      await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Open the page.');
      await user.click(dialog.getByRole('button', { name: 'Create routine' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
      return sent.mock.calls.at(-1)![1];
    };
    const none = { my_computer: false, my_browser: false };
    expect(await create('Features off', [], [])).toMatchObject(none);
    rerender(<Routines scope="p1" on={{ my_computer: true, my_browser: true }} />);
    expect(await create('Not pressed', switches, [])).toMatchObject(none);
    expect(await create('Browser', switches, ['My browser'])).toMatchObject({ ...none, my_browser: true });
    // The switches are off again for the next routine.
    expect(await create('Both', switches, switches)).toMatchObject({ my_computer: true, my_browser: true });
    rerender(<Routines scope="p1" on={{ my_computer: true, server_browser: true }} />);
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
    const save = async (press?: string) => {
      await choose(user, row, 'Edit');
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
      const shown = dialog
        .getAllByRole('switch')
        .map((s) => `${s.getAttribute('aria-label')} ${s.getAttribute('aria-checked')}`);
      if (press) await user.click(dialog.getByRole('switch', { name: press }));
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
      return { shown: shown.slice(2), sent: update.mock.calls.at(-1)![1] };
    };
    // Off in Settings: nothing to see, and nothing lost.
    expect(fact(row, 'Limits')).toMatch(/, without subagents$/);
    expect(await save()).toMatchObject({ shown: [], sent: { my_computer: true, my_browser: true } });
    rerender(<Routines scope="p1" on={{ my_computer: true, my_browser: true }} />);
    expect(fact(row, 'Limits')).toMatch(/, without subagents, with My computer and My browser$/);
    expect(await save('My computer')).toMatchObject({
      shown: ['My computer true', 'My browser true'],
      sent: { my_computer: false, my_browser: true },
    });
    expect(fact(row, 'Limits')).toMatch(/, without subagents, with My browser$/);
    // A routine from before the switches has neither.
    const old = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    await choose(user, old, 'Edit');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    for (const label of ['My computer', 'My browser'])
      expect(dialog.getByRole('switch', { name: label }).getAttribute('aria-checked'), label).toBe('false');
  });

  test('a routine’s budget for each run is set in its form, shown on its card, and removed by emptying it', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    let dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    const budget = dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }) as HTMLInputElement;
    expect(budget.value).toBe('');
    expect(budget.placeholder).toBe('No limit');
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Capped sweep');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Sweep the flaky tests.');
    await user.type(budget, '7.5');
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    const card = within(await screen.findByRole('region', { name: 'Capped sweep' }));
    await user.click(card.getByRole('button', { name: 'Capped sweep' }));
    expect(card.getByText(/stopped after 30 min, budget 7\.5 AI credits a run/)).toBeTruthy();
    // A routine without one says nothing about a budget.
    const other = within(screen.getByRole('region', { name: 'Dependency check' }));
    await user.click(other.getByRole('button', { name: 'Dependency check' }));
    expect(fact(other, 'Limits')).not.toContain('budget');

    await choose(user, card, 'Edit');
    dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    const saved = dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }) as HTMLInputElement;
    expect(saved.value).toBe('7.5');
    await user.clear(saved);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: 'Capped sweep' })).queryByText(/budget/)).toBeNull(),
    );
  });

  // A quota limit is set through the API only; the form's copy of it may be old, so the form never sends it.
  test('saving a routine sends its budget only when the credit limit changed, and then the credits alone', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(card.getByRole('button', { name: 'Dependency check' }));
    await api.updateRoutine('r1', { budget: { credits: 5, quota_percent: 80 } });
    const update = vi.spyOn(api, 'updateRoutine');
    const save = async (credits?: string) => {
      await choose(user, card, 'Edit');
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
      if (credits !== undefined) {
        await user.clear(dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }));
        await user.type(dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }), credits);
      }
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
      return update.mock.calls.at(-1)![1];
    };
    // The page still shows the routine without a budget: an untouched field sends none, and the newer limits stay.
    expect(await save()).not.toHaveProperty('budget');
    expect(await save('9')).toHaveProperty('budget', { credits: 9 });
    await card.findByText(/budget 9 AI credits a run, stops at 80% of the account quota/);
    update.mockRestore();
  });

  test('a routine saved before autopilot keeps its mode, shown on its card and in its form', async () => {
    const { user } = renderRoutines('p1');
    const safe = within(await screen.findByRole('region', { name: 'Dependency check' }));
    expect(safe.getByText(/ · Safe$/)).toBeTruthy();
    const yolo = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(yolo.getByText('Allow all')).toBeTruthy();
    expect(yolo.queryByText(/autopilot/)).toBeNull();
    await choose(user, yolo, 'Edit');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect((dialog.getByRole('radio', { name: 'Allow all' }) as HTMLElement).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByRole('switch', { name: 'Autopilot' }).getAttribute('aria-checked')).toBe('false');
    expect(dialog.getByText(/one turn/)).toBeTruthy();
  });

  // The form once read Safe with autopilot as Safe: saving an edit dropped the autopilot.
  test('a Safe routine with Autopilot keeps both through an edit, on its card and in what Save sends', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const created = within(await screen.findByRole('dialog', { name: 'New routine' }));
    await user.click(created.getByRole('radio', { name: 'Safe' }));
    await user.click(created.getByRole('switch', { name: 'Autopilot' }));
    await user.type(created.getByRole('textbox', { name: 'Name' }), 'Watched sweep');
    await user.type(created.getByRole('textbox', { name: 'What the agent should do' }), 'Sweep the flaky tests.');
    await user.click(created.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    const card = within(await screen.findByRole('region', { name: 'Watched sweep' }));
    expect(card.getByText('Safe with autopilot')).toBeTruthy();
    const update = vi.spyOn(api, 'updateRoutine');
    await choose(user, card, 'Edit');
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect((dialog.getByRole('radio', { name: 'Safe' }) as HTMLElement).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByRole('switch', { name: 'Autopilot' }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByText(/High risk\..*Nobody is there to stop it sooner\./)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
    expect(update.mock.calls.at(-1)![1]).toMatchObject({ mode: 'safe', autopilot: true });
    expect(within(screen.getByRole('region', { name: 'Watched sweep' })).getByText('Safe with autopilot')).toBeTruthy();
    update.mockRestore();
  });

  // The dialog stays mounted through its close animation: opened on another routine meanwhile, it must show that one.
  test('Edit opened on another routine while the last one still closes shows the other routine', async () => {
    const { user } = renderRoutines('p1');
    const first = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await choose(user, first, 'Edit');
    const open = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect((open.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Dependency check');
    // No wait for the close: the other routine's Edit is pressed while the dialog is still there.
    act(() => {
      open.getByRole('button', { name: 'Cancel' }).click();
      screen.getByRole('button', { name: 'Actions for Flaky test sweep', hidden: true }).click();
    });
    act(() => screen.getByRole('menuitem', { name: 'Edit', hidden: true }).click());
    await waitFor(() =>
      expect(
        (
          within(screen.getByRole('dialog', { name: 'Edit routine' })).getByRole('textbox', {
            name: 'Name',
          }) as HTMLInputElement
        ).value,
      ).toBe('Flaky test sweep'),
    );
  });

  test('the sidebar’s Routines lists every project’s routines under its name, and closes again', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const button = side.getByRole('button', { name: 'New thread' });
    await user.click(button);
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Routines' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines');
    const uam = within(await screen.findByRole('region', { name: 'unified-agent-manager' }));
    expect(uam.getByRole('heading', { level: 3, name: 'Dependency check' })).toBeTruthy();
    expect(uam.getByRole('region', { name: 'Flaky test sweep' })).toBeTruthy();
    const notes = within(screen.getByRole('region', { name: 'notes-site' }));
    expect(notes.getByRole('region', { name: 'Broken link check' })).toBeTruthy();
    // A Project without routines gets no heading.
    expect(screen.queryByRole('region', { name: 'dotfiles' })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Routines' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test('the collapsed rail has Routines too', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp();
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await user.click(await rail.findByRole('button', { name: 'New thread' }));
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    expect(await screen.findByRole('region', { name: 'notes-site' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines');
  });

  test('the project filter narrows the list, kept in the URL', async () => {
    const { user } = renderApp('#routines=all');
    await screen.findByRole('region', { name: 'Broken link check' });
    // The filter says its Project in words at every width, not only by an icon.
    const filter = screen.getByRole('button', { name: 'Project: All projects' });
    expect(within(filter).getByText('All projects').className).not.toMatch(/hidden|sr-only/);
    await user.click(filter);
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Dependency check' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Broken link check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines=p3');
    await user.click(screen.getByRole('button', { name: 'Project: notes-site' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /All projects/ }));
    expect(await screen.findByRole('region', { name: 'Dependency check' })).toBeTruthy();
    expect(window.location.hash).toBe('#routines');
  });

  test('a project’s own New routine creates it there, with no project to choose', async () => {
    const { user } = renderRoutines(null);
    await screen.findByRole('region', { name: 'notes-site' });
    await user.click(screen.getByRole('button', { name: 'New routine in notes-site' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    expect(dialog.getByText('Each run starts a thread in notes-site.')).toBeTruthy();
    expect(dialog.queryByRole('combobox', { name: 'Project' })).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Spell check');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Check the spelling of every page.',
    );
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    expect(
      await within(screen.getByRole('region', { name: 'notes-site' })).findByRole('region', { name: 'Spell check' }),
    ).toBeTruthy();
  });

  test('with Event triggers on, When offers the events; an issue label routine sends its label and says how it is checked', async () => {
    const { user } = renderRoutines(null, true);
    await screen.findByRole('region', { name: 'notes-site' });
    await user.click(screen.getByRole('button', { name: 'New routine in notes-site' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Triage new bugs');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Reproduce the issue.');
    await user.click(dialog.getByRole('combobox', { name: 'When' }));
    for (const name of ['When a pull request or merge request opens', 'When a pipeline fails on the default branch'])
      expect(screen.getByRole('option', { name })).toBeTruthy();
    await user.click(screen.getByRole('option', { name: 'When an issue gets a label' }));
    expect(dialog.getByText("Checked every 5 minutes with gh or glab for this Project's repository.")).toBeTruthy();
    expect(dialog.queryByLabelText('At')).toBeNull();
    const create = dialog.getByRole('button', { name: 'Create routine' });
    expect((create as HTMLButtonElement).disabled).toBe(true);
    await user.type(dialog.getByRole('textbox', { name: 'Label' }), 'bug');
    const sent = vi.spyOn(api, 'createRoutine');
    await user.click(create);
    await waitFor(() => expect(sent).toHaveBeenCalled());
    expect(sent.mock.calls[0][1].schedule).toEqual({ kind: 'issue_label', label: 'bug' });
    sent.mockRestore();
    const card = within(
      await within(screen.getByRole('region', { name: 'notes-site' })).findByRole('region', {
        name: 'Triage new bugs',
      }),
    );
    expect(card.getByText('When an issue gets the label bug')).toBeTruthy();
    expect(card.getByText('Checked every 5 minutes')).toBeTruthy();
    await choose(user, card, 'Pause');
    expect(await card.findByText('Not checked')).toBeTruthy();
  });

  test('with Event triggers off, When offers only the clock', async () => {
    const { user } = renderRoutines(null);
    await screen.findByRole('region', { name: 'notes-site' });
    await user.click(screen.getByRole('button', { name: 'New routine in notes-site' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    await user.click(dialog.getByRole('combobox', { name: 'When' }));
    expect(screen.getByRole('option', { name: 'Every few hours' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /When an issue gets a label/ })).toBeNull();
  });

  test('Once takes a date and a time, tomorrow at first, and says what happens when UAM is off then', async () => {
    const { user } = renderRoutines('p1');
    await screen.findByRole('region', { name: 'Dependency check' });
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    expect(dialog.queryByLabelText('Date')).toBeNull();
    await user.click(dialog.getByRole('combobox', { name: 'When' }));
    await user.click(screen.getByRole('option', { name: 'Once, on a date' }));
    expect(dialog.getByText(/If UAM is off then, it runs at the next start, up to 12 hours later\./)).toBeTruthy();
    const date = dialog.getByLabelText<HTMLInputElement>('Date');
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(date.value.slice(-2)).toBe(String(tomorrow.getDate()).padStart(2, '0'));
    fireEvent.change(date, { target: { value: '2099-12-24' } });
    fireEvent.change(dialog.getByLabelText('At'), { target: { value: '02:00' } });
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Tonight');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Run the long tests.');
    const create = vi.spyOn(api, 'createRoutine');
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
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
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    fireEvent.change(dialog.getByLabelText('Date'), { target: { value: '2099-01-02' } });
    await user.click(dialog.getByRole('button', { name: 'Save' }));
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
      const dialog = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
      await change(dialog);
      await user.click(dialog.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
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
    const side = await sidebar();
    for (const id of ['r1', 'r2', 'r3']) await fetch(`/api/routines/${id}`, { method: 'DELETE' });
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    expect(await screen.findByRole('heading', { name: 'No routines yet' })).toBeTruthy();
    expect(screen.getByText(/Start a thread on a schedule/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    expect(dialog.getByRole('combobox', { name: 'Project' })).toBeTruthy();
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
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Search threads' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Edit notes-site' }));
    const edit = within(await screen.findByRole('dialog', { name: /Edit project/ }));
    await user.click(edit.getByRole('button', { name: 'Routines' }));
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
    expect(fact(old, 'Runs in')).toBe('Project folder');
    await user.click(screen.getByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    const where = within(dialog.getByRole('radiogroup', { name: 'Where each run works' }));
    expect(where.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    expect(dialog.getByText(/works in the Project folder/)).toBeTruthy();
    // An unattended run takes the folder as it is: no branch to switch it to.
    expect(dialog.queryByRole('button', { name: /^Branch / })).toBeNull();
    await user.click(where.getByRole('radio', { name: 'New worktree' }));
    expect(await dialog.findByText(/gets its own worktree and branch/)).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: /^Branch / }));
    const menu = within(await screen.findByRole('dialog', { name: 'Worktree branch' }));
    // A run never takes over an existing branch: New branch is the only row.
    await waitFor(() => expect(menu.queryByText('Reading branches…')).toBeNull());
    expect(menu.getAllByRole('option').map((o) => o.textContent)).toEqual(['New branch from origin/main']);
    await user.keyboard('{Escape}');
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Nightly smoke');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Run the smoke tests and report failures.',
    );
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    expect(create.mock.calls[0][1].place).toEqual({ mode: 'worktree', base: 'main', remote: true });
    const card = within(await screen.findByRole('region', { name: 'Nightly smoke' }));
    await user.click(card.getByRole('button', { name: 'Nightly smoke' }));
    expect(card.getByText('New worktree from main')).toBeTruthy();
    // Its form opens on the saved choice, and saves a change back to the Project folder.
    await choose(user, card, 'Edit');
    const edit = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect(edit.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    expect(edit.getByRole('button', { name: 'Branch New branch from origin/main' })).toBeTruthy();
    await user.click(edit.getByRole('radio', { name: 'Project folder' }));
    await user.click(edit.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
    expect(update.mock.calls[0][1].place).toEqual({ mode: 'current' });
    expect(fact(card, 'Runs in')).toBe('Project folder');
  });

  test('in a project without Git there is no place to choose: a run works in the Project folder', async () => {
    const create = vi.spyOn(api, 'createRoutine');
    const { user } = renderRoutines('p2');
    await user.click(await screen.findByRole('button', { name: 'New routine' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New routine' }));
    expect(dialog.queryByText('Runs in')).toBeNull();
    expect(dialog.queryByRole('radio', { name: 'New worktree' })).toBeNull();
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Tidy');
    await user.type(dialog.getByRole('textbox', { name: 'What the agent should do' }), 'Tidy the dotfiles.');
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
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
    expect(fact(scratch, 'Runs in')).toBe('New folder for each run');
    const project = within(screen.getByRole('region', { name: 'Dependency check' }));
    await user.click(project.getByRole('button', { name: 'Dependency check' }));
    expect(fact(project, 'Runs in')).toBe('Project folder');
  });

  test('Delete asks first, then removes the routine', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Flaky test sweep' }));
    await choose(user, card, 'Delete');
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Delete Flaky test sweep?' }));
    await user.click(confirm.getByRole('button', { name: 'Delete routine' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Flaky test sweep' })).toBeNull());
  });
});
