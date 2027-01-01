// The browsers for agents: the checks and buttons in Settings, the note in Features, and the card of a thread that waits
// for Allow.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import {
  api,
  type BrowserStatus,
  type Interaction,
  type OwnerBrowser,
  type PlaywrightCli,
  type ServerBrowserStatus,
  type ToolCall,
} from '../../src/api';
import { inspectAddresses } from '../../src/components/CopyRow';
import { questionOf } from '../../src/lib/transcript';
import { composer, renderApp, checked } from './render';
import { openSettings, pageRow, savedSettings, setting, toPage } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const status = (
  owner: Partial<OwnerBrowser> = {},
  cli: Partial<PlaywrightCli> = {},
  server: Partial<ServerBrowserStatus> = {},
): BrowserStatus => ({
  cli: { state: 'ready', path: '/bin/playwright-cli', version: '0.1.26', minimum: '0.1.20', ...cli },
  owner: { port: 9222, port_state: 'ready', asks: false, cut: false, threads: 0, ...owner },
  server: { program: '/bin/chrome', version: 'Chrome 149', runs: false, threads: 0, ...server },
});

const OWNER = 'my-browser-state';
const SERVER = 'server-browser-state';

/** The page Browser and computer, with the owner's browser turned on unless `on` is false. */
async function openPage(first?: BrowserStatus, on = true) {
  const read = vi.spyOn(api, 'browserStatus');
  if (first) read.mockResolvedValue(first);
  const { user } = await openSettings('Features');
  if (on) await user.click(screen.getByRole('switch', { name: 'My browser' }));
  await toPage(user, 'Browser and computer');
  return { user, read, page: within(setting(OWNER)), server: within(setting(SERVER)) };
}

test('a browser that is connected says who can use it; Disconnect asks, and takes it from the threads until Check again', async () => {
  const { user, page, server } = await openPage();
  expect(await server.findByText(/, driven by playwright-cli 0\.1\.26/)).toBeTruthy();
  expect(page.getByText(/^Port 9222 leads to a browser\./)).toBeTruthy();
  expect(page.getByText('The browser connects without a question')).toBeTruthy();
  expect(page.getByText(/2 threads use it now\./)).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Disconnect…' }));
  const asks = within(await page.findByRole('group', { name: /^2 threads lose the browser at once\./ }));
  await user.click(asks.getByRole('button', { name: 'Disconnect the browser' }));
  expect(await page.findByText('You disconnected the browser')).toBeTruthy();
  expect(page.queryByRole('button', { name: /^Disconnect/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await page.findByText('The browser connects without a question')).toBeTruthy();
});

test.each<[Partial<OwnerBrowser>, string, boolean]>([
  [{ port_state: 'closed' }, 'Port 9222 does not answer', true],
  [{ port_state: 'no_answer' }, 'Port 9222 is open, but no browser answers', true],
  [{ port_state: 'other' }, 'A different program answers on port 9222', true],
  [{ asks: true, threads: 1 }, 'The browser asks you for each thread', false],
])('the browser of the owner: %o has its own words', async (state, text, start) => {
  const { user, page } = await openPage(status(state));
  expect(await page.findByText(text)).toBeTruthy();
  expect(!!page.queryByRole('button', { name: 'Copy -R 9222:localhost:9222' })).toBe(state.port_state === 'closed');
  expect(!!page.queryByText(/^1 thread uses it now\./)).toBe(!!state.threads);
  const address = page.queryByRole('button', { name: 'Copy edge://inspect/#remote-debugging' });
  expect(!!address).toBe(start);
  if (!address) return;
  // The browser blocks a link to its own pages.
  expect(page.getByText('edge://inspect/#remote-debugging').closest('a')).toBeNull();
  await user.click(address);
  expect(await navigator.clipboard.readText()).toBe('edge://inspect/#remote-debugging');
});

test.each<[Partial<PlaywrightCli>, string, string, boolean]>([
  [
    { state: 'missing', detail: '/usr/bin:/bin' },
    'playwright-cli is not installed',
    'UAM looked in /usr/bin:/bin',
    true,
  ],
  [{ state: 'old', version: '0.1.9' }, 'playwright-cli 0.1.9 is too old', 'UAM needs 0.1.20 or later', true],
  [{ state: 'broken', detail: 'env: node' }, 'playwright-cli does not start', 'It said: env: node', false],
])('playwright-cli: %o says what to do, also at the switch', async (state, title, what, install) => {
  const check = vi.spyOn(api, 'checkBrowser').mockResolvedValue(status());
  const { user, read, server } = await openPage(status({}, state));
  expect(await server.findByText(title)).toBeTruthy();
  expect(server.getByText((_, el) => el?.tagName === 'SPAN' && !!el.textContent?.includes(what))).toBeTruthy();
  expect(!!server.queryByRole('button', { name: 'Copy npm install -g @playwright/cli@latest' })).toBe(install);
  await user.click(await pageRow('Features'));
  expect(await screen.findByText(/It does not work yet: the server has no playwright-cli/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Connect the browser' }));
  read.mockResolvedValue(status());
  await user.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByText(/, driven by playwright-cli 0\.1\.26/)).toBeTruthy();
  expect(check).toHaveBeenCalledOnce();
});

test('an action that fails says why, and another port is saved', async () => {
  vi.spyOn(api, 'checkBrowser').mockRejectedValue(new Error('offline'));
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user, page } = await openPage(status());
  await user.click(await screen.findByRole('button', { name: 'Check again' }));
  expect((await screen.findByRole('alert')).textContent).toContain('offline');
  const port = page.getByRole('spinbutton', { name: 'Port' });
  await user.clear(port);
  await user.type(port, '9333{Enter}');
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ browser_port: 9333 }));
});

// docs/guide/my-browser.md, "Set up your browser": the profile is in the owner's own folder, which is private.
const OPTIONS = '--remote-debugging-port=9222 --user-data-dir="%LOCALAPPDATA%\\agent-browser"';
const browserGuide = () => readFileSync(join(import.meta.dirname, '../../../../../docs/guide/my-browser.md'), 'utf8');

test('the page and the guide give a profile folder of the owner', async () => {
  const { page } = await openPage(status({ port_state: 'closed' }));
  expect(await page.findByRole('button', { name: `Copy ${OPTIONS}` })).toBeTruthy();
  const guide = browserGuide();
  expect(guide).toContain(`\`${OPTIONS}\``);
  expect(guide).toContain('--user-data-dir=`"$env:LOCALAPPDATA\\agent-browser`"');
  expect(guide).not.toContain('--user-data-dir=C:');
});

// ssh can ask for a password, so the window of the start example must be one that the owner can open.
test('the start example of the guide does not hide its window', () => {
  expect(browserGuide()).toContain('powershell -WindowStyle Minimized ');
  expect(browserGuide()).not.toContain('-WindowStyle Hidden');
});

test('the browser that shows UAM comes first', () => {
  expect(inspectAddresses('Chrome/149.0 Safari/537.36 Edg/149.0').map((a) => a.label)).toEqual(['Edge', 'Chrome']);
  expect(inspectAddresses('Chrome/149.0 Safari/537.36').map((a) => a.label)).toEqual(['Chrome', 'Edge']);
});

test('the card says to press Allow, and its one button goes on without the browser', async () => {
  history.replaceState(null, '', '/?browser#task=t-browser');
  onTestFinished(() => history.replaceState(null, '', '/'));
  const { user, mock } = renderApp();
  const button = await screen.findByRole('button', { name: 'Continue without it' });
  const card = within(button.closest('form')!);
  expect(card.getAllByText('This thread needs your browser').length).toBeGreaterThan(0);
  expect(card.getByText(/^Press Allow in Edge or Chrome/)).toBeTruthy();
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

test('the Chrome on the server is there without a switch, says what it is and does, and Close Chrome… ends it after a question', async () => {
  const { user, page, server } = await openPage(undefined, false);
  expect(page.getByText('Off. Agents cannot use the browser on your computer.')).toBeTruthy();
  expect(server.queryByRole('switch')).toBeNull();
  expect(await server.findByText('Chrome 149')).toBeTruthy();
  expect(await server.findByText(/3 threads use it now\./)).toBeTruthy();
  await user.click(server.getByRole('button', { name: 'Close Chrome…' }));
  const asks = within(await server.findByRole('group', { name: '3 threads lose their tabs.' }));
  await user.click(asks.getByRole('button', { name: 'Close Chrome' }));
  await waitFor(() => expect(server.queryByRole('button', { name: /^Close Chrome/ })).toBeNull());
  expect(server.getByText(/It does not run now\./)).toBeTruthy();
});

test.each<[Partial<ServerBrowserStatus>, string | RegExp]>([
  [{ program: undefined }, 'No Chrome or Chromium found'],
  [{ problem: 'sandbox' }, 'Chrome cannot make its sandbox'],
  [{ problem: 'start', detail: 'no libnss3' }, 'no libnss3'],
  [{ runs: true, threads: 1 }, /1 thread uses it now\./],
])('the Chrome on the server: %o has its own words', async (state, text) => {
  const { server } = await openPage(status({}, {}, state));
  expect(await server.findByText(text)).toBeTruthy();
});

test('the switch for a Chrome without its sandbox is there only when it can be necessary, or while it is on', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user, read, server } = await openPage(status());
  const name = 'Start Chrome without its sandbox';
  expect(await server.findByText('Chrome 149')).toBeTruthy();
  expect(server.queryByRole('switch', { name })).toBeNull();
  read.mockResolvedValue(status({}, {}, { problem: 'sandbox' }));
  await user.click(await server.findByRole('switch', { name }, { timeout: 4000 }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ server_browser_no_sandbox: true }));
  read.mockResolvedValue(status());
  await waitFor(() => expect(server.queryByText('Chrome cannot make its sandbox')).toBeNull(), { timeout: 4000 });
  expect(checked(server.getByRole('switch', { name }))).toBe('true');
});

test.each([
  [2, 'Port 9222 leads to a browser. A change disconnects 2 threads.'],
  [1, 'Port 9222 leads to a browser. A change disconnects 1 thread.'],
  [0, 'Port 9222 leads to a browser.'],
])('with %i threads in the browser, the port says what a change ends, or nothing about it', async (threads, words) => {
  const { page } = await openPage(status({ threads }));
  expect(await page.findByText(words)).toBeTruthy();
});

test('the switch of the sandbox says that a change closes Chrome, only while a thread has a tab in it', async () => {
  savedSettings({ server_browser_no_sandbox: true });
  vi.spyOn(api, 'checkBrowser').mockResolvedValue(status({}, {}, { runs: true, threads: 0 }));
  const { user, server } = await openPage(status({}, {}, { runs: true, threads: 3 }), false);
  const row = within(setting('server-browser-no-sandbox'));
  expect(await row.findByText('A change closes Chrome: 3 threads lose their tabs.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  await server.findByText('0 threads use it now.');
  expect(row.queryByText(/A change closes Chrome/)).toBeNull();
});
