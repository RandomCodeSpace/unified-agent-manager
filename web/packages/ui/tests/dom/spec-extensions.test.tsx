// Spec Kit extensions (r7 A, r8 A): the list in Settings → SDD with its Project filter, Install in…, the install and
// remove confirmations, the Feature panel's footer and the Project settings row, driven through the mock's extensions
// routes (src/mock/spec-extensions.ts).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type SpecExtensionResult, type SpecExtensions } from '../../src/api';
import { openMenu, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** A promise and the functions that settle it, for an answer the test gives later. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Settings → SDD under `?mock&spec=<scenario>`, with the extensions list read. */
async function openSdd(scenario = 'extensions') {
  history.replaceState(null, '', `/?spec=${scenario}#settings`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  // The first test of a file loads the Settings view's code cold, which a loaded runner can take seconds over.
  await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
  await rendered.user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
  await screen.findByRole('heading', { name: 'SDD' });
  return rendered;
}

const list = async () => within(await screen.findByRole('list', { name: 'Spec Kit extensions' }));
const ext = async (name: string) => within((await list()).getByRole('listitem', { name }));
const names = async () => (await list()).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'));
const filters = () => within(screen.getByRole('group', { name: 'Filter extensions' }));

/** Picks a Project in the list's Project menu. */
async function pickProject(user: ReturnType<typeof renderApp>['user'], current: RegExp, name: RegExp) {
  const menu = await openMenu(user, current);
  await user.click(menu.getByRole('menuitemradio', { name }));
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
}

describe('Settings → SDD → Spec Kit extensions', () => {
  test('lists the built-in ones and the org catalogs’ with their source, effect and Projects; filters and search', async () => {
    const { user } = await openSdd();
    expect(
      await screen.findByRole('heading', { name: 'Spec Kit extensions Built-in and from your org catalogs' }),
    ).toBeTruthy();
    expect(await names()).toEqual([
      'Corp API Standards',
      'Corp Jira Sync',
      'Corp Security Review',
      'Corp Release Notes',
      'Bug Triage Workflow',
      'Git Branching Workflow',
      'Idea Assessment Pipeline',
    ]);
    const jira = await ext('Corp Jira Sync');
    expect(jira.getByText('0.9.2 · Developer Experience')).toBeTruthy();
    expect(jira.getByText('Links each feature to its Jira epic and keeps task status in step.')).toBeTruthy();
    expect(jira.getByText('platform')).toBeTruthy();
    expect(jira.getByText('read-write')).toBeTruthy();
    expect(jira.getByText('integration')).toBeTruthy();
    expect(jira.getByText('Installed in unified-agent-manager, notes-site')).toBeTruthy();
    expect(jira.getByRole('button', { name: 'Install Corp Jira Sync in…' })).toBeTruthy();
    expect((await ext('Git Branching Workflow')).getByText('Built-in')).toBeTruthy();
    // A catalog without install_allowed: search only, with its repository and no Install.
    const notes = await ext('Corp Release Notes');
    expect(notes.getByText('Search only')).toBeTruthy();
    expect(notes.getByRole('link', { name: 'Repository of Corp Release Notes' }).getAttribute('href')).toBe(
      'https://git.corp.example/spec-kit/corp-relnotes',
    );
    expect(notes.queryByRole('button')).toBeNull();

    expect(
      filters()
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All', 'Built-in', 'platform', 'security', 'process', 'integration', 'docs', 'core', 'read-only']);
    await user.click(filters().getByRole('button', { name: 'Built-in' }));
    expect(await names()).toEqual(['Bug Triage Workflow', 'Git Branching Workflow', 'Idea Assessment Pipeline']);
    await user.click(filters().getByRole('button', { name: 'security' }));
    expect(await names()).toEqual(['Corp Release Notes']);
    await user.click(filters().getByRole('button', { name: 'read-only' }));
    expect(await names()).toEqual(['Corp API Standards', 'Corp Release Notes']);
    await user.click(filters().getByRole('button', { name: 'integration' }));
    expect(await names()).toEqual(['Corp Jira Sync']);
    // The pressed chip again shows all.
    await user.click(filters().getByRole('button', { name: 'integration' }));
    expect(filters().getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    await user.type(screen.getByRole('searchbox', { name: 'Search extensions' }), 'triage');
    expect(await names()).toEqual(['Bug Triage Workflow']);
    await user.type(screen.getByRole('searchbox', { name: 'Search extensions' }), 'nothing like it');
    expect(screen.getByText('No extensions match.')).toBeTruthy();
  });

  test('Install in… lists the Projects, asks first, and installs with Spec Kit’s command', async () => {
    const change = vi.spyOn(api, 'changeSpecExtension');
    const read = vi.spyOn(api, 'specExtensions');
    const { user } = await openSdd();
    const menu = await openMenu(user, 'Install Corp Security Review in…');
    expect(menu.getByText('Install Corp Security Review in')).toBeTruthy();
    const items = menu.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'unified-agent-managerInstalled',
      'dotfilesno Spec Kit',
      'notes-site',
    ]);
    expect(items[0].getAttribute('aria-disabled')).toBe('true');
    expect(items[1].getAttribute('aria-disabled')).toBe('true');
    await user.click(items[2]);
    const dialog = within(await screen.findByRole('dialog', { name: /Install Corp Security Review in notes-site/ }));
    expect(dialog.getByText('read-write')).toBeTruthy();
    expect(dialog.getByText('specify extension add corp-secreview --version 2.3.0')).toBeTruthy();
    expect(dialog.getByText('https://git.corp.example/eng/spec-kit/platform-catalog.json')).toBeTruthy();
    expect(dialog.getByText(/platform catalog/)).toBeTruthy();
    expect(dialog.getByText('2 commands, 1 hook')).toBeTruthy();
    expect(
      dialog.getByText(
        "An extension's scripts and hooks run in this Project's Threads. Install only what your team trusts.",
      ),
    ).toBeTruthy();
    expect(dialog.getByText('Not committed. Review it in Changes.')).toBeTruthy();
    // Cancel changes nothing.
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install Corp/ })).toBeNull());
    expect(change).not.toHaveBeenCalled();

    await user.click(
      (await openMenu(user, 'Install Corp Security Review in…')).getByRole('menuitem', { name: 'notes-site' }),
    );
    const again = within(await screen.findByRole('dialog', { name: /Install Corp Security Review in notes-site/ }));
    await user.click(again.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install Corp/ })).toBeNull());
    expect(change).toHaveBeenCalledWith('p3', {
      action: 'install',
      id: 'corp-secreview',
      version: '2.3.0',
      source: 'platform',
    });
    expect(
      await (await ext('Corp Security Review')).findByText('Installed in unified-agent-manager, notes-site'),
    ).toBeTruthy();
    // The answer's spec state updates the list: it is not read again, and the Project menu counts it.
    expect(read).toHaveBeenCalledTimes(1);
    const projects = await openMenu(user, /^Project: All/);
    expect(projects.getByRole('menuitemradio', { name: /notes-site/ }).textContent).toBe('notes-site2 installed');
  });

  test('a picked Project: Installed and Not installed, Remove keeps the config, and a failed install shows why', async () => {
    const change = vi.spyOn(api, 'changeSpecExtension');
    const { user } = await openSdd();
    await list();
    await pickProject(user, /^Project: All/, /unified-agent-manager/);
    await screen.findByRole('button', { name: 'Project: unified-agent-manager' });
    // Installed ones first; no Projects line, no Install in….
    expect(await names()).toEqual([
      'Corp Jira Sync',
      'Corp Security Review',
      'Git Branching Workflow',
      'Corp API Standards',
      'Corp Release Notes',
      'Bug Triage Workflow',
      'Idea Assessment Pipeline',
    ]);
    expect(screen.queryByText(/^Installed in /)).toBeNull();
    expect(
      filters()
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All', 'Installed (3)', 'Not installed (4)', 'Built-in', 'platform', 'security']);
    await user.click(filters().getByRole('button', { name: 'Installed (3)' }));
    expect(await names()).toEqual(['Corp Jira Sync', 'Corp Security Review', 'Git Branching Workflow']);
    await user.click(filters().getByRole('button', { name: 'Built-in' }));
    expect(await names()).toEqual(['Git Branching Workflow']);
    await user.click(filters().getByRole('button', { name: 'Built-in' }));
    await user.click(filters().getByRole('button', { name: 'Not installed (4)' }));
    expect(await names()).toEqual([
      'Corp API Standards',
      'Corp Release Notes',
      'Bug Triage Workflow',
      'Idea Assessment Pipeline',
    ]);
    await user.click(filters().getByRole('button', { name: 'All' }));

    const git = await ext('Git Branching Workflow');
    expect(git.getByText('Installed')).toBeTruthy();
    await user.click(git.getByRole('button', { name: 'Remove Git Branching Workflow' }));
    const remove = within(
      await screen.findByRole('dialog', { name: /Remove Git Branching Workflow from unified-agent-manager/ }),
    );
    expect(remove.getByText('specify extension remove git --force --keep-config')).toBeTruthy();
    expect(remove.getByText('Built-in')).toBeTruthy();
    expect(remove.getByText('Keeps its config files.')).toBeTruthy();
    expect(remove.queryByText(/Install only what your team trusts/)).toBeNull();
    await user.click(remove.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Remove Git/ })).toBeNull());
    expect(change).toHaveBeenCalledWith('p1', { action: 'remove', id: 'git', version: '1.0.11', source: 'builtin' });
    expect(
      await (await ext('Git Branching Workflow')).findByRole('button', { name: 'Install Git Branching Workflow' }),
    ).toBeTruthy();

    // Spec Kit refuses: its stderr tail shows in the dialog, which stays open.
    await user.click((await ext('Corp API Standards')).getByRole('button', { name: 'Install Corp API Standards' }));
    const install = within(
      await screen.findByRole('dialog', { name: /Install Corp API Standards in unified-agent-manager/ }),
    );
    expect(install.getByText('1 command, 1 hook')).toBeTruthy();
    await user.click(install.getByRole('button', { name: 'Install' }));
    const alert = within(await install.findByRole('alert'));
    expect(alert.getByText('Spec Kit ended with exit code 1.')).toBeTruthy();
    expect(alert.getByText('Error: corp-api 3.0.0 requires Spec Kit >=1.6.0 (installed: 1.5.1)')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /Install Corp API Standards/ })).toBeTruthy();

    // A refusal from the service shows its reason.
    change.mockRejectedValueOnce(new ApiError(409, 'Spec Kit is not set up in this Project'));
    await user.click(install.getByRole('button', { name: 'Install' }));
    expect(await install.findByText(/Spec Kit is not set up in this Project/)).toBeTruthy();
  });

  test('Refresh reads the catalogs again; a catalog that fails hides only itself, with an amber line', async () => {
    const read = vi.spyOn(api, 'specExtensions');
    const { user } = await openSdd('extensions-blocked');
    expect(
      await screen.findByText(
        "Couldn't load the security catalog: connection refused (git.corp.example:443). Showing the other catalogs.",
      ),
    ).toBeTruthy();
    expect(await names()).not.toContain('Corp Release Notes');
    expect(await names()).toContain('Corp Jira Sync');
    expect(filters().queryByRole('button', { name: 'security' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(true, expect.anything()));
  });

  test('with the spec tools switched off the service’s note shows and nothing is listed', async () => {
    const { user } = await openSdd();
    await list();
    await api.updateWebSettings({ spec_tools: false });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Spec Kit and OpenSpec are off in Settings')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Spec Kit extensions' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Search extensions' })).toBeNull();
  });

  test('a service without the route has no extensions part; a failed read says why', async () => {
    await openSdd('setup-org');
    await screen.findByRole('textbox', { name: 'Constitution' });
    await waitFor(() => expect(screen.queryByRole('heading', { name: /^Spec Kit extensions/ })).toBeNull());
  });

  test('a read that fails says why', async () => {
    vi.spyOn(api, 'specExtensions').mockRejectedValue(new ApiError(500, 'catalog cache unreadable'));
    await openSdd();
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Could not read the extensions: .*catalog cache unreadable/,
    );
  });
});

describe('changes, reads and focus', () => {
  test('a read that started before a change lands after it without undoing it', async () => {
    const { user, mock } = await openSdd();
    await list();
    const stale = await api.specExtensions();
    const pending = deferred<SpecExtensionResult>();
    const change = vi.spyOn(api, 'changeSpecExtension').mockReturnValueOnce(pending.promise);
    await user.click(
      (await openMenu(user, 'Install Corp Security Review in…')).getByRole('menuitem', { name: 'notes-site' }),
    );
    const dialog = within(await screen.findByRole('dialog', { name: /Install Corp Security Review in notes-site/ }));
    await user.click(dialog.getByRole('button', { name: 'Install' }));
    expect(change).toHaveBeenCalledTimes(1);
    // The catalogs setting changes while the command runs: a read starts, and answers only after the change.
    const read = deferred<SpecExtensions>();
    vi.spyOn(api, 'specExtensions').mockReturnValueOnce(read.promise);
    const current = await api.webSettings();
    act(() =>
      mock.broadcast('settings', {
        settings: { ...current, sdd_speckit_catalogs: 'https://git.corp.example/eng/other-catalogs.yml' },
      }),
    );
    // While the list is read again no change can start.
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Install Corp Jira Sync in…', hidden: true }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    pending.resolve({
      ok: true,
      exit_code: 0,
      stderr_tail: '',
      state: {
        enabled: true,
        tool: 'speckit',
        extensions: [
          { id: 'corp-jira', name: 'Corp Jira Sync' },
          { id: 'corp-secreview', name: 'Corp Security Review' },
        ],
      },
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install Corp/ })).toBeNull());
    expect(await screen.findByText('Installed Corp Security Review in notes-site.')).toBeTruthy();
    await act(async () => read.resolve(stale));
    expect(
      (await ext('Corp Security Review')).getByText('Installed in unified-agent-manager, notes-site'),
    ).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Install Corp Jira Sync in…' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test('a second press of Install runs the command once; focus returns to the row, or to the title once it moved away', async () => {
    const change = vi.spyOn(api, 'changeSpecExtension');
    const { user } = await openSdd();
    await list();
    await pickProject(user, /^Project: All/, /unified-agent-manager/);
    await screen.findByRole('button', { name: 'Project: unified-agent-manager' });
    await user.click((await ext('Bug Triage Workflow')).getByRole('button', { name: 'Install Bug Triage Workflow' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Install Bug Triage Workflow/ }));
    const install = dialog.getByRole('button', { name: 'Install' });
    fireEvent.click(install);
    fireEvent.click(install);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install Bug/ })).toBeNull());
    expect(change).toHaveBeenCalledTimes(1);
    // The row moved up among the installed ones: its Remove takes focus.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(screen.getByRole('listitem', { name: 'Bug Triage Workflow' })).getByRole('button', {
          name: 'Remove Bug Triage Workflow',
        }),
      ),
    );

    // Filtered to Not installed, the row leaves the list: the list's title takes focus.
    await user.click(filters().getByRole('button', { name: /^Not installed/ }));
    await user.click(
      (await ext('Idea Assessment Pipeline')).getByRole('button', { name: 'Install Idea Assessment Pipeline' }),
    );
    const next = within(await screen.findByRole('dialog', { name: /Install Idea Assessment Pipeline/ }));
    await user.click(next.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install Idea/ })).toBeNull());
    expect(screen.queryByRole('listitem', { name: 'Idea Assessment Pipeline' })).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe('sdd-extensions-title'));
    expect(screen.getByText('Installed Idea Assessment Pipeline in unified-agent-manager.')).toBeTruthy();
  });

  test('a Refresh that fails keeps the list and says why; so does one with the switch off', async () => {
    const { user } = await openSdd();
    await list();
    const read = vi.spyOn(api, 'specExtensions').mockRejectedValueOnce(new ApiError(502, 'catalog proxy down'));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Could not read the extensions again: .*catalog proxy down/,
    );
    expect(await names()).toContain('Corp Jira Sync');
    read.mockRestore();

    await api.updateWebSettings({ spec_tools: false });
    expect(await screen.findByText('Spec Kit and OpenSpec are off in Settings')).toBeTruthy();
    vi.spyOn(api, 'specExtensions').mockRejectedValueOnce(new ApiError(502, 'still down'));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/still down/);
    expect(screen.getByText('Spec Kit and OpenSpec are off in Settings')).toBeTruthy();
  });

  test('a filter whose catalog left the list shows all again', async () => {
    const { user } = await openSdd();
    await list();
    await user.click(filters().getByRole('button', { name: 'security' }));
    expect(await names()).toEqual(['Corp Release Notes']);
    const full = await api.specExtensions();
    vi.spyOn(api, 'specExtensions').mockResolvedValueOnce({
      ...full,
      extensions: full.extensions.filter((e) => e.source !== 'security'),
    });
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(filters().queryByRole('button', { name: 'security' })).toBeNull());
    expect(filters().getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(await names()).toContain('Corp Jira Sync');
  });
});

describe('links into SDD', () => {
  test('after a change in Settings the Feature panel shows the Project’s extensions as they are now', async () => {
    history.replaceState(null, '', '/?spec=extensions#task=t3');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await user.click(await screen.findByRole('button', { name: /^Spec Kit: Analyze · 6\/8/ }));
    const footer = () =>
      within(screen.getByRole('region', { name: 'Extensions in unified-agent-manager', hidden: true }));
    await screen.findByRole('region', { name: 'Extensions in unified-agent-manager' });
    await user.click(footer().getByRole('button', { name: 'Manage extensions in unified-agent-manager' }));
    await screen.findByRole('button', { name: 'Project: unified-agent-manager' });
    await user.click(
      (await ext('Git Branching Workflow')).getByRole('button', { name: 'Remove Git Branching Workflow' }),
    );
    const remove = within(await screen.findByRole('dialog', { name: /Remove Git Branching Workflow/ }));
    await user.click(remove.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Remove Git/ })).toBeNull());
    // The panel under Settings read its state again.
    await waitFor(() => expect(footer().getByText('Corp Security Review, Corp Jira Sync')).toBeTruthy());
    expect(footer().getByText('2')).toBeTruthy();
  });

  test('the Feature panel lists the Project’s extensions; Manage opens SDD with the Project picked', async () => {
    history.replaceState(null, '', '/?spec=extensions#task=t3');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await user.click(await screen.findByRole('button', { name: /^Spec Kit: Analyze · 6\/8/ }));
    const footer = within(await screen.findByRole('region', { name: 'Extensions in unified-agent-manager' }));
    expect(footer.getByRole('heading', { name: 'Extensions in unified-agent-manager' })).toBeTruthy();
    expect(footer.getByText('3')).toBeTruthy();
    expect(footer.getByText('Git Branching Workflow, Corp Security Review, Corp Jira Sync')).toBeTruthy();
    await user.click(footer.getByRole('button', { name: 'Manage extensions in unified-agent-manager' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(await screen.findByRole('button', { name: 'Project: unified-agent-manager' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'SDD', exact: true, hidden: true }).getAttribute('aria-current'),
    ).toBeTruthy();
  });

  test('with none installed the footer has only its title and Manage', async () => {
    const read = api.spec.bind(api);
    vi.spyOn(api, 'spec').mockImplementation(async (id, signal) => ({ ...(await read(id, signal)), extensions: [] }));
    history.replaceState(null, '', '/?spec=extensions#task=t3');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await user.click(await screen.findByRole('button', { name: /^Spec Kit: Analyze · 6\/8/ }));
    const region = await screen.findByRole('region', { name: 'Extensions in unified-agent-manager' });
    expect(region.textContent).toBe('Extensions in unified-agent-managerManage');
  });

  test('Project settings has a Spec Kit extensions row; Manage opens SDD with the Project picked', async () => {
    history.replaceState(null, '', '/?spec=extensions#task=t3');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await screen.findByRole('button', { name: /^Spec Kit: Analyze/ });
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'Project settings…' }));
    const row = within(await screen.findByRole('region', { name: 'Spec Kit extensions' }));
    expect(row.getByText('3 installed: Git Branching Workflow, Corp Security Review, Corp Jira Sync')).toBeTruthy();
    await user.click(row.getByRole('button', { name: 'Manage Spec Kit extensions' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(await screen.findByRole('button', { name: 'Project: unified-agent-manager' })).toBeTruthy();
  });

  test('a Project without Spec Kit has no row', async () => {
    history.replaceState(null, '', '/?spec=setup#task=t3');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const read = vi.spyOn(api, 'projectSpec');
    const { user } = renderApp();
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'Project settings…' }));
    await screen.findByRole('dialog', { name: /Edit project/ });
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Spec Kit extensions' })).toBeNull();
  });
});
