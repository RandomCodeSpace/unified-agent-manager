import { StrictMode } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UamApp } from '@uam/ui';
import { install } from '../../src/mock/install';
import type { ConnectedInstance } from '../../src/api';

export const capabilities = ['workload-grants-v1', 'expected-instance-v1', 'local-workload-v1', 'events-v1', 'files-v1', 'terminal-v1', 'configuration-v1', 'provider-accounts-v1', 'routines-v1', 'usage-v1', 'notices-v1', 'unarchive-v1'];
export const record = (id: string, label: string): ConnectedInstance => ({ id, instance_id: `instance-${id}`, label, base_url: `https://${id}.example`, enabled: true, generation: 1, has_key: true, version: 'test', protocol_major: 1, capabilities, allow_private: false });

export function federated(hash = '', records = [record('b', 'Workstation B'), record('c', 'Workstation C')], strict = false) {
  history.replaceState(null, '', `/${hash}`);
  const owners = ['', 'b', 'c'].map(id => {
    const mock = install();
    return { id, mock, fetch: window.fetch, EventSource: window.EventSource };
  });
  const calls: { owner: string; path: string; method: string }[] = [];
  const streams: { owner: string; path: string; stream: EventSource }[] = [];
  let registry = records;
  let expired = false;
  const route = (input: string) => {
    const url = new URL(input, window.location.origin);
    const match = /^\/api\/connected\/([^/]+)(\/api\/.*)$/.exec(url.pathname);
    const owner = match?.[1] ?? '';
    if (match) { url.pathname = match[2]; url.searchParams.delete('uam_generation'); }
    return { owner, path: url.pathname + url.search };
  };
  window.fetch = async (input, init) => {
    const full = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (expired && ['/api/connections', '/api/auth'].includes(new URL(full, window.location.origin).pathname)) return new Response(JSON.stringify({ error: 'Sign in required' }), { status: 401 });
    if (new URL(full, window.location.origin).pathname === '/api/connections') return new Response(JSON.stringify({ instance_id: 'home-a', connections: registry }));
    const { owner, path } = route(full);
    calls.push({ owner, path, method: init?.method ?? 'GET' });
    return owners.find(entry => entry.id === owner)!.fetch(path, init);
  };
  window.EventSource = new Proxy(owners[0].EventSource, { construct(_target, args: [string]) {
    const { owner, path } = route(args[0]);
    const stream = new (owners.find(entry => entry.id === owner)!.EventSource)(path);
    streams.push({ owner, path, stream });
    return stream;
  } });
  const user = userEvent.setup();
  const view = render(strict ? <StrictMode><UamApp /></StrictMode> : <UamApp />);
  return { user, calls, streams, owners, ...view, expireHome() { expired = true; act(() => document.dispatchEvent(new Event('visibilitychange'))); }, replaceRegistry(next: ConnectedInstance[]) { registry = next; act(() => document.dispatchEvent(new Event('visibilitychange'))); }, setRegistry(next: ConnectedInstance[]) { registry = next; } };
}

export async function taskRows() {
  return within(await screen.findByRole('navigation', { name: 'Threads' }));
}

/** Opens the Thread search; its results show in the dialog. */
export async function openSearch(user: ReturnType<typeof userEvent.setup>) {
  await user.click((await taskRows()).getByRole('button', { name: 'Search threads' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Search threads' }));
  return { box: dialog.getByRole('searchbox', { name: 'Search threads' }), dialog };
}

/** The instance switcher in the Settings header (the sidebar has its own). */
export async function settingsSwitcher() {
  const header = (await screen.findByRole('heading', { name: /^Settings/, level: 1 })).closest('header')!;
  return within(header).getByRole('button', { name: /^Instance:/ });
}

export async function chooseInstance(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(await settingsSwitcher());
  await user.click(within(await screen.findByRole('dialog', { name: 'Instances' })).getByRole('button', { name }));
}
