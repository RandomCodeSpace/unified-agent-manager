// A Thread's code is off the first load: what the app shows while it is on its way, and when it does not come.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { withUam } from './render';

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

const search = async () => userEvent.click(await screen.findByRole('button', { name: 'Search threads' }));

test('a search pressed before its code is here opens with it', async () => {
  let come = () => {};
  const wait = new Promise<void>((resolve) => (come = resolve));
  await open(() => wait.then(() => vi.importActual('../../src/components/behindHome')));
  await search();
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => come());
  expect(await screen.findByRole('dialog')).toBeTruthy();
});

const reloads = () => vi.spyOn(window.location, 'reload').mockImplementation(() => {});

test('a search whose code does not come loads the page anew', async () => {
  const reload = reloads();
  await open(() => Promise.reject(new Error('a file of the last version')));
  await screen.findByRole('region', { name: 'Home' });
  await search();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
});

test('a search whose code does not come takes no text of an open form: the page offers Reload', async () => {
  const reload = reloads();
  let gone = () => {};
  const wait = new Promise<never>((_, reject) => (gone = () => reject(new Error('a file of the last version'))));
  await open(() => wait, '#routines');
  // The view's own code: on a busy machine it takes longer than a query waits.
  await import('../../src/components/Routines');
  await search();
  await userEvent.click(await screen.findByRole('button', { name: 'New routine' }));
  await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Nightly check');
  await act(async () => gone());
  expect(await screen.findByText(withUam('UAM was updated.'))).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' }).value).toBe('Nightly check');
  expect(reload).not.toHaveBeenCalled();
});

test('without the service a search says that it did not open, and the next press asks for its code again', async () => {
  const reload = reloads();
  let there = false;
  const load = () =>
    there ? vi.importActual('../../src/components/behindHome') : Promise.reject(new Error('offline'));
  await open(load);
  await screen.findByRole('region', { name: 'Home' });
  const { api } = await import('../../src/api');
  vi.spyOn(api, 'meta').mockRejectedValue(new Error('no answer'));
  await search();
  expect(await screen.findByText(/^Could not open this: /)).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  there = true;
  await search();
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
});
