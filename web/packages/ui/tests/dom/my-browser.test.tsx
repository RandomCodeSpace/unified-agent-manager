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
import { composer, renderApp } from './render';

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

/** Settings with the switch turned on, and the page open. */
async function openPage(first?: BrowserStatus, name = 'My browser') {
  const read = vi.spyOn(api, 'browserStatus');
  if (first) read.mockResolvedValue(first);
  const { user } = renderApp('#settings');
  const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
  expect(rail.queryByRole('button', { name: 'My browser' })).toBeNull();
  await user.click(rail.getByRole('button', { name: 'Features' }));
  await user.click(await screen.findByRole('switch', { name }));
  await user.click(await rail.findByRole('button', { name: 'My browser' }));
  const page = within(await screen.findByRole('region', { name }));
  return { user, read, page, cli: within(screen.getByRole('region', { name: 'playwright-cli' })) };
}

test('the page shows both parts of the setup; Disconnect takes the browser from the threads until Check again', async () => {
  const { user, page } = await openPage();
  expect(await screen.findByText('Version 0.1.26 at /usr/local/bin/playwright-cli')).toBeTruthy();
  expect(page.getByText('Port 9222 leads to a browser')).toBeTruthy();
  expect(page.getByText('The browser connects without a question')).toBeTruthy();
  expect(page.getByText('Connected: 2 threads')).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Disconnect' }));
  expect(await page.findByText('You disconnected the browser')).toBeTruthy();
  expect(page.queryByRole('button', { name: 'Disconnect' })).toBeNull();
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
  expect(!!page.queryByText('Connected: 1 thread')).toBe(!!state.threads);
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
  [{ state: 'old', version: '0.1.9' }, 'Version 0.1.9 is too old', 'UAM needs 0.1.20 or later', true],
  [{ state: 'broken', detail: 'env: node' }, 'playwright-cli does not start', 'It said: env: node', false],
])('playwright-cli: %o says what to do, also at the switch', async (state, title, what, install) => {
  const check = vi.spyOn(api, 'checkBrowser').mockResolvedValue(status());
  const { user, read, cli } = await openPage(status({}, state));
  expect(await cli.findByText(title)).toBeTruthy();
  expect(cli.getByText((_, el) => el?.tagName === 'SPAN' && !!el.textContent?.includes(what))).toBeTruthy();
  expect(!!cli.queryByRole('button', { name: 'Copy npm install -g @playwright/cli@latest' })).toBe(install);
  await user.click(screen.getByRole('button', { name: 'Features' }));
  expect(await screen.findByText(/^This does not work yet: UAM finds no/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Connect the browser' }));
  read.mockResolvedValue(status());
  await user.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('Version 0.1.26 at /bin/playwright-cli')).toBeTruthy();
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
  expect(card.getByText('This thread needs your browser')).toBeTruthy();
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

test('the Chrome on the server has its own switch, says what it is and does, and Close it ends it', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user, page } = await openPage(undefined, 'Browser on the server');
  expect(save).toHaveBeenLastCalledWith({ server_browser: true });
  expect(screen.queryByRole('region', { name: 'My browser' })).toBeNull();
  expect(await page.findByText('Chrome 149 at /usr/bin/google-chrome')).toBeTruthy();
  expect(await page.findByText('Runs, 3 threads')).toBeTruthy();
  await user.click(page.getByRole('button', { name: 'Close it' }));
  await waitFor(() => expect(page.queryByRole('button', { name: 'Close it' })).toBeNull());
});

test.each<[Partial<ServerBrowserStatus>, string]>([
  [{ program: undefined }, 'No Chrome or Chromium found'],
  [{ problem: 'sandbox' }, 'Chrome cannot make its sandbox'],
  [{ problem: 'start', detail: 'no libnss3' }, 'no libnss3'],
  [{ runs: true, threads: 1 }, 'Runs, 1 thread'],
])('the Chrome on the server: %o has its own words', async (state, text) => {
  await openPage(status({}, {}, state));
  const page = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  expect(await page.findByText(text)).toBeTruthy();
});

test('the switch for a Chrome without its sandbox is there only when it can be necessary, or while it is on', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  const { user, read } = await openPage(status());
  const page = within(await screen.findByRole('region', { name: 'Browser on the server' }));
  const name = 'Start Chrome without its sandbox';
  expect(await page.findByText('Chrome 149 at /bin/chrome')).toBeTruthy();
  expect(page.queryByRole('switch', { name })).toBeNull();
  read.mockResolvedValue(status({}, {}, { problem: 'sandbox' }));
  await user.click(await page.findByRole('switch', { name }, { timeout: 4000 }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ server_browser_no_sandbox: true }));
  read.mockResolvedValue(status());
  await waitFor(() => expect(page.queryByText('Chrome cannot make its sandbox')).toBeNull(), { timeout: 4000 });
  expect(page.getByRole('switch', { name }).getAttribute('aria-checked')).toBe('true');
});
