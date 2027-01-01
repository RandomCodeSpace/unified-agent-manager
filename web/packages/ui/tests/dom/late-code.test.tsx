// Code that a part of the page asks for as it shows (lib/useLateCode.ts): one that does not come is asked for twice, takes
// nothing else away, and is asked for again the next time.
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { DataTable } from '../../src/components/DataTable';
import { readAhead, useLateCode } from '../../src/lib/useLateCode';
import { useDropWaiting } from '../../src/lib/useThreadViews';
import { UsageView } from './usage-view';
import { openMenu, openSearch, sectionRows, renderApp, sidebar, wide } from './render';

/** A module whose file does not come for its first `times` reads. */
function missing(path: string, times: number) {
  const read = vi.fn(() =>
    read.mock.calls.length > times ? vi.importActual(path) : Promise.reject(new Error('a file of the last version')),
  );
  vi.doMock(path, read);
  return read;
}
afterEach(() => vi.restoreAllMocks());

// The first test of the file: the idle page keeps the code for the tests after it.
test('Usage whose code does not come says so, and opens at the next press', async () => {
  // The idle page asks for it too, so it fails for as long as the service is away.
  let away = true;
  vi.doMock('../../src/components/Usage', () =>
    away ? Promise.reject(new Error('a file of the last version')) : vi.importActual('../../src/components/Usage'),
  );
  const { user } = renderApp('#task=t2');
  const press = async () => user.click((await sidebar()).getByRole('button', { name: /^Usage/ }));
  const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('the service does not answer'));
  await press();
  expect(await screen.findByText(/Could not open this: the service does not answer/)).toBeTruthy();
  expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull();
  meta.mockRestore();
  away = false;
  await press();
  expect(await screen.findByRole('dialog', { name: 'Usage' })).toBeTruthy();
});

test('A page of the work column whose code does not come says so, leaves the thread, and opens at the next press', async () => {
  const read = missing('../../src/components/workColumn/pages', 2);
  const { user } = renderApp('#task=t6');
  const press = async () =>
    user.click((await openMenu(user, 'More actions')).getByRole('menuitem', { name: 'Agent and MCP servers' }));
  const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('the service does not answer'));
  await press();
  expect(await screen.findByText(/Could not open this: the service does not answer/)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('region', { name: 'Conversation' })).toBeTruthy();
  meta.mockRestore();
  await press();
  expect(await screen.findByRole('region', { name: 'MCP servers' })).toBeTruthy();
});

test('a long table whose code does not come shows all its rows', async () => {
  missing('../../src/components/answerTable', 2);
  const rows = Array.from({ length: 120 }, (_, id) => ({ id, cells: [`Row ${id + 1}`], values: [`Row ${id + 1}`] }));
  render(<DataTable columns={[{ name: 'Name' }]} rows={rows} label="Names" />);
  expect(screen.getAllByRole('row')).toHaveLength(51);
  expect(await screen.findByText('Row 120')).toBeTruthy();
});

test('settings that the search could not read are found by the next search', async () => {
  const read = missing('../../src/components/home/settingHits', 2);
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'merge when');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await user.clear(box);
  await user.type(box, 'merge when');
  await waitFor(() => expect(sectionRows('Settings')).not.toEqual([]));
});

test('Settings whose code does not come says so, closes, and opens at the next press', async () => {
  missing('../../src/components/Settings', 1);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { user } = renderApp('#task=t2');
  const press = async () => user.click((await sidebar()).getByRole('button', { name: /^Settings/ }));
  await press();
  expect(await screen.findByText('Settings cannot be drawn.')).toBeTruthy();
  await user.click(within(screen.getByRole('dialog', { name: 'Settings' })).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByText('Settings cannot be drawn.')).toBeNull());
  await press();
  expect(await screen.findByRole('searchbox', { name: 'Find a setting' })).toBeTruthy();
});

test("the thread stays on screen until the code of a subagent's view is here", async () => {
  const code = Promise.withResolvers<unknown>();
  vi.doMock('../../src/components/SubagentView', () =>
    code.promise.then(() => vi.importActual('../../src/components/SubagentView')),
  );
  wide();
  const { user } = renderApp('#task=t8');
  await user.click(await screen.findByRole('button', { name: /^Run the accessibility linter.*\d+m/ }));
  await user.click(await screen.findByRole('button', { name: 'Open the conversation' }));
  // Its header and its conversation, not an empty pane.
  expect(screen.getByRole('heading', { name: 'Accessibility pass on the post template' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Conversation' }).closest('[inert]')).toBeNull();
  expect(document.querySelector('[data-nd-over]')).toBeNull();
  code.resolve(undefined);
  expect(await screen.findByRole('region', { name: 'Transcript of Run the accessibility linter' })).toBeTruthy();
});

test('what waits for its code goes with the place where it was asked for, also when the code comes with the move', () => {
  const drop = vi.fn();
  const { rerender } = renderHook(
    (now: { waits: boolean; here: boolean; place: string }) => useDropWaiting({ ...now, drop }),
    {
      initialProps: { waits: false, here: false, place: 'home' },
    },
  );
  rerender({ waits: true, here: false, place: 'home' });
  expect(drop).not.toHaveBeenCalled();
  rerender({ waits: true, here: true, place: 'thread' });
  expect(drop).toHaveBeenCalledTimes(1);
  // On the screen it closes by itself.
  rerender({ waits: true, here: true, place: 'home' });
  expect(drop).toHaveBeenCalledTimes(1);
});

test('a press that also moves the page, with the code here, opens', () => {
  const drop = vi.fn();
  const { rerender } = renderHook(
    (now: { waits: boolean; here: boolean; place: string }) => useDropWaiting({ ...now, drop }),
    {
      initialProps: { waits: false, here: false, place: 'home' },
    },
  );
  rerender({ waits: true, here: true, place: 'thread' });
  expect(drop).not.toHaveBeenCalled();
});

test('code that comes between the drawing of a part and its effect is drawn', async () => {
  const code = { here: true };
  // Read ahead, it comes at once and not a moment later, as a promise would.
  let ahead = true;
  const load = vi.fn(
    () => (ahead ? { then: (done: (read: object) => void) => done(code) } : Promise.resolve(code)) as Promise<object>,
  );
  const { result } = renderHook(() => {
    const late = useLateCode(load);
    useLayoutEffect(() => {
      if (!late) readAhead(load);
      ahead = false;
    });
    return late;
  });
  await waitFor(() => expect(result.current).toBe(code));
});

test('Usage that is pressed before its window is in the page opens as it comes, also where React mounts each part two times', async () => {
  const view = (here: boolean) => (
    <StrictMode>
      <UsageView without={!here} />
    </StrictMode>
  );
  const { rerender } = render(view(false));
  await userEvent.setup().click(screen.getByRole('button', { name: /^Usage/ }));
  rerender(view(true));
  expect(await screen.findByRole('dialog', { name: 'Usage' })).toBeTruthy();
});
