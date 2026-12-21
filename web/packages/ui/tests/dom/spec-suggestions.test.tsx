// Spec Kit extension suggestions (rsx A, B and the switch): the "Suggested for <Project>" group in Settings → SDD, the
// short Suggested list in the Feature panel and the SDD switch, driven through the mock's suggestions route
// (`?mock&spec=extensions-suggestions`, src/mock/spec-extensions.ts).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type SpecSuggestions } from '../../src/api';
import { openMenu, renderApp, withUam } from './render';

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Settings → SDD under `?mock&spec=<scenario>`, with the extensions list read. */
async function openSdd(scenario = 'extensions-suggestions') {
  history.replaceState(null, '', `/?spec=${scenario}#settings`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
  await rendered.user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
  await screen.findByRole('list', { name: 'Spec Kit extensions' });
  return rendered;
}

/** Settings → SDD with unified-agent-manager picked. */
async function pickUam(scenario?: string) {
  const rendered = await openSdd(scenario);
  const menu = await openMenu(rendered.user, /^Project: All/);
  await rendered.user.click(menu.getByRole('menuitemradio', { name: /unified-agent-manager/ }));
  await screen.findByRole('button', { name: 'Project: unified-agent-manager' });
  return rendered;
}

const group = async () => within(await screen.findByRole('region', { name: 'Suggested for unified-agent-manager' }));
const rowNames = (list: HTMLElement) =>
  within(list)
    .getAllByRole('listitem')
    .map((li) => li.getAttribute('aria-label'));
const uamList = async () =>
  (await group()).getByRole('list', { name: 'Suggested for unified-agent-manager' }) as HTMLElement;

/** A suggestions answer with `over` changed. */
async function answer(over: Partial<SpecSuggestions>): Promise<SpecSuggestions> {
  return {
    on: true,
    catalog: 'mock-catalog-1',
    checked_at: new Date().toISOString(),
    note: '',
    catalogs: [],
    suggestions: [],
    dismissed: [],
    ...over,
  };
}

const sample = {
  id: 'bug',
  name: 'Bug Triage Workflow',
  version: '1.0.2',
  description: '',
  author: 'spec-kit-core',
  category: 'process',
  effect: 'read-write',
  source: 'builtin',
  builtin: true,
  installable: true,
  commands: 3,
  hooks: 0,
  license: 'MIT',
  repository: '',
  installed_in: [],
  installed_version: '',
  reason: "Matches this Project's issue templates.",
  by: 'facts' as const,
  facts: ['.github/ISSUE_TEMPLATE'],
};

describe('Settings → SDD switch', () => {
  test('off by default: nothing is read or shown; on saves the setting and shows the checked Projects', async () => {
    const read = vi.spyOn(api, 'specSuggestions');
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user } = await openSdd('extensions');
    const toggle = screen.getByRole('switch', { name: 'Suggest extensions for each Project' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(withUam(/UAM matches extensions to the git host, CI files, issue templates/))).toBeTruthy();
    const menu = await openMenu(user, /^Project: All/);
    await user.click(menu.getByRole('menuitemradio', { name: /unified-agent-manager/ }));
    await screen.findByRole('button', { name: 'Project: unified-agent-manager' });
    expect(screen.queryByRole('region', { name: /^Suggested for/ })).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await user.click(toggle);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ sdd_suggest_extensions: true }));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    // This scenario's service has no suggestions route: the group stays away.
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: /^Suggested for/ })).toBeNull();
  });

  test('on: the checked Projects line, and the hint to pick one; off again hides the group', async () => {
    const { user } = await openSdd();
    expect(
      await screen.findByText(
        'Checked: 4 suggestions for unified-agent-manager, 1 for notes-site. Next check after a catalog change.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('The list below starts with the suggestions when you pick one Project.')).toBeTruthy();
    const menu = await openMenu(user, /^Project: All/);
    await user.click(menu.getByRole('menuitemradio', { name: /unified-agent-manager/ }));
    await group();
    expect(screen.queryByText('The list below starts with the suggestions when you pick one Project.')).toBeNull();
    await user.click(screen.getByRole('switch', { name: 'Suggest extensions for each Project' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Suggested for/ })).toBeNull());
    expect(screen.queryByText(/^Checked: /)).toBeNull();
  });
});

describe('Settings → SDD → Suggested for <Project>', () => {
  test('lists every suggestion in order with its source: the matched files, or the Utility model', async () => {
    await pickUam();
    const g = await group();
    expect(g.getByText('Checked today after the catalog changed')).toBeTruthy();
    const list = await uamList();
    expect(rowNames(list)).toEqual([
      'GitHub Issues Sync',
      'Bug Triage Workflow',
      'Corp API Standards',
      'Idea Assessment Pipeline',
    ]);
    const gh = within(within(list).getByRole('listitem', { name: 'GitHub Issues Sync' }));
    expect(gh.getByText('1.2.0 · spec-kit-core')).toBeTruthy();
    expect(gh.getByText("Matches this Project's git host, CI files and issue templates.")).toBeTruthy();
    expect(gh.getByText(/From Project facts/)).toBeTruthy();
    expect(gh.getByText('github.com remote')).toBeTruthy();
    expect(gh.getByText('.github/ISSUE_TEMPLATE')).toBeTruthy();
    const bug = within(within(list).getByRole('listitem', { name: 'Bug Triage Workflow' }));
    expect(bug.getByText('Reason by the Utility model')).toBeTruthy();
    expect(bug.queryByText('.github/ISSUE_TEMPLATE')).toBeNull();
    // The full list still has every extension below the group.
    expect(screen.getByRole('list', { name: 'Spec Kit extensions' })).toBeTruthy();
  });

  test('Install asks with the shipped confirmation; the installed one leaves the group', async () => {
    const change = vi.spyOn(api, 'changeSpecExtension');
    const { user } = await pickUam();
    const list = await uamList();
    await user.click(within(list).getByRole('button', { name: 'Install GitHub Issues Sync' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: /Install GitHub Issues Sync in unified-agent-manager/ }),
    );
    expect(dialog.getByText('specify extension add gh-issues')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install GitHub/ })).toBeNull());
    expect(change).toHaveBeenCalledWith('p1', {
      action: 'install',
      id: 'gh-issues',
      version: '1.2.0',
      source: 'builtin',
    });
    await waitFor(async () =>
      expect(rowNames(await uamList())).toEqual([
        'Bug Triage Workflow',
        'Corp API Standards',
        'Idea Assessment Pipeline',
      ]),
    );
    const installed = within(
      within(screen.getByRole('list', { name: 'Spec Kit extensions' })).getByRole('listitem', {
        name: 'GitHub Issues Sync',
      }),
    );
    expect(installed.getByText('Installed')).toBeTruthy();
  });

  test('Not useful leaves an undo line and counts it; Undo brings it back', async () => {
    const change = vi.spyOn(api, 'changeSpecSuggestion');
    const { user } = await pickUam();
    let list = await uamList();
    await user.click(within(list).getByRole('button', { name: 'Bug Triage Workflow is not useful' }));
    expect(change).toHaveBeenCalledWith('p1', {
      action: 'dismiss',
      id: 'bug',
      source: 'builtin',
      catalog: 'mock-catalog-1',
    });
    const undo = within(list).getByRole('listitem', { name: 'Bug Triage Workflow, not useful' });
    expect(undo.textContent).toContain('Bug Triage Workflow won’t be suggested for unified-agent-manager again.');
    expect((await group()).getByText('1 dismissed')).toBeTruthy();
    await user.click((await group()).getByRole('button', { name: 'Show' }));
    const shown = within((await group()).getByRole('list', { name: 'Dismissed for unified-agent-manager' }));
    expect(shown.getByRole('button', { name: 'Suggest Bug Triage Workflow again' })).toBeTruthy();
    await user.click(within(undo).getByRole('button', { name: 'Undo: suggest Bug Triage Workflow again' }));
    expect(change).toHaveBeenLastCalledWith('p1', {
      action: 'undo',
      id: 'bug',
      source: 'builtin',
      catalog: 'mock-catalog-1',
    });
    list = await uamList();
    await waitFor(() => expect(within(list).getByRole('listitem', { name: 'Bug Triage Workflow' })).toBeTruthy());
    expect((await group()).queryByText(/dismissed/)).toBeNull();
  });

  test('N dismissed · Show lists the ones dismissed before, with Suggest again', async () => {
    const change = vi.spyOn(api, 'changeSpecSuggestion');
    vi.spyOn(api, 'specSuggestions').mockImplementation(() =>
      answer({ suggestions: [{ ...sample, id: 'gh-issues', name: 'GitHub Issues Sync' }], dismissed: [sample] }),
    );
    const { user } = await pickUam();
    const g = await group();
    expect(g.getByText('1 dismissed')).toBeTruthy();
    expect(g.queryByRole('list', { name: 'Dismissed for unified-agent-manager' })).toBeNull();
    await user.click(g.getByRole('button', { name: 'Show' }));
    const dismissed = within(g.getByRole('list', { name: 'Dismissed for unified-agent-manager' }));
    await user.click(dismissed.getByRole('button', { name: 'Suggest Bug Triage Workflow again' }));
    expect(change).toHaveBeenCalledWith('p1', {
      action: 'undo',
      id: 'bug',
      source: 'builtin',
      catalog: 'mock-catalog-1',
    });
  });

  test('a failed or paused Utility call shows the rules’ reasons and says why', async () => {
    vi.spyOn(api, 'specSuggestions').mockImplementation(() =>
      answer({
        note: 'The Utility model gave no reasons: Background AI is paused until tomorrow',
        suggestions: [sample],
      }),
    );
    await pickUam();
    const g = await group();
    expect(
      g.getByText(
        'Reasons from Project facts. The Utility model gave no reasons: Background AI is paused until tomorrow',
      ),
    ).toBeTruthy();
    expect(g.getByText(/From Project facts/, { selector: 'p' })).toBeTruthy();
  });

  test('checking, a failed read, a failed Not useful, and nothing to suggest', async () => {
    const slow = deferred<SpecSuggestions>();
    const read = vi.spyOn(api, 'specSuggestions').mockReturnValueOnce(slow.promise);
    const { user } = await pickUam();
    expect(await screen.findByText('Checking suggestions for unified-agent-manager…')).toBeTruthy();
    slow.resolve(await answer({ suggestions: [sample] }));
    const list = await uamList();
    vi.spyOn(api, 'changeSpecSuggestion').mockRejectedValueOnce(new ApiError(500, 'extension suggestions are off'));
    await user.click(within(list).getByRole('button', { name: 'Bug Triage Workflow is not useful' }));
    expect(
      await screen.findByText('Could not mark Bug Triage Workflow not useful: extension suggestions are off'),
    ).toBeTruthy();
    expect(within(list).getByRole('listitem', { name: 'Bug Triage Workflow' })).toBeTruthy();

    read.mockRejectedValue(new ApiError(500, 'boom'));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Could not read the suggestions again: boom')).toBeTruthy();

    read.mockImplementation(() => answer({}));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Suggested for/ })).toBeNull());
    expect(read).toHaveBeenLastCalledWith('p1', true, expect.anything());
  });

  test('Refresh asks the service to read the catalogs again once; another Project then reads without it', async () => {
    const read = vi.spyOn(api, 'specSuggestions');
    const { user } = await pickUam();
    await group();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith('p1', true, expect.anything()));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(false));
    const menu = await openMenu(user, /^Project: unified-agent-manager/);
    await user.click(menu.getByRole('menuitemradio', { name: /notes-site/ }));
    await screen.findByRole('region', { name: 'Suggested for notes-site' });
    expect(read).toHaveBeenLastCalledWith('p3', false, expect.anything());
  });

  test('a dismissal the service dropped (the catalogs changed) is no undo line after the next read', async () => {
    const read = vi.spyOn(api, 'specSuggestions');
    const { user } = await pickUam();
    await user.click(within(await uamList()).getByRole('button', { name: 'Bug Triage Workflow is not useful' }));
    expect(within(await uamList()).getByRole('listitem', { name: 'Bug Triage Workflow, not useful' })).toBeTruthy();
    // New catalog content: the service has nothing dismissed and suggests it again.
    read.mockImplementation(() => answer({ catalog: 'mock-catalog-2', suggestions: [sample] }));
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(async () =>
      expect(within(await uamList()).getByRole('listitem', { name: 'Bug Triage Workflow' })).toBeTruthy(),
    );
    expect((await group()).queryByText(/dismissed/)).toBeNull();
  });

  test('a change refused because the catalogs changed reads the list again', async () => {
    const read = vi.spyOn(api, 'specSuggestions');
    vi.spyOn(api, 'changeSpecSuggestion').mockRejectedValueOnce(
      new ApiError(409, 'the extension catalogs changed; read the suggestions again'),
    );
    const { user } = await pickUam();
    const calls = read.mock.calls.length;
    await user.click(within(await uamList()).getByRole('button', { name: 'Bug Triage Workflow is not useful' }));
    expect(
      await screen.findByText(/Could not mark Bug Triage Workflow not useful: the extension catalogs changed/),
    ).toBeTruthy();
    await waitFor(() => expect(read.mock.calls.length).toBe(calls + 1));
    expect(read).toHaveBeenLastCalledWith('p1', false, expect.anything());
  });

  test('a first read that fails says why', async () => {
    vi.spyOn(api, 'specSuggestions').mockRejectedValue(new ApiError(500, 'boom'));
    await pickUam();
    expect(await screen.findByText('Could not read the suggestions: boom')).toBeTruthy();
  });
});

describe('Feature panel → Suggested', () => {
  async function openPanel(scenario = 'extensions-suggestions') {
    history.replaceState(null, '', `/?spec=${scenario}#task=t3`);
    onTestFinished(() => history.replaceState(null, '', '/'));
    const rendered = renderApp();
    await rendered.user.click(await screen.findByRole('button', { name: /^Spec Kit: Analyze · 6\/8/ }));
    await screen.findByRole('region', { name: 'Extensions in unified-agent-manager' });
    return rendered;
  }
  const short = async () => within(await screen.findByRole('group', { name: 'Suggested for unified-agent-manager' }));

  test('at most three, with short source labels and See all into Settings', async () => {
    const { user } = await openPanel();
    const s = await short();
    // One scroll column: the extensions and suggestions follow the steps inside the panel's scroll region.
    const steps = screen.getByRole('region', { name: "The feature's steps" });
    expect(within(steps).getByRole('region', { name: 'Extensions in unified-agent-manager' })).toBeTruthy();
    expect(s.getByText('4')).toBeTruthy();
    expect(rowNames(s.getByRole('list'))).toEqual(['GitHub Issues Sync', 'Bug Triage Workflow', 'Corp API Standards']);
    const gh = within(s.getByRole('listitem', { name: 'GitHub Issues Sync' }));
    expect(gh.getByText('From Project facts')).toBeTruthy();
    expect(gh.queryByText('github.com remote')).toBeNull();
    expect(
      within(s.getByRole('listitem', { name: 'Bug Triage Workflow' })).getByText('Reason by the Utility model'),
    ).toBeTruthy();
    await user.click(s.getByRole('button', { name: 'See all suggestions for unified-agent-manager in Settings' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(await screen.findByRole('region', { name: 'Suggested for unified-agent-manager' })).toBeTruthy();
  });

  test('Install asks first; the name joins the installed line and the list moves up', async () => {
    const { user } = await openPanel();
    const s = await short();
    await user.click(s.getByRole('button', { name: 'Install GitHub Issues Sync' }));
    const dialog = within(
      await screen.findByRole('dialog', { name: /Install GitHub Issues Sync in unified-agent-manager/ }),
    );
    await user.click(dialog.getByRole('button', { name: 'Install' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Install GitHub/ })).toBeNull());
    const region = within(screen.getByRole('region', { name: 'Extensions in unified-agent-manager' }));
    await waitFor(() => expect(region.getByText(/GitHub Issues Sync$/)).toBeTruthy());
    await waitFor(async () =>
      expect(rowNames((await short()).getByRole('list'))).toEqual([
        'Bug Triage Workflow',
        'Corp API Standards',
        'Idea Assessment Pipeline',
      ]),
    );
  });

  test('Not useful leaves an undo line in place; Undo brings it back', async () => {
    const { user } = await openPanel();
    const s = await short();
    await user.click(s.getByRole('button', { name: 'Bug Triage Workflow is not useful' }));
    const undo = s.getByRole('listitem', { name: 'Bug Triage Workflow, not useful' });
    // The fourth one takes the freed place.
    expect(rowNames(s.getByRole('list'))).toEqual([
      'GitHub Issues Sync',
      'Bug Triage Workflow, not useful',
      'Corp API Standards',
      'Idea Assessment Pipeline',
    ]);
    expect(s.getByText('3')).toBeTruthy();
    await user.click(within(undo).getByRole('button', { name: 'Undo: suggest Bug Triage Workflow again' }));
    await waitFor(() => expect(s.getByRole('listitem', { name: 'Bug Triage Workflow' })).toBeTruthy());
  });

  test('with the switch off, or nothing to suggest, the panel has no Suggested list', async () => {
    const read = vi.spyOn(api, 'specSuggestions');
    await openPanel('extensions');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('group', { name: /^Suggested for/ })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  test('nothing to suggest: no Suggested list', async () => {
    const read = vi.spyOn(api, 'specSuggestions').mockImplementation(() => answer({}));
    await openPanel();
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.queryByRole('group', { name: /^Suggested for/ })).toBeNull();
  });
});
