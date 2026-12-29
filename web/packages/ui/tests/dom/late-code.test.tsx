// Code that a part of the page asks for as it shows (lib/useLateCode.ts): one that does not come is asked for twice, takes
// nothing else away, and is asked for again the next time.
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type Item, type SessionDetail } from '../../src/api';
import { RailSlot } from '../../src/components/task/railSlot';
import { openMenu, openSearch, renderApp, sidebar } from './render';

/** A module whose file does not come for its first `times` reads. */
function missing(path: string, times: number) {
  const read = vi.fn(() =>
    read.mock.calls.length > times ? vi.importActual(path) : Promise.reject(new Error('a file of the last version')),
  );
  vi.doMock(path, read);
  return read;
}
afterEach(() => vi.restoreAllMocks());

test('a rail whose code does not come leaves the thread as it is, and the next thread has it', async () => {
  const read = missing('../../src/components/task/MessageRail', 2);
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as MediaQueryList);
  const items = Array.from({ length: 9 }, (_, i): Item => ({
    id: `m${i}`,
    kind: 'user',
    time: new Date(i * 1000).toISOString(),
    text: `Message ${i}`,
  }));
  const thread = (id: string) => (
    <main>
      <RailSlot
        key={id}
        session={{ id, items } as SessionDetail}
        items={items}
        view={{ current: null }}
        log={{ current: null }}
        atEnd
        onGo={async () => true}
      />
      The conversation
    </main>
  );
  const { rerender } = render(thread('a'));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText('The conversation')).toBeTruthy());
  expect(screen.queryByRole('slider')).toBeNull();
  rerender(thread('b'));
  expect(await screen.findByRole('slider', { name: 'Your messages' })).toBeTruthy();
});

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

test('settings that the search could not read are found by the next search', async () => {
  const read = missing('../../src/components/sidebar/settingHits', 2);
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'merge when');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await user.clear(box);
  await user.type(box, 'merge when');
  expect(await dialog.findByRole('region', { name: 'Settings' })).toBeTruthy();
});

test('Settings whose code does not come says so, closes, and opens at the next press', async () => {
  missing('../../src/components/Settings', 1);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { user } = renderApp('#task=t2');
  const press = async () => user.click((await sidebar()).getByRole('button', { name: /^Settings/ }));
  await press();
  expect(await screen.findByText('Settings could not be shown.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Close settings' }));
  await waitFor(() => expect(screen.queryByText('Settings could not be shown.')).toBeNull());
  await press();
  expect(await screen.findByRole('searchbox', { name: 'Find a setting' })).toBeTruthy();
});
