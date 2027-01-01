import { act, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Settings } from '../../src/api';
import { AppProvider } from '../../src/components/common';
import { AccountsPage } from '../../src/components/settings/accounts';
import { BackgroundAIPage } from '../../src/components/settings/background-ai';
import { ModelsPage } from '../../src/components/settings/models';
import * as data from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { checked, fill, off, pickOption, shown, wordsOf } from './render';
import {
  appValue,
  closeSettings,
  lastPatch,
  openPage,
  openSettings,
  pageList,
  pageRow,
  savedSettings,
  setting,
  toPage,
} from './settings-page';

const looks = vi.hoisted(() => ({ fails: false }));
vi.mock('../../src/looks/transit', () => {
  if (looks.fails) throw new Error('offline');
  return {};
});

const finder = async () => (await pageList()).getByRole('searchbox', { name: 'Find a setting' });
const names = (options: HTMLElement[]) => options.map((o) => o.getAttribute('aria-label'));
/** What the service has saved. */
const stored = async () => (await (await fetch('/api/settings')).json()) as Settings;

describe('Find a setting', () => {
  test('Enter opens the first match and empties the field', async () => {
    const { user } = await openSettings();
    const find = await finder();
    await user.type(find, 'theme');
    const first = (await pageList()).getAllByRole('option')[0];
    expect(first.getAttribute('aria-label')).toMatch(/^Appearance Theme/);
    expect(find.getAttribute('aria-activedescendant')).toBe(first.id);
    await user.keyboard('{Enter}');
    await openPage('Appearance');
    expect(find).toHaveProperty('value', '');
    expect((await pageRow('Appearance')).getAttribute('aria-current')).toBe('page');
    expect((await pageRow('Features')).getAttribute('aria-current')).toBeNull();
  });

  test('a choice that is not taken leads to its setting, and nothing changes', async () => {
    const { user } = await openSettings('New threads');
    const list = await pageList();
    const save = vi.spyOn(api, 'updateWebSettings');
    onTestFinished(() => save.mockRestore());
    await fill(user, await finder(), 'ASSISTED');
    const result = list.getByRole('option', { name: /^New threads Approval mode/ });
    expect(result.textContent).toContain('Assisted is an option');
    expect(result.textContent).toContain('Now: Safe');
    await user.keyboard('{Enter}');
    const safe = within(setting('new-threads-mode')).getByRole('radio', { name: 'Safe' });
    await waitFor(() => expect(document.activeElement).toBe(safe));
    expect(checked(safe)).toBe('true');
    expect(save).not.toHaveBeenCalled();
  });

  test('the arrow keys go through the matches, Escape empties the field, and a switch is found without a press on it', async () => {
    const { user } = await openSettings();
    const list = await pageList();
    const find = await finder();
    await fill(user, find, 'merge');
    const matches = list.getAllByRole('option');
    expect(matches.length).toBeGreaterThan(1);
    await user.keyboard('{ArrowUp}');
    expect(find.getAttribute('aria-activedescendant')).toBe(matches.at(-1)?.id);
    await user.keyboard('{ArrowDown}');
    expect(find.getAttribute('aria-activedescendant')).toBe(matches[0].id);
    await user.keyboard('{Escape}');
    expect(list.queryByRole('listbox')).toBeNull();
    expect(await pageRow('Features')).toBeTruthy();
    await fill(user, find, 'merge when green');
    await user.click(list.getByRole('option', { name: /^Features Merge when green/ }));
    const toggle = screen.getByRole('switch', { name: 'Merge when green' });
    await waitFor(() => expect(document.activeElement).toBe(toggle));
    expect(checked(toggle)).toBe('false');
    expect(find).toHaveProperty('value', '');
  });

  test('a field on another page is found, with what it holds', async () => {
    const { user } = await openSettings();
    await fill(user, await finder(), 'branch prefix');
    await user.keyboard('{Enter}');
    const prefix = await screen.findByRole('textbox', { name: 'Branch prefix' });
    await waitFor(() => expect(document.activeElement).toBe(prefix));
    expect(prefix).toHaveProperty('value', 'uam/');
  });

  test('a setting that moved is found by its new words, its old ones and the page it was on', async () => {
    const { user } = await openSettings();
    const list = await pageList();
    const find = await finder();
    for (const [words, place] of [
      ['investigate gitlab', /^Git and pipelines Investigate failed GitLab pipelines/],
      ['automatic investigation', /^Git and pipelines Investigate failed GitLab pipelines/],
      ['github copilot merge when green', /^Features Merge when green/],
      ['pipelines and reviews comments', /^Git and pipelines Review comments/],
      ['models decision', /^Background AI Decision model/],
      ['co-author', /^Git and pipelines Co-author/],
      ['restarting uam', /^Health/],
    ] as const) {
      await user.clear(find);
      await fill(user, find, words);
      expect(list.getAllByRole('option', { name: place }).length, words).toBeGreaterThan(0);
    }
    // The old page alone does not bring them up.
    await user.clear(find);
    await fill(user, find, 'copilot');
    expect(list.queryByRole('option', { name: /Merge when green/ })).toBeNull();
    await user.clear(find);
    await fill(user, find, 'nothing like this');
    expect(list.getByText('No setting matches “nothing like this”.')).toBeTruthy();
    expect(names(list.queryAllByRole('option'))).toEqual([]);
  });
});

test('the list says in words which pages need the owner', async () => {
  await openSettings();
  // The key of the mock's provider is not set, and its Background AI used all 40 calls today.
  const word = async (page: string, title: string) => within(await pageRow(page)).findByTitle(title);
  expect((await word('Background AI', 'Background AI is paused for today')).textContent).toBe('Paused');
  expect((await word('Models', 'API key missing: openrouter')).textContent).toBe('No key');
  expect((await word('Backups', 'This feature is off')).textContent).toBe('Off');
  expect((await pageRow('Conversation')).textContent?.trim()).toBe('Conversation');
});

describe('Default project location', () => {
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Default project location' });
  const row = () => within(setting('default-project-dir'));

  test('is saved as the service writes it, and empty is the home folder', async () => {
    const { user } = await openSettings('Projects and worktrees');
    await fill(user, field(), '/home/user/projects/');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(field().value).toBe('/home/user/projects'));
    expect((await api.listDirs()).path).toBe('/home/user/projects');
    await user.clear(field());
    await user.keyboard('{Enter}');
    await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user'));
  });

  test('a folder from Browse is saved with its press, also one made there', async () => {
    const { user, page } = await openSettings('Projects and worktrees');
    const browse = page.getByRole('button', { name: 'Browse…' });
    await user.click(browse);
    const folders = within(await page.findByRole('listbox', { name: 'Folders' }));
    await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(page.getByRole('button', { name: 'New folder' }));
    await user.type(await page.findByRole('textbox', { name: 'Name of the new folder' }), 'client-work{Enter}');
    expect((await folders.findByRole('option', { name: 'client-work' })).getAttribute('aria-selected')).toBe('true');
    expect(field().value).toBe('');
    await user.click(page.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect(field().value).toBe('/home/user/projects/client-work'));
    await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user/projects/client-work'));
    expect(document.getElementById('default-project-dir-picker')).toBeNull();
    expect(document.activeElement).toBe(browse);
    await user.click(browse);
    await page.findByText('No folders here');
    expect(page.getByRole('button', { name: 'client-work' }).getAttribute('aria-current')).toBe('true');
    await user.keyboard('{Escape}');
    expect(browse.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(browse);
    expect(field().value).toBe('/home/user/projects/client-work');
  });

  test('a name that is not in the first part of the list is asked of the service', async () => {
    const original = api.listDirs;
    // The limit left archive out of the list.
    const list = vi.spyOn(api, 'listDirs').mockImplementation(async (path, hidden, filter) => {
      const listing = await original(path, hidden, filter);
      return filter || !path?.endsWith('/projects')
        ? listing
        : { ...listing, entries: listing.entries.filter((e) => e.name !== 'archive'), truncated: true };
    });
    onTestFinished(() => list.mockRestore());
    const { user, page } = await openSettings('Projects and worktrees');
    await user.click(page.getByRole('button', { name: 'Browse…' }));
    const folders = within(await page.findByRole('listbox', { name: 'Folders' }));
    await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
    expect(await page.findByText('Showing the first 1,000. Type a name to search them all.')).toBeTruthy();
    expect(folders.queryByRole('option', { name: /^archive/ })).toBeNull();
    await user.keyboard('arch');
    expect(await folders.findByRole('option', { name: /^archive/ })).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith('/home/user/projects', false, 'arch');
  });

  test('a folder that is refused says why at its row, and Try again saves it', async () => {
    const { user, page } = await openSettings('Projects and worktrees');
    await user.click(page.getByRole('button', { name: 'Browse…' }));
    const folders = within(await page.findByRole('listbox', { name: 'Folders' }));
    await user.click(await folders.findByRole('option', { name: /^projects/ }));
    const update = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('Folder is no longer available'));
    onTestFinished(() => update.mockRestore());
    await user.click(page.getByRole('button', { name: 'Use this folder' }));
    expect(await row().findByText('Not saved. Folder is no longer available')).toBeTruthy();
    expect(update).toHaveBeenCalledExactlyOnceWith({ default_project_dir: '/home/user/projects' });
    expect((await api.listDirs()).path).toBe('/home/user');
    await user.click(row().getByRole('button', { name: /^Try again/ }));
    await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user/projects'));
  });

  test('a refused path stays in its field', async () => {
    const { user } = await openSettings('Projects and worktrees');
    await fill(user, field(), 'relative/projects');
    await user.keyboard('{Enter}');
    expect(await row().findByText(/must be an absolute path/)).toBeTruthy();
    expect(field().value).toBe('relative/projects');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field());
    expect((await api.listDirs()).path).toBe('/home/user');
  });
});

test('Thread messaging starts on and Undo restores it after a press', async () => {
  const { user } = await openSettings('Features');
  const row = within(setting('thread-messages'));
  const toggle = row.getByRole('switch', { name: 'Thread messaging' });
  expect(checked(toggle)).toBe('true');
  await user.click(toggle);
  await waitFor(async () => expect((await stored()).thread_messages).toBe(false));
  expect(checked(toggle)).toBe('false');
  await user.click(await row.findByRole('button', { name: /^Undo/ }));
  await waitFor(async () => expect((await stored()).thread_messages).toBeUndefined());
  expect(checked(toggle)).toBe('true');
});

describe('Branch prefix', () => {
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Branch prefix' });
  const row = () => within(setting('branch-prefix'));

  test('is saved as the service writes it, keeps a refused text, and empty means no prefix', async () => {
    const { user } = await openSettings('Projects and worktrees');
    expect(field().value).toBe('uam/');
    expect(off(row().getByRole('button', { name: 'Save' }))).toBe(true);
    await user.clear(field());
    await user.type(field(), 'feat{Enter}');
    await waitFor(() => expect(field().value).toBe('feat/'));
    expect((await stored()).branch_prefix).toBe('feat/');
    expect(row().getByText('feat/fix-login')).toBeTruthy();
    await user.clear(field());
    await user.type(field(), 'a..b');
    await user.click(row().getByRole('button', { name: 'Save' }));
    expect(await row().findByText(/^Not saved\. branch_prefix must be/)).toBeTruthy();
    expect(field().value).toBe('a..b');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect((await stored()).branch_prefix).toBe('feat/');
    await user.clear(field());
    await user.keyboard('{Enter}');
    await waitFor(async () => expect((await stored()).branch_prefix).toBe(''));
    expect(field().value).toBe('');
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  test('Undo puts back what was there before', async () => {
    const { user } = await openSettings('Projects and worktrees');
    await user.clear(field());
    await user.type(field(), 'feat{Enter}');
    await user.click(await row().findByRole('button', { name: /^Undo/ }));
    await waitFor(async () => expect((await stored()).branch_prefix).toBeUndefined());
    expect(field().value).toBe('uam/');
  });

  test('what is typed and not saved stays on another page, in a thread and at the next opening', async () => {
    const { user } = await openSettings('Projects and worktrees');
    await user.clear(field());
    await user.type(field(), 'later');
    await toPage(user, 'Conversation');
    await toPage(user, 'Projects and worktrees');
    expect(field().value).toBe('later');
    await closeSettings(user);
    // An update of the page waits as long as the text is not saved.
    expect(document.querySelector('[data-draft]')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await openPage('Projects and worktrees');
    expect(field().value).toBe('later');
    expect((await stored()).branch_prefix).toBeUndefined();
  });
});

describe('Log out', () => {
  test('is on Access, not in the sidebar, and leads to the sign-in', async () => {
    vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    const logout = vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    onTestFinished(() => void vi.restoreAllMocks());
    const { user, page } = await openSettings('Access');
    expect(screen.getAllByRole('button', { name: 'Log out' })).toHaveLength(1);
    await user.click(page.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    expect(logout).toHaveBeenCalledTimes(1);
  });

  test('says on the sign-in page that a change could not be saved', async () => {
    const message = 'This browser is signed out, but UAM could not save the change.';
    vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    vi.spyOn(api, 'logout').mockRejectedValue(new Error(message));
    vi.spyOn(api, 'login').mockResolvedValue(undefined);
    onTestFinished(() => void vi.restoreAllMocks());
    const { user, page } = await openSettings('Access');
    await user.click(page.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(message);
    // A request that ends after the sign-out also leads to the sign-in page.
    const endSession = async () => {
      const late = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}, { status: 401 }));
      await act(async () => {
        await api.listDirs().catch(() => {});
      });
      late.mockRestore();
    };
    await endSession();
    expect(screen.getByRole('alert').textContent).toBe(message);
    await user.type(screen.getByLabelText('Access token', { selector: 'input' }), 'test');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to UAM' })).toBeNull());
    await endSession();
    expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
  });

  test('is not there where the server asks for no sign-in', async () => {
    const { page } = await openSettings('Access');
    expect(page.getByRole('group', { name: 'Trusted domains' })).toBeTruthy();
    expect(page.queryByRole('group', { name: 'Who can open UAM' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
  });
});

test('a page without its data says what it waits for or why, never nothing', () => {
  install();
  const { meta, settings } = data.seed();
  const show = (page: React.ReactNode, over: Parameters<typeof appValue>[0]) =>
    render(<AppProvider value={appValue({ meta, settings, ...over })}>{page}</AppProvider>);
  let view = show(<AccountsPage />, { meta: null });
  expect(screen.getByText('Loading settings…')).toBeTruthy();
  view.unmount();
  const refreshMeta = vi.fn();
  view = show(<AccountsPage />, { meta: null, metaError: 'no route to host', refreshMeta });
  expect(screen.getByText('The model catalog did not load')).toBeTruthy();
  expect(screen.getByText('no route to host')).toBeTruthy();
  screen.getByRole('button', { name: 'Try again' }).click();
  expect(refreshMeta).toHaveBeenCalledOnce();
  view.unmount();
  view = show(<BackgroundAIPage onToday={() => {}} />, { loaded: false });
  expect(screen.getByText('Loading settings…')).toBeTruthy();
  view.unmount();
  show(<ModelsPage />, { meta: { ...meta, providers: [] }, settings: { ...settings, custom_models: [] } });
  expect(screen.getByText('No models are available.')).toBeTruthy();
});

test('Enter while a turn runs: the choice is saved, and the help names the other key', async () => {
  const { user, page } = await openSettings('Conversation');
  const steer = page.getByRole('radio', { name: 'Send now' });
  expect(checked(steer)).toBe('true');
  await user.click(page.getByRole('radio', { name: 'After this turn' }));
  await waitFor(async () => expect((await stored()).send_default).toBe('queue'));
  expect(checked(page.getByRole('radio', { name: 'After this turn' }))).toBe('true');
  expect(page.getByText(/Ctrl\+Enter/)).toBeTruthy();
});

describe('New threads', () => {
  const field = (name: string) => screen.getByRole('combobox', { name });
  const HIDDEN = 'You hid your default model, Claude Haiku 4.5';

  test('shows what a new thread starts with, and saves a change', async () => {
    const { user, page } = await openSettings('New threads');
    expect(shown(field('Model'))).toContain('Claude Haiku 4.5');
    expect(page.getByText('Long context may cost more.')).toBeTruthy();
    await pickOption(user, field('Model'), /GPT-5\.6 Luna/);
    await waitFor(async () => expect((await stored()).task_defaults?.model).toBe('gpt-5.6-luna'));
    expect(shown(field('Model'))).toContain('GPT-5.6 Luna');
  });

  test('a new default model without the saved effort saves Default effort, not the level from before', async () => {
    const { user } = await openSettings('New threads');
    // Extra high is GPT-5.6 Luna's only.
    await pickOption(user, field('Model'), /GPT-5\.6 Luna/);
    await pickOption(user, field('Effort'), 'Extra high');
    await waitFor(async () => expect((await stored()).task_defaults?.effort).toBe('xhigh'));
    const save = vi.spyOn(api, 'updateWebSettings');
    onTestFinished(() => save.mockRestore());
    await pickOption(user, field('Model'), /Claude Haiku 4\.5/);
    await waitFor(async () => expect((await stored()).task_defaults?.model).toBe('claude-haiku-4.5'));
    expect(save.mock.calls).toEqual([
      [{ task_defaults: expect.objectContaining({ model: 'claude-haiku-4.5', effort: '' }) }],
    ]);
    expect(shown(field('Effort'))).toContain('Default');
  });

  test('a hidden default model stays saved: the page names it, and only a choice of the owner replaces it', async () => {
    savedSettings({ hidden_models: { copilot: ['claude-haiku-4.5'] } });
    const saved = data.seed().settings.task_defaults;
    const { user, page } = await openSettings('New threads');
    const save = vi.spyOn(api, 'updateWebSettings');
    onTestFinished(() => save.mockRestore());
    // The page shows the model that takes its place, says why, and holds Effort and Context size.
    expect(shown(field('Model'))).toContain('Fusion');
    expect(page.getByText(HIDDEN)).toBeTruthy();
    expect(page.getByText('New threads start on Fusion until you show it again or choose another model.')).toBeTruthy();
    expect([off(field('Effort')), off(field('Context size'))]).toEqual([true, true]);
    expect(page.getAllByText('Choose a model first.')).toHaveLength(2);
    await user.click(page.getByRole('radio', { name: 'Allow all' }));
    // Only the mode changes: the saved model, effort and context size stay.
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ task_defaults: { ...saved, mode: 'yolo' } }));
    // The model that stands there is no choice of the owner until it is chosen.
    await pickOption(user, field('Model'), 'Fusion');
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({ task_defaults: expect.objectContaining({ model: 'auto' }) }),
    );
    await waitFor(() => expect(page.queryByText(HIDDEN)).toBeNull());
    expect(off(field('Effort'))).toBe(false);
  });

  test('Show it again shows the hidden default model again', async () => {
    savedSettings({ hidden_models: { copilot: ['claude-haiku-4.5'] } });
    const { user, page } = await openSettings('New threads');
    const save = vi.spyOn(api, 'updateWebSettings');
    onTestFinished(() => save.mockRestore());
    await user.click(page.getByRole('button', { name: 'Show it again' }));
    await waitFor(() => expect(page.queryByText(HIDDEN)).toBeNull());
    expect(save.mock.calls).toEqual([[{ hidden_models: { copilot: [] } }]]);
    expect(shown(field('Model'))).toContain('Claude Haiku 4.5');
  });

  test('the compaction threshold is saved, and the default is stored as unset', async () => {
    const { user } = await openSettings('New threads');
    const threshold = () => field('Compact the conversation when its context reaches');
    expect(shown(threshold())).toContain('80% (default)');
    await pickOption(user, threshold(), '60%');
    await waitFor(async () => expect((await stored()).compact_threshold).toBe(60));
    expect(shown(threshold())).toContain('60%');
    await pickOption(user, threshold(), '80% (default)');
    await waitFor(async () => expect((await stored()).compact_threshold).toBeUndefined());
  });

  test('without the model catalog the page says why and keeps the compaction threshold', async () => {
    const meta = vi.spyOn(api, 'meta').mockRejectedValue(new Error('Catalog unavailable'));
    onTestFinished(() => meta.mockRestore());
    const { user, page } = await openSettings('New threads');
    expect(await page.findByText('The model catalog did not load')).toBeTruthy();
    expect(page.queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(shown(field('Compact the conversation when its context reaches'))).toContain('80% (default)');
    meta.mockRestore();
    await user.click(page.getByRole('button', { name: 'Try again' }));
    expect(await page.findByRole('combobox', { name: 'Model' })).toBeTruthy();
  });
});

describe('Appearance', () => {
  test('the look is kept in this browser and shows once its styles are here; one that does not load changes nothing', async () => {
    const { user, page } = await openSettings('Appearance');
    const look = within(page.getByRole('radiogroup', { name: 'Look' }));
    const chosen = () =>
      look
        .getAllByRole('radio')
        .filter((r) => checked(r) === 'true')
        .map(wordsOf)
        .join();
    const root = document.documentElement.dataset;
    expect(chosen()).toBe('Paper');
    looks.fails = true;
    await user.click(look.getByRole('radio', { name: 'Transit' }));
    expect(await within(setting('look')).findByText(/The look did not load/)).toBeTruthy();
    expect([chosen(), root.ndLook ?? 'paper', localStorage.getItem('uam.look')]).toEqual(['Paper', 'paper', null]);
    looks.fails = false;
    await user.click(look.getByRole('radio', { name: 'Transit' }));
    await waitFor(() => expect(root.ndLook).toBe('transit'));
    expect([chosen(), localStorage.getItem('uam.look')]).toEqual(['Transit', 'transit']);
    await waitFor(() => expect(page.queryByText(/The look did not load/)).toBeNull());
    await user.click(look.getByRole('radio', { name: 'Paper' }));
    await waitFor(() => expect(root.ndLook).toBe('paper'));
    expect(localStorage.getItem('uam.look')).toBe('paper');
  });

  test('theme and motion are kept in this browser, and nothing goes to the service', async () => {
    const { user, page } = await openSettings('Appearance');
    const fetched = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetched.mockRestore());
    const theme = within(page.getByRole('radiogroup', { name: 'Theme' }));
    expect(checked(theme.getByRole('radio', { name: 'Match system' }))).toBe('true');
    await user.click(theme.getByRole('radio', { name: 'Dark' }));
    expect(localStorage.getItem('uam.theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(theme.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    const motion = within(page.getByRole('radiogroup', { name: 'Motion' }));
    expect(checked(motion.getByRole('radio', { name: 'Match system' }))).toBe('true');
    await user.click(motion.getByRole('radio', { name: 'Off' }));
    expect(localStorage.getItem('uam.motion')).toBe('off');
    expect(lastPatch(fetched)).toBeUndefined();
  });
});
