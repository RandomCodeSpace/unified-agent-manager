// Features: what a press on a switch that is on would end now stands at the switch, and only while there is such a thing.
import { waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type BrowserStatus, type ComputerCommand } from '../../src/api';
import { openSettings, savedSettings, setting } from './settings-page';

afterEach(() => void vi.restoreAllMocks());

const browser = (threads: number): BrowserStatus => ({
  cli: { state: 'ready', minimum: '0.1.20' },
  owner: { port: 9222, port_state: 'ready', asks: false, cut: false, threads },
  server: { runs: false, threads: 0 },
});

const command = (rest: Partial<ComputerCommand>): ComputerCommand => ({
  id: `c${rest.command}`,
  at: '2027-01-01T10:00:00Z',
  thread_id: 't1',
  thread: 'Menu page',
  computer: 'WORK-PC',
  command: 'npm test',
  decided: 'once',
  exit: 0,
  ms: 0,
  ...rest,
});

test.each([
  [2, '2 threads use it now. Off disconnects them.'],
  [1, '1 thread uses it now. Off disconnects it.'],
])('My browser with %i threads in it says what turning it off ends, until it is off', async (threads, words) => {
  savedSettings({ my_browser: true });
  vi.spyOn(api, 'browserStatus').mockResolvedValue(browser(threads));
  const { user } = await openSettings('Features');
  const row = within(setting('my-browser'));
  expect((await row.findByText((text) => text.startsWith(words))).textContent).toContain('Connect the browser');
  await user.click(row.getByRole('switch', { name: 'My browser' }));
  await waitFor(() => expect(row.queryByText(/Off disconnects/)).toBeNull());
});

test('My browser that no thread uses says nothing about turning it off', async () => {
  savedSettings({ my_browser: true });
  const read = vi.spyOn(api, 'browserStatus').mockResolvedValue(browser(0));
  await openSettings('Features');
  const row = within(setting('my-browser'));
  await waitFor(() => expect(read).toHaveBeenCalled());
  await read.mock.results[0]!.value;
  expect(row.getByRole('button', { name: 'Connect the browser' })).toBeTruthy();
  expect(row.queryByText(/Off disconnects|use it now|uses it now/)).toBeNull();
});

test('My computer says how many commands turning it off ends, and nothing when none runs', async () => {
  savedSettings({ my_computer: true });
  const read = vi.spyOn(api, 'computerHistory').mockResolvedValue({
    commands: [
      command({ command: 'Get-Content -Wait build.log' }),
      // These do not run: one ended, one waits for the owner, and one was refused.
      command({ command: 'npm test', ended: 'done' }),
      command({ command: 'Remove-Item old', decided: 'waiting' }),
      command({ command: 'Remove-Item new', decided: 'refused' }),
    ],
  });
  const { user } = await openSettings('Features');
  const row = within(setting('my-computer'));
  expect(await row.findByText((text) => text.startsWith('1 command runs now. Off ends it.'))).toBeTruthy();
  expect(read).toHaveBeenCalledWith('', expect.anything());
  await user.click(row.getByRole('switch', { name: 'My computer' }));
  await waitFor(() => expect(row.queryByText(/Off ends/)).toBeNull());

  // On again, with nothing that runs: the line stays away.
  read.mockResolvedValue({ commands: [command({ command: 'npm test', ended: 'done' })] });
  await user.click(row.getByRole('switch', { name: 'My computer' }));
  await row.findByRole('button', { name: 'Connect the computer' });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await read.mock.results[1]!.value;
  expect(row.queryByText(/Off ends/)).toBeNull();
});
