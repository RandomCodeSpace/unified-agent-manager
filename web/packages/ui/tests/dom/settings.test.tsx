import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback, useEffect, useState } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Meta } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { SettingsView } from '../../src/components/Settings';
import { TaskList } from '../../src/components/taskActions';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { fill, renderApp, checked, off, wordsOf } from './render';

const looks = vi.hoisted(() => ({ fails: false }));
vi.mock('../../src/looks/transit', () => {
  if (looks.fails) throw new Error('offline');
  return {};
});

/** The Settings page alone over the mock service: saved settings flow back in, and the catalogs reload as the app reloads them. */
function Settings({ initialMeta }: Readonly<{ initialMeta: Meta }>) {
  const [fixture] = useState(seed);
  const [open, setOpen] = useState(true);
  const [settings, setSettings] = useState(fixture.settings);
  const [meta, setMeta] = useState(initialMeta);
  const refreshMeta = useCallback(() => void api.meta().then(setMeta), []);
  // The app reads the catalogs again when the custom models change.
  const customModels = JSON.stringify(settings.custom_models ?? []);
  useEffect(() => refreshMeta(), [refreshMeta, customModels]);
  const context: AppContextValue = {
    meta,
    metaError: null,
    loaded: true,
    settings,
    dispatch: (a) => {
      if (a.type === 'settings') setSettings(a.settings);
    },
    narrow: false,
    refreshMeta,
  };
  return (
    <AppProvider value={context}>
      <TaskList.Provider value={{ sessions: [], projects: fixture.projects, openTask: () => {} }}>
        {open && <SettingsView onClose={() => setOpen(false)} />}
      </TaskList.Provider>
    </AppProvider>
  );
}

/** Opens Settings on a page of its rail and waits for one of the page's cards (the page's namesake by default); `inApp` opens it in the whole app. */
async function openSettings(page = 'New threads', cardName = page, inApp = false) {
  let rendered;
  if (inApp) rendered = renderApp('#settings');
  else {
    install();
    const initialMeta = await api.meta();
    rendered = { user: userEvent.setup(), ...render(<Settings initialMeta={initialMeta} />) };
  }
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await rendered.user.click(page_(page));
  const card = await section(cardName);
  return { ...rendered, card };
}

/** The Settings rail navigation landmark. */
const settingsRail = () =>
  within(
    document.querySelector<HTMLElement>('nav[aria-label="Settings sections"]') ??
      screen.getByRole('navigation', { name: 'Settings sections' }),
  );

/** A page's button in the Settings rail. */
const page_ = (name: string) => settingsRail().getByRole('button', { name, exact: true });

/** A wide screen (the rail beside the page) until the returned spy is restored. */
function wide() {
  const original = window.matchMedia.bind(window);
  return vi
    .spyOn(window, 'matchMedia')
    .mockImplementation((query) =>
      query === '(min-width: 768px)'
        ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
        : original(query),
    );
}

/** A settings card once its content (not the loading skeleton) is on screen. */
async function section(name: string) {
  const card = await waitFor(() => {
    const found =
      Array.from(document.querySelectorAll<HTMLElement>('section:not([hidden])[aria-labelledby]')).find(
        (s) => document.getElementById(s.getAttribute('aria-labelledby')!)?.textContent?.trim() === name,
      ) ?? screen.getByRole('region', { name });
    expect(found.getAttribute('aria-busy')).toBeNull();
    return found;
  });
  return within(card);
}

describe('settings', () => {
  test('Find a setting marks the first match current, and Enter opens it', async () => {
    const media = wide();
    try {
      const { user } = await openSettings();
      const find = screen.getByRole('searchbox', { name: 'Find a setting' });
      await user.type(find, 'theme');
      await waitFor(() => expect(page_('Appearance & notifications').getAttribute('aria-current')).toBe('page'));
      await user.keyboard('{Enter}');
      expect(find).toHaveProperty('value', '');
      await section('Appearance & notifications');
      expect(page_('Appearance & notifications').getAttribute('aria-current')).toBe('page');
      expect(page_('New threads').getAttribute('aria-current')).toBeNull();
    } finally {
      media.mockRestore();
    }
  });

  test('Find a setting jumps to approval by an unselected option without opening or changing Mode', async () => {
    const { user, card } = await openSettings();
    const find = settingsRail().getByRole('searchbox', { name: 'Find a setting' });
    const mode = card.getByRole('combobox', { name: 'Mode' });
    const save = vi.spyOn(api, 'updateWebSettings');
    const scroll = vi.spyOn(mode, 'scrollIntoView');
    try {
      await fill(user, find, 'approval');
      expect(settingsRail().getByRole('option', { name: /Default approval mode/ })).toBeTruthy();
      await user.clear(find);
      await fill(user, find, 'ASSISTED');
      const result = settingsRail().getByRole('option', { name: /Default approval mode/ });
      expect(result.textContent).toContain('Assisted is an option');
      expect(result.textContent).toContain('Now · Safe');
      expect(find.getAttribute('aria-activedescendant')).toBe(result.id);
      await user.keyboard('{Enter}');
      expect(document.activeElement).toBe(mode);
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
      expect(mode.hasAttribute('data-setting-match')).toBe(true);
      expect(mode.textContent).toContain('Safe');
      expect(mode.getAttribute('aria-expanded')).toBe('false');
      expect(save).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
      scroll.mockRestore();
    }
  });

  test('Find a setting navigates matches and jumps to Merge when green without toggling it', async () => {
    const { user } = await openSettings();
    const rail = settingsRail();
    const find = rail.getByRole('searchbox', { name: 'Find a setting' });
    await fill(user, find, 'merge');
    const matches = rail.getAllByRole('option');
    expect(matches.length).toBeGreaterThan(1);
    await user.keyboard('{ArrowUp}');
    expect(find.getAttribute('aria-activedescendant')).toBe(matches.at(-1)?.id);
    await user.keyboard('{ArrowDown}');
    expect(find.getAttribute('aria-activedescendant')).toBe(matches[0].id);
    await user.keyboard('{Escape}');
    expect(rail.queryByRole('listbox')).toBeNull();
    await fill(user, find, 'merge when green');
    await user.click(rail.getByRole('option', { name: /Threads › Pipelines & reviews.*Merge when green/ }));
    const toggle = screen.getByRole('switch', { name: 'Merge when green' });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.hasAttribute('data-setting-match')).toBe(true);
    expect(checked(toggle)).toBe('false');
    expect(find).toHaveProperty('value', '');
    await user.click(page_('Conversation'));
    expect(toggle.hasAttribute('data-setting-match')).toBe(false);
  });

  test('the rail has no Agent toolkit pages, and Commits & pull requests opens under Threads', async () => {
    const { user } = await openSettings();
    const rail = settingsRail();
    expect(rail.queryByRole('group', { name: 'Agent toolkit' })).toBeNull();
    for (const name of ['Agents', 'Skills', 'Hooks', 'Instructions', 'MCP servers'])
      expect(rail.queryByRole('button', { name, exact: true })).toBeNull();
    const threads = within(rail.getByRole('group', { name: 'Threads' }));
    expect(
      threads
        .getAllByRole('button')
        .slice(-2)
        .map((b) => b.textContent),
    ).toEqual(['Commits & pull requests', 'Pipelines & reviews']);
    await user.click(threads.getByRole('button', { name: 'Commits & pull requests' }));
    expect(await section('Commits & pull requests')).toBeTruthy();
    await fill(user, rail.getByRole('searchbox', { name: 'Find a setting' }), 'co-author');
    expect(rail.getByRole('option', { name: /Threads › Commits & pull requests.*Co-author/ })).toBeTruthy();
  });

  test('the rail is one tab stop on the open page; arrow keys, Home and End move between its pages', async () => {
    const { user } = await openSettings('Conversation', 'Conversation');
    const pages = settingsRail().getAllByRole('button');
    expect(pages.filter((b) => b.tabIndex === 0).map((b) => b.textContent)).toEqual(['Conversation']);
    page_('Conversation').focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(page_('Output styles'));
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(page_('New threads'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(page_('Appearance & notifications'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(page_('Features'));
    // Moving does not open a page; the page last focused keeps the tab stop.
    expect(page_('Conversation').getAttribute('aria-current')).toBe('page');
    expect(pages.filter((b) => b.tabIndex === 0).map((b) => b.textContent)).toEqual(['Features']);
  });

  test('Find a setting finds a setting that moved by its new words, its old ones and the page it was on', async () => {
    const { user } = await openSettings();
    const rail = settingsRail();
    const find = rail.getByRole('searchbox', { name: 'Find a setting' });
    for (const [words, place] of [
      ['investigate gitlab', /Threads › Pipelines & reviews.*Investigate failed GitLab pipelines/],
      ['automatic investigation', /Threads › Pipelines & reviews.*Investigate failed GitLab pipelines/],
      ['github copilot merge when green', /Threads › Pipelines & reviews.*Merge when green/],
      ['pipelines and reviews comments', /Threads › Pipelines & reviews.*Send review comments/],
      ['models decision', /Models & AI › Background AI.*Decision model/],
      ['restarting uam', undefined],
    ] as const) {
      await user.clear(find);
      await fill(user, find, words);
      if (place) expect(rail.getByRole('option', { name: place }), words).toBeTruthy();
      else expect(page_('UAM and access')).toBeTruthy();
    }
    // The old page alone does not bring them up.
    await user.clear(find);
    await fill(user, find, 'copilot');
    expect(rail.queryByRole('option', { name: /Merge when green/ })).toBeNull();
  });

  test('the list of a phone gives each page one short state or none, never what the page is for', async () => {
    const narrow = window.matchMedia.bind(window);
    const media = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === '(min-width: 768px)'
          ? ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : narrow(query),
      );
    onTestFinished(() => media.mockRestore());
    renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await waitFor(() => expect(settingsRail().getByText('Signed in')).toBeTruthy());
    const lines = Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>('[data-settings-page]')].map((row) => [
        row.dataset.settingsPage,
        row.querySelector('[id$="-values"]')?.textContent,
      ]),
    );
    expect(lines).toEqual({
      features: '2 of 10 on',
      'new-tasks': 'Claude Haiku 4.5 · High · Safe',
      composer: 'Enter while running: Send now',
      worktrees: '64 GB free · 16%',
      archived: undefined,
      git: undefined,
      pipelines: '0 of 5 on',
      models: '7 of 7 in the menus',
      'background-ai': 'Utility model: GPT-5 mini',
      providers: 'openrouter · 1 model',
      copilot: 'Signed in',
      gitlab: undefined,
      'output-styles': "Copilot's own",
      uam: 'Running dev-mock',
      health: undefined,
      'session-stats': undefined,
      browser: 'Theme: Match system',
    });
    for (const line of Object.values(lines)) expect((line ?? '').length).toBeLessThanOrEqual(40);
    // A row with nothing to say names nothing as its description.
    expect(page_('GitLab').getAttribute('aria-describedby')).toBeNull();
  });

  test('Find a setting jumps to a field on a page that loads on demand', async () => {
    const { user } = await openSettings();
    const find = settingsRail().getByRole('searchbox', { name: 'Find a setting' });
    await fill(user, find, 'branch prefix');
    await user.keyboard('{Enter}');
    const prefix = await screen.findByRole('textbox', { name: 'Branch prefix' });
    await waitFor(() => expect(document.activeElement).toBe(prefix));
    expect(prefix.hasAttribute('data-setting-match')).toBe(true);
    expect(prefix).toHaveProperty('value', 'uam/');
  });

  test('a page mounts on its first visit and stays mounted after it; Background AI from the start', async () => {
    const media = wide();
    try {
      const { user } = await openSettings();
      expect(document.getElementById('background-ai-title')).not.toBeNull();
      expect(document.getElementById('browser-title')).toBeNull();
      await user.click(page_('Appearance & notifications'));
      await section('Appearance & notifications');
      await user.click(page_('New threads'));
      await section('New threads');
      expect(document.getElementById('browser-title')).not.toBeNull();
    } finally {
      media.mockRestore();
    }
  });

  test('project location saves a normalized path and clearing restores home', async () => {
    const { user, card: folders } = await openSettings('Projects & worktrees', 'Folders');
    const input = folders.getByRole('textbox', { name: 'Default project location' });
    expect(folders.queryByRole('button', { name: 'Save project location' })).toBeNull();
    await fill(user, input, '/home/user/projects/');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(input).toHaveProperty('value', '/home/user/projects'));
    expect((await api.listDirs()).path).toBe('/home/user/projects');
    await user.clear(input);
    await user.keyboard('{Enter}');
    await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user'));
  });

  test('project location saves the chosen folder immediately, including a newly created folder', async () => {
    const { user, card } = await openSettings('Projects & worktrees', 'Folders');
    const input = card.getByRole('textbox', { name: 'Default project location' });
    const browse = card.getByRole('button', { name: 'Browse' });
    await user.click(browse);
    const folders = within(await card.findByRole('listbox', { name: 'Folders' }));
    await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(card.getByRole('button', { name: 'New folder' }));
    await user.type(await card.findByRole('textbox', { name: 'New folder name' }), 'client-work{Enter}');
    expect((await folders.findByRole('option', { name: 'client-work' })).getAttribute('aria-selected')).toBe('true');
    expect(input).toHaveProperty('value', '');
    expect((await api.listDirs()).path).toBe('/home/user');
    await user.click(card.getByRole('button', { name: 'Use this folder' }));
    expect(input).toHaveProperty('value', '/home/user/projects/client-work');
    expect(document.activeElement).toBe(input);
    expect(card.queryByRole('button', { name: 'Save project location' })).toBeNull();
    await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user/projects/client-work'));
    await waitFor(() => expect(document.getElementById('default-project-dir-picker')).toBeNull());
    await user.click(browse);
    await card.findByText('No folders here');
    expect(card.getByRole('button', { name: 'client-work' }).getAttribute('aria-current')).toBe('location');
    await user.keyboard('{Escape}');
    expect(browse.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(browse);
    expect(input).toHaveProperty('value', '/home/user/projects/client-work');
  });

  test('project location: typing a name past the listing cap asks the server and selects the folder', async () => {
    const original = api.listDirs;
    // The cap left archive out of the projects folder's listing.
    const list = vi.spyOn(api, 'listDirs').mockImplementation(async (path, hidden, filter) => {
      const listing = await original(path, hidden, filter);
      return filter || !path?.endsWith('/projects')
        ? listing
        : { ...listing, entries: listing.entries.filter((e) => e.name !== 'archive'), truncated: true };
    });
    try {
      const { user, card } = await openSettings('Projects & worktrees', 'Folders');
      await user.click(card.getByRole('button', { name: 'Browse' }));
      const folders = within(await card.findByRole('listbox', { name: 'Folders' }));
      await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
      expect(await card.findByText('Showing the first 1,000. Filter folders to search them all.')).toBeTruthy();
      expect(folders.queryByRole('option', { name: /^archive/ })).toBeNull();
      await user.keyboard('arch');
      expect(await folders.findByRole('option', { name: /^archive/ })).toBeTruthy();
      expect(list).toHaveBeenLastCalledWith('/home/user/projects', false, 'arch');
      expect(card.getByRole('textbox', { name: 'Filter folders' })).toHaveProperty('value', 'arch');
    } finally {
      list.mockRestore();
    }
  });

  test('project location keeps a refused folder choice for retry without replacing the saved default', async () => {
    const { user, card } = await openSettings('Projects & worktrees', 'Folders');
    const input = card.getByRole('textbox', { name: 'Default project location' });
    await user.click(card.getByRole('button', { name: 'Browse' }));
    const folders = within(await card.findByRole('listbox', { name: 'Folders' }));
    await user.click(await folders.findByRole('option', { name: /^projects/ }));
    const update = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('Folder is no longer available'));
    try {
      await user.click(card.getByRole('button', { name: 'Use this folder' }));
      expect((await screen.findByRole('alert')).textContent).toContain('Folder is no longer available');
      expect(update).toHaveBeenCalledExactlyOnceWith({ default_project_dir: '/home/user/projects' });
      expect(input).toHaveProperty('value', '/home/user/projects');
      expect(document.activeElement).toBe(input);
      expect((await api.listDirs()).path).toBe('/home/user');
      await user.keyboard('{Enter}');
      await waitFor(async () => expect((await api.listDirs()).path).toBe('/home/user/projects'));
    } finally {
      update.mockRestore();
    }
  });

  test('branch prefix saves the normalized prefix, keeps a refused draft, and empty means no prefix', async () => {
    const { user, card } = await openSettings('Projects & worktrees', 'Branches');
    const input = card.getByRole('textbox', { name: 'Branch prefix' });
    expect(input).toHaveProperty('value', 'uam/');
    expect(card.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    await user.clear(input);
    await user.type(input, 'feat{Enter}');
    await waitFor(() => expect(input).toHaveProperty('value', 'feat/'));
    expect((await api.webSettings()).branch_prefix).toBe('feat/');
    expect(card.getByText(/named like feat\/fix-login/)).toBeTruthy();
    await user.clear(input);
    await user.type(input, 'a..b');
    await user.click(card.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('branch_prefix must be');
    expect(input).toHaveProperty('value', 'a..b');
    expect((await api.webSettings()).branch_prefix).toBe('feat/');
    await user.clear(input);
    await user.keyboard('{Enter}');
    await waitFor(async () => expect((await api.webSettings()).branch_prefix).toBe(''));
    expect(input).toHaveProperty('value', '');
  });

  test('a refused save brings its error into view and marks the field: the error takes focus from Save, typing keeps it', async () => {
    const { user, card } = await openSettings('Projects & worktrees', 'Branches');
    const input = card.getByRole('textbox', { name: 'Branch prefix' });
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    try {
      await user.clear(input);
      await user.type(input, 'a..b');
      await user.click(card.getByRole('button', { name: 'Save' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('branch_prefix must be');
      await waitFor(() => expect(document.activeElement?.contains(alert)).toBe(true));
      expect(scrolled.mock.contexts.some((el) => (el as Element).contains(alert))).toBe(true);
      expect(input.getAttribute('aria-invalid')).toBe('true');
      // A changed value is no longer the refused one.
      await user.type(input, 'c');
      expect(input.hasAttribute('aria-invalid')).toBe(false);
      // Enter in the field keeps focus there to retry; the error still comes into view.
      scrolled.mockClear();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
      expect(document.activeElement).toBe(input);
      expect(scrolled.mock.contexts.some((el) => (el as Element).contains(screen.getByRole('alert')))).toBe(true);
      await user.clear(input);
      await user.type(input, 'feat{Enter}');
      await waitFor(() => expect(input).toHaveProperty('value', 'feat/'));
      expect(input.hasAttribute('aria-invalid')).toBe(false);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      scrolled.mockRestore();
    }
  });

  test('a branch prefix refused once and then saved unchanged is no longer marked', async () => {
    const { user, card } = await openSettings('Projects & worktrees', 'Branches');
    const input = card.getByRole('textbox', { name: 'Branch prefix' });
    const update = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('Service unavailable'));
    try {
      await user.clear(input);
      await user.type(input, 'feat{Enter}');
      await waitFor(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
      await user.keyboard('{Enter}');
      await waitFor(() => expect(input).toHaveProperty('value', 'feat/'));
      expect(input.hasAttribute('aria-invalid')).toBe(false);
    } finally {
      update.mockRestore();
    }
  });

  test('project location keeps a refused draft and the previously saved location', async () => {
    const { user, card: folders } = await openSettings('Projects & worktrees', 'Folders');
    const input = folders.getByRole('textbox', { name: 'Default project location' });
    await fill(user, input, 'relative/projects');
    await user.keyboard('{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain('must be an absolute path');
    expect(input).toHaveProperty('value', 'relative/projects');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input);
    expect((await api.listDirs()).path).toBe('/home/user');
  });

  test('Log out lives in UAM and access and returns to sign in', async () => {
    const auth = vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    const logout = vi.spyOn(api, 'logout').mockResolvedValue(undefined);
    try {
      const { user, card: access } = await openSettings('UAM and access', 'Access', true);
      expect(
        within(document.querySelector<HTMLElement>('nav[aria-label="Threads"]')!).queryByRole('button', {
          name: 'Log out',
        }),
      ).toBeNull();
      expect(access.getByRole('button', { name: 'Log out' })).toBeTruthy();
      await user.click(page_('Custom providers'));
      expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
      await user.click(page_('UAM and access'));
      await user.click(screen.getByRole('button', { name: 'Log out' }));
      expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
      expect(logout).toHaveBeenCalledTimes(1);
    } finally {
      auth.mockRestore();
      logout.mockRestore();
    }
  });

  test('Log out shows a save error on the sign-in page', async () => {
    const message = 'This browser is signed out, but UAM could not save the change.';
    const auth = vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
    const logout = vi.spyOn(api, 'logout').mockRejectedValue(new Error(message));
    const login = vi.spyOn(api, 'login').mockResolvedValue(undefined);
    try {
      const { user, card } = await openSettings('UAM and access', 'Access', true);
      await user.click(card.getByRole('button', { name: 'Log out' }));
      expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toBe(message);
      // A request that finishes after logout also takes us to the sign-in page.
      const endSession = async () => {
        const late = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({}, { status: 401 }));
        try {
          await act(async () => {
            await api.listDirs().catch(() => {});
          });
        } finally {
          late.mockRestore();
        }
      };
      await endSession();
      expect(screen.getByRole('alert').textContent).toBe(message);
      await user.type(screen.getByLabelText('Access token'), 'test');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to UAM' })).toBeNull());
      await endSession();
      expect(await screen.findByRole('heading', { name: 'Sign in to UAM' })).toBeTruthy();
      expect(screen.queryByText(message)).toBeNull();
    } finally {
      auth.mockRestore();
      logout.mockRestore();
      login.mockRestore();
    }
  });

  test('UAM and access has no Access section when the server does not require sign in', async () => {
    await openSettings('UAM and access', 'Trusted domains', true);
    expect(screen.queryByRole('region', { name: 'Access', exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
  });

  test('Background AI says which model it uses and why when it moved off the expected one', async () => {
    install();
    const fixture = seed();
    const context: AppContextValue = {
      meta: fixture.meta,
      metaError: null,
      loaded: true,
      settings: fixture.settings,
      dispatch: vi.fn(),
      narrow: false,
      refreshMeta: vi.fn(),
    };
    const note = 'GPT-6 Luna, the cheapest model, is hidden in Settings, so Background AI uses GPT-5 mini.';
    context.meta!.providers.find((p) => p.name === 'copilot')!.utility_note = note;
    render(
      <AppProvider value={context}>
        <SettingsView onClose={() => {}} />
      </AppProvider>,
    );
    await userEvent.setup().click(page_('Background AI'));
    const page = await section('Background AI');
    expect(page.getAllByRole('status').map((s) => s.textContent)).toContain(note);
  });

  test('choosing a Utility model, or None, reloads the providers so the Background AI note follows', async () => {
    install();
    const fixture = seed();
    const context: AppContextValue = {
      meta: fixture.meta,
      metaError: null,
      loaded: true,
      settings: fixture.settings,
      dispatch: vi.fn(),
      narrow: false,
      refreshMeta: vi.fn(),
    };
    render(
      <AppProvider value={context}>
        <SettingsView onClose={() => {}} />
      </AppProvider>,
    );
    const user = userEvent.setup();
    await user.click(page_('Background AI'));
    const utility = await section('Background AI');
    const save = vi.spyOn(api, 'updateWebSettings').mockResolvedValue(context.settings);
    try {
      await user.click(utility.getByRole('combobox', { name: 'GitHub Copilot utility model' }));
      await user.click(await screen.findByRole('option', { name: /^GPT-5 mini/ }));
      await waitFor(() => expect(context.refreshMeta).toHaveBeenCalledTimes(1));
      await user.click(utility.getByRole('combobox', { name: 'GitHub Copilot utility model' }));
      await user.click(await screen.findByRole('option', { name: 'None (no utility AI)' }));
      await waitFor(() => expect(context.refreshMeta).toHaveBeenCalledTimes(2));
      expect(save).toHaveBeenLastCalledWith({ title_model: { copilot: 'none' } });
    } finally {
      save.mockRestore();
    }
  });

  test('a page without its data says what it waits for or why, never nothing', async () => {
    install();
    const fixture = seed();
    const page = (change: Partial<AppContextValue>, focusAccount?: string) => {
      const context: AppContextValue = {
        meta: fixture.meta,
        metaError: null,
        loaded: true,
        settings: fixture.settings,
        dispatch: vi.fn(),
        narrow: false,
        refreshMeta: vi.fn(),
        ...change,
      };
      return render(
        <AppProvider value={context}>
          <SettingsView onClose={() => {}} focusAccount={focusAccount} />
        </AppProvider>,
      );
    };
    const user = userEvent.setup();
    let view = page({ meta: null }, 'copilot');
    expect(screen.getByRole('region', { name: 'GitHub Copilot' }).getAttribute('aria-busy')).toBe('true');
    view.unmount();
    view = page({ meta: null, metaError: 'no route to host' }, 'copilot');
    expect((await section('GitHub Copilot')).getByRole('alert').textContent).toContain('no route to host');
    view.unmount();
    view = page({ loaded: false });
    await user.click(page_('Background AI'));
    expect(screen.getByRole('region', { name: 'Background AI' }).getAttribute('aria-busy')).toBe('true');
    view.unmount();
    // No provider: no account page to open, and no model to show.
    page(
      { meta: { ...fixture.meta!, providers: [] }, settings: { ...fixture.settings, custom_models: [] } },
      'copilot',
    );
    expect(page_('Features').getAttribute('aria-current')).toBe('page');
    await user.click(page_('Models'));
    expect((await section('Models')).getByText('No models are available.')).toBeTruthy();
  });

  async function customModelSettings(change?: (context: AppContextValue) => void) {
    install();
    const fixture = seed();
    const context: AppContextValue = {
      meta: fixture.meta,
      metaError: null,
      loaded: true,
      settings: fixture.settings,
      dispatch: vi.fn(),
      narrow: false,
      refreshMeta: vi.fn(),
    };
    context.settings.custom_models = [
      {
        name: 'ollama',
        base_url: 'https://ollama.com/v1',
        api_key_env: 'UAM_BYOM_OLLAMA',
        model_id: 'deepseek-v4.1-flash',
        display_name: 'DeepSeek V4.1 Flash',
        key_present: true,
      },
    ];
    context
      .meta!.providers.find((p) => p.name === 'copilot')!
      .models.push({ id: 'ollama/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' });
    change?.(context);
    render(
      <AppProvider value={context}>
        <SettingsView onClose={() => {}} />
      </AppProvider>,
    );
    const user = userEvent.setup();
    await user.click(page_('Models'));
    return { user, context, models: await section('Models') };
  }

  test('custom models have their own provider group and keep the Copilot visibility contract', async () => {
    const { user, context, models } = await customModelSettings((context) => {
      context.settings.hidden_models = { copilot: ['old-native-model'], another: ['other-hidden-model'] };
    });
    const custom = within(models.getByRole('group', { name: 'ollama models' }));
    expect(custom.getByText('DeepSeek V4.1 Flash')).toBeTruthy();
    expect(models.getAllByRole('switch', { name: 'Show DeepSeek V4.1 Flash' })).toHaveLength(1);
    expect(
      within(models.getByRole('group', { name: 'GitHub Copilot models' })).queryByText('DeepSeek V4.1 Flash'),
    ).toBeNull();
    const save = vi.spyOn(api, 'updateWebSettings').mockResolvedValue(context.settings);
    try {
      await user.click(custom.getByRole('switch', { name: 'Show DeepSeek V4.1 Flash' }));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith({
          hidden_models: {
            copilot: ['old-native-model', 'ollama/deepseek-v4.1-flash'],
            another: ['other-hidden-model'],
          },
        }),
      );
      expect(context.refreshMeta).toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  test.each(['stale', 'failed'] as const)(
    'configured custom models remain listed, their switch disabled, with a %s catalog and missing credentials',
    async (state) => {
      const { user, context, models } = await customModelSettings((context) => {
        context.settings.custom_models![0].key_present = false;
        context.settings.hidden_models = { copilot: ['ollama/deepseek-v4.1-flash'] };
        if (state === 'failed') {
          context.meta = null;
          context.metaError = 'Catalog unavailable';
        } else {
          const copilot = context.meta!.providers.find((p) => p.name === 'copilot')!;
          copilot.models = copilot.models.filter((m) => m.id !== 'ollama/deepseek-v4.1-flash');
        }
      });
      const custom = within(models.getByRole('group', { name: 'ollama models' }));
      expect(custom.getByText('DeepSeek V4.1 Flash')).toBeTruthy();
      expect(custom.getByText('ollama/deepseek-v4.1-flash · not offered now')).toBeTruthy();
      expect(custom.getByText(/UAM_BYOM_OLLAMA is not set/)).toBeTruthy();
      expect(models.getAllByRole('switch', { name: /Show .*deepseek/i })).toHaveLength(1);
      const visibility = custom.getByRole('switch', { name: 'Show DeepSeek V4.1 Flash' });
      expect(checked(visibility)).toBe('false');
      // Not offered: no live toggle, and the line beside it says why.
      expect(off(visibility)).toBe(true);
      expect(document.getElementById(visibility.getAttribute('aria-describedby')!)?.textContent).toBe(
        'ollama/deepseek-v4.1-flash · not offered now',
      );
      // The stale hidden entry stays removable.
      const save = vi.spyOn(api, 'updateWebSettings').mockResolvedValue(context.settings);
      try {
        await user.click(custom.getByRole('button', { name: 'Remove DeepSeek V4.1 Flash from hidden models' }));
        await waitFor(() => expect(save).toHaveBeenCalledWith({ hidden_models: { copilot: [] } }));
      } finally {
        save.mockRestore();
      }
      if (state === 'failed') expect(models.getByRole('alert').textContent).toContain('Catalog unavailable');
    },
  );

  test('each page shows only its own cards, and says nothing twice', async () => {
    const { user } = await openSettings('Models');
    expect(screen.getByRole('region', { name: 'Models', exact: true })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Decision model' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add provider' })).toBeNull();
    await user.click(page_('Background AI'));
    // Both background models stand together, each with what uses it.
    const background = await section('Background AI');
    expect(background.getByRole('combobox', { name: 'GitHub Copilot utility model' })).toBeTruthy();
    expect(background.getByRole('combobox', { name: 'Decision model' })).toBeTruthy();
    expect(background.getByText(/^Writes titles, suggested replies/)).toBeTruthy();
    expect(background.getByText(/^Checks titles and finished threads/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Models', exact: true })).toBeNull();
    await user.click(page_('GitHub Copilot'));
    const account = within(screen.getByRole('region', { name: 'GitHub Copilot' }));
    expect(account.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('region', { name: /Pipelines/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add provider' })).toBeNull();
    await user.click(page_('Custom providers'));
    expect((await section('Custom providers')).getByRole('button', { name: 'Add provider' })).toBeTruthy();
    await user.click(page_('Appearance & notifications'));
    // The rail's group says This browser; the page does not say it again.
    expect(screen.queryByText(/Saved in this browser/)).toBeNull();
    expect(page_('Appearance & notifications').getAttribute('aria-current')).toBe('page');
  });

  test('Find a setting lists the pages that hold the words, with the way back to each', async () => {
    const { user } = await openSettings();
    const rail = settingsRail();
    await fill(user, rail.getByRole('searchbox', { name: 'Find a setting' }), 'api key');
    expect(rail.queryByRole('button', { name: 'New threads', exact: true })).toBeNull();
    expect((await section('Custom providers')).getByRole('button', { name: 'Add provider' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'New threads' })).toBeNull();
    await user.clear(rail.getByRole('searchbox', { name: 'Find a setting' }));
    await fill(user, rail.getByRole('searchbox', { name: 'Find a setting' }), 'dark theme');
    expect(await section('Appearance & notifications')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /This browser.*Appearance & notifications/ }));
    expect((rail.getByRole('searchbox', { name: 'Find a setting' }) as HTMLInputElement).value).toBe('');
    expect(page_('Appearance & notifications').getAttribute('aria-current')).toBe('page');
    await fill(user, rail.getByRole('searchbox', { name: 'Find a setting' }), 'nothing like this');
    expect(screen.getAllByText('No setting matches “nothing like this”.').length).toBeGreaterThan(0);
    await user.keyboard('{Escape}');
    expect((rail.getByRole('searchbox', { name: 'Find a setting' }) as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
  });

  test('the rail marks the pages that need the user, said in words', async () => {
    await openSettings();
    // The mock's openrouter key is not set, and its Background AI used all 40 calls today.
    await waitFor(() =>
      expect(
        settingsRail().getByRole('button', { name: 'Background AI', description: 'Background AI is paused for today' }),
      ).toBeTruthy(),
    );
    expect(
      settingsRail().getByRole('button', { name: 'Custom providers', description: 'API key missing: openrouter' }),
    ).toBeTruthy();
    expect(settingsRail().getByRole('button', { name: 'Conversation', description: '' })).toBeTruthy();
  });

  test('sections keep an unfinished provider draft when navigating away and back', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    await user.click(models.getByRole('button', { name: 'Add provider' }));
    await fill(user, models.getByRole('textbox', { name: 'Provider name' }), 'draft-provider');
    await user.click(page_('Conversation'));
    expect(screen.queryByRole('region', { name: 'Custom providers', exact: true })).toBeNull();
    expect(page_('Conversation').getAttribute('aria-current')).toBe('page');
    await user.click(page_('Custom providers'));
    expect((models.getByRole('textbox', { name: 'Provider name' }) as HTMLInputElement).value).toBe('draft-provider');
  });

  test('the inline provider form takes focus, cancels on Escape and returns focus to what opened it', async () => {
    const { user, card: providers } = await openSettings('Custom providers');
    const add = providers.getByRole('button', { name: 'Add provider' });
    await user.click(add);
    const name = providers.getByRole('textbox', { name: 'Provider name' }) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(name));
    expect(name.placeholder).toBe('my-provider');
    expect((providers.getByRole('textbox', { name: 'Base URL' }) as HTMLInputElement).placeholder).toBe(
      'https://api.example.com/v1',
    );
    expect(providers.getByText('Save or cancel this form to edit another provider.')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(providers.queryByRole('form', { name: 'Add a provider' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(providers.getByRole('button', { name: 'Add provider' })));
    const edit = providers.getAllByRole('button', { name: 'Edit', exact: true })[0];
    await user.click(edit);
    await user.click(providers.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(edit));
  });

  test('Escape in the inline provider form closes the form, not the Settings dialog around it', async () => {
    const { user, card: providers } = await openSettings('Custom providers', 'Custom providers', true);
    await user.click(providers.getByRole('button', { name: 'Add provider' }));
    const name = providers.getByRole('textbox', { name: 'Provider name' });
    await waitFor(() => expect(document.activeElement).toBe(name));
    await user.keyboard('{Escape}');
    expect(providers.queryByRole('form', { name: 'Add a provider' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(window.location.hash).toBe('#settings');
    await waitFor(() => expect(document.activeElement).toBe(providers.getByRole('button', { name: 'Add provider' })));
  });

  test('models read in name order within each provider', async () => {
    const { card } = await openSettings('Models');
    const copilot = within(card.getByRole('group', { name: 'GitHub Copilot models' }));
    const names = copilot.getAllByRole('switch').map((s) => s.getAttribute('aria-label')!.replace(/^Show /, ''));
    expect(names).toEqual([...names].sort(new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare));
  });

  test('the Enter default switches between steer and queue, saved on the service', async () => {
    const { user, card: composer } = await openSettings('Conversation', 'Conversation');
    const steer = composer.getByRole('radio', { name: 'Send now' });
    expect(checked(steer)).toBe('true');
    await user.click(composer.getByRole('radio', { name: 'After this turn' }));
    await waitFor(() => expect(checked(composer.getByRole('radio', { name: 'After this turn' }))).toBe('true'));
    expect(composer.getByText(/Send now stays on Ctrl\+Enter/)).toBeTruthy();
  });

  test('new tasks start on the defaults shown, and a change is saved', async () => {
    const { user, card: tasks } = await openSettings();
    const model = await tasks.findByRole('combobox', { name: 'Model' });
    expect(model.textContent).toContain('Claude Haiku 4.5');
    expect(tasks.getByText('Long context may cost more.')).toBeTruthy();
    await user.click(model);
    await user.click(await screen.findByRole('option', { name: /GPT-5\.6 Luna/ }));
    await waitFor(() => expect(tasks.getByRole('combobox', { name: 'Model' }).textContent).toContain('GPT-5.6 Luna'));
  });

  test('a new default model without the saved effort saves Default effort, not the level shown when the page opened', async () => {
    const { user, card: tasks } = await openSettings();
    const pick = async (field: string, option: RegExp | string) => {
      await user.click(tasks.getByRole('combobox', { name: field }));
      await user.click(await screen.findByRole('option', { name: option }));
    };
    // The page opened on Claude Haiku 4.5 at High; Extra high is GPT-5.6 Luna's only.
    await pick('Model', /GPT-5\.6 Luna/);
    await pick('Effort', 'Extra high');
    await waitFor(() => expect(tasks.getByRole('combobox', { name: 'Effort' }).textContent).toContain('Extra high'));
    const save = vi.spyOn(api, 'updateWebSettings');
    try {
      await pick('Model', /Claude Haiku 4\.5/);
      await waitFor(() => expect(save).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 100));
      expect(save.mock.calls).toEqual([
        [{ task_defaults: expect.objectContaining({ model: 'claude-haiku-4.5', effort: '' }) }],
      ]);
      expect(tasks.getByRole('combobox', { name: 'Effort' }).textContent).toContain('Default');
    } finally {
      save.mockRestore();
    }
  });

  test('hiding the default model saves no other model, and a change on New threads keeps the saved one', async () => {
    const { user, card: opened } = await openSettings();
    // Lists opened once keep their items mounted, so Base UI sees them change.
    for (const field of ['Model', 'Effort', 'Context size']) {
      await user.click(opened.getByRole('combobox', { name: field }));
      await screen.findAllByRole('option');
      await user.keyboard('{Escape}');
    }
    // The mock service knows no hidden_models setting, so this stands in for the service.
    let stored = seed().settings;
    const save = vi.spyOn(api, 'updateWebSettings').mockImplementation(async (patch) => {
      stored = { ...stored, ...patch } as typeof stored;
      return stored;
    });
    try {
      await user.click(page_('Models'));
      const models = await section('Models');
      await user.click(models.getByRole('switch', { name: 'Show Claude Haiku 4.5' }));
      await waitFor(() => expect(save).toHaveBeenCalledWith({ hidden_models: { copilot: ['claude-haiku-4.5'] } }));
      await new Promise((r) => setTimeout(r, 100));
      expect(save.mock.calls.filter(([patch]) => patch.task_defaults)).toEqual([]);
      await user.click(page_('New threads'));
      const tasks = await section('New threads');
      // The page shows the fallback for a hidden default, says why, and holds Effort and Context size.
      expect(tasks.getByRole('combobox', { name: 'Model' }).textContent).toContain('Fusion');
      expect(
        tasks.getByText(
          'You hid your default model, Claude Haiku 4.5, from the menus. New threads start on Fusion until you show it again or pick another.',
        ),
      ).toBeTruthy();
      for (const field of ['Effort', 'Context size']) {
        expect(off(tasks.getByRole('combobox', { name: field }))).toBe(true);
      }
      expect(tasks.getAllByText('Pick a default model first.')).toHaveLength(2);
      await user.click(tasks.getByRole('combobox', { name: 'Mode' }));
      await user.click(await screen.findByRole('option', { name: 'Allow all' }));
      // Only Mode changes: the saved model, effort and context size stay.
      await waitFor(() =>
        expect(save).toHaveBeenLastCalledWith({ task_defaults: { ...seed().settings.task_defaults, mode: 'yolo' } }),
      );
      // Pick another opens the model list; picking the model shown is the owner's choice, and it is saved.
      await user.click(tasks.getByRole('button', { name: 'Pick another' }));
      await user.click(await screen.findByRole('option', { name: 'Fusion' }));
      await waitFor(() =>
        expect(save).toHaveBeenLastCalledWith({ task_defaults: expect.objectContaining({ model: 'auto' }) }),
      );
      await waitFor(() =>
        expect(
          tasks.queryByText(
            'You hid your default model, Claude Haiku 4.5, from the menus. New threads start on Fusion until you show it again or pick another.',
          ),
        ).toBeNull(),
      );
      expect(off(tasks.getByRole('combobox', { name: 'Effort' }))).toBe(false);
    } finally {
      save.mockRestore();
    }
  });

  test('Show it again on New threads shows the hidden default model again', async () => {
    const { user } = await openSettings();
    let stored = seed().settings;
    const save = vi.spyOn(api, 'updateWebSettings').mockImplementation(async (patch) => {
      stored = { ...stored, ...patch } as typeof stored;
      return stored;
    });
    try {
      await user.click(page_('Models'));
      const models = await section('Models');
      await user.click(models.getByRole('switch', { name: 'Show Claude Haiku 4.5' }));
      await waitFor(() => expect(save).toHaveBeenCalledWith({ hidden_models: { copilot: ['claude-haiku-4.5'] } }));
      await user.click(page_('New threads'));
      const tasks = await section('New threads');
      await user.click(await tasks.findByRole('button', { name: 'Show it again' }));
      await waitFor(() => expect(save).toHaveBeenLastCalledWith({ hidden_models: { copilot: [] } }));
      await waitFor(() =>
        expect(
          tasks.queryByText(
            'You hid your default model, Claude Haiku 4.5, from the menus. New threads start on Fusion until you show it again or pick another.',
          ),
        ).toBeNull(),
      );
      expect(tasks.getByRole('combobox', { name: 'Model' }).textContent).toContain('Claude Haiku 4.5');
      expect(save.mock.calls.filter(([patch]) => patch.task_defaults)).toEqual([]);
    } finally {
      save.mockRestore();
    }
  });

  test('the compaction threshold is saved, and the default is stored as unset', async () => {
    const { user, card: tasks } = await openSettings();
    const stored = async () => (await (await fetch('/api/settings')).json()).compact_threshold;
    const threshold = tasks.getByRole('combobox', { name: 'Compact the conversation when its context reaches' });
    expect(threshold.textContent).toContain('80% (default)');
    await user.click(threshold);
    await user.click(await screen.findByRole('option', { name: '60%' }));
    await waitFor(async () => expect(await stored()).toBe(60));
    expect(
      tasks.getByRole('combobox', { name: 'Compact the conversation when its context reaches' }).textContent,
    ).toContain('60%');
    await user.click(tasks.getByRole('combobox', { name: 'Compact the conversation when its context reaches' }));
    await user.click(await screen.findByRole('option', { name: '80% (default)' }));
    await waitFor(async () => expect(await stored()).toBeUndefined());
  });

  test('without the model catalog, New threads says why with Retry and keeps the compaction threshold', async () => {
    install();
    const fixture = seed();
    const context: AppContextValue = {
      meta: null,
      metaError: 'Catalog unavailable',
      loaded: true,
      settings: fixture.settings,
      dispatch: vi.fn(),
      narrow: false,
      refreshMeta: vi.fn(),
    };
    render(
      <AppProvider value={context}>
        <SettingsView onClose={() => {}} />
      </AppProvider>,
    );
    await userEvent.setup().click(page_('New threads'));
    const tasks = await section('New threads');
    expect(tasks.getByRole('alert').textContent).toContain('Could not load the model catalog: Catalog unavailable');
    await userEvent.setup().click(tasks.getByRole('button', { name: 'Retry' }));
    expect(context.refreshMeta).toHaveBeenCalledTimes(1);
    expect(tasks.queryByRole('combobox', { name: 'Model' })).toBeNull();
    expect(
      tasks.getByRole('combobox', { name: 'Compact the conversation when its context reaches' }).textContent,
    ).toContain('80% (default)');
  });

  test('a setting the service refuses goes back to its old value and says why', async () => {
    const { user, card: models } = await openSettings('Models');
    // The mock service knows no hidden_models setting, so hiding a model is refused.
    await user.click(models.getByRole('switch', { name: 'Show Kimi K3' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not save the setting: unknown setting "hidden_models"',
    );
    await waitFor(() => expect(checked(models.getByRole('switch', { name: 'Show Kimi K3' }))).toBe('true'));
    expect(models.queryByText('Hidden')).toBeNull();
  });

  test('the decision model selector saves an account model and restores the default', async () => {
    const { user, card } = await openSettings('Background AI');
    const picker = card.getByRole('combobox', { name: 'Decision model' });
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: 'GitHub Copilot · Large' }));
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBe('copilot/large'));
    await user.click(picker);
    await user.click(await screen.findByRole('option', { name: /Account default/ }));
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBeFalsy());
  });

  test('a custom decision model can be tested before saving and selected without offering it in chat', async () => {
    const { user, card } = await openSettings('Custom providers');
    await user.click(card.getByRole('button', { name: 'Add provider' }));
    const form = within(card.getByRole('form', { name: 'Add a provider' }));
    await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'local');
    await fill(user, form.getByRole('textbox', { name: 'Base URL' }), 'https://test.example/v1');
    await fill(user, form.getByLabelText('API key', { selector: '[type="password"]' }), 'fixture-key');
    await user.click(form.getByRole('button', { name: 'Load models' }));
    await user.click(await form.findByRole('checkbox', { name: 'gemma3:27b' }));
    await user.click(form.getByRole('combobox', { name: 'Role for gemma3:27b' }));
    await user.click(await screen.findByRole('option', { name: 'Decision only' }));
    expect(form.queryByText('Reasoning effort')).toBeNull();
    const probe = vi.spyOn(api, 'testDecisionModel').mockRejectedValueOnce(new Error('Wrong decision'));
    const button = form.getByRole('button', { name: 'Test decision for gemma3:27b' });
    const decisionAPI = form.getByRole('combobox', { name: 'Decision API for gemma3:27b' });
    expect(decisionAPI.textContent).toContain('/systemone');
    await user.click(decisionAPI);
    await user.click(await screen.findByRole('option', { name: /Chat Completions/ }));
    await user.click(button);
    expect((await form.findByRole('alert')).textContent).toContain('Wrong decision');
    expect(probe).toHaveBeenLastCalledWith(expect.objectContaining({ system_one: false }));
    await user.click(decisionAPI);
    await user.click(await screen.findByRole('option', { name: /System One/ }));
    expect(form.queryByRole('alert')).toBeNull();
    await user.click(button);
    expect(await form.findByText('Decision test passed.')).toBeTruthy();
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ model_id: 'gemma3:27b', base_url: 'https://test.example/v1', system_one: true }),
    );
    expect((await api.webSettings()).custom_models?.some((m) => m.name === 'local')).toBe(false);
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    const saved = within(await card.findByRole('region', { name: 'local models' }));
    await user.click(saved.getByRole('button', { name: 'Edit', exact: true }));
    expect(card.getByRole('combobox', { name: 'Decision API for gemma3:27b' }).textContent).toContain('/systemone');
    await user.click(card.getByRole('button', { name: 'Cancel' }));
    expect((await api.webSettings()).custom_models?.find((m) => m.name === 'local')?.system_one).toBe(true);
    expect((await api.meta()).providers[0].models.some((m) => m.id === 'local/gemma3:27b')).toBe(false);
    await user.click(page_('Background AI'));
    const background = await section('Background AI');
    await user.click(background.getByRole('combobox', { name: 'Decision model' }));
    await user.click(await screen.findByRole('option', { name: 'local · gemma3:27b' }));
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBe('custom:local/gemma3:27b'));
  });

  test('a custom Responses model offers only its selected reasoning levels and can return to Default', async () => {
    const { user, card } = await openSettings('Custom providers');
    await user.click(card.getByRole('button', { name: 'Add provider' }));
    const form = within(card.getByRole('form', { name: 'Add a provider' }));
    await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'direct');
    await fill(user, form.getByRole('textbox', { name: 'Base URL' }), 'https://test.example/v1');
    await fill(user, form.getByLabelText('API key', { selector: '[type="password"]' }), 'fixture-key');
    await user.click(form.getByRole('combobox', { name: 'Chat API' }));
    await user.click(await screen.findByRole('option', { name: 'Responses' }));
    await fill(user, form.getByRole('textbox', { name: 'Add a model ID the endpoint does not list' }), 'think');
    await user.click(form.getByRole('button', { name: 'Add ID' }));
    await user.click(form.getByText('Reasoning effort'));
    const levels = within(form.getByRole('group', { name: 'Reasoning effort for think' }));
    await user.click(levels.getByRole('checkbox', { name: 'Extra high' }));
    await user.click(levels.getByRole('checkbox', { name: 'Low' }));
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    const saved = within(await card.findByRole('region', { name: 'direct models' }));
    const model = async () => (await api.meta()).providers[0].models.find((m) => m.id === 'direct/think');
    expect((await model())?.efforts).toEqual(['low', 'xhigh']);
    await user.click(saved.getByRole('button', { name: 'Edit', exact: true }));
    const edit = within(card.getByRole('form', { name: 'Edit provider direct' }));
    expect(edit.getByRole('combobox', { name: 'Chat API' }).textContent).toContain('Responses');
    await user.click(edit.getByText('Reasoning effort'));
    for (const name of ['Low', 'Extra high']) {
      const checkbox = edit.getByRole('checkbox', { name });
      expect(checked(checkbox)).toBe('true');
      await user.click(checkbox);
    }
    await user.click(edit.getByRole('button', { name: 'Save provider' }));
    await waitFor(async () => expect((await model())?.efforts).toEqual([]));
  });

  test('custom providers load their model list and save the chosen ones', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    expect(models.getByRole('region', { name: 'openrouter models' })).toBeTruthy();
    expect(models.getByText("UAM_BYOM_OPENROUTER is not set in the service's environment")).toBeTruthy();
    await user.click(models.getByRole('button', { name: 'Add provider' }));
    const form = within(models.getByRole('form', { name: 'Add a provider' }));
    await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'ollama');
    await fill(user, form.getByRole('textbox', { name: 'Base URL' }), 'https://ollama.com/v1');
    await user.click(form.getByRole('radio', { name: 'Environment variable' }));
    await fill(user, form.getByRole('textbox', { name: 'API key variable' }), 'OLLAMA_KEY');
    await user.click(form.getByRole('button', { name: 'Load models' }));
    expect((await form.findByRole('alert')).textContent).toMatch(/API key variable must be named UAM_BYOM_<NAME>/);
    const key = form.getByRole('textbox', { name: 'API key variable' });
    await user.clear(key);
    await fill(user, key, 'UAM_BYOM_OLLAMA');
    await user.click(form.getByRole('button', { name: 'Load models' }));
    const list = within(await form.findByRole('group', { name: 'Models to offer' }));
    await fill(user, form.getByRole('searchbox', { name: 'Search models' }), 'gpt-oss');
    await waitFor(() => expect(list.getAllByRole('checkbox', { name: /^gpt-oss/ })).toHaveLength(2));
    await user.click(form.getByRole('button', { name: 'Select all' }));
    expect(form.getByText('2 selected')).toBeTruthy();
    await user.clear(form.getByRole('searchbox', { name: 'Search models' }));
    expect(off(list.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }))).toBe(true);
    await user.click(list.getByRole('checkbox', { name: 'gemma3:27b' }));
    await user.click(list.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }));
    await fill(user, form.getByRole('textbox', { name: 'Add a model ID the endpoint does not list' }), 'llama4:scout');
    await user.click(form.getByRole('button', { name: 'Add ID' }));
    await user.click(list.getByRole('checkbox', { name: 'Enable vision for llama4:scout' }));
    expect(form.getByText('4 selected')).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    const saved = within(await models.findByRole('region', { name: 'ollama models' }));
    expect(saved.getByText('llama4:scout')).toBeTruthy();
    expect(saved.getByText('gpt-oss:120b')).toBeTruthy();
    const offered = (await api.webSettings()).custom_models!.filter((m) => m.name === 'ollama');
    expect(offered.filter((m) => m.vision).map((m) => m.model_id)).toEqual(['gemma3:27b', 'llama4:scout']);
    expect((await api.meta()).providers[0].models.find((m) => m.id === 'ollama/gemma3:27b')?.media).toEqual({
      images: true,
      pdf: false,
    });

    await user.click(saved.getByRole('button', { name: 'Edit', exact: true }));
    const edit = within(models.getByRole('form', { name: 'Edit provider ollama' }));
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }))).toBe('true');
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for gpt-oss:120b' }))).toBe('false');
    await user.click(edit.getByRole('button', { name: 'Load models' }));
    await waitFor(() => expect(edit.getByRole('button', { name: 'Load models' }).hasAttribute('disabled')).toBe(false));
    expect(checked(edit.getByRole('checkbox', { name: 'Enable vision for llama4:scout' }))).toBe('true');
    await user.click(edit.getByRole('checkbox', { name: 'Enable vision for gemma3:27b' }));
    await user.click(edit.getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(models.queryByRole('form')).toBeNull());
    expect((await api.webSettings()).custom_models!.filter((m) => m.vision).map((m) => m.model_id)).toEqual([
      'llama4:scout',
    ]);
    expect((await api.meta()).providers[0].models.find((m) => m.id === 'ollama/gemma3:27b')?.media).toEqual({
      images: false,
      pdf: false,
    });
  });

  test('a refused provider save brings its error into view and focus, and keeps the form', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    await user.click(models.getByRole('button', { name: 'Add provider' }));
    const form = within(models.getByRole('form', { name: 'Add a provider' }));
    await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'direct');
    await fill(user, form.getByRole('textbox', { name: 'Base URL' }), 'https://llm.example/v1');
    await fill(user, form.getByLabelText('API key', { selector: '[type="password"]' }), 'fixture-only-secret');
    await fill(user, form.getByRole('textbox', { name: 'Add a model ID the endpoint does not list' }), 'm1');
    await user.click(form.getByRole('button', { name: 'Add ID' }));
    const update = vi.spyOn(api, 'updateWebSettings').mockRejectedValueOnce(new Error('base URL must not hold a user'));
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    try {
      await user.click(form.getByRole('button', { name: 'Save provider' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('Could not save the custom models: base URL must not hold a user');
      await waitFor(() => expect(document.activeElement?.contains(alert)).toBe(true));
      expect(scrolled.mock.contexts.some((el) => (el as Element).contains(alert))).toBe(true);
      expect(models.getByRole('form', { name: 'Add a provider' })).toBeTruthy();
    } finally {
      update.mockRestore();
      scrolled.mockRestore();
    }
  });

  test('custom providers accept a direct key, keep it private on edit, and can switch to an environment variable', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    await user.click(models.getByRole('button', { name: 'Add provider' }));
    let form = within(models.getByRole('form', { name: 'Add a provider' }));
    await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'direct');
    await fill(user, form.getByRole('textbox', { name: 'Base URL' }), 'https://llm.example/v1');
    const key = form.getByLabelText('API key', { selector: '[type="password"]' }) as HTMLInputElement;
    expect(key.type).toBe('password');
    await fill(user, key, 'fixture-only-secret');
    await user.click(form.getByRole('button', { name: 'Load models' }));
    await user.click(await form.findByRole('checkbox', { name: 'gpt-oss:120b' }));
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    let saved = within(await models.findByRole('region', { name: 'direct models' }));
    expect(saved.getByText('API key saved')).toBeTruthy();
    expect(JSON.stringify(await api.webSettings())).not.toContain('fixture-only-secret');
    await user.click(saved.getByRole('button', { name: 'Edit', exact: true }));
    form = within(models.getByRole('form', { name: 'Edit provider direct' }));
    expect((form.getByLabelText('API key', { selector: '[type="password"]' }) as HTMLInputElement).value).toBe('');
    expect((form.getByLabelText('API key', { selector: '[type="password"]' }) as HTMLInputElement).required).toBe(
      false,
    );
    await user.click(form.getByRole('button', { name: 'Load models' }));
    await waitFor(() => expect(form.getByRole('button', { name: 'Load models' }).hasAttribute('disabled')).toBe(false));
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(models.queryByRole('form')).toBeNull());
    saved = within(models.getByRole('region', { name: 'direct models' }));
    expect(saved.getByText('API key saved')).toBeTruthy();
    await user.click(saved.getByRole('button', { name: 'Edit', exact: true }));
    form = within(models.getByRole('form', { name: 'Edit provider direct' }));
    await user.click(form.getByRole('radio', { name: 'Environment variable' }));
    expect(form.queryByLabelText('API key', { selector: '[type="password"]' })).toBeNull();
    await fill(user, form.getByRole('textbox', { name: 'API key variable' }), 'UAM_BYOM_DIRECT');
    await user.click(form.getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(models.queryByRole('form')).toBeNull());
    expect(models.getByText("UAM_BYOM_DIRECT is not set in the service's environment")).toBeTruthy();
  });

  test('removing a custom provider is confirmed first', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    await user.click(models.getByRole('button', { name: 'Remove provider openrouter' }));
    let confirm = await screen.findByRole('alertdialog', { name: 'Remove provider openrouter?' });
    expect(within(confirm).getByText(/Its one model leaves the model menus\./)).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(models.getByRole('region', { name: 'openrouter models' })).toBeTruthy();
    await user.click(models.getByRole('button', { name: 'Remove provider openrouter' }));
    confirm = await screen.findByRole('alertdialog', { name: 'Remove provider openrouter?' });
    await user.click(within(confirm).getByRole('button', { name: 'Remove provider' }));
    await waitFor(() => expect(models.queryByRole('region', { name: 'openrouter models' })).toBeNull());
  });

  test.each(['deselect', 'rename'])('provider edits confirm removed model IDs before saving: %s', async (action) => {
    const { user, card: providers } = await openSettings('Custom providers');
    await user.click(
      within(providers.getByRole('region', { name: 'openrouter models' })).getByRole('button', { name: 'Edit' }),
    );
    const form = within(providers.getByRole('form', { name: 'Edit provider openrouter' }));
    const before = (await api.webSettings()).custom_models!;
    if (action === 'deselect') await user.click(form.getByRole('button', { name: 'None' }));
    else {
      await user.clear(form.getByRole('textbox', { name: 'Provider name' }));
      await fill(user, form.getByRole('textbox', { name: 'Provider name' }), 'renamed');
    }
    const save = vi.spyOn(api, 'updateWebSettings');
    try {
      await user.click(form.getByRole('button', { name: 'Save provider' }));
      let dialog = within(await screen.findByRole('alertdialog', { name: 'Remove models from this provider?' }));
      expect(dialog.getByText(`${before[0].name}/${before[0].model_id}`)).toBeTruthy();
      expect(save).not.toHaveBeenCalled();
      await user.click(dialog.getByRole('button', { name: 'Cancel' }));
      expect(save).not.toHaveBeenCalled();
      expect((await api.webSettings()).custom_models).toEqual(before);
      expect(form.getByText(action === 'deselect' ? '0 selected' : '1 selected')).toBeTruthy();
      await user.click(form.getByRole('button', { name: 'Save provider' }));
      dialog = within(await screen.findByRole('alertdialog', { name: 'Remove models from this provider?' }));
      await user.click(dialog.getByRole('button', { name: 'Save and remove models' }));
      await waitFor(() => expect(providers.queryByRole('form')).toBeNull());
      expect(save).toHaveBeenCalledTimes(1);
      expect(((await api.webSettings()).custom_models ?? []).some((model) => model.name === 'openrouter')).toBe(false);
    } finally {
      save.mockRestore();
    }
  });

  test('editing a provider keeps its saved models selected', async () => {
    const { user, card: models } = await openSettings('Custom providers');
    await user.click(
      within(models.getByRole('region', { name: 'openrouter models' })).getByRole('button', { name: 'Edit' }),
    );
    const form = within(models.getByRole('form', { name: 'Edit provider openrouter' }));
    expect(form.getByText('1 selected')).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'None' }));
    expect(form.getByText('0 selected')).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Cancel' }));
    expect(models.queryByRole('form')).toBeNull();
  });

  test('the look is kept in this browser and shows once its styles are here; one that does not load changes nothing', async () => {
    const { user, card: browser } = await openSettings('Appearance & notifications');
    const look = within(browser.getByRole('radiogroup', { name: 'Look' }));
    const chosen = () =>
      look
        .getAllByRole('radio')
        .filter((r) => checked(r) === 'true')
        .map(wordsOf)
        .join();
    const page = document.documentElement.dataset;
    expect(chosen()).toBe('Paper');
    looks.fails = true;
    await user.click(look.getByRole('radio', { name: 'Transit' }));
    expect((await browser.findByRole('alert')).textContent).toMatch(/^The look did not load/);
    expect([chosen(), page.ndLook ?? 'paper', localStorage.getItem('uam.look')]).toEqual(['Paper', 'paper', null]);
    looks.fails = false;
    await user.click(look.getByRole('radio', { name: 'Transit' }));
    await waitFor(() => expect(page.ndLook).toBe('transit'));
    expect([chosen(), localStorage.getItem('uam.look')]).toEqual(['Transit', 'transit']);
    expect(browser.queryByRole('alert')).toBeNull();
    await user.click(look.getByRole('radio', { name: 'Paper' }));
    await waitFor(() => expect(page.ndLook).toBe('paper'));
    expect(localStorage.getItem('uam.look')).toBe('paper');
  });

  test("the terminal switch and this browser's theme and motion without an activity selector", async () => {
    const { user, card: features } = await openSettings('Features');
    const terminal = features.getByRole('switch', { name: 'Terminal' });
    expect(document.getElementById(terminal.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /^High risk: anyone signed in can run shell commands on this machine/,
    );
    await user.click(terminal);
    await waitFor(() => expect(checked(terminal)).toBe('false'));
    expect(screen.queryByRole('switch', { name: 'Terminal', hidden: true })).toBe(terminal);
    await user.click(page_('Appearance & notifications'));
    const browser = await section('Appearance & notifications');
    const theme = within(browser.getByRole('radiogroup', { name: 'Theme' }));
    expect(checked(theme.getByRole('radio', { name: 'Match system' }))).toBe('true');
    await user.click(theme.getByRole('radio', { name: 'Dark' }));
    expect(localStorage.getItem('uam.theme')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(theme.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    await user.click(
      within(browser.getByRole('radiogroup', { name: 'Motion' })).getByRole('radio', { name: 'Match system' }),
    );
    expect(localStorage.getItem('uam.motion')).toBe('system');
    expect(browser.queryByRole('radiogroup', { name: 'Activity' })).toBeNull();
    expect(browser.queryByRole('radio', { name: 'Detailed' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull());
  });
});
