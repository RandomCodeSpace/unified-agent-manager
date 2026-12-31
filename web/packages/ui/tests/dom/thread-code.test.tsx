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
  // The code comes from the disk here, which takes its time on a busy machine.
  expect(await screen.findByRole('dialog', {}, { timeout: 8000 })).toBeTruthy();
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

/** The code held back until `come`; `here` resolves once the page has it. */
function gate() {
  let come = () => {};
  const wait = new Promise<void>((resolve) => (come = resolve));
  let here: Promise<unknown> = wait;
  return {
    load: () => (here = wait.then(() => vi.importActual('../../src/components/behindHome'))),
    come: () =>
      act(async () => {
        come();
        await here;
      }),
  };
}

test.each([
  ['a Thread', () => screen.getByRole('button', { name: /Fix re-attach redraw regression/ })],
  ['Settings', () => screen.getByRole('button', { name: 'Settings' })],
  ['Esc', null],
])('a search that waits for its code is dropped by %s, and the next press asks again', async (_, target) => {
  const { load, come } = gate();
  await open(load);
  await screen.findByRole('button', { name: /Fix re-attach redraw regression/ });
  await search();
  if (target) await userEvent.click(target());
  else await userEvent.keyboard('{Escape}');
  await come();
  await act(async () => {});
  expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull();
  if (target) return;
  await search();
  expect(await screen.findByRole('dialog', { name: 'Search threads' })).toBeTruthy();
});

test('Try again takes no open form with it: the page offers Reload, and the Thread Try again', async () => {
  const reload = reloads();
  const lost = () => new Error('a file of the last version');
  let gone = () => {};
  let held: Promise<never> | null = null;
  await open(() => held ?? Promise.reject(lost()), '#task=t1');
  await screen.findByRole('heading', unloaded);
  await waitFor(() => expect(screen.queryByText('It is tried again when the connection is back.')).toBeNull());
  await import('../../src/components/Settings');
  held = new Promise<never>((_, reject) => (gone = () => reject(lost())));
  await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
  await screen.findByRole('navigation', { name: 'Settings pages' });
  await act(async () => gone());
  expect(await screen.findByText(withUam('UAM was updated.'))).toBeTruthy();
  expect(reload).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
});

test('offline a search says that it did not open, and does not open by itself with the connection', async () => {
  const reload = reloads();
  let there = false;
  const load = vi.fn(() =>
    there ? vi.importActual('../../src/components/behindHome') : Promise.reject(new Error('offline')),
  );
  let stream: EventSource | undefined;
  let snapshot = '';
  await open(load, '', () => {
    const Source = window.EventSource;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        this.addEventListener('snapshot', (e) => {
          stream = e.target as EventSource;
          snapshot = (e as MessageEvent<string>).data;
        });
      }
    };
  });
  await screen.findByRole('region', { name: 'Home' });
  await waitFor(() => expect(stream).toBeDefined());
  const { api } = await import('../../src/api');
  const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('Could not reach the server'));
  act(() => stream!.onerror?.(new Event('error')));
  await search();
  expect(await screen.findByText('Could not open this: Could not reach the server')).toBeTruthy();

  // The connection and the code are back: the page asks for the code by itself, and opens nothing.
  there = true;
  meta.mockRestore();
  load.mockClear();
  act(() => {
    stream!.dispatchEvent(
      new MessageEvent('snapshot', { data: JSON.stringify({ ...(JSON.parse(snapshot) as object), seq: 1_000_000 }) }),
    );
  });
  await waitFor(() => expect(load).toHaveBeenCalled());
  await act(async () => void (await load.mock.results[0].value));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(reload).not.toHaveBeenCalled();
  await search();
  expect(await screen.findByRole('dialog', { name: 'Search threads' })).toBeTruthy();
});
