import { Activity } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { BackgroundOutput } from '../../src/components/BackgroundOutput';
import { openTask, wide, type User } from './render';

/** The output lines the panel shows. */
const lines = () =>
  (document.querySelector('[data-command-output] pre')?.textContent ?? '').split('\n').filter(Boolean);

/** The `cursor` of each output read so far, in order. */
const cursors = (fetch: { mock: { calls: unknown[][] } }) =>
  fetch.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.includes('/background-tasks/'))
    .map((url) => new URL(url, location.href).searchParams.get('cursor'));

// A fetch spy outlives the setup's restore of window.fetch, so a test's stubbed answers would reach the next test.
afterEach(() => {
  vi.restoreAllMocks();
});

/** The work column's Commands section, beside the conversation on a wide screen, with its finished rows shown. */
async function commands(user: User) {
  const section = within(await screen.findByRole('region', { name: 'Commands' }));
  const fold = section.getByRole('button', { name: /finished$/ });
  if (fold.getAttribute('aria-expanded') === 'false') await user.click(fold);
  return section;
}

async function openOutput(user: User, task: string, command: string) {
  await user.click(
    (await commands(user)).getByRole('button', {
      name: new RegExp(`^${task} .*background command, .*Show its output( |$)`),
    }),
  );
  return within(await screen.findByRole('region', { name: `Output of ${command}` }));
}

test('only a command whose output can be read opens it; a snapshot without the field keeps it', async () => {
  wide();
  const { user } = await openTask('t1');
  const section = await commands(user);
  // The mock's lint shell is attached: listed, and its row opens nothing.
  expect(section.getByRole('group', { name: 'Background command Lint the web package, finished' })).toBeTruthy();
  expect(section.queryByRole('button', { name: /Lint the web package/ })).toBeNull();
  // The other two carry no field, as from an older server.
  expect(
    section.getByRole('button', {
      name: /^Repeat the redraw tests .*background command, running\. Show its output( |$)/,
    }),
  ).toBeTruthy();
  expect(
    section.getByRole('button', {
      name: /^Serve the docs preview .*background command, finished\. Show its output( |$)/,
    }),
  ).toBeTruthy();
});

test('a running background command opens to its output, loads more on request, then follows until the panel closes', async () => {
  wide();
  const { user } = await openTask('t1');
  const fetch = vi.spyOn(window, 'fetch');
  const panel = await openOutput(
    user,
    'Repeat the redraw tests',
    'go test ./internal/vterm/... -run Redraw -count=200',
  );
  // The column gives way to the panel, which reads one chunk from the start and no more.
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Commands' })).toBeNull());
  await waitFor(() => expect(lines()).toHaveLength(40));
  expect(lines().at(-1)).toBe('bg-watch output line 40');
  expect(new Set(cursors(fetch))).toEqual(new Set(['']));

  const loadMore = panel.getByRole('button', { name: 'Load more' });
  expect(loadMore.getAttribute('data-variant')).toBe('secondary');
  expect(panel.getByRole('button', { name: 'Jump to latest' }).getAttribute('data-variant')).toBe('secondary');
  await user.click(loadMore);
  await waitFor(() => expect(lines().at(-1)).toBe('bg-watch output line 80'));
  expect(cursors(fetch).at(-1)).toBe('1');
  // Caught up with a running command: no button, and the panel asks again by itself.
  expect(await panel.findByText('Running. New output appears here.')).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'Load more' })).toBeNull();
  await waitFor(() => expect(cursors(fetch).at(-1)).toBe('2'), { timeout: 5000 });

  await user.click(screen.getByRole('button', { name: 'Close command output' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: /^Output of go test/ })).toBeNull());
  const asked = cursors(fetch).length;
  await new Promise((done) => setTimeout(done, 2300));
  expect(cursors(fetch)).toHaveLength(asked);
});

test('a finished background command stays readable to its end, and one whose output is not kept says so', async () => {
  wide();
  const { user } = await openTask('t1');
  const real = window.fetch;
  const fetch = vi.spyOn(window, 'fetch');
  const panel = await openOutput(user, 'Serve the docs preview', 'npx vite --host 127.0.0.1 --port 8765 docs');
  await user.click(await panel.findByRole('button', { name: 'Load more' }));
  expect(await panel.findByText('End of output.')).toBeTruthy();
  expect(lines().at(-1)).toBe('bg-docs output line 80');
  const continued = cursors(fetch).filter(Boolean).length;

  fetch.mockImplementation((input, init) =>
    String(input).includes('/background-tasks/')
      ? Promise.resolve(
          new Response('{"error":"this command\'s output is not kept"}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
      : real(input, init),
  );
  await user.click(screen.getByRole('button', { name: 'Close command output' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: /^Output of npx vite/ })).toBeNull());
  const other = await openOutput(
    user,
    'Repeat the redraw tests',
    'go test ./internal/vterm/... -run Redraw -count=200',
  );
  expect(await other.findByText('This command’s output cannot be read here.')).toBeTruthy();
  expect(other.queryByRole('button', { name: 'Load more' })).toBeNull();
  // The ended command was not read again after its end.
  expect(cursors(fetch).filter(Boolean)).toHaveLength(continued);
});

test('Jump to latest skips the waiting output, says so, and shows the newest lines', async () => {
  wide();
  const { user } = await openTask('t1');
  const fetch = vi.spyOn(window, 'fetch');
  const panel = await openOutput(user, 'Serve the docs preview', 'npx vite --host 127.0.0.1 --port 8765 docs');
  await user.click(await panel.findByRole('button', { name: 'Jump to latest' }));
  expect(await panel.findByText('End of output.')).toBeTruthy();
  expect(panel.getByText('Earlier output was skipped.')).toBeTruthy();
  expect(lines()).toEqual(Array.from({ length: 40 }, (_, i) => `bg-docs output line ${961 + i}`));
  expect(cursors(fetch).filter(Boolean)).toEqual(['latest:1']);
  expect(panel.queryByRole('button', { name: 'Load more' })).toBeNull();
  expect(panel.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
});

test('back from behind another tab, output is asked for only where a running command can have printed more', async () => {
  type Out = Awaited<ReturnType<typeof api.backgroundOutput>>;
  const read = vi.spyOn(api, 'backgroundOutput');
  const drawn = (front: boolean) => (
    <Activity mode={front ? 'visible' : 'hidden'}>
      <BackgroundOutput sessionId="s" taskId="t" />
    </Activity>
  );
  const asked = () => read.mock.calls.map(([, , cursor]) => cursor);
  /** Shows the output until `text`, then goes to another tab and back. */
  const visit = async (out: Out, text: string | RegExp) => {
    read.mockClear();
    read.mockResolvedValue(out);
    const view = render(drawn(true));
    await screen.findByText(text);
    view.rerender(drawn(false));
    view.rerender(drawn(true));
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    return view;
  };
  const more = await visit({ text: 'one', cursor: '3', done: false, more: true }, 'Load more');
  expect(asked()).toEqual(['']);
  more.unmount();
  const done = await visit({ text: 'two', cursor: '3', done: true, more: false }, 'End of output.');
  expect(asked()).toEqual(['']);
  done.unmount();
  const runs = await visit({ text: 'three', cursor: '5', done: false, more: false }, /^Running/);
  await waitFor(() => expect(asked()).toEqual(['', '5']));
  runs.unmount();

  // A read that the other tab cut off is made again.
  read.mockClear();
  let answer: (out: Out) => void;
  read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  const cut = render(drawn(true));
  cut.rerender(drawn(false));
  cut.rerender(drawn(true));
  expect(asked()).toEqual(['', '']);
  await act(async () => answer({ text: 'four', cursor: '4', done: true, more: false }));
  expect(screen.getByText('four')).toBeTruthy();
});
