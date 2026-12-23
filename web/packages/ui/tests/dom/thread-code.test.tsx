// A Thread's code is off the first load: what the app shows while it is on its way, and when it does not come.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

/** Opens the app at `hash` on a page of its own, where the code of a Thread comes in as `load` says. */
async function open(load: () => Promise<unknown>, hash = '') {
  vi.resetModules();
  vi.doMock('../../src/components/Task', load);
  history.replaceState(null, '', `/${hash}`);
  const { install } = await import('../../src/mock/install');
  const { UamApp } = await import('@uam/ui');
  install();
  render(<UamApp />);
}

test('Home asks for the code of a Thread once it is up, and a draft opened before it came takes the focus then', async () => {
  let come = () => {};
  const wait = new Promise<void>((resolve) => (come = resolve));
  const load = vi.fn(() => wait.then(() => vi.importActual('../../src/components/Task')));
  await open(load);
  await screen.findByRole('region', { name: 'Home' });
  await waitFor(() => expect(load).toHaveBeenCalled());
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /Fix re-attach redraw regression/ }));
  expect(await screen.findByLabelText('Loading conversation')).toBeTruthy();
  expect(document.getElementById('composer-text')).toBeNull();
  await act(async () => come());
  await waitFor(() => expect(document.activeElement?.id).toBe('composer-text'));
});

test('a Thread whose code does not load says so, and offers a reload', async () => {
  await open(() => Promise.reject(new Error('offline')), '#task=t1');
  expect(await screen.findByRole('heading', { name: 'The page could not load this thread.' })).toBeTruthy();
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(reload).toHaveBeenCalled();
});
