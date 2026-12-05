import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { createApiClient } from '../../src/api';
import { capabilities, chooseInstance, federated, record, settingsSwitcher, taskRows } from './federation-harness';

test('combines colliding task IDs and sends a selected task reply only to its owning instance', async () => {
  const { user, owners, streams } = federated('', undefined, true);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await screen.findByRole('region', { name: 'Conversation' });
  const box = await screen.findByRole('textbox', { name: 'Message' });
  await waitFor(() => expect(box).toHaveProperty('disabled', false));
  await user.type(box, 'Only B receives this');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(owners[1].mock.received.some(call => call.body.text === 'Only B receives this')).toBe(true));
  expect(owners[0].mock.received).toHaveLength(0);
  expect(owners[2].mock.received).toHaveLength(0);
  expect(window.location.hash).toContain('task=t3&home=home-a&instance=instance-b&connection=b&generation=1');
  for (const owner of ['', 'b', 'c']) expect(streams.filter(entry => entry.owner === owner && !entry.path.startsWith('/api/events/detail') && !entry.path.startsWith('/api/connected-notifications') && entry.stream.readyState !== 2)).toHaveLength(1);
});

test('owner switching restores separate drafts and keeps configuration requests on the selected source', async () => {
  const { user, calls } = federated();
  const b = createApiClient(record('b', 'Workstation B'));
  localStorage.setItem(b.storageKey('uam.draft.t3'), JSON.stringify({ text: 'B draft' }));
  localStorage.setItem('uam.draft.t3', JSON.stringify({ text: 'A draft' }));
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveProperty('value', 'B draft');
  expect(screen.getAllByRole('button', { name: /^Instance:/ })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
  await chooseInstance(user, /^Workstation B/);
  await screen.findByRole('heading', { name: 'Settings · Workstation B', level: 1 });
  await user.click(screen.getByRole('button', { name: 'Agents', exact: true }));
  await waitFor(() => expect(calls.some(call => call.owner === 'b' && call.path.startsWith('/api/configuration'))).toBe(true));
  expect(calls.some(call => call.owner === '' && call.path.startsWith('/api/configuration'))).toBe(false);
});

test('membership sweeps remain owner-scoped and skip unchanged remote Task selection', async () => {
  const b = createApiClient(record('b', 'Workstation B'));
  const c = createApiClient(record('c', 'Workstation C'));
  for (const client of [b, c]) {
    localStorage.setItem(client.storageKey('uam.draft.gone'), 'stale draft');
    localStorage.setItem(`uam.review.${client.cacheKey('gone')}`, 'stale review');
  }
  localStorage.setItem('uam.history-archive', JSON.stringify({ [b.cacheKey('gone')]: 1, [c.cacheKey('gone')]: 1 }));
  const { user, streams } = federated();
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  expect(localStorage.getItem(b.storageKey('uam.draft.gone'))).toBe('stale draft');
  await user.click(rows.getByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await waitFor(() => expect(localStorage.getItem(b.storageKey('uam.draft.gone'))).toBeNull());
  expect(localStorage.getItem(`uam.review.${b.cacheKey('gone')}`)).toBeNull();
  expect(JSON.parse(localStorage.getItem('uam.history-archive')!)).toEqual({ [c.cacheKey('gone')]: 1 });
  expect(localStorage.getItem(c.storageKey('uam.draft.gone'))).toBe('stale draft');
  expect(localStorage.getItem(`uam.review.${c.cacheKey('gone')}`)).toBe('stale review');

  const keys = vi.spyOn(Object, 'keys');
  const reads = vi.spyOn(localStorage, 'getItem');
  try {
    const remoteRows = await taskRows();
    await user.click(remoteRows.getByRole('button', { name: /Bump GitHub Actions pins/, description: 'Workstation B' }));
    await waitFor(() => expect(streams.some(({ owner, path, stream }) => owner === 'b' && path.startsWith('/api/events?session=t4&') && stream.readyState === 1)).toBe(true));
    await act(async () => {});
    expect(keys.mock.calls.filter(([object]) => object === localStorage)).toHaveLength(0);
    expect(reads.mock.calls.filter(([key]) => key === 'uam.history-archive')).toHaveLength(0);
  } finally {
    keys.mockRestore();
    reads.mockRestore();
  }
});

test('a remote deep link with a stale generation opens the Task on the connection at its current generation', async () => {
  const { calls } = federated('#task=t3&home=home-a&instance=instance-b&connection=b&generation=99');
  await screen.findByRole('region', { name: 'Conversation' });
  await waitFor(() => expect(calls.some(call => call.owner === 'b' && call.path.startsWith('/api/sessions/t3'))).toBe(true));
  expect(calls.some(call => call.owner === '' && call.path.startsWith('/api/sessions/t3'))).toBe(false);
  // The fragment is rewritten to the generation in use; the stale one is only a cache-buster.
  await waitFor(() => expect(window.location.hash).toBe('#task=t3&home=home-a&instance=instance-b&connection=b&generation=1'));
  expect(screen.queryByText(/This connection has changed/)).toBeNull();
});

test('a remote deep link to a replaced instance stays unavailable and never opens a colliding local task', async () => {
  const { calls } = federated('#task=t3&home=home-a&instance=instance-x&connection=b&generation=1');
  expect(await screen.findByText('The connected instance no longer matches this link.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Conversation' })).toBeNull();
  expect(calls.some(call => call.path.startsWith('/api/sessions/t3'))).toBe(false);
});

test('disabling the selected owner falls back to this instance with the sidebar intact and closes its streams', async () => {
  const records = [record('b', 'Workstation B')];
  const { user, replaceRegistry, streams } = federated('', records);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await screen.findByRole('region', { name: 'Conversation' });
  replaceRegistry([{ ...records[0], enabled: false, generation: 2 }]);
  // Home, not a blank page or a full-screen notice; the Task list stays, without the disabled machine's rows.
  await screen.findByRole('heading', { name: /^Needs you/, level: 1 });
  expect(screen.queryByText(/This connection is disabled|This connection is unavailable/)).toBeNull();
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(window.location.hash).toBe('');
  const list = await taskRows();
  expect(list.getByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' })).toBeTruthy();
  // The machine's rows leave in the list's transition, after Home is on screen.
  await waitFor(() => expect(list.queryByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' })).toBeNull());
  await waitFor(() => expect(streams.filter(entry => entry.owner === 'b').every(entry => entry.stream.readyState === 2)).toBe(true));
});

test('re-pairing the selected owner keeps its Task open at the new generation', async () => {
  const records = [record('b', 'Workstation B')];
  const { user, replaceRegistry, calls } = federated('', records);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await screen.findByRole('region', { name: 'Conversation' });
  replaceRegistry([{ ...records[0], generation: 2 }]);
  await waitFor(() => expect(window.location.hash).toBe('#task=t3&home=home-a&instance=instance-b&connection=b&generation=2'));
  // The view remounts on the connection's new generation and shows the same Task.
  await screen.findByRole('region', { name: 'Conversation' });
  expect(screen.queryByText(/This connection is unavailable/)).toBeNull();
  expect(calls.some(call => call.owner === '' && call.path.startsWith('/api/sessions/t3'))).toBe(false);
});

test('core-only peers render their task and name unavailable optional features in Settings', async () => {
  const { user } = federated('', [{ ...record('b', 'Core only'), capabilities: capabilities.slice(0, 4) }]);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Core only' }));
  await screen.findByRole('region', { name: 'Conversation' });
  expect(screen.getAllByRole('button', { name: /^Instance:/ })).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
  expect(await screen.findByText(/Unavailable on Core only:.*files.*terminal.*configuration/)).toBeTruthy();
  // A section the peer cannot serve explains why instead of offering a form that fails.
  await user.click(screen.getByRole('button', { name: 'UAM and access', exact: true }));
  const shell = within(await screen.findByRole('region', { name: 'Access' }));
  expect(shell.getByText('Core only does not offer the terminal to connected instances. Update UAM on Core only to manage it here.')).toBeTruthy();
  expect(shell.queryByRole('switch', { name: 'Terminal' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Skills', exact: true }));
  expect(within(await screen.findByRole('region', { name: 'Skills' })).getByText(/does not offer agents, skills, hooks and instructions/)).toBeTruthy();
});

test('the collapsed rail opens the instance picker by Tab, and the picker names instances, never their IDs', async () => {
  localStorage.setItem('uam.sidebar', 'false');
  const { user } = federated('', [{ ...record('b', 'Workstation B'), instance_id: '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e' }]);
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  const button = await rail.findByRole('button', { name: /^Instance:/ });
  rail.getByRole('button', { name: /^Show sidebar/ }).focus();
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard('{Enter}');
  const picker = await screen.findByRole('dialog', { name: 'Instances' });
  expect(within(picker).getByRole('button', { name: /^Workstation B/ })).toBeTruthy();
  expect(within(picker).getByRole('button', { name: /^Main Server/ })).toBeTruthy();
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const names = [...picker.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).join(' ');
  expect(`${picker.textContent} ${names}`).not.toMatch(uuid);
});


test('Settings of a selected peer read and write only that peer and name it in the header', async () => {
  const { user, calls, owners } = federated();
  await user.click(await screen.findByRole('button', { name: 'Settings', exact: true }));
  await screen.findByRole('heading', { name: 'Settings · Main Server', level: 1 });
  expect((await settingsSwitcher()).getAttribute('aria-label')).toBe('Instance: Main Server');
  // Home's Settings mounts Background AI from the start (the rail's dot reads it); its read goes once home's settings
  // arrive, which can be after its heading shows, so it goes before the switch. The other pages mount on their first
  // visit. From the switch on only B's Settings are mounted: no read or write may reach home or C.
  await waitFor(() => expect(calls.some(call => call.owner === '' && call.path.startsWith('/api/utility'))).toBe(true));
  const switched = calls.length;
  await chooseInstance(user, /^Workstation B/);
  await screen.findByRole('heading', { name: 'Settings · Workstation B', level: 1 });
  expect((await settingsSwitcher()).getAttribute('aria-label')).toBe('Instance: Workstation B');
  // Connections are administered by the home instance only, and its sign-in is not B's to end.
  expect(screen.queryByRole('button', { name: 'Connected instances' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
  const settingsCall = (call: { path: string }) => /^\/api\/(settings|mcp|configuration|providers|usage|utility)/.test(call.path);
  await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
  const suggest = await screen.findByRole('switch', { name: 'Suggest replies' });
  await user.click(suggest);
  await waitFor(() => expect(calls.slice(switched).some(call => call.owner === 'b' && call.method === 'PATCH' && call.path === '/api/settings')).toBe(true));
  // B's own settings changed; home and C kept theirs.
  const stored = async (index: number) => (await (await owners[index].fetch('/api/settings')).json()).suggest_replies;
  expect(await stored(1)).toBe(false);
  expect(await stored(0)).not.toBe(false);
  expect(await stored(2)).not.toBe(false);
  // Each page reads from B on its first visit: the account too, now that its page mounts when visited.
  await user.click(screen.getByRole('button', { name: 'MCP servers', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Agents', exact: true }));
  await user.click(screen.getByRole('button', { name: 'Models', exact: true }));
  await user.click(screen.getByRole('button', { name: 'GitHub Copilot', exact: true }));
  await waitFor(() => {
    const paths = calls.slice(switched).filter(call => call.owner === 'b').map(call => call.path);
    for (const prefix of ['/api/mcp', '/api/configuration', '/api/usage/prices', '/api/providers/copilot/account']) expect(paths.some(path => path.startsWith(prefix))).toBe(true);
  });
  expect(calls.slice(switched).filter(call => call.owner !== 'b' && settingsCall(call))).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Appearance & alerts', exact: true }));
  expect(screen.getByText('Saved in this browser only.')).toBeTruthy();
  // The groups saved on the instance name it once, in the rail.
  expect(screen.getByRole('group', { name: 'Threads · on Workstation B' })).toBeTruthy();
  expect(screen.queryByRole('group', { name: /^This browser · on/ })).toBeNull();
});

test.each(['', 'b'])('settle and reopen remain responsive with connected navigation for owner %s', async (owner) => {
  const { user, calls } = federated();
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: owner ? 'Workstation B' : 'Main Server' }));
  await screen.findByRole('region', { name: 'Conversation' });
  await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
  await user.click(within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' })).getByRole('button', { name: 'Settle anyway' }));
  await screen.findByRole('button', { name: 'Reopen' });
  await user.click(screen.getByRole('button', { name: 'Thread actions' }));
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Reopen' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
  // A shared folder's counts do not decide: the refused settle, the forced settle and the reopen, all on the owner.
  expect(calls.filter(call => /\/(settle|reopen)$/.test(call.path)).map(call => call.owner)).toEqual([owner, owner, owner]);
});

