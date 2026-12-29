// What menus, lists and popovers share (ui/popupRoot.ts): on a phone Back closes the open one before it leaves the view.
import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import { Menu, Submenu } from '../../src/components/ui/menu';
import { Popover } from '../../src/components/ui/popover';
import { Select } from '../../src/components/ui/select';
import { onSheetsPopstate, useBackCloses, writeView } from '../../src/lib/sheetHistory';
import { renderApp, withMouse } from './render';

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
    query.includes('pointer: coarse')
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : real(query),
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
  const user = withMouse(userEvent.setup());
  render(<main>{popup}</main>);
  await user.click(screen.getByText(/^(Permissions|Safe)$/));
  expect(await screen.findByRole(role)).toBeTruthy();
  await waitFor(() => expect(entries()).toBe(1));
  await back();
  await waitFor(() => expect(screen.queryByRole(role)).toBeNull());
});

/** The tab's history from the view on; a step in it lands later, as a browser's does. */
function tab() {
  const stack: unknown[] = ['home', 'view'];
  let at = 1;
  vi.spyOn(history, 'state', 'get').mockImplementation(() => stack[at]);
  vi.spyOn(history, 'pushState').mockImplementation((state) => {
    stack.splice(++at, Infinity, state);
  });
  vi.spyOn(history, 'length', 'get').mockImplementation(() => stack.length);
  vi.spyOn(history, 'replaceState').mockImplementation((state) => {
    stack[at] = state;
  });
  vi.spyOn(history, 'go').mockImplementation((by = 0) => {
    setTimeout(() => {
      at += by;
      onSheetsPopstate();
    }, 5);
  });
  return { ahead: () => stack.slice(0, at + 1) };
}

/** The menu with one choice, which the page leaves with when `go` says so. */
const choices = (onOpenChange?: Parameters<typeof Menu.Root>[0]['onOpenChange'], go = () => {}) => (
  <Menu.Root onOpenChange={onOpenChange}>
    <Menu.Trigger>Permissions</Menu.Trigger>
    <Menu.Content>
      <Menu.Item onClick={go}>Allow all</Menu.Item>
    </Menu.Content>
  </Menu.Root>
);

test.each(['a choice', 'Escape', 'a press outside', 'the end of its part of the page'])(
  'a menu that closes by %s takes its history entry back',
  async (by) => {
    touch();
    const { ahead } = tab();
    const user = withMouse(userEvent.setup());
    const page = render(<main>{choices()}</main>);
    await user.click(screen.getByText('Permissions'));
    const item = await screen.findByRole('menuitem', { name: 'Allow all' });
    await waitFor(() => expect(ahead()).toEqual(['home', 'view', { sheets: 1 }]));
    if (by === 'a choice') await user.click(item);
    else if (by === 'Escape') await user.keyboard('{Escape}');
    else if (by === 'a press outside') await user.click(document.body);
    else page.rerender(<main />);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(ahead()).toEqual(['home', 'view']));
  },
);

test('a choice that goes to another view puts that view in the place of the entry', async () => {
  touch();
  const { ahead } = tab();
  const user = withMouse(userEvent.setup());
  render(<main>{choices(undefined, () => writeView(() => history.pushState('next', '')))}</main>);
  await user.click(screen.getByText('Permissions'));
  await user.click(await screen.findByRole('menuitem', { name: 'Allow all' }));
  await waitFor(() => expect(ahead()).toEqual(['home', 'view', 'next']));
});

test('a choice of a menu on a Settings page that leaves Settings leaves neither entry behind', async () => {
  touch();
  const { ahead } = tab();
  const user = withMouse(userEvent.setup());
  function Page() {
    const [open, setOpen] = useState(true);
    useBackCloses(open, () => setOpen(false));
    const leave = () => {
      setOpen(false);
      writeView(() => history.pushState('next', ''));
    };
    // The action runs once the menu has closed, whose step back is on its way then.
    const items = [{ key: 'again', label: 'Run again', onSelect: leave }];
    return (
      <Menu.Root>
        <Menu.Trigger>Actions</Menu.Trigger>
        <Menu.Content>
          <Menu.Actions items={items} />
        </Menu.Content>
      </Menu.Root>
    );
  }
  render(<Page />);
  await user.click(screen.getByText('Actions'));
  await waitFor(() => expect(ahead()).toEqual(['home', 'view', { sheets: 1 }, { sheets: 2 }]));
  await user.click(await screen.findByRole('menuitem', { name: 'Run again' }));
  await waitFor(() => expect(ahead().at(-1)).toBe('next'));
  expect(ahead()).toEqual(['home', 'view', 'next']);
});

test('a popover that opens under the pointer has no entry; a press on it opens one that has', async () => {
  touch();
  const { ahead } = tab();
  const user = withMouse(userEvent.setup());
  render(
    <Popover.Root>
      <Popover.Trigger openOnHover delay={0}>
        Chart tools
      </Popover.Trigger>
      <Popover.Content aria-label="Chart tools">Show the table</Popover.Content>
    </Popover.Root>,
  );
  await user.hover(screen.getByText('Chart tools'));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  // Every effect and microtask of the opening is over.
  await act(async () => {});
  expect(history.pushState).not.toHaveBeenCalled();
  expect(ahead()).toEqual(['home', 'view']);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  screen.getByText('Chart tools').focus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(ahead()).toEqual(['home', 'view', { sheets: 1 }]));
});

test('Back closes a submenu before its menu, and a choice in it takes both entries back', async () => {
  touch();
  const { ahead } = tab();
  const user = withMouse(userEvent.setup());
  const items = [
    { key: 'same', label: 'With the same model', onSelect: () => writeView(() => history.pushState('next', '')) },
  ];
  render(
    <Menu.Root>
      <Menu.Trigger>Thread actions</Menu.Trigger>
      <Menu.Content>
        <Submenu row="Run again">
          <Menu.Actions items={items} />
        </Submenu>
      </Menu.Content>
    </Menu.Root>,
  );
  const menus = () => screen.queryAllByRole('menu');
  await user.click(screen.getByText('Thread actions'));
  await waitFor(() => expect(ahead()).toEqual(['home', 'view', { sheets: 1 }]));
  const openSub = async () => {
    await user.pointer({ keys: '[TouchA]', target: await screen.findByRole('menuitem', { name: 'Run again' }) });
    await waitFor(() => expect(menus()).toHaveLength(2));
    await waitFor(() => expect(ahead()).toEqual(['home', 'view', { sheets: 1 }, { sheets: 2 }]));
  };
  await openSub();
  act(() => history.go(-1));
  await waitFor(() => expect(menus()).toHaveLength(1));
  expect(ahead()).toEqual(['home', 'view', { sheets: 1 }]);
  await openSub();
  await user.pointer({ keys: '[TouchA]', target: screen.getByRole('menuitem', { name: 'With the same model' }) });
  await waitFor(() => expect(menus()).toHaveLength(0));
  await waitFor(() => expect(ahead()).toEqual(['home', 'view', 'next']));
});

test('a menu that its owner refuses to open has no entry', async () => {
  touch();
  const { ahead } = tab();
  const user = withMouse(userEvent.setup());
  render(<main>{choices((_, details) => details.cancel())}</main>);
  await user.click(screen.getByText('Permissions'));
  await act(async () => {});
  expect(screen.queryByRole('menu')).toBeNull();
  expect(history.pushState).not.toHaveBeenCalled();
  expect(ahead()).toEqual(['home', 'view']);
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
