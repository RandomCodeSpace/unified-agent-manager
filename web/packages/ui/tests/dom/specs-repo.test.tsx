// A Project's specs repo (round rsg, mock C): Settings → SDD → Allow a specs repo, Specs go to in the setup dialog and
// in Edit project, the chooser, the Feature panel's location and file viewer, and a repo that is gone, driven through
// the mock's specs repo routes (src/mock/specs-repo.ts).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { MOCK_SPECS_REPO } from '../../src/mock/specs-repo';
import { withUam, composer, renderApp, sidebar, type User } from './render';

afterEach(() => vi.restoreAllMocks());

/** Renders the app on `hash` with the spec `scenario` and `?specsrepo=` `mode` (absent: the setting stays off). */
function open(hash: string, scenario: string, mode?: '1' | 'off' | 'missing' | 'removed') {
  history.replaceState(null, '', `/?spec=${scenario}${mode ? `&specsrepo=${mode}` : ''}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  return renderApp();
}

/** The setup dialog of a new Thread's draft in p1 (unified-agent-manager). */
async function openSetup(mode?: '1' | 'off') {
  const rendered = open('#new=p1', 'setup-org', mode);
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await rendered.user.click(await screen.findByRole('button', { name: 'Set up Spec Kit…' }));
  return { ...rendered, dialog: within(await screen.findByRole('dialog')) };
}

async function editProject(user: User, name: string) {
  const side = await sidebar();
  await user.click(side.getByRole('button', { name: 'Search threads' }));
  const picker = within(await screen.findByRole('dialog'));
  await user.click(picker.getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: /Edit project/ }));
}

/** Picks `path` in Choose the specs repo, after checking which folders can be picked. */
async function choose(user: User, path: string) {
  const chooser = within(await screen.findByRole('dialog', { name: 'Choose the specs repo' }));
  const folders = within(await chooser.findByRole('radiogroup', { name: 'Folders' }));
  const item = (name: string) => folders.getByRole('radio', { name: new RegExp(`^${name}(?!-)`) });
  expect(item('notes').getAttribute('aria-disabled')).toBe('true');
  expect(folders.getAllByText(withUam(/A UAM Project, not a specs repo/)).length).toBeGreaterThan(0);
  expect(item('design-docs').getAttribute('aria-disabled')).toBeNull();
  expect(item('ledger-app-wt').getAttribute('aria-disabled')).toBe('true');
  expect(folders.getByText(/not a worktree or submodule/)).toBeTruthy();
  await user.click(item(path.slice(path.lastIndexOf('/') + 1)));
  await user.click(chooser.getByRole('button', { name: 'Use this folder' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose the specs repo' })).toBeNull());
}

describe('Settings → SDD → Allow a specs repo', () => {
  test('off by default; turning it on saves the setting', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user } = open('#settings', 'setup-org');
    await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
    await user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    const sw = await screen.findByRole('switch', { name: 'Allow a specs repo' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await user.click(sw);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ sdd_specs_repo: true })));
  });
});

describe('Specs go to in the setup dialog', () => {
  test('off, the dialog does not say where specs go', async () => {
    const { dialog } = await openSetup();
    expect(dialog.queryByText('Specs go to')).toBeNull();
  });

  test('Change picks a specs repo, saved before the setup runs', async () => {
    const setSpecs = vi.spyOn(api, 'setSpecsRepo');
    const setup = vi.spyOn(api, 'setupSpec');
    const { user, dialog } = await openSetup('off');
    const line = dialog.getByText('Specs go to').nextElementSibling as HTMLElement;
    expect(line.textContent).toMatch(/^specs\/ in unified-agent-manager · Change$/);
    await user.click(within(line).getByRole('button', { name: 'Change' }));
    const where = within(dialog.getByRole('radiogroup', { name: 'Specs go to' }));
    expect(where.getByRole('radio', { name: /^In this repo/ }).getAttribute('aria-checked')).toBe('true');
    await user.click(where.getByRole('radio', { name: /^A specs repo/ }));
    expect(where.getByText('No folder chosen')).toBeTruthy();
    await user.click(where.getByRole('button', { name: 'Choose…' }));
    await choose(user, MOCK_SPECS_REPO);
    await where.findByText(/Git repo on/);
    expect(where.getByText(/Spec Kit files go in/).textContent).toContain('unified-agent-manager/');
    expect(where.getByText(/outside the Thread folder\. Changes and Rewind do not track edits there\./)).toBeTruthy();
    expect(where.getByText(/^Backups include/).textContent).toBe(`Backups include ${MOCK_SPECS_REPO}.`);
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(setup).toHaveBeenCalled());
    expect(setSpecs).toHaveBeenCalledWith('p1', { dir: MOCK_SPECS_REPO, folder: 'unified-agent-manager' });
    expect(setSpecs.mock.invocationCallOrder[0]).toBeLessThan(setup.mock.invocationCallOrder[0]);
  });

  test('New specs repo makes the folder and uses it', async () => {
    const create = vi.spyOn(api, 'createSpecsRepo');
    const { user, dialog } = await openSetup('off');
    await user.click(dialog.getByRole('button', { name: 'Change' }));
    const where = within(dialog.getByRole('radiogroup', { name: 'Specs go to' }));
    await user.click(where.getByRole('radio', { name: /^A specs repo/ }));
    await user.click(where.getByRole('button', { name: 'Choose…' }));
    const chooser = within(await screen.findByRole('dialog', { name: 'Choose the specs repo' }));
    await chooser.findByRole('radiogroup', { name: 'Folders' });
    const parent = chooser.getByRole('textbox', { name: "New specs repo's parent folder" }) as HTMLInputElement;
    expect(parent.value).toBe('/home/user/projects/');
    await user.type(chooser.getByRole('textbox', { name: "New specs repo's name" }), 'product-specs');
    await user.click(chooser.getByRole('button', { name: 'Create and use' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose the specs repo' })).toBeNull());
    expect(create).toHaveBeenCalledWith('/home/user/projects', 'product-specs');
    expect(where.getByTitle('/home/user/projects/product-specs')).toBeTruthy();
  });
});

describe('Specs in Edit project', () => {
  test('off, Edit project has no Specs section', async () => {
    const { user } = open('', 'setup-org');
    const dialog = await editProject(user, 'unified-agent-manager');
    expect(dialog.queryByRole('heading', { name: 'Specs' })).toBeNull();
  });

  test('a choice UAM removed as invalid says so in Edit project', async () => {
    const { user } = open('', 'setup-org', 'removed');
    const dialog = await editProject(user, 'unified-agent-manager');
    expect(dialog.getByText('Specs repo setting was invalid and was removed.')).toBeTruthy();
    const where = within(dialog.getByRole('radiogroup', { name: 'Specs go to' }));
    expect(where.getByRole('radio', { name: /^In this repo/ }).getAttribute('aria-checked')).toBe('true');
  });

  test('a shared specs repo warns, refuses a bad folder, and goes back to this repo on Save', async () => {
    const setSpecs = vi.spyOn(api, 'setSpecsRepo');
    const { user } = open('', 'setup-org', '1');
    const dialog = await editProject(user, 'unified-agent-manager');
    const where = within(dialog.getByRole('radiogroup', { name: 'Specs go to' }));
    expect(where.getByRole('radio', { name: /^A specs repo/ }).getAttribute('aria-checked')).toBe('true');
    expect((await where.findByText(/^Shared by/)).textContent).toBe(
      'Shared by 3 Projects: unified-agent-manager, billing-api, ops-portal.',
    );
    const folder = where.getByRole('textbox', { name: 'Folder for this Project' });
    await user.clear(folder);
    await user.type(folder, '../x');
    expect(dialog.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    await user.clear(folder);
    await user.type(folder, 'unified-agent-manager');
    await user.click(where.getByRole('radio', { name: /^In this repo/ }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setSpecs).toHaveBeenCalledWith('p1', null));
    expect((await api.projects()).find((p) => p.id === 'p1')?.specs_repo).toBeUndefined();
  });

  test('a Project moving to a specs repo is told nothing moves', async () => {
    const setSpecs = vi.spyOn(api, 'setSpecsRepo');
    const { user } = open('', 'setup-org', 'off');
    const dialog = await editProject(user, 'notes-site');
    const where = within(dialog.getByRole('radiogroup', { name: 'Specs go to' }));
    await user.click(where.getByRole('radio', { name: /^A specs repo/ }));
    expect(dialog.getByText(withUam(/UAM moves nothing; new features go to the specs repo\./))).toBeTruthy();
    expect(dialog.getByText('Choose the specs repo.')).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    await user.click(where.getByRole('button', { name: 'Choose…' }));
    await choose(user, MOCK_SPECS_REPO);
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(setSpecs).toHaveBeenCalledWith(expect.any(String), { dir: MOCK_SPECS_REPO, folder: 'notes-site' }),
    );
  });
});

describe('a Thread with a specs repo', () => {
  test('the Feature panel says where the feature is, and its files open from the specs repo', async () => {
    const { user } = open('#task=t3', 'tasks', '1');
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    await user.click(await screen.findByRole('button', { name: /^Spec Kit: Tasks/ }));
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    expect(panel.getByText(/^specs repo · team-specs\/unified-agent-manager\//)).toBeTruthy();
    const file = panel.getByTitle(/^Open team-specs\/unified-agent-manager\/specs\/.+\/spec\.md$/);
    await user.click(file);
    expect(await screen.findByText('specs repo')).toBeTruthy();
    expect(await screen.findByText('# Feature: CSV export')).toBeTruthy();
  });

  test('a specs repo that is gone says so in the row', async () => {
    open('#task=t3', 'tasks', 'missing');
    expect(await screen.findByText(MOCK_SPECS_REPO)).toBeTruthy();
    expect(
      screen.getByText(/The Feature panel shows nothing until it is back or the Project picks again\./),
    ).toBeTruthy();
  });
});
