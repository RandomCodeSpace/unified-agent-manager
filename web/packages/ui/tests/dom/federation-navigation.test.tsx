import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { federated, record, taskRows } from './federation-harness';

test('leaving the instance whose terminal is open asks in the app’s dialog, never the browser’s', async () => {
  // happy-dom has no confirm(); a browser's would block the test, so a stub stands in and must stay uncalled.
  const native = vi.fn(() => true);
  vi.stubGlobal('confirm', native);
  const { user } = federated('', [record('b', 'Workstation B')]);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' }));
  await screen.findByRole('region', { name: 'Conversation' });
  await user.click(screen.getByRole('button', { name: 'Terminal' }));
  await screen.findByRole('region', { name: 'Terminal' });
  await user.click(rows.getByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Switch instances?' }));
  expect(native).not.toHaveBeenCalled();
  // Cancel keeps the instance and its shell.
  await user.click(dialog.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(window.location.hash).toBe('#task=t3');
  expect(screen.getByRole('region', { name: 'Terminal' })).toBeTruthy();
  await user.click(rows.getByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: 'Switch instances?' })).getByRole('button', { name: 'Switch and close terminal' }));
  await waitFor(() => expect(window.location.hash).toContain('connection=b'));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
  expect(native).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test('Alt+J and Alt+K walk the Tasks that need you across machines, in the list’s order', async () => {
  federated('', [record('b', 'Workstation B')]);
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  const keys = Array.from(rows.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll<HTMLElement>('[data-task-row]')).filter((el) => within(el).queryByText(/^Needs (answer|permission)$/)).map((el) => el.dataset.taskRow!);
  expect(keys.length).toBeGreaterThan(2);
  // Both machines hold the same Tasks, so the list alternates: this instance's row, then Workstation B's.
  expect(keys[0]).not.toMatch(/^uam:/);
  expect(keys[1]).toBe(`uam:b:${keys[0]}`);
  expect(keys[2]).not.toMatch(/^uam:/);
  const remote = (id: string) => `#task=${id}&home=home-a&instance=instance-b&connection=b&generation=1`;
  const press = (code: 'KeyJ' | 'KeyK') => fireEvent.keyDown(document.body, { code, key: code === 'KeyJ' ? 'j' : 'k', altKey: true });
  press('KeyJ');
  await waitFor(() => expect(window.location.hash).toBe(`#task=${keys[0]}`));
  press('KeyJ');
  await waitFor(() => expect(window.location.hash).toBe(remote(keys[0])));
  await screen.findByRole('region', { name: 'Conversation' });
  press('KeyJ');
  await waitFor(() => expect(window.location.hash).toBe(`#task=${keys[2]}`));
  await screen.findByRole('region', { name: 'Conversation' });
  press('KeyK');
  await waitFor(() => expect(window.location.hash).toBe(remote(keys[0])));
});

test('another machine’s Task, Terminal and Changes name the machine after their title; this instance’s do not', async () => {
  const { user } = federated('', [record('b', 'Workstation B')]);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Fix re-attach redraw regression/, description: 'Main Server' }));
  await screen.findByRole('region', { name: 'Conversation' });
  const titleRow = () => within(screen.getByRole('heading', { level: 1 }).parentElement!);
  expect(titleRow().queryByText('Workstation B')).toBeNull();
  await user.click(await (await taskRows()).findByRole('button', { name: /Fix re-attach redraw regression/, description: 'Workstation B' }));
  await waitFor(() => expect(window.location.hash).toContain('connection=b'));
  await screen.findByRole('region', { name: 'Conversation' });
  expect(titleRow().getByText('Workstation B')).toBeTruthy();
  expect(titleRow().getByText('Workstation B').classList.contains('sr-only')).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Terminal' }));
  // The terminal's chunk loads lazily: its header follows the region.
  expect(await within(await screen.findByRole('region', { name: 'Terminal' })).findByText('Workstation B')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Open changes/ }));
  const changes = await screen.findByRole('dialog', { name: 'Changes' });
  expect(within(changes).getByText('Workstation B')).toBeTruthy();
  await user.click(within(changes).getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
});

test('choosing the open remote task again still selects it (the composer takes focus, the drawer closes)', async () => {
  const { user } = federated();
  const rows = await taskRows();
  const remote = await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(remote);
  const box = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(box).toHaveProperty('disabled', false));
  const again = (await taskRows()).getByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  again.focus();
  const hash = window.location.hash;
  const length = history.length;
  await user.click(again);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' })));
  expect(window.location.hash).toBe(hash);
  expect(history.length).toBe(length);
});

test('the instance switcher scopes the Task list, Home and the Project filter to one instance and puts it on screen', async () => {
  const { user, calls } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation C' });
  expect(await screen.findByText('Across all instances')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Instance: All instances/ }));
  const reader = within(await screen.findByRole('dialog', { name: 'Instances' }));
  expect(reader.getByRole('button', { name: /^All instances(,|$)/ }).getAttribute('aria-current')).toBe('true');
  expect(within(reader.getByRole('region', { name: 'Main Server' })).getByRole('button', { name: /^Main Server, / })).toBeTruthy();
  expect(within(reader.getByRole('region', { name: 'Connected' })).getAllByRole('button').map((row) => row.getAttribute('aria-label')?.split(',')[0])).toEqual(['Workstation B', 'Workstation C']);
  await user.click(reader.getByRole('button', { name: /^Workstation B,/ }));
  // B's Tasks alone, without the instance's name on each row, and B on screen (its view mounts afresh): Home says so.
  await screen.findByRole('button', { name: /^Instance: Workstation B/ });
  const scoped = await taskRows();
  await waitFor(() => expect(scoped.queryAllByRole('button', { description: 'Main Server' })).toHaveLength(0));
  expect(scoped.queryAllByRole('button', { description: 'Workstation C' })).toHaveLength(0);
  const row = await scoped.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  expect(within(row).queryByText('Workstation B')).toBeNull();
  expect(within(row).queryByText('WB')).toBeNull();
  const filter = screen.getByRole('button', { name: /^Instance: Workstation B/ });
  expect(filter.closest('header')).toBeTruthy();
  expect(within(filter).getByText('WB')).toBeTruthy();
  expect(await screen.findByText('On Workstation B')).toBeTruthy();
  await waitFor(() => expect(calls.some((call) => call.owner === 'b' && call.path === '/api/meta')).toBe(true));
  // The Project filter offers B's Projects alone, and All projects keeps the scope.
  await user.click(screen.getByRole('button', { name: 'Project filter: all projects' }));
  const list = within(await screen.findByRole('listbox', { name: 'Projects' }));
  expect(list.getAllByRole('group').map((group) => document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['Workstation B']);
  await user.keyboard('{Escape}');
  // All instances brings every instance's Tasks back; B stays on screen.
  await user.click(screen.getByRole('button', { name: /^Instance: Workstation B/ }));
  await user.click(within(await screen.findByRole('dialog', { name: 'Instances' })).getByRole('button', { name: /^All instances,/ }));
  await scoped.findByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' });
  expect(scoped.getByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation C' })).toBeTruthy();
  expect(await screen.findByText('Across all instances')).toBeTruthy();
});

test('Alt+I opens the instance switcher, and Connect another instance opens Settings at Connected instances', async () => {
  const { user } = federated();
  await screen.findByRole('button', { name: /^Instance: All instances/ });
  await user.keyboard('{Alt>}i{/Alt}');
  const reader = within(await screen.findByRole('dialog', { name: 'Instances' }));
  await user.click(reader.getByRole('button', { name: 'Connect another instance' }));
  await screen.findByRole('heading', { name: 'Settings · Main Server', level: 1 });
  expect(await screen.findByRole('region', { name: 'Workstation B' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Connected instances' }).getAttribute('aria-current')).toBe('page');
});

test('the Project filter lists every machine’s Projects under its name and filters to one on that machine', async () => {
  const { user } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(screen.getByRole('button', { name: 'Project filter: all projects' }));
  const list = within(await screen.findByRole('listbox', { name: 'Projects' }));
  const groups = list.getAllByRole('group');
  expect(groups.map((group) => group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent)).toEqual(['Main Server', 'Workstation B', 'Workstation C']);
  const b = within(list.getByRole('group', { name: 'Workstation B' }));
  const project = b.getAllByRole('option')[0];
  const name = project.querySelector('span > span')?.textContent ?? '';
  await user.click(project);
  await waitFor(() => expect(screen.getByRole('button', { name: `Project filter: ${name}` })).toBeTruthy());
  // Only B's Tasks of that Project remain.
  await waitFor(() => expect(rows.queryAllByRole('button', { description: 'Main Server' })).toHaveLength(0));
  expect(rows.queryAllByRole('button', { description: 'Workstation C' })).toHaveLength(0);
  expect(rows.getAllByRole('button', { description: 'Workstation B' }).length).toBeGreaterThan(0);
});

test('Add project on another machine browses and adds there, and the Project shows under that machine', async () => {
  const { user, calls } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(screen.getAllByRole('button', { name: 'Add project' })[0]);
  const dialog = within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
  await user.click(dialog.getByRole('combobox', { name: 'Instance' }));
  await user.click(await screen.findByRole('option', { name: /^Workstation B/ }));
  const before = calls.length;
  const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
  await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
  await user.click(await folders.findByRole('option', { name: /^archive/ }));
  await user.click(dialog.getByRole('button', { name: 'Continue' }));
  await user.type(dialog.getByRole('textbox', { name: 'Project name' }), 'Remote archive');
  await user.click(dialog.getByRole('button', { name: 'Add project' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull());
  const made = calls.slice(before).filter((call) => call.path.startsWith('/api/fs') || (call.path === '/api/projects' && call.method === 'POST'));
  expect(made.length).toBeGreaterThan(1);
  expect(made.every((call) => call.owner === 'b')).toBe(true);
  await user.click(screen.getByRole('button', { name: 'Project filter: all projects' }));
  const list = within(await screen.findByRole('listbox', { name: 'Projects' }));
  await waitFor(() => expect(within(list.getByRole('group', { name: 'Workstation B' })).getByRole('option', { name: /Remote archive/ })).toBeTruthy());
  expect(within(list.getByRole('group', { name: 'Main Server' })).queryByRole('option', { name: /Remote archive/ })).toBeNull();
});

test('the New task palette lists every machine and another machine’s Project opens its draft there', async () => {
  const { user } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(document.getElementById('new-task')!);
  const palette = within(await screen.findByRole('dialog', { name: 'New thread' }));
  const b = within(palette.getByRole('group', { name: 'Workstation B' }));
  expect(palette.getByRole('group', { name: 'Main Server' })).toBeTruthy();
  await user.click(b.getAllByRole('option')[0]);
  await waitFor(() => expect(window.location.hash).toContain('connection=b'));
  expect(await screen.findByRole('heading', { name: 'New thread', level: 1 })).toBeTruthy();
  expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
});

test('Settle on another machine’s row runs on that machine only, and its shelf counts it', async () => {
  const { user, calls } = federated();
  const nav = await taskRows();
  const row = await nav.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  const shelf = () => Number(/(\d+)/.exec(nav.getByRole('button', { name: /^Settled/ }).textContent ?? '')?.[1] ?? 0);
  // Each machine's list arrives on its own stream: count the shelf once every machine's rows are in.
  for (const machine of ['Main Server', 'Workstation C']) await nav.findByRole('button', { name: /Doctor: add terminal line/, description: machine });
  const settled = shelf();
  expect(nav.queryByRole('button', { name: /^Archived/ })).toBeNull();
  const settle = row.closest('[data-task-row]')!.querySelector<HTMLElement>('[data-settle]')!;
  // Its folder has unsaved git work: that machine refuses Settle, and the forced settle goes to it too.
  expect(settle.textContent).toBe('Settle');
  expect(row.contains(settle)).toBe(false);
  expect(within(row).getByText('Finished')).toBeTruthy();
  await user.hover(row);
  await user.click(settle);
  const guard = within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' }));
  expect(guard.queryByRole('button', { name: 'Open Changes' })).toBeNull();
  await user.click(guard.getByRole('button', { name: 'Settle anyway' }));
  await waitFor(() => expect(shelf()).toBe(settled + 1));
  expect(calls.filter((call) => /\/(settle|stage)$/.test(call.path) || call.path.includes('/stage')).map((call) => call.owner)).toEqual(['b', 'b']);
  expect(window.location.hash).not.toContain('connection=b');
});

test('Archive and a clean Settle on another machine’s rows run on that machine', async () => {
  const { user, calls } = federated();
  const nav = await taskRows();
  const remote = () => calls.filter((call) => /\/(settle|archive)$/.test(call.path)).map((call) => `${call.owner} ${call.method === 'GET' ? 'check ' : ''}${call.path.split('/').pop()}`);
  // A clean Thread settles at once.
  const clean = await nav.findByRole('button', { name: /Bump dependencies/, description: 'Workstation B' });
  await user.hover(clean);
  await user.click(clean.closest('[data-task-row]')!.querySelector<HTMLElement>('[data-settle]')!);
  await waitFor(() => expect(remote()).toEqual(['b settle']));
  // A shared folder's counts do not decide: that machine's dry run opens the unsaved question at once, and one click archives.
  const dirty = await nav.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  fireEvent.contextMenu(dirty);
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' })).getByRole('button', { name: 'Archive anyway' }));
  await waitFor(() => expect(remote()).toEqual(['b settle', 'b check archive', 'b archive']));
  // A clean Thread's Archive asks plainly.
  const other = await nav.findByRole('button', { name: /Draft release notes/, description: 'Workstation B' });
  fireEvent.contextMenu(other);
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: 'Archive this thread?' })).getByRole('button', { name: 'Archive thread' }));
  await waitFor(() => expect(remote()).toEqual(['b settle', 'b check archive', 'b archive', 'b check archive', 'b archive']));
});

test('a page load opens one stream, reads the catalogs once and reports what it shows once per stream', async () => {
  // Without StrictMode's development double mount: the requests a production page makes.
  const { user, calls, streams, owners } = federated('', [record('b', 'Workstation B')], false);
  // As on a real page, the registry answers after this instance's stream has sent its first snapshot.
  const answer = window.fetch;
  window.fetch = async (input, init) => {
    if (String(input).endsWith('/api/connections')) await new Promise((r) => setTimeout(r, 200));
    return answer(input, init);
  };
  const rows = await taskRows();
  const remote = await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await new Promise((r) => setTimeout(r, 300));
  // The connections arrive after this instance's stream opened: it stays open.
  expect(streams.filter(entry => entry.owner === '' && entry.path.startsWith('/api/events?'))).toHaveLength(1);
  expect(calls.filter(call => call.owner === '' && call.path === '/api/meta')).toHaveLength(1);
  expect(calls.filter(call => call.path.endsWith('/viewing')).map(call => call.path).sort()).toEqual(['/api/connected-notifications/viewing', '/api/viewing']);
  // A later change to the custom models, part of the model lists, reads the catalogs again.
  await act(async () => { await owners[0].fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ custom_models: [] }) }); });
  await waitFor(() => expect(calls.filter(call => call.owner === '' && call.path === '/api/meta')).toHaveLength(2));
  // Its snapshot still reached the machine list: on B, this instance's rows show before its own stream there opens.
  const Live = window.EventSource;
  window.EventSource = new Proxy(Live, { construct(target, args: [string]) {
    const stream = new target(args[0]);
    if (args[0].startsWith('/api/events?')) stream.close();
    return stream;
  } });
  await user.click(remote);
  await waitFor(() => expect(window.location.hash).toContain('connection=b'));
  expect((await taskRows()).getByRole('button', { name: /Explain how the CPR probe decides the glyph set/, description: 'Main Server' })).toBeTruthy();
});

test('a first connection added while the page is open restarts the stream once, so the machine list starts from a snapshot', async () => {
  const { user, owners, streams, replaceRegistry } = federated('', [], false);
  await (await taskRows()).findByRole('button', { name: /Explain how the CPR probe decides the glyph set/ });
  // Renamed while there is no machine list to keep it in.
  await act(async () => { await owners[0].fetch('/api/sessions/t2', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Renamed before pairing' }) }); });
  await (await taskRows()).findByRole('button', { name: /Renamed before pairing/ });
  replaceRegistry([record('b', 'Workstation B')]);
  const remote = await (await taskRows()).findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await waitFor(() => expect(streams.filter(entry => entry.owner === '' && entry.path.startsWith('/api/events?'))).toHaveLength(2));
  // On B, this instance's rows come from that snapshot: its own stream there never opens here.
  const Live = window.EventSource;
  window.EventSource = new Proxy(Live, { construct(target, args: [string]) {
    const stream = new target(args[0]);
    if (args[0].startsWith('/api/events?')) stream.close();
    return stream;
  } });
  await user.click(remote);
  await waitFor(() => expect(window.location.hash).toContain('connection=b'));
  expect((await taskRows()).getByRole('button', { name: /Renamed before pairing/, description: 'Main Server' })).toBeTruthy();
});

