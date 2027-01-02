// The list of the pages of Settings: its order, what it says at a page, and the list of a phone.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { SETTINGS_PAGES } from '../../src/components/SettingsNav';
import { MOTION_KEY, MOTION_NOTICED_KEY } from '../../src/lib/motion';
import { renderApp, sidebar } from './render';
import { closeSettings, openPage, openSettings, pageList, pageRow, savedSettings, toPage } from './settings-page';

/** The text a control's aria-describedby points at. */
const description = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');

/** A browser that answers `query` with `matches`, until the test ends. */
function media(query: string, matches: boolean) {
  const original = window.matchMedia.bind(window);
  const spy = vi
    .spyOn(window, 'matchMedia')
    .mockImplementation((asked) =>
      asked === query
        ? ({ matches, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
        : original(asked),
    );
  onTestFinished(() => spy.mockRestore());
}
const reducedMotion = () => media('(prefers-reduced-motion: reduce)', true);
const phone = () => media('(min-width: 821px)', false);
/** The pages that the search finds, by their names. */
const foundPages = async () =>
  (await pageList())
    .queryAllByRole('option', { name: /, page$/ })
    .map((option) => option.getAttribute('aria-label') ?? option.textContent);

test('the pages stand in one order, each with an address; a feature that is off has no page, and its address leads to Features', async () => {
  const { user, unmount } = await openSettings();
  const names = (await pageList()).getAllByRole('link').map((link) => link.textContent.trim());
  expect(names.filter((name) => ['Browser and computer', 'Backups'].includes(name))).toEqual([]);
  // The search does not know it either, only the switch.
  await user.type((await pageList()).getByRole('searchbox', { name: 'Find a setting' }), 'backups');
  expect(await foundPages()).toEqual(['Features, page']);
  unmount();
  const old = renderApp('#settings/backups');
  await openPage('Features');
  await waitFor(() => expect(location.hash).toBe('#settings/features'));
  old.unmount();

  savedSettings({ backups: true, my_browser: true });
  await openSettings();
  const links = (await pageList()).getAllByRole('link');
  expect(links.map((link) => link.getAttribute('href'))).toEqual(SETTINGS_PAGES.map((page) => `#settings/${page.id}`));
  expect(links).toHaveLength(16);
  expect((await pageRow('Features')).getAttribute('aria-current')).toBe('page');
});

test('an address from before leads to the page that has its content now', async () => {
  savedSettings({ my_computer: true });
  for (const [former, name] of [
    ['output-styles', 'New threads'],
    ['providers', 'Models'],
    ['copilot', 'Accounts'],
    ['my-computer', 'Browser and computer'],
    ['uam', 'Health'],
    ['no-such-page', 'Features'],
  ]) {
    const { unmount } = renderApp(`#settings/${former}`);
    await openPage(name);
    await waitFor(() => expect(location.hash).toBe(`#settings/${SETTINGS_PAGES.find((p) => p.label === name)!.id}`));
    unmount();
  }
});

test('the search finds a page by the words of its content and by its old names', async () => {
  const { user } = await openSettings();
  const find = (await pageList()).getByRole('searchbox', { name: 'Find a setting' });
  for (const [words, name] of [
    ['output style', 'New threads'],
    ['simplified technical english', 'New threads'],
    ['custom provider', 'Models'],
    ['webhook', 'Alerts'],
    ['restart uam', 'Health'],
  ]) {
    await user.clear(find);
    await user.type(find, words);
    await waitFor(async () => expect(await foundPages(), words).toContain(`${name}, page`));
  }
});

test('the list is one tab stop, on the open page; the arrow keys, Home and End move in it and open nothing', async () => {
  const { user } = await openSettings('Conversation');
  const rows = (await pageList()).getAllByRole('link');
  const stops = () => rows.filter((row) => row.tabIndex === 0).map((row) => row.textContent.trim());
  await waitFor(() => expect(stops()).toEqual(['Conversation']));
  (await pageRow('Conversation')).focus();
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(await pageRow('Projects and worktrees'));
  await user.keyboard('{ArrowUp}{ArrowUp}');
  expect(document.activeElement).toBe(await pageRow('New threads'));
  await user.keyboard('{End}');
  expect(document.activeElement).toBe(await pageRow('Appearance'));
  await user.keyboard('{Home}');
  expect(document.activeElement).toBe(await pageRow('Features'));
  expect((await pageRow('Conversation')).getAttribute('aria-current')).toBe('page');
});

test('while the system asks for reduced motion, Appearance says it until it was on screen, once', async () => {
  reducedMotion();
  localStorage.setItem(MOTION_KEY, 'on');
  const { user } = renderApp();
  const gear = (await sidebar()).getByRole('button', { name: 'Settings' });
  expect(description(gear)).toContain('Your system asks for reduced motion');
  await user.click(gear);
  const row = await pageRow('Appearance');
  expect(within(row).getByTitle('Your system asks for reduced motion; Motion can match it').textContent).toBe('Motion');
  await toPage(user, 'Appearance');
  await waitFor(() => expect(row.textContent.trim()).toBe('Appearance'));
  expect(localStorage.getItem(MOTION_NOTICED_KEY)).toBe('1');
  // Motion stays on: the word points at the choice, it does not make it.
  expect(localStorage.getItem(MOTION_KEY)).toBe('on');
  await closeSettings(user);
  await waitFor(() =>
    expect(description(screen.getByRole('button', { name: 'Settings' }))).not.toContain('reduced motion'),
  );
});

test('no word about motion without the request of the system, or with Match system chosen', async () => {
  const first = await openSettings();
  expect((await pageRow('Appearance')).textContent.trim()).toBe('Appearance');
  first.unmount();
  localStorage.setItem(MOTION_KEY, 'system');
  reducedMotion();
  await openSettings();
  expect((await pageRow('Appearance')).textContent.trim()).toBe('Appearance');
});

test('a phone shows the list first, each page with its state, then the page, and All settings leads back', async () => {
  phone();
  const { user } = renderApp('#settings/');
  expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
  const conversation = await pageRow('Conversation');
  expect(conversation.textContent).toContain('Enter while running:');
  await user.click(conversation);
  const page = await openPage('Conversation');
  expect(page.getByRole('heading', { level: 1, name: 'Conversation' })).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Settings pages' })).toBeNull();
  const back = page.getByRole('button', { name: 'All settings' });
  expect(document.activeElement).toBe(back);
  await user.click(back);
  // The focus comes back to the row of the page.
  await waitFor(async () => expect(document.activeElement).toBe(await pageRow('Conversation')));
});
