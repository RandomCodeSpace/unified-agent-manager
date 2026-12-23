import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { api, type PlanReview, type SessionDetail } from '../../src/api';
import * as data from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { composer, openMenu, openTask, openTool, renderApp } from './render';

/** The mock's state with the Autopilot setting as given, and `change` applied to task `id`. */
function fixture(autopilot: boolean, id = 't1', change: (task: SessionDetail) => void = () => {}) {
  // The last test's spy would hand its state back.
  vi.restoreAllMocks();
  const state = data.seed();
  state.settings.autopilot = autopilot;
  change(state.tasks.find((t) => t.id === id)!);
  vi.spyOn(data, 'seed').mockReturnValue(state);
  return state;
}

/** Task t16 waiting on a plan review that offers every action. */
function planned(task: SessionDetail, overrides: Partial<PlanReview> = {}) {
  const plan: PlanReview = {
    request_id: 'plan-review',
    summary: 'Keep data and validate it',
    revision: 1,
    content: '# Plan',
    actions: ['autopilot', 'autopilot_fleet', 'interactive', 'exit_only'],
    recommended: 'autopilot',
    ...overrides,
  };
  task.capabilities.plan = true;
  task.interactions = [
    {
      id: plan.request_id,
      kind: 'plan_review',
      title: 'Plan ready',
      state: 'pending',
      time: new Date().toISOString(),
      plan,
    },
  ];
  task.state = 'awaiting_answer';
  task.pending = 1;
}

const box = () => within(composer().form!);

describe('the Autopilot setting, off', () => {
  test('a thread offers no Autopilot: not in its menu, not among its commands, and a typed one is refused', async () => {
    fixture(false);
    const { user } = await openTask('t1');
    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe$/);
    expect(menu.getByRole('menuitemradio', { name: /^Allow all/ })).toBeTruthy();
    expect(menu.queryByRole('menuitemcheckbox')).toBeNull();
    await user.keyboard('{Escape}');
    await user.type(composer(), '/');
    const list = within(await screen.findByRole('listbox', { name: 'Commands' }));
    expect(await list.findByRole('option', { name: /^\/review/ })).toBeTruthy();
    expect(list.queryByRole('option', { name: /autopilot/ })).toBeNull();
    await user.type(composer(), 'goal on{Enter}');
    // The service's reason ends its own sentence: one period, then what happens next.
    expect(
      await screen.findByText(
        /^Autopilot is off\. Turn it on in Settings → Features → Autopilot\. Nothing will be retried automatically\./,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Permissions: (.+ · )?Safe$/ })).toBeTruthy();
  });

  test('in Allow all a typed Autopilot command is refused at once, with no question about a pair that cannot be entered', async () => {
    fixture(false, 't1', (task) => {
      task.mode = 'yolo';
    });
    const { user } = await openTask('t1');
    await screen.findByRole('button', { name: /^Permissions: (.+ · )?Allow all$/ });
    await user.type(composer(), '/goal on');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run /autopilot' })).toBeTruthy());
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Autopilot is off\. Turn it on in Settings/)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('a thread whose last reading is a stale Autopilot can only leave it', async () => {
    fixture(false, 't1', (task) => {
      task.execution = { known: false, mode: 'autopilot' };
    });
    const { user } = await openTask('t1');
    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe · was Autopilot/);
    const autopilot = await menu.findByRole('menuitemcheckbox', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    expect(autopilot.getAttribute('aria-checked')).toBe('true');
    expect(autopilot.textContent).toContain('Off in Settings. You can only turn it off.');
    // The switch says the last reading itself.
    expect(menu.queryByText(/^Last reported/)).toBeNull();
  });

  test('a thread still in Autopilot keeps the switch, to leave it', async () => {
    fixture(false, 't1', (task) => {
      task.execution = { known: true, mode: 'autopilot' };
    });
    const { user } = await openTask('t1');
    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe · Autopilot$/);
    const autopilot = await menu.findByRole('menuitemcheckbox', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    expect(autopilot.getAttribute('aria-checked')).toBe('true');
    await user.click(autopilot);
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe$/ })).toBeTruthy();
    // Left: there is nothing to choose any more.
    await waitFor(() => expect(screen.queryByRole('menuitemcheckbox')).toBeNull());
  });

  test('a plan offers no autopilot action, and a recommended one selects nothing', async () => {
    fixture(false, 't16', planned);
    await openTask('t16');
    await box().findByText('Plan ready');
    expect(box().getAllByRole('radio')).toHaveLength(2);
    expect(box().queryByRole('radio', { name: 'Implement in autopilot' })).toBeNull();
    expect(box().queryByRole('radio', { name: 'Implement with subagents' })).toBeNull();
    expect(box().getByRole('radio', { name: 'Implement interactively' }).getAttribute('aria-checked')).toBe('false');
  });

  test('Settings turns it on, with the risk said beside the switch', async () => {
    const state = fixture(false);
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'Features', exact: true }));
    const card = within(await screen.findByRole('region', { name: 'Features' }));
    const toggle = card.getByRole('switch', { name: 'Autopilot' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /keeps working, turn after turn, without waiting for you/,
    );
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(state.settings.autopilot).toBe(true));
  });
});

describe('the Autopilot setting, on: Allow all with Autopilot is confirmed on every way in', () => {
  test('a plan approved into autopilot on an Allow all thread asks first', async () => {
    fixture(true, 't16', (task) => {
      planned(task);
      task.mode = 'yolo';
      task.capabilities.execution_modes = true;
      task.execution = { known: true, mode: 'plan' };
    });
    const { user, mock } = await openTask('t16');
    await box().findByText('Plan ready');
    const row = box().getByRole('radio', { name: 'Implement in autopilot' });
    await waitFor(() => expect(row.getAttribute('aria-checked')).toBe('true'));
    await user.click(row);
    expect(mock.received).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(box().getByRole('button', { name: 'Approve plan' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' }));
    expect(mock.received).toEqual([]);
    await user.click(confirm.getByRole('button', { name: 'Switch' }));
    await waitFor(() => expect(mock.received.map((r) => r.body)).toEqual([{ plan: { action: 'autopilot' } }]));
  });

  test('the same plan on a Safe thread, or an interactive action, is not asked about', async () => {
    fixture(true, 't16', (task) => {
      planned(task, { recommended: 'autopilot_fleet' });
    });
    const { user, mock } = await openTask('t16');
    await box().findByText('Plan ready');
    const row = box().getByRole('radio', { name: 'Implement with subagents' });
    await waitFor(() => expect(row.getAttribute('aria-checked')).toBe('true'));
    await user.click(row);
    expect(mock.received).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(box().getByRole('button', { name: 'Approve plan' }));
    await waitFor(() => expect(mock.received.map((r) => r.body)).toEqual([{ plan: { action: 'autopilot_fleet' } }]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('/permissions on in an Autopilot thread asks first, as /permissions allow-all does', async () => {
    const state = fixture(true, 't1', (task) => {
      task.execution = { known: true, mode: 'autopilot' };
    });
    state.commands.push({
      name: 'permissions',
      description: 'Manage this Thread’s permission policy',
      kind: 'command',
      input_hint: '[on|off|show]',
      allow_during_turn: true,
    });
    const { user } = await openTask('t1');
    await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ });
    for (const arg of ['on', 'allow-all']) {
      await user.clear(composer());
      await user.type(composer(), `/permissions ${arg}`);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Run /permissions' })).toBeTruthy());
      await user.keyboard('{Enter}');
      const confirm = within(await screen.findByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' }));
      await user.click(confirm.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    }
    expect(screen.getByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeTruthy();
  });
});

test('a stale Autopilot reading says so on the permission button', async () => {
  fixture(true, 't1', (task) => {
    task.mode = 'yolo';
    task.execution = { known: false, mode: 'autopilot' };
  });
  await openTask('t1');
  expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Allow all · was Autopilot/ })).toBeTruthy();
});

test.each([
  ['autopilot', 'Permissions: Safe · Autopilot'],
  ['interactive', 'Permissions: Safe'],
] as const)(
  'a reading unread only because the page lost its connection keeps its mode, with no "was"; Interactive goes without saying (%s)',
  async (mode, name) => {
    fixture(true, 't1', (task) => {
      task.execution = { known: false, mode, disconnected: true };
    });
    await openTask('t1');
    expect(await screen.findByRole('button', { name })).toBeTruthy();
  },
);

test('the menu says a mode the switch cannot: Plan, and none at all', async () => {
  fixture(true, 't1', (task) => {
    task.execution = { known: true, mode: 'plan' };
  });
  const { user } = await openTask('t1');
  const menu = await openMenu(user, 'Permissions: Safe · Plan');
  expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot/ }).getAttribute('aria-checked')).toBe('false');
  expect(menu.getByText('Mode now: plan')).toBeTruthy();
});

test('the mock, as the service, takes any word but off as an objective: refused while the setting is off', async () => {
  fixture(false);
  install();
  const run = (args: string) =>
    fetch('/api/sessions/t1/command', {
      method: 'POST',
      body: JSON.stringify({ request_id: crypto.randomUUID(), name: 'autopilot', arguments: args }),
    });
  const mode = async () => ((await (await fetch('/api/sessions/t1')).json()) as SessionDetail).execution?.mode;
  expect((await run('show')).status).toBe(403);
  expect(await mode()).toBe('interactive');
  expect((await run('off')).status).toBe(202);
  expect(await mode()).toBe('interactive');
});

describe('a new thread draft', () => {
  test('offers the Autopilot switch and the budget form a running Thread has, and its launch carries both', async () => {
    const state = fixture(true);
    const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
    copilot.capabilities = { ...copilot.capabilities, execution_modes: true, usage: true };
    const create = vi.spyOn(api, 'createSession');
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = renderApp();
    const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    await user.click(await nav.findByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await screen.findByText('New thread in notes-site');

    const menu = await openMenu(user, /^Permissions: (.+ · )?Safe$/);
    await user.click(menu.getByRole('menuitemcheckbox', { name: /^Autopilot/ }));
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('button', { name: /^Permissions: (.+ · )?Safe · Autopilot$/ })).toBeTruthy();

    const panel = await openTool(user, 'Usage');
    const budget = within(panel.getByRole('region', { name: 'Budget' }));
    expect(budget.getByText('Starts with the first message')).toBeTruthy();
    await user.click(budget.getByRole('button', { name: 'Set a budget' }));
    await user.type(budget.getByLabelText('Stop after'), '40');
    await user.click(budget.getByRole('button', { name: 'Set budget' }));
    expect(budget.getByText('stops at 40')).toBeTruthy();
    await user.keyboard('{Escape}');

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][0]).toMatchObject({ autopilot: true, budget: { credits: 40, quota_percent: 0 } });
  });
});
