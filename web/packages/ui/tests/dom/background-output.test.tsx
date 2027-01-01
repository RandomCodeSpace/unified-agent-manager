import { Activity } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { useShellOutput } from '../../src/lib/useShellOutput';
import { openMenu, openTask, wide, type User } from './render';

const panel = () => within(screen.getByRole('tabpanel', { name: /^Terminal/ }));
/** The last lines of the output, which are drawn at its end. */
const lines = () =>
  [...document.querySelectorAll('.nd-log-lines')].flatMap((piece) => piece.textContent.split('\n')).filter(Boolean);

/** Gives a log a height by its lines, of which 200px are in view: happy-dom lays nothing out. */
function withHeight(box: HTMLElement) {
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 200 });
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 200 + (box.textContent ?? '').length });
  return { box, end: () => box.scrollHeight - 200 };
}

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
  const section = await commands(user);
  await user.click(section.getByRole('button', { name: new RegExp(`^${task} .*, background command, `) }));
  await user.click(section.getByRole('button', { name: 'Show the output' }));
  return within(await screen.findByRole('group', { name: `Output of ${command}` }));
}

test('only a command whose output can be read has a way to it; a snapshot without the field keeps it', async () => {
  wide();
  const { user } = await openTask('t1');
  const section = await commands(user);
  const open = (name: RegExp) => user.click(section.getByRole('button', { name }));
  const output = () => section.queryByRole('button', { name: 'Show the output' });
  // The mock's lint shell is attached: its row says the complete command, and has no output to show.
  await open(/^Lint the web package .*, background command, finished$/);
  expect(section.getByRole('button', { name: 'Copy the command' })).toBeTruthy();
  expect(output()).toBeNull();
  // The other two carry no field, as from an older server.
  await open(/^Repeat the redraw tests .*, background command, running$/);
  expect(output()).toBeTruthy();
  await open(/^Serve the docs preview .*, background command, finished$/);
  expect(output()).toBeTruthy();
});

test('a running background command opens at the end of its output, and is followed until the panel closes', async () => {
  wide();
  const { user } = await openTask('t1');
  const fetch = vi.spyOn(window, 'fetch');
  await openOutput(user, 'Repeat the redraw tests', 'go test ./internal/vterm/... -run Redraw -count=200');
  // The column gives way to the panel, which reads the start and, as there is more, the end.
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Commands' })).toBeNull());
  await waitFor(() => expect(lines().at(-1)).toBe('bg-watch output line 1000'));
  expect(cursors(fetch).slice(0, 2)).toEqual(['', 'latest:1']);
  expect(panel().getByText('Running. New lines appear here.')).toBeTruthy();
  // It asks again by itself.
  await waitFor(() => expect(cursors(fetch).length).toBeGreaterThan(2), { timeout: 5000 });
  // Its name says that it runs, for how long, and it can be stopped there.
  expect(within(panel().getByRole('heading', { level: 2 })).getByRole('img', { name: 'running' })).toBeTruthy();
  expect(panel().getByRole('button', { name: 'Copy the output' })).toBeTruthy();
  await user.click(panel().getByRole('button', { name: 'Stop…' }));
  const ask = within(await screen.findByRole('alertdialog'));
  await user.click(ask.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await waitFor(() => expect(document.querySelector('[data-panels]')).toBeNull());
  const asked = cursors(fetch).length;
  await new Promise((done) => setTimeout(done, 2300));
  expect(cursors(fetch)).toHaveLength(asked);
});

test('a finished one is read from its start on request, a part at a time, and one that is not kept says so', async () => {
  wide();
  const { user } = await openTask('t1');
  const real = window.fetch;
  const fetch = vi.spyOn(window, 'fetch');
  await openOutput(user, 'Serve the docs preview', 'npx vite --host 127.0.0.1 --port 8765 docs');
  await waitFor(() => expect(lines().at(-1)).toBe('bg-docs output line 1000'));
  const { box, end } = withHeight(panel().getByRole('group', { name: /^Output of npx vite/ }));
  box.scrollTop = end();
  expect(panel().getByText('Only the end is here.')).toBeTruthy();
  await user.click(panel().getByRole('button', { name: 'Read it from the start' }));
  await waitFor(() => expect(lines().at(-1)).toBe('bg-docs output line 40'));
  expect(panel().queryByText('Only the end is here.')).toBeNull();
  // It shows the start, and more of it leaves the reader where they are.
  await waitFor(() => expect(box.scrollTop).toBe(0));
  box.scrollTop = 70;
  await user.click(await panel().findByRole('button', { name: 'Load more' }));
  await waitFor(() => expect(lines().at(-1)).toBe('bg-docs output line 80'));
  await waitFor(() => expect(box.scrollTop).toBe(70));
  expect(cursors(fetch)).toEqual(['', 'latest:1', '', '1']);
  const read = cursors(fetch).length;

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
  // The other one is in the menu of the name.
  const menu = await openMenu(user, /^Serve the docs preview.*, choose another output$/);
  await user.click(menu.getByRole('menuitemradio', { name: /^Repeat the redraw tests/ }));
  expect(await panel().findByText('This command’s output cannot be read here.')).toBeTruthy();
  expect(panel().queryByRole('button', { name: 'Load more' })).toBeNull();
  // The ended command was not read again after its end.
  expect(cursors(fetch)).toHaveLength(read + 1);
  await user.click(
    (await openMenu(user, /, choose another output$/)).getByRole('menuitemradio', { name: 'Your terminal' }),
  );
  expect(panel().getByRole('textbox', { name: 'Command' })).toBeTruthy();
});

test('behind another tab a log keeps the place of a reader who went up', async () => {
  wide();
  const { user } = await openTask('t1');
  await openOutput(user, 'Serve the docs preview', 'npx vite --host 127.0.0.1 --port 8765 docs');
  await waitFor(() => expect(lines().at(-1)).toBe('bg-docs output line 1000'));
  const { box, end } = withHeight(panel().getByRole('group', { name: /^Output of npx vite/ }));
  const away = async () => {
    await user.click(screen.getByRole('tab', { name: 'Files' }));
    // The log goes to its end as it comes back.
    box.scrollTop = end();
    await user.click(screen.getByRole('tab', { name: /^Terminal/ }));
    await act(() => new Promise((resolve) => setTimeout(resolve)));
  };
  box.scrollTop = 60;
  fireEvent.scroll(box);
  await away();
  expect(box.scrollTop).toBe(60);
  box.scrollTop = end();
  fireEvent.scroll(box);
  await away();
  expect(box.scrollTop).toBeGreaterThan(500);
});

test('back from behind another tab, output is asked for only where a running command can have printed more', async () => {
  type Out = Awaited<ReturnType<typeof api.backgroundOutput>>;
  const read = vi.spyOn(api, 'backgroundOutput');
  function Read() {
    const { text, state } = useShellOutput('s', 't').out;
    return `${text}: ${state}`;
  }
  const drawn = (front: boolean) => (
    <Activity mode={front ? 'visible' : 'hidden'}>
      <Read />
    </Activity>
  );
  const asked = () => read.mock.calls.map(([, , cursor]) => cursor);
  /** Shows the output until `text`, then goes to another tab and back. */
  const visit = async (out: Out, text: string) => {
    read.mockClear();
    read.mockResolvedValue(out);
    const view = render(drawn(true));
    await screen.findByText(text);
    view.rerender(drawn(false));
    view.rerender(drawn(true));
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    return view;
  };
  const done = await visit({ text: 'two', cursor: '3', done: true, more: false }, 'two: done');
  expect(asked()).toEqual(['']);
  done.unmount();
  const runs = await visit({ text: 'three', cursor: '5', done: false, more: false }, 'three: following');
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
  expect(screen.getByText('four: done')).toBeTruthy();
});
