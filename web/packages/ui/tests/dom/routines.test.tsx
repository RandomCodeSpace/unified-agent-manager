import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { RoutinesView } from '../../src/components/Routines';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { renderApp, sidebar } from './render';

/** The Routines view alone over the mock service, filtered to one Project or (null) listing every one. */
function Routines({
  scope: initial,
  events,
  scratch,
}: Readonly<{ scope: string | null; events?: boolean; scratch?: string }>) {
  const [fixture] = useState(seed);
  const projects = scratch
    ? fixture.projects.map((p) => (p.id === scratch ? { ...p, scratch: true } : p))
    : fixture.projects;
  const [scope, setScope] = useState(initial);
  const context: AppContextValue = {
    meta: fixture.meta,
    metaError: null,
    loaded: true,
    settings: events ? { ...fixture.settings, routine_events: true } : fixture.settings,
    dispatch: () => {},
    narrow: false,
    usage: null,
    refreshMeta: () => {},
  };
  return (
    <AppContext.Provider value={context}>
      <RoutinesView
        projects={projects}
        scope={scope}
        onScope={setScope}
        sessions={[]}
        onOpenTask={() => {}}
        onClose={() => {}}
      />
    </AppContext.Provider>
  );
}

function renderRoutines(scope: string | null, events = false, scratch?: string) {
  install();
  return { user: userEvent.setup(), ...render(<Routines scope={scope} events={events} scratch={scratch} />) };
}

describe('routines', () => {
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
    // The history under the card lists the runs again, folded away.
    expect(card.getAllByText('Finished').length).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#routines=p1');
    const paused = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(paused.getByText('Paused')).toBeTruthy();
    expect(paused.getByText(/paused, no next run/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close routines' }));
    await waitFor(() => expect(document.activeElement).toBe(search));
  });

  // Whether a firing runs or is skipped is the service's rule (routines_test.go); the mock stands in for it. This checks the
  // card: Run now posts, and each run the reply records shows at once with its outcome and reason.
  test('Run now shows each recorded run on the card, a skip with its reason', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Dependency check' }));
    await user.click(card.getByRole('button', { name: 'Run now' }));
    await card.findAllByText('Running');
    await user.click(card.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(card.getAllByText('Skipped').length).toBeGreaterThan(1));
    expect(card.getAllByText('still running').length).toBeGreaterThan(1);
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
    expect(card.getByText(/· Allow all with autopilot ·/)).toBeTruthy();
    expect(card.getByText(/Every weekday at 09:00/)).toBeTruthy();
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
    expect(card.getByText(/stopped after 30 min, budget 7\.5 AI credits a run/)).toBeTruthy();
    // A routine without one says nothing about a budget.
    expect(within(screen.getByRole('region', { name: 'Dependency check' })).queryByText(/budget/)).toBeNull();

    await user.click(card.getByRole('button', { name: 'Edit' }));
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
    await api.updateRoutine('r1', { budget: { credits: 5, quota_percent: 80 } });
    const update = vi.spyOn(api, 'updateRoutine');
    const save = async (credits?: string) => {
      await user.click(card.getByRole('button', { name: 'Edit' }));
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
    expect(safe.getByText(/· Safe ·/)).toBeTruthy();
    const yolo = within(screen.getByRole('region', { name: 'Flaky test sweep' }));
    expect(yolo.getByText('Allow all')).toBeTruthy();
    expect(yolo.queryByText(/autopilot/)).toBeNull();
    await user.click(yolo.getByRole('button', { name: 'Edit' }));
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
    await user.click(card.getByRole('button', { name: 'Edit' }));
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
    await user.click(first.getByRole('button', { name: 'Edit' }));
    const open = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect((open.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Dependency check');
    // No wait for the close: the other routine's Edit is pressed while the dialog is still there.
    act(() => {
      open.getByRole('button', { name: 'Cancel' }).click();
      within(screen.getByRole('region', { name: 'Flaky test sweep', hidden: true }))
        .getByRole('button', { name: 'Edit', hidden: true })
        .click();
    });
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
    await user.click(screen.getByRole('button', { name: 'Project: All projects' }));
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
    expect(card.getByText('When').nextElementSibling?.textContent).toBe(
      'When an issue gets the label bug · checked every 5 minutes',
    );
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
    expect(old.getByText('Runs in').nextElementSibling?.textContent).toBe('Project folder');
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
    expect(menu.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'New branch from feat/web-project-defaults-and-sidebar-revamp',
    ]);
    await user.keyboard('{Escape}');
    await user.click(dialog.getByRole('button', { name: /^Local: / }));
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'Nightly smoke');
    await user.type(
      dialog.getByRole('textbox', { name: 'What the agent should do' }),
      'Run the smoke tests and report failures.',
    );
    await user.click(dialog.getByRole('button', { name: 'Create routine' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New routine' })).toBeNull());
    expect(create.mock.calls[0][1].place).toEqual({
      mode: 'worktree',
      base: 'feat/web-project-defaults-and-sidebar-revamp',
      remote: true,
    });
    const card = within(await screen.findByRole('region', { name: 'Nightly smoke' }));
    expect(card.getByText('New worktree from feat/web-project-defaults-and-sidebar-revamp')).toBeTruthy();
    // Its form opens on the saved choice, and saves a change back to the Project folder.
    await user.click(card.getByRole('button', { name: 'Edit' }));
    const edit = within(await screen.findByRole('dialog', { name: 'Edit routine' }));
    expect(edit.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    expect(
      edit.getByRole('button', { name: 'Branch New branch from origin/feat/web-project-defaults-and-sidebar-revamp' }),
    ).toBeTruthy();
    await user.click(edit.getByRole('radio', { name: 'Project folder' }));
    await user.click(edit.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit routine' })).toBeNull());
    expect(update.mock.calls[0][1].place).toEqual({ mode: 'current' });
    expect(card.getByText('Runs in').nextElementSibling?.textContent).toBe('Project folder');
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
    const scratch = within(await screen.findByRole('region', { name: 'Tidy' }));
    expect(scratch.getByText('Runs in').nextElementSibling?.textContent).toBe('New folder for each run');
    const project = within(screen.getByRole('region', { name: 'Dependency check' }));
    expect(project.getByText('Runs in').nextElementSibling?.textContent).toBe('Project folder');
  });

  test('Delete asks first, then removes the routine', async () => {
    const { user } = renderRoutines('p1');
    const card = within(await screen.findByRole('region', { name: 'Flaky test sweep' }));
    await user.click(card.getByRole('button', { name: 'Delete' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Delete Flaky test sweep?' }));
    await user.click(confirm.getByRole('button', { name: 'Delete routine' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Flaky test sweep' })).toBeNull());
  });
});
