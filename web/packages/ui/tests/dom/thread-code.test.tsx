// A Thread's code is off the first load: what the app shows while it is on its way, and when it does not come.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Opens the app at `hash` on a page of its own, where the code of a Thread comes in as `load` says. */
async function open(load: () => Promise<unknown>, hash = '', installed = () => {}) {
  vi.resetModules();
  vi.doMock('../../src/components/behindHome', load);
  history.replaceState(null, '', `/${hash}`);
  const { install } = await import('../../src/mock/install');
  const { UamApp } = await import('@uam/ui');
  install();
  installed();
  render(<UamApp />);
}

test('Home asks for the code of a Thread once it is up, and a draft opened before it came takes the focus then', async () => {
  let come = () => {};
  const wait = new Promise<void>((resolve) => (come = resolve));
  const load = vi.fn(() => wait.then(() => vi.importActual('../../src/components/behindHome')));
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

const unloaded = { name: 'The page could not load this thread.' };

test('a Thread of which neither the code nor the detail comes says so, and Try again asks for the code', async () => {
  let refuse = true;
  const load = () =>
    refuse ? Promise.reject(new Error('offline')) : vi.importActual('../../src/components/behindHome');
  await open(load, '#task=t1', () =>
    // The service answers no stream: the page knows no Thread, and is not connected.
    vi.stubGlobal(
      'EventSource',
      class extends EventTarget {
        close() {}
      },
    ),
  );
  expect(await screen.findByRole('heading', unloaded)).toBeTruthy();
  expect(screen.getByText('It is tried again when the connection is back.')).toBeTruthy();
  expect(screen.queryByLabelText('Loading conversation')).toBeNull();
  // The second try has the code: only the detail is missing now.
  refuse = false;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByLabelText('Loading conversation')).toBeTruthy();
  expect(screen.queryByRole('heading', unloaded)).toBeNull();
});
