// Code that a part of the page asks for as it shows (lib/useLateCode.ts): one that does not come is asked for twice, takes
// nothing else away, and is asked for again the next time.
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { DataTable } from '../../src/components/DataTable';
import { readAhead, useLateCode } from '../../src/lib/useLateCode';
import { openMenu, openSearch, renderApp, sidebar, wide } from './render';

/** A module whose file does not come for its first `times` reads. */
function missing(path: string, times: number) {
  const read = vi.fn(() =>
    read.mock.calls.length > times ? vi.importActual(path) : Promise.reject(new Error('a file of the last version')),
  );
  vi.doMock(path, read);
  return read;
}
afterEach(() => vi.restoreAllMocks());

test('MCP servers whose code does not come says so, leaves the thread, and opens at the next press', async () => {
  const read = missing('../../src/components/McpTask', 2);
  const { user } = renderApp('#task=t2');
  const press = async () => {
    await user.click((await openMenu(user, 'More actions')).getByRole('menuitem', { name: 'Tools' }));
    const tools = within(await screen.findByRole('dialog', { name: 'Tools' }));
    await user.click(tools.getByRole('button', { name: 'MCP servers…' }));
  };
  const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('the service does not answer'));
  await press();
  expect(await screen.findByText(/Could not open this: the service does not answer/)).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('region', { name: 'Conversation' })).toBeTruthy();
  meta.mockRestore();
  await press();
  expect(await screen.findByRole('dialog', { name: 'MCP servers' })).toBeTruthy();
});

test('a long table whose code does not come shows all its rows', async () => {
  missing('../../src/components/answerTable', 2);
  const rows = Array.from({ length: 120 }, (_, id) => ({ id, cells: [`Row ${id + 1}`], values: [`Row ${id + 1}`] }));
  render(<DataTable columns={[{ name: 'Name' }]} rows={rows} label="Names" />);
  expect(screen.getAllByRole('row')).toHaveLength(51);
  expect(await screen.findByText('Row 120')).toBeTruthy();
});

test('settings that the search could not read are found by the next search', async () => {
  const read = missing('../../src/components/sidebar/settingHits', 2);
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'merge when');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await user.clear(box);
  await user.type(box, 'merge when');
  expect(await dialog.findAllByRole('list', { name: 'Settings' }).then((all) => all[0])).toBeTruthy();
});

test('Settings whose code does not come says so, closes, and opens at the next press', async () => {
  missing('../../src/components/Settings', 1);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { user } = renderApp('#task=t2');
  const press = async () => user.click((await sidebar()).getByRole('button', { name: /^Settings/ }));
  await press();
  expect(await screen.findByText('Settings could not be shown.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Close Settings' }));
  await waitFor(() => expect(screen.queryByText('Settings could not be shown.')).toBeNull());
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
  // Its header and its conversation, not an empty pane.
  expect(screen.getByRole('heading', { name: 'Accessibility pass on the post template' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Conversation' }).closest('[inert]')).toBeNull();
  expect(document.querySelector('[data-nd-over]')).toBeNull();
  code.resolve(undefined);
  expect(await screen.findByRole('region', { name: 'Transcript of Run the accessibility linter' })).toBeTruthy();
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
