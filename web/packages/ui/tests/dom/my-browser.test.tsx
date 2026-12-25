// The browser on the owner's computer: the two checks in Settings, the card of a thread that waits for it, and its
// section in the work column.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api, type BrowserStatus, type Interaction, type ServerBrowserStatus, type ToolCall } from '../../src/api';
import { inspectAddresses } from '../../src/components/CopyRow';
import { questionOf } from '../../src/lib/transcript';
import { composer, renderApp, wide } from './render';

afterEach(() => void vi.restoreAllMocks());

const status = (extra: Partial<BrowserStatus> = {}): BrowserStatus => ({
  port: 9222,
  port_state: 'ready',
  permission: 'unknown',
  ...extra,
});

/** Settings with the switch turned on, and the page open. */
async function openPage(first: BrowserStatus) {
  const read = vi.spyOn(api, 'browserStatus').mockResolvedValue(first);
  const { user } = renderApp('#settings');
  const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
  expect(rail.queryByRole('button', { name: 'My browser' })).toBeNull();
  await user.click(rail.getByRole('button', { name: 'Features' }));
  await user.click(await screen.findByRole('switch', { name: 'My browser' }));
  await user.click(await rail.findByRole('button', { name: 'My browser' }));
  const page = within(await screen.findByRole('region', { name: 'My browser' }));
  return { user, read, page };
}

test('the page looks at the port only; Check again makes the browser ask, and Disconnect ends the connection', async () => {
  const check = vi.spyOn(api, 'checkBrowser').mockResolvedValue(status({ permission: 'waiting' }));
  const cut = vi.spyOn(api, 'disconnectBrowser').mockResolvedValue(undefined);
  const { user, read, page } = await openPage(status());
  expect(await page.findByText('Port 9222 leads to a browser')).toBeTruthy();
  expect(page.getByText('Permission in the browser')).toBeTruthy();
  expect(check).not.toHaveBeenCalled();
  // The browser blocks a link to its own pages.
  expect(page.getByText('edge://inspect/#remote-debugging').closest('a')).toBeNull();
  await user.click(page.getByRole('button', { name: 'Copy chrome://inspect/#remote-debugging' }));
  expect(await navigator.clipboard.readText()).toBe('chrome://inspect/#remote-debugging');

  await user.click(page.getByRole('button', { name: 'Check again' }));
  expect(await page.findByText('Press Allow in Edge or Chrome')).toBeTruthy();
  expect(page.queryByRole('button', { name: 'Check again' })).toBeNull();
  await user.click(page.getByRole('button', { name: 'Stop waiting' }));
  expect(cut).toHaveBeenCalledOnce();
  await user.click(await page.findByRole('button', { name: 'Check again' }));
  read.mockResolvedValue(status({ permission: 'allowed', browser: 'Edge', version: '149.0.1' }));
  expect(await page.findByText('Edge is connected', undefined, { timeout: 4000 })).toBeTruthy();
  expect(page.queryByRole('button', { name: 'Check again' })).toBeNull();
  read.mockResolvedValue(status());
  await user.click(page.getByRole('button', { name: 'Disconnect' }));
  expect(cut).toHaveBeenCalledTimes(2);
  expect(await page.findByRole('button', { name: 'Check again' })).toBeTruthy();
});

test.each<[Partial<BrowserStatus>, string]>([
  [{ port_state: 'closed' }, 'Port 9222 does not answer'],
  [{ port_state: 'no_answer' }, 'Port 9222 is open, but no browser answers'],
  [{ port_state: 'other' }, 'A different program answers on port 9222'],
  [{ permission: 'refused' }, 'The browser refused the connection'],
  [{ permission: 'timeout' }, 'Nobody pressed Allow'],
  [{ permission: 'failed' }, 'The browser did not accept the connection'],
])('%o has its own words', async (state, text) => {
  const { page } = await openPage(status(state));
  expect(await page.findByText(text)).toBeTruthy();
  const forward = page.queryByRole('button', { name: 'Copy -R 9222:localhost:9222' });
  expect(!!forward).toBe(state.port_state === 'closed');
});

test('a check that fails says why, and another port is saved', async () => {
  vi.spyOn(api, 'checkBrowser').mockRejectedValue(new Error('offline'));
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user, page } = await openPage(status());
  await user.click(await page.findByRole('button', { name: 'Check again' }));
  expect((await page.findByRole('alert')).textContent).toContain('offline');
  const port = page.getByRole('spinbutton', { name: 'Port' });
  await user.clear(port);
  await user.type(port, '9333{Enter}');
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ browser_port: 9333 }));
});

test('the browser that shows UAM comes first', () => {
  expect(inspectAddresses('Chrome/149.0 Safari/537.36 Edg/149.0').map((a) => a.label)).toEqual(['Edge', 'Chrome']);
  expect(inspectAddresses('Chrome/149.0 Safari/537.36').map((a) => a.label)).toEqual(['Chrome', 'Edge']);
});

async function openThread(kind: string) {
  history.replaceState(null, '', `/?browser=${kind}#task=t-browser`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  return renderApp();
}

test('the card says what is missing, has the text to copy, and its one button goes on without the browser', async () => {
  const { user, mock } = await openThread('port');
  const button = await screen.findByRole('button', { name: 'Continue without it' });
  const card = within(button.closest('form')!);
  expect(card.getByText('This thread needs your browser')).toBeTruthy();
  expect(card.getByText(/^Port 9222 on this server does not answer/)).toBeTruthy();
  expect(card.getByRole('button', { name: 'Copy -R 9222:localhost:9222' })).toBeTruthy();
  expect(composer()).toBeNull();
  await user.click(button);
  await waitFor(() => expect(mock.received).toHaveLength(1));
  expect(mock.received[0]).toMatchObject({ route: 'answer', session: 't-browser' });
  await waitFor(() => expect(composer()).not.toBeNull());
});

test('a call that waited for the browser stays a call in the conversation, not a question', () => {
  const tool = { name: 'uam_browser', status: 'completed' } as ToolCall;
  for (const state of ['expired', 'rejected'] as const) {
    const ix = { id: 'uam-browser-1', kind: 'question', state, title: 'This thread needs your browser' } as Interaction;
    expect(questionOf(tool, ix, false)).toBeNull();
    expect(questionOf(tool, { ...ix, id: 'other' }, false)).not.toBeNull();
  }
});

test('the card for a browser that is not started has both addresses', async () => {
  await openThread('start');
  expect(await screen.findByRole('button', { name: 'Copy edge://inspect/#remote-debugging' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy chrome://inspect/#remote-debugging' })).toBeTruthy();
});

test('the work column shows the browser and the tab, with Disconnect', async () => {
  wide();
  const cut = vi
    .spyOn(api, 'disconnectBrowser')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue(undefined);
  const { user } = await openThread('on');
  const section = within(await screen.findByRole('region', { name: 'Browser' }));
  expect(section.getByText('Edge on your computer')).toBeTruthy();
  expect(section.getByText('Tab: Inbox: Oven repair')).toBeTruthy();
  await user.click(section.getByRole('button', { name: 'Disconnect' }));
  expect((await section.findByRole('alert')).textContent).toBe('Could not disconnect: offline');
  await user.click(section.getByRole('button', { name: 'Disconnect' }));
  await waitFor(() => expect(section.queryByRole('alert')).toBeNull());
  expect(cut).toHaveBeenCalledTimes(2);
});

test('the Chrome on the server has its own switch, says what it is and does, and Close it ends it', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user } = renderApp('#settings');
  const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
  await user.click(rail.getByRole('button', { name: 'Features' }));
  await user.click(await screen.findByRole('switch', { name: 'Browser on the server' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ server_browser: true }));
  await user.click(await rail.findByRole('button', { name: 'My browser' }));
  const page = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  expect(screen.queryByRole('region', { name: 'My browser' })).toBeNull();
  expect(await page.findByText('Chrome 149 at /usr/bin/google-chrome')).toBeTruthy();
  expect(page.getByText('Runs, 3 tabs')).toBeTruthy();
  vi.spyOn(api, 'closeServerBrowser').mockRejectedValueOnce(new Error('offline'));
  await user.click(page.getByRole('button', { name: 'Close it' }));
  expect((await page.findByRole('alert')).textContent).toBe('Could not close it: offline');
  await user.click(page.getByRole('button', { name: 'Close it' }));
  await waitFor(() => expect(page.queryByRole('button', { name: 'Close it' })).toBeNull());
  expect(page.queryByRole('alert')).toBeNull();
});

test.each<[ServerBrowserStatus, string]>([
  [{ runs: false, tabs: 0 }, 'No Chrome or Chromium found'],
  [{ program: '/bin/chrome', runs: false, tabs: 0, problem: 'sandbox' }, 'Chrome cannot make its sandbox'],
  [{ program: '/bin/chrome', runs: false, tabs: 0, problem: 'start', detail: 'no libnss3' }, 'no libnss3'],
  [{ program: '/bin/chrome', runs: true, tabs: 1 }, 'Runs, 1 tab'],
])('the Chrome on the server: %o has its own words', async (state, text) => {
  vi.spyOn(api, 'serverBrowserStatus').mockResolvedValue(state);
  await openPage(status());
  const page = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  expect(await page.findByText(text)).toBeTruthy();
});

test('the switch for a Chrome without its sandbox is there only when it can be necessary, or while it is on', async () => {
  const state = { program: '/bin/chrome', version: 'Chrome 149', runs: false, tabs: 0 };
  const read = vi.spyOn(api, 'serverBrowserStatus').mockResolvedValue(state);
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user } = await openPage(status());
  const page = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  const name = 'Start Chrome without its sandbox';
  expect(await page.findByText('Chrome 149 at /bin/chrome')).toBeTruthy();
  expect(page.queryByRole('switch', { name })).toBeNull();
  read.mockResolvedValue({ ...state, problem: 'sandbox' });
  await user.click(await page.findByRole('switch', { name }, { timeout: 4000 }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ server_browser_no_sandbox: true }));
  read.mockResolvedValue(state);
  await waitFor(() => expect(page.queryByText('Chrome cannot make its sandbox')).toBeNull(), { timeout: 4000 });
  expect(page.getByRole('switch', { name }).getAttribute('aria-checked')).toBe('true');
});

test('the work column shows the tab in the Chrome on the server', async () => {
  wide();
  await openThread('server');
  const section = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  expect(section.getByText('Chrome on the server')).toBeTruthy();
  expect(section.getByText('Tab: Oven repair: prices')).toBeTruthy();
  expect(section.queryByRole('button')).toBeNull();
});
