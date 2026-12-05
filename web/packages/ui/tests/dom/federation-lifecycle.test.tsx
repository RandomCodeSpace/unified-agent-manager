import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { capabilities, federated, openSearch, record, taskRows } from './federation-harness';

// Which Tasks' sidebar rows rendered: each row builds its menu items once per render.
const rowRenders = vi.hoisted(() => [] as string[]);
vi.mock('../../src/components/taskActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/components/taskActions')>();
  return { ...actual, taskMenuItems: (...args: Parameters<typeof actual.taskMenuItems>) => {
    if (args[2] === 'row') rowRenders.push(args[0].id);
    return actual.taskMenuItems(...args);
  } };
});

test('Unarchive from a remote search result restores only its owner and opens it as Finished', async () => {
  const { user, calls, owners } = federated();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'Node 24');
  const task = await dialog.findByRole('button', { name: /Pin GitHub Actions to Node 24/, description: 'Workstation B' });
  fireEvent.contextMenu(task);
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Unarchive' }));
  await waitFor(() => expect(window.location.hash).toContain('task=t12&home=home-a&instance=instance-b&connection=b&generation=1'));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull());
  const restoredRows = await taskRows();
  await restoredRows.findByRole('button', { name: /Finished.*Pin GitHub Actions to Node 24/, description: 'Workstation B' });
  expect(calls.filter(call => call.path.endsWith('/unarchive')).map(call => [call.owner, call.method])).toEqual([['b', 'POST']]);
  for (const owner of owners) expect(owner.mock.received).toHaveLength(0);
  const again = await openSearch(user);
  await user.type(again.box, 'Node 24');
  for (const label of ['Main Server', 'Workstation C']) expect(await again.dialog.findByRole('button', { name: /Archived.*Pin GitHub Actions to Node 24/, description: label })).toBeTruthy();
});

test('conversation search runs on this server only, never through a connected instance', async () => {
  const home = federated();
  const found = await openSearch(home.user);
  await home.user.type(found.box, 'Node 24');
  await found.dialog.findByRole('region', { name: 'In conversations' });
  await waitFor(() => expect(home.calls.some(call => call.path.startsWith('/api/search') && call.owner === '')).toBe(true));
  cleanup();
  const remote = federated('#task=t3&home=home-a&instance=instance-b&connection=b&generation=1');
  await screen.findByRole('region', { name: 'Conversation' });
  await waitFor(() => expect(remote.calls.some(call => call.owner === 'b' && call.path.startsWith('/api/sessions/t3'))).toBe(true));
  const { box, dialog } = await openSearch(remote.user);
  await remote.user.type(box, 'Node 24');
  await waitFor(() => expect(dialog.getAllByRole('button', { name: /Pin GitHub Actions to Node 24/ }).length).toBeGreaterThan(0));
  // Past the conversation search's pause: it never fires through the connected instance.
  await new Promise(resolve => setTimeout(resolve, 400));
  expect(dialog.queryByRole('region', { name: 'In conversations' })).toBeNull();
  expect(remote.calls.some(call => call.path.startsWith('/api/search'))).toBe(false);
});

test('Unarchive is hidden for a connected instance that does not advertise it', async () => {
  const peer = { ...record('b', 'Older server'), capabilities: capabilities.filter(c => c !== 'unarchive-v1') };
  const { user, calls } = federated('', [peer]);
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'Node 24');
  fireEvent.contextMenu(await dialog.findByRole('button', { name: /Pin GitHub Actions to Node 24/, description: 'Older server' }));
  const menu = within(await screen.findByRole('menu'));
  expect(menu.queryByRole('menuitem', { name: 'Unarchive' })).toBeNull();
  expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
  expect(calls.some(call => call.path.endsWith('/unarchive'))).toBe(false);
});

test('editing an unrelated connection preserves the selected owner client and open streams', async () => {
  const records = [record('b', 'Workstation B'), record('c', 'Workstation C')];
  const { user, streams, replaceRegistry } = federated('', records);
  const rows = await taskRows();
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' }));
  await screen.findByRole('region', { name: 'Conversation' });
  const before = streams.filter(entry => entry.owner === 'b' && entry.stream.readyState !== 2);
  expect(before.length).toBeGreaterThan(0);
  replaceRegistry([records[0], { ...records[1], enabled: false, generation: 2 }]);
  await waitFor(() => expect(within(screen.getByRole('navigation', { name: 'Threads' })).queryByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation C' })).toBeNull());
  expect(before.every(entry => entry.stream.readyState !== 2)).toBe(true);
  expect(streams.filter(entry => entry.owner === 'b' && entry.stream.readyState !== 2)).toEqual(before);
});

test('escaped ownership fields cannot briefly open a same-ID local task before validation', async () => {
  const { calls, streams } = federated('#task=t3&%68ome=home-a&%69nstance=instance-x&%63onnection=b&%67eneration=1');
  await screen.findByText('The connected instance no longer matches this link.');
  expect(calls.some(call => call.owner === '' && call.path.startsWith('/api/sessions/t3'))).toBe(false);
  expect(streams.some(entry => entry.owner === '' && new URL(entry.path, 'https://home.test').searchParams.get('session') === 't3')).toBe(false);
});

test('home auth loss clears connected sources even while an invalid route has unmounted the active app', async () => {
  const { expireHome, streams } = federated('#task=t3&home=home-a&instance=instance-x&connection=b&generation=1');
  await screen.findByText('The connected instance no longer matches this link.');
  expireHome();
  await screen.findByRole('heading', { name: 'Sign in to UAM' });
  expect(screen.queryByRole('navigation', { name: 'Threads' })).toBeNull();
  await waitFor(() => expect(streams.every(entry => entry.stream.readyState === 2)).toBe(true));
});

test('combined badge preserves the home unread-failure count beside remote permission requests', async () => {
  localStorage.setItem('uam.viewedSince', JSON.stringify('2000-01-01T00:00:00Z'));
  const { user } = federated('', [record('b', 'Workstation B')]);
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  // Each instance has seven permission/question tasks; home's old read mark adds its failed and interrupted tasks.
  await waitFor(() => expect(document.title).toBe('(16) UAM'));
  await user.click(rows.getByRole('button', { name: /Bump GitHub Actions pins/, description: 'Main Server' }));
  await screen.findByRole('region', { name: 'Conversation' });
  await waitFor(() => expect(document.title).toBe('(15) UAM - Bump GitHub Actions pins'));
});

test('task navigation uses machine text initials and removes disabled sources', async () => {
  const records = [record('b', 'Workstation B')];
  const { user, replaceRegistry } = federated('', records);
  const rows = await taskRows();
  const remote = await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  // The initials alone, hidden from screen readers (the row's description names the machine) and with no native title.
  const remoteBadge = within(remote).getByText('WB');
  expect(remoteBadge.hasAttribute('title')).toBe(false);
  expect(remoteBadge.getAttribute('aria-hidden')).toBe('true');
  expect(within(remote).queryByText('Workstation B')).toBeNull();
  const local = await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' });
  expect(within(local).getByText('MS').getAttribute('aria-hidden')).toBe('true');
  expect(within(local).queryByText('Main Server')).toBeNull();
  const filter = screen.getByRole('button', { name: /^Instance: All instances/ });
  expect(filter.closest('header')).toBeTruthy();
  expect(filter.textContent).toBe('');
  await user.click(filter);
  const reader = within(await screen.findByRole('dialog', { name: 'Instances' }));
  expect(within(reader.getByRole('button', { name: /^Workstation B,/ })).getByText('WB').textContent).toBe(remoteBadge.textContent);
  await user.keyboard('{Escape}');
  expect(document.activeElement).toBe(filter);
  expect(screen.queryByRole('combobox', { name: 'Thread instance filter' })).toBeNull();
  expect(screen.queryByRole('combobox', { name: 'Thread project filter' })).toBeNull();
  expect(screen.queryByText(/Counts may be incomplete/)).toBeNull();
  expect(screen.queryByText(/^Workstation B: /)).toBeNull();
  replaceRegistry([{ ...records[0], enabled: false, generation: 2 }]);
  await waitFor(() => expect(rows.queryByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' })).toBeNull());
  await user.click(await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' }));
  await screen.findByRole('region', { name: 'Conversation' });
  expect(window.location.hash).toBe('#task=t3');
});

test('a streamed update to one Thread re-renders its row alone, though every machine is rebuilt', async () => {
  const { streams, owners } = federated('', [record('b', 'Workstation B')]);
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  const tasks = await (await owners[0].fetch('/api/sessions')).json() as SessionSummary[];
  const task = tasks.find((t) => t.id === 't1')!;
  // Both machines' snapshots and catalogs settle first.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  rowRenders.length = 0;
  const stream = streams.filter((s) => s.owner === '' && s.path.startsWith('/api/events?')).at(-1)!.stream;
  await act(async () => { stream.dispatchEvent(new MessageEvent('session', { data: JSON.stringify({ seq: 1_000_000, session: { ...task, name: 'Renamed on the stream' } }) })); });
  await rows.findByRole('button', { name: /Renamed on the stream/, description: 'Main Server' });
  expect(new Set(rowRenders)).toEqual(new Set(['t1']));
});

test('turning a connection off removes its rows at once, before the registry is read again', async () => {
  const records = [record('b', 'Workstation B')];
  const { user, setRegistry } = federated('', records);
  const rows = await taskRows();
  await rows.findByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' });
  await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
  await user.click(await screen.findByRole('button', { name: 'Connected instances' }));
  const harness = window.fetch;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let toggled = false;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    if (url.pathname === '/api/connections/b' && init?.method === 'PATCH') {
      const next = { ...records[0], enabled: false };
      setRegistry([next]);
      toggled = true;
      return new Response(JSON.stringify(next));
    }
    // The registry re-read waits on the server's account checks; the switch's own result must not wait for it.
    if (toggled && url.pathname === '/api/connections') await held;
    return harness(input, init);
  };
  const section = within(await screen.findByRole('region', { name: 'Workstation B' }));
  await user.click(section.getByRole('switch', { name: 'Enable Workstation B' }));
  await waitFor(() => expect(rows.queryByRole('button', { name: /Doctor: add terminal line/, description: 'Workstation B' })).toBeNull());
  expect(rows.getByRole('button', { name: /Doctor: add terminal line/, description: 'Main Server' })).toBeTruthy();
  expect(section.getByRole('status').textContent).toBe('Disabled');
  release();
});
