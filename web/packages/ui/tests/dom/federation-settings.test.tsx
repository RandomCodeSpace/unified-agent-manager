import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { composer, openMenu } from './render';
import { capabilities, chooseInstance, federated, record, settingsSwitcher, taskRows } from './federation-harness';

test('switching the instance in Settings keeps the section and shows the known state at once', async () => {
  const { user } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
  await user.click(await screen.findByRole('button', { name: 'Agents', exact: true }));
  await chooseInstance(user, /^Workstation B/);
  await screen.findByRole('heading', { name: 'Settings · Workstation B', level: 1 });
  expect(screen.getByRole('button', { name: 'Agents', exact: true }).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByText('Loading threads…')).toBeNull();
  expect(screen.queryByRole('main', { busy: true })).toBeNull();
  for (const machine of ['Main Server', 'Workstation B', 'Workstation C']) expect((await taskRows()).getByRole('button', { name: /Doctor: add terminal line/, description: machine })).toBeTruthy();
});

/** The Usage popover's summary value under `label`. */
function usageSummary(label: 'Estimated cost' | 'Cache saving' | 'Total tokens') {
  const name = within(screen.getByRole('region', { name: 'Tokens' })).getByText(label, { exact: true });
  return (label === 'Total tokens' ? name : name.parentElement!).nextElementSibling!.textContent;
}

async function openUsage(user: ReturnType<typeof userEvent.setup>) {
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(rows.getByRole('button', { name: 'Usage and AI', exact: true }));
  return within(await screen.findByRole('dialog', { name: 'Usage' }));
}

test('Usage sums every machine’s tokens, each priced by its own catalog, and filters to one machine', async () => {
  const { user, owners } = federated('', [record('b', 'Workstation B')]);
  // Only B prices gpt-6-luna: its cost counts in All instances and on B, never on this server.
  await act(async () => { await owners[1].fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token_prices: { copilot: { 'gpt-6-luna': { input: 1, output: 2 } } } }) }); });
  const popover = await openUsage(user);
  const machine = popover.getByRole('combobox', { name: 'Instance' });
  expect(machine.textContent).toBe('All instances');
  await waitFor(() => expect(usageSummary('Estimated cost')).toBe('$3.77'));
  await waitFor(() => expect(usageSummary('Cache saving')).toBe('$5.02'));
  expect(usageSummary('Total tokens')).toBe('2.6M');
  expect(popover.queryByText(/not included/)).toBeNull();
  await user.click(machine);
  expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['All instances', 'Main Server', 'Workstation B']);
  await user.click(screen.getByRole('option', { name: 'Workstation B' }));
  await waitFor(() => expect(usageSummary('Estimated cost')).toBe('$1.90'));
  expect(usageSummary('Total tokens')).toBe('1.3M');
  expect(screen.getByRole('dialog', { name: 'Usage' })).toBeTruthy();
  await user.click(popover.getByRole('combobox', { name: 'Instance' }));
  await user.click(await screen.findByRole('option', { name: 'Main Server' }));
  await waitFor(() => expect(usageSummary('Estimated cost')).toBe('$1.87'));
  expect(usageSummary('Cache saving')).toBe('$2.51');
});

test('Usage names each machine that cannot report and totals the others', async () => {
  const { user, calls } = federated('', [record('b', 'Workstation B'), { ...record('c', 'Workstation C'), capabilities: capabilities.filter((family) => family !== 'usage-v1') }]);
  const harness = window.fetch;
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return url.startsWith('/api/connected/b/api/usage/tokens') ? new Response(JSON.stringify({ error: 'Usage is unavailable' }), { status: 500 }) : harness(input, init);
  };
  const popover = await openUsage(user);
  expect(await popover.findByText('Workstation B not included: could not read usage')).toBeTruthy();
  expect(popover.getByText('Workstation C not included: needs an update')).toBeTruthy();
  await waitFor(() => expect(usageSummary('Estimated cost')).toBe('$1.87'));
  expect(usageSummary('Total tokens')).toBe('1.3M');
  expect(calls.some((call) => call.owner === 'c' && call.path.startsWith('/api/usage'))).toBe(false);
});

test('Usage leaves out a machine on another Copilot account', async () => {
  const { user, calls } = federated('', [{ ...record('b', 'Workstation B'), status: 'account_mismatch', reason: 'Workstation B is linked to Copilot account mallory.' }]);
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B, unavailable: linked to a different Copilot account' });
  await user.click(rows.getByRole('button', { name: 'Usage and AI', exact: true }));
  const popover = within(await screen.findByRole('dialog', { name: 'Usage' }));
  expect(await popover.findByText('Workstation B not included: linked to a different Copilot account')).toBeTruthy();
  await waitFor(() => expect(usageSummary('Estimated cost')).toBe('$1.87'));
  expect(calls.some((call) => call.owner === 'b' && call.path.startsWith('/api/usage'))).toBe(false);
});

test('a connection on another Copilot account keeps its rows, blocks its Tasks and opens its account from Connected instances', async () => {
  const reason = 'Workstation B is linked to Copilot account mallory; this instance is linked to octo. Both must use the same account.';
  const { user } = federated('', [{ ...record('b', 'Workstation B'), status: 'account_mismatch', reason }]);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B, unavailable: linked to a different Copilot account' }));
  expect(await screen.findByRole('heading', { name: 'Copilot is signed in to another account' })).toBeTruthy();
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Conversation' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
  await chooseInstance(user, /^Main Server/);
  await screen.findByRole('heading', { name: 'Settings · Main Server', level: 1 });
  await user.click(await screen.findByRole('button', { name: 'Connected instances' }));
  const section = within(await screen.findByRole('region', { name: 'Workstation B' }));
  expect(section.getByRole('status').textContent).toBe(`Linked to a different Copilot account — ${reason}`);
  await user.click(section.getByRole('button', { name: 'Open its GitHub Copilot settings' }));
  await screen.findByRole('heading', { name: 'Settings · Workstation B', level: 1 });
  await waitFor(() => expect(document.activeElement?.id).toBe('account-copilot-title'));
});

test('project location belongs to the selected instance and older peers omit the setting', async () => {
  const current = { ...record('b', 'Workstation B'), capabilities: [...capabilities, 'project-location-v1'] };
  const { user, calls, owners } = federated('', [current, record('c', 'Workstation C')]);
  await user.click(await screen.findByRole('button', { name: 'Settings', exact: true }));
  await chooseInstance(user, /^Workstation B/);
  await user.click(await screen.findByRole('button', { name: 'Projects & worktrees', exact: true }));
  const input = await screen.findByRole('textbox', { name: 'Default project location' });
  await user.type(input, '/home/user/projects');
  const before = calls.length;
  await user.click(screen.getByRole('button', { name: 'Browse', exact: true }));
  await screen.findByRole('option', { name: /^archive/ });
  await user.click(screen.getByRole('button', { name: 'New folder' }));
  await user.type(await screen.findByRole('textbox', { name: 'New folder name' }), 'team-projects');
  await user.click(screen.getByRole('button', { name: 'Create folder' }));
  await screen.findByRole('option', { name: 'team-projects' });
  await user.click(screen.getByRole('button', { name: 'Use this folder' }));
  expect(input).toHaveProperty('value', '/home/user/projects/team-projects');
  const fsCalls = calls.slice(before).filter(call => call.path.startsWith('/api/fs/dirs'));
  expect(fsCalls.some(call => call.method === 'POST')).toBe(true);
  expect(fsCalls.every(call => call.owner === 'b')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Save project location' })).toBeNull();
  await waitFor(() => expect(input).toHaveProperty('readOnly', false));
  const starts = await Promise.all(owners.map(async owner => (await (await owner.fetch('/api/fs/dirs')).json()).path));
  expect(starts).toEqual(['/home/user', '/home/user/projects/team-projects', '/home/user']);
  expect(calls.filter(call => call.path === '/api/settings' && call.method === 'PATCH').map(call => call.owner)).toEqual(['b']);
  await user.click(screen.getAllByRole('button', { name: 'Add project' })[0]);
  const dialog = within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
  const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
  await dialog.findByText('No folders here');
  expect(dialog.getByRole('button', { name: 'team-projects' }).getAttribute('aria-current')).toBe('location');
  expect(folders.queryByRole('option', { name: /^dotfiles/ })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a project folder' })).toBeNull());
  await chooseInstance(user, /^Workstation C/);
  await screen.findByRole('heading', { name: 'Settings · Workstation C', level: 1 });
  expect(screen.queryByRole('textbox', { name: 'Default project location' })).toBeNull();
  await chooseInstance(user, /^Main Server/);
  expect(await screen.findByRole('textbox', { name: 'Default project location' })).toHaveProperty('value', '');
  await chooseInstance(user, /^Workstation B/);
  expect(await screen.findByRole('textbox', { name: 'Default project location' })).toHaveProperty('value', '/home/user/projects/team-projects');
});

test('Add project clears the previous instance folder and name and opens the new instance default', async () => {
  const { user, owners, calls } = federated();
  for (const [index, path] of [[1, '/home/user/projects'], [2, '/home/user/dotfiles']] as const) {
    await owners[index].fetch('/api/settings', { method: 'PATCH', body: JSON.stringify({ default_project_dir: path }) });
  }
  await (await taskRows()).findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(screen.getAllByRole('button', { name: 'Add project' })[0]);
  const dialog = within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
  await user.click(dialog.getByRole('combobox', { name: 'Instance' }));
  await user.click(await screen.findByRole('option', { name: /^Workstation B/ }));
  const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
  await user.click(await folders.findByRole('option', { name: /^archive/ }));
  await user.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(dialog.getByText('/home/user/projects/archive')).toBeTruthy();
  await user.type(dialog.getByRole('textbox', { name: 'Project name' }), 'Only on B');
  await user.click(dialog.getByRole('button', { name: 'Back' }));
  await user.click(dialog.getByRole('combobox', { name: 'Instance' }));
  await user.click(await screen.findByRole('option', { name: /^Workstation C/ }));
  await dialog.findByText('No folders here');
  expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveProperty('value', '/home/user/dotfiles');
  expect(dialog.queryByText('/home/user/projects/archive')).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveProperty('value', '');
  expect(dialog.getByText('/home/user/dotfiles')).toBeTruthy();
  expect(calls.filter(call => call.path === '/api/projects' && call.method === 'POST')).toHaveLength(0);
});

test('Add project without folder capabilities accepts a typed path and creates only on that instance', async () => {
  const peer = { ...record('b', 'Core only'), capabilities: capabilities.filter(capability => capability !== 'files-v1') };
  const { user, calls } = federated('', [peer]);
  await (await taskRows()).findByRole('button', { name: /Doctor: add terminal line/, description: 'Core only' });
  await user.click(screen.getAllByRole('button', { name: 'Add project' })[0]);
  const dialog = within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
  await user.click(dialog.getByRole('combobox', { name: 'Instance' }));
  await user.click(await screen.findByRole('option', { name: /^Core only/ }));
  expect(dialog.queryByRole('listbox', { name: 'Folders' })).toBeNull();
  expect(dialog.getByText(/does not offer folder browsing/)).toBeTruthy();
  const path = dialog.getByRole('textbox', { name: 'Directory on the host' });
  await user.type(path, 'relative/path');
  expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true);
  await user.clear(path);
  await user.type(path, '/home/user/projects/scratch');
  await user.click(dialog.getByRole('button', { name: 'Continue' }));
  expect(dialog.getByText('/home/user/projects/scratch')).toBeTruthy();
  await user.type(dialog.getByRole('textbox', { name: 'Project name' }), 'Core scratch');
  await user.click(dialog.getByRole('button', { name: 'Add project' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull());
  expect(calls.filter(call => call.path.startsWith('/api/fs') && call.owner === 'b')).toHaveLength(0);
  expect(calls.filter(call => call.path === '/api/projects' && call.method === 'POST').map(call => call.owner)).toEqual(['b']);
});

test('an instance too old to have the Autopilot setting shows no switch and no value for it, and its threads still offer Autopilot', async () => {
  // As an older service answers: no `autopilot` in its settings, and no `autopilot-setting-v1` among its capabilities (the list above).
  const seed = data.seed;
  vi.spyOn(data, 'seed').mockImplementation(() => {
    const state = seed();
    delete state.settings.autopilot;
    const task = state.tasks.find((t) => t.id === 't16')!;
    task.capabilities.plan = true;
    task.interactions = [{ id: 'plan-review', kind: 'plan_review', title: 'Plan ready', state: 'pending', time: new Date().toISOString(), plan: { request_id: 'plan-review', summary: 'Keep data', revision: 1, content: '# Plan', actions: ['autopilot', 'autopilot_fleet', 'interactive'], recommended: 'interactive' } }];
    return state;
  });
  try {
    const { user } = federated('#task=t1&home=home-a&instance=instance-b&connection=b&generation=1');
    await screen.findByRole('region', { name: 'Conversation' });
    const menu = await openMenu(user, 'Permissions and execution: Safe · Interactive');
    const autopilot = await menu.findByRole('menuitemradio', { name: /^Autopilot/ });
    await waitFor(() => expect(autopilot.hasAttribute('aria-disabled')).toBe(false));
    expect(autopilot.textContent).toContain('Keeps working between turns');
    await user.keyboard('{Escape}');
    await user.click(await (await taskRows()).findByRole('button', { name: /Retry the flaky redraw test/, description: 'Workstation B' }));
    await waitFor(() => expect(within(composer().form!).getByRole('radio', { name: 'Implement in autopilot' })).toBeTruthy());
    expect(within(composer().form!).getByRole('radio', { name: 'Implement with subagents' })).toBeTruthy();

    // The phone's Settings list says each page's current values under its name.
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => (query === '(min-width: 768px)' ? ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList) : matchMedia(query)));
    await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
    await screen.findByRole('heading', { name: /^Settings · /, level: 1 });
    const values = (row: HTMLElement) => document.getElementById(row.getAttribute('aria-describedby')!.split(' ')[0])?.textContent;
    const row = () => within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Conversation' });
    // Settings opens on the instance whose thread is open.
    await waitFor(async () => expect((await settingsSwitcher()).getAttribute('aria-label')).toBe('Instance: Workstation B'));
    await waitFor(() => expect(values(row())).toBe('Enter while running: Send now · Suggested replies on'));
    await user.click(row());
    await screen.findByRole('switch', { name: 'Suggest replies' });
    expect(screen.queryByRole('region', { name: 'High risk' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Autopilot' })).toBeNull();
  } finally {
    vi.restoreAllMocks();
  }
});
