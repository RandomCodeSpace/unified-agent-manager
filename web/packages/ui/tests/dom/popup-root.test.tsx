// What menus, lists and popovers share (ui/popupRoot.ts): on a phone Back closes the open one before it leaves the view.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import { Menu } from '../../src/components/ui/menu';
import { Popover } from '../../src/components/ui/popover';
import { Select } from '../../src/components/ui/select';
import { onSheetsPopstate } from '../../src/lib/sheetHistory';
import { renderApp } from './render';

const entries = () => (history.state as { sheets?: number } | null)?.sheets ?? 0;
/** The browser goes a step back in its history. */
const back = () =>
  act(async () => {
    history.replaceState(entries() > 1 ? { sheets: entries() - 1 } : null, '');
    onSheetsPopstate();
  });
function touch() {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query.includes('pointer: coarse') ? ({ ...real(query), matches: true } as MediaQueryList) : real(query),
  );
  onTestFinished(() => {
    vi.restoreAllMocks();
    history.replaceState(null, '');
  });
}

const menu = (
  <Menu.Root>
    <Menu.Trigger>Permissions</Menu.Trigger>
    <Menu.Content>
      <Menu.Actions items={[{ key: 'a', label: 'Allow all', onSelect: () => {} }]} />
    </Menu.Content>
  </Menu.Root>
);
const popover = (
  <Popover.Root>
    <Popover.Trigger>Permissions</Popover.Trigger>
    <Popover.Content aria-label="Permissions">Allow all</Popover.Content>
  </Popover.Root>
);
const select = (
  <Select
    aria-label="Permissions"
    value="safe"
    onValueChange={() => {}}
    items={[
      { value: 'safe', label: 'Safe' },
      { value: 'all', label: 'Allow all' },
    ]}
  />
);

test.each([
  ['menu', menu, 'menu'],
  ['popover', popover, 'dialog'],
  ['list of a select', select, 'listbox'],
] as const)('on a phone Back closes an open %s', async (_, popup, role) => {
  touch();
  const user = userEvent.setup();
  render(<main>{popup}</main>);
  await user.click(screen.getByText(/^(Permissions|Safe)$/));
  expect(await screen.findByRole(role)).toBeTruthy();
  await waitFor(() => expect(entries()).toBe(1));
  await back();
  await waitFor(() => expect(screen.queryByRole(role)).toBeNull());
});

test('on a phone Back goes from a Settings page to the list, on the row of the page', async () => {
  touch();
  (
    window as unknown as { happyDOM: { setViewport: (v: { width: number; height: number }) => void } }
  ).happyDOM.setViewport({ width: 390, height: 844 });
  const { user } = renderApp('#settings');
  const sections = { name: 'Settings sections' };
  const list = () => screen.queryByRole('navigation', sections);
  await screen.findByRole('navigation', sections);
  await user.click(within(list()!).getByRole('button', { name: /^Conversation/ }));
  expect(await screen.findByRole('button', { name: 'All settings' })).toBeTruthy();
  expect(list()).toBeNull();
  await waitFor(() => expect(entries()).toBe(1));
  await back();
  await waitFor(() =>
    expect(document.activeElement).toBe(within(list()!).getByRole('button', { name: /^Conversation/ })),
  );
  expect(window.location.hash).toBe('#settings');
});
