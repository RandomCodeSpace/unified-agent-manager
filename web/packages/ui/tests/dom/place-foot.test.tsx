// Where a Thread runs, under the composer (footer A, blocks). Mock p1: t1 works in its folder, t3 is finished there, t15 runs in
// its own worktree; the folder is on feat/web-project-defaults-and-sidebar-revamp.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type BranchList, type SessionSummary, type Unavailable } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, openTask, renderApp, sidebar, type User } from './render';

afterEach(() => vi.restoreAllMocks());

const FOLDER = 'feat/web-project-defaults-and-sidebar-revamp';

async function draft(project: RegExp) {
  const r = renderApp();
  const side = await sidebar();
  await r.user.click(side.getByRole('button', { name: 'New thread' }));
  const palette = await screen.findByRole('dialog');
  await r.user.click(within(palette).getByRole('option', { name: project }));
  await screen.findByRole('textbox', { name: 'Message' });
  return r;
}

/** A draft whose owner picked the Project folder over the new worktree it starts with. */
async function folderDraft(project: RegExp) {
  const r = await draft(project);
  await r.user.click(screen.getByRole('radio', { name: 'Project folder' }));
  return r;
}

/** The strip under the composer: the element after the composer's form. */
const strip = () => screen.getByRole('button', { name: /^Branch / }).parentElement!;

async function openBranches(user: User) {
  await user.click(screen.getByRole('button', { name: /^Branch / }));
  const menu = within(await screen.findByRole('dialog', { name: /^(Switch the branch|Worktree branch)$/ }));
  await waitFor(() => expect(menu.queryByText('Reading branches…')).toBeNull());
  return menu;
}

const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';

/** The service's branch list with the folder's guard replaced. */
function guard(over: Partial<BranchList>) {
  const real = api.projectBranches.bind(api);
  return vi.spyOn(api, 'projectBranches').mockImplementation(async (id, signal) => ({
    ...(await real(id, signal)),
    busy: undefined,
    uncommitted: 0,
    ...over,
  }));
}

/** Sends the first message to a service that refuses it (the mock's t1 works in p1's folder), for the place it carries. */
async function sendRefused(user: User, create: ReturnType<typeof vi.spyOn<typeof api, 'createSession'>>, text: string) {
  create.mockRejectedValue(new Error('refused'));
  await user.type(composer(), text);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(create).toHaveBeenCalled());
}

async function send(user: User, text: string) {
  await user.type(screen.getByRole('textbox', { name: 'Message' }), text);
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
}

describe('a draft Thread', () => {
  test('shows only the place and the branch, and the menu names the Thread that keeps the folder on its branch', async () => {
    const { user } = await folderDraft(/unified-agent-manager/);
    const where = within(screen.getByRole('radiogroup', { name: 'Where this thread runs' }));
    expect(where.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    expect(where.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('false');
    expect(strip().textContent).toBe(`Project folderNew worktree${FOLDER}`);
    const menu = await openBranches(user);
    expect(menu.getByText('Fix re-attach redraw regression').closest('p')!.textContent).toBe(
      'Fix re-attach redraw regression is working. The branch can change when it finishes.',
    );
    // The composer cuts a long name; the menu has all of it, where a phone has no tooltip.
    expect(menu.getByText(FOLDER)).toBeTruthy();
    // No branch can be chosen while it works, so none is listed.
    expect(menu.queryAllByRole('option')).toEqual([]);
    expect(menu.queryByText('Local')).toBeNull();
    expect(menu.queryByText('Remote')).toBeNull();
  });

  test('every composer chip has an accessible name and a visible name or tooltip; Tab reaches the branch chip and shows its tooltip', async () => {
    const { user } = await draft(/notes-site/);
    const form = composer().closest('form')!;
    const chips = [...within(form).getAllByRole('button'), screen.getByRole('button', { name: /^Branch / })];
    // Every chip is named for assistive tech; one without visible words shows a tooltip.
    expect([
      ...within(form).getAllByRole('button', { name: /\S/ }),
      screen.getByRole('button', { name: /^Branch \S/ }),
    ]).toHaveLength(chips.length);
    for (const chip of chips.filter((c) => !c.textContent?.trim())) {
      await user.hover(chip);
      await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')?.textContent).toBeTruthy());
      await user.unhover(chip);
    }
    const branch = screen.getByRole('button', { name: /^Branch / });
    while (document.activeElement !== branch) await user.tab();
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')?.textContent).toMatch(/^Branch: /));
  });

  test('Tab or Esc in Find a branch closes the Branch menu and leaves focus on the Branch button', async () => {
    guard({});
    const { user } = await folderDraft(/unified-agent-manager/);
    const branch = screen.getByRole('button', { name: /^Branch / });
    const menu = () => screen.queryByRole('dialog', { name: 'Switch the branch' });
    for (const key of ['{Tab}', '{Shift>}{Tab}{/Shift}', '{Escape}']) {
      branch.focus();
      await user.keyboard('{Enter}');
      const find = await within(await screen.findByRole('dialog')).findByRole('combobox', { name: 'Find a branch' });
      await waitFor(() => expect(document.activeElement).toBe(find));
      await user.keyboard(key);
      await waitFor(() => expect(menu()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(branch));
    }
  });

  test('Esc closes the Branch menu also while the focus is still on the Branch button, just after it opened', async () => {
    guard({});
    const { user } = await folderDraft(/unified-agent-manager/);
    const branch = screen.getByRole('button', { name: /^Branch / });
    await openBranches(user);
    fireEvent.keyDown(branch, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch the branch' })).toBeNull());
    // A press on the button still opens it once and closes it once.
    await openBranches(user);
    await user.click(branch);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch the branch' })).toBeNull());
  });

  test('uncommitted files leave only New branch, which is sent with the first message', async () => {
    guard({ uncommitted: 4 });
    const create = vi.spyOn(api, 'createSession');
    const { user } = await folderDraft(/unified-agent-manager/);
    const menu = await openBranches(user);
    expect(menu.getByText('4 files not committed. Commit them to switch to another branch.')).toBeTruthy();
    // Only a new branch takes the changes along, so it is the only row.
    const [fresh, ...existing] = menu.getAllByRole('option');
    expect(fresh.textContent).toBe(`New branch from ${FOLDER}`);
    expect(off(fresh)).toBe(false);
    expect(existing).toEqual([]);
    await user.click(fresh);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch the branch' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Branch New branch' })).toBeTruthy();
    await sendRefused(user, create, 'Start the parser work');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'branch', about: 'Start the parser work' });
  });

  test.each(['query', 'branch'])('the @ picker hides old files while the new %s loads', async (change) => {
    guard({});
    const files = vi.spyOn(api, 'projectFiles');
    const { user } = await folderDraft(/unified-agent-manager/);
    await user.type(composer(), '@redraw_');
    const option = { name: 'File internal/vterm/redraw_test.go' };
    expect(await screen.findByRole('option', option)).toBeTruthy();
    files.mockImplementation(() => new Promise(() => {}));
    if (change === 'query') await user.keyboard('x');
    else {
      const menu = await openBranches(user);
      await user.click(menu.getByRole('option', { name: /^feat\/settings-rail/ }));
      await user.clear(composer());
      await user.type(composer(), '@redraw_');
    }
    expect(screen.getByRole('listbox', { name: 'Files' })).toBeTruthy();
    expect(screen.queryByRole('option', option)).toBeNull();
    expect(composer().hasAttribute('aria-activedescendant')).toBe(false);
  });

  test('an existing local or remote branch is switched to by the first message, and the @ picker lists it', async () => {
    guard({});
    const create = vi.spyOn(api, 'createSession');
    const files = vi.spyOn(api, 'projectFiles');
    const { user } = await folderDraft(/unified-agent-manager/);
    let menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^feat\/settings-rail/ }));
    expect(screen.getByRole('button', { name: 'Branch feat/settings-rail' })).toBeTruthy();
    menu = await openBranches(user);
    expect(menu.getByRole('option', { name: /^feat\/settings-rail/ }).getAttribute('aria-selected')).toBe('true');
    // The checked row holds the highlight on open.
    const find = menu.getByRole('combobox', { name: 'Find a branch' });
    await waitFor(() =>
      expect(document.getElementById(find.getAttribute('aria-activedescendant') ?? '')?.textContent).toMatch(
        /^feat\/settings-rail/,
      ),
    );
    await user.type(find, 'release/1.4{Enter}');
    expect(screen.getByRole('button', { name: 'Branch origin/release/1.4' })).toBeTruthy();
    await user.type(composer(), '@');
    await waitFor(() => expect(files).toHaveBeenCalledWith(expect.any(String), '', 50, 'origin/release/1.4'));
    await user.keyboard('{Escape}');
    await user.clear(composer());
    // Nothing switched yet: the draft only reads.
    expect(create).not.toHaveBeenCalled();
    await sendRefused(user, create, 'Port the fix to 1.4');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'switch', branch: 'origin/release/1.4', remote: true });
  });

  test("starts in a new worktree from origin's default branch, shows no name before the first message, and its Thread shows it after", async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await draft(/unified-agent-manager/);
    expect(screen.getByRole('radio', { name: 'New worktree' }).getAttribute('aria-checked')).toBe('true');
    expect(strip().textContent).toBe('Project folderNew worktreeorigin/mainRemote');
    const menu = await openBranches(user);
    // New branch first and checked, then the existing branches; no guard.
    const options = menu.getAllByRole('option');
    expect(options[0].textContent).toBe('New branch from origin/main');
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(menu.getByRole('option', { name: /^origin\/main/ })).toBeTruthy();
    expect(menu.queryByText(/is working/)).toBeNull();
    await user.keyboard('{Escape}');
    await send(user, 'Try the new parser');
    expect(create.mock.calls[0][0].place).toEqual({
      mode: 'worktree',
      base: 'main',
      remote: true,
      about: 'Try the new parser',
    });
    // Once it exists: the worktree icon and its own branch; the branch it started from is in the name and tip.
    const wt = await screen.findByLabelText(/^Worktree from main, branch uam\/[0-9a-f]{8}$/);
    expect(wt.textContent).toMatch(/^uam\/[0-9a-f]{8}$/);
  });

  test('starts in the Project folder where Settings say so; New worktree is one press away', async () => {
    const state = data.seed();
    state.settings.threads_in_folder = true;
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await draft(/unified-agent-manager/);
    expect(screen.getByRole('radio', { name: 'Project folder' }).getAttribute('aria-checked')).toBe('true');
    expect(strip().textContent).toBe(`Project folderNew worktree${FOLDER}`);
    await user.click(screen.getByRole('radio', { name: 'New worktree' }));
    expect(strip().textContent).toBe('Project folderNew worktreeorigin/mainRemote');
  });

  test('a new worktree on an existing branch checks it out, hides the toggle, and its Thread shows that branch', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await draft(/unified-agent-manager/);
    let menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^origin\/main/ }));
    expect(strip().textContent).toBe('Project folderNew worktreeorigin/main');
    expect(screen.queryByRole('button', { name: /^(Local|Remote): / })).toBeNull();
    // New branch takes the toggle back.
    menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^New branch/ }));
    expect(strip().textContent).toBe('Project folderNew worktreeorigin/mainRemote');
    menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^fix\/vterm-focus-replay/ }));
    await send(user, 'Finish the replay fix');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'worktree', branch: 'fix/vterm-focus-replay' });
    const wt = await screen.findByRole('button', { name: 'Worktree on fix/vterm-focus-replay' });
    expect(wt.textContent).toBe('fix/vterm-focus-replay');
  });

  test("Local starts a new worktree from the Project folder's branch, and Remote from origin's default branch again", async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await draft(/unified-agent-manager/);
    await user.click(screen.getByRole('button', { name: /^Remote: / }));
    expect(screen.getByRole('button', { name: `Branch New branch from ${FOLDER}` }).textContent).toBe(FOLDER);
    await user.click(screen.getByRole('button', { name: /^Local: / }));
    expect(screen.getByRole('button', { name: 'Branch New branch from origin/main' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Remote: / }));
    await send(user, 'Go on from here');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'worktree', base: FOLDER, about: 'Go on from here' });
  });

  test("Copilot's worktreeBaseRef: head starts a new worktree from the Project folder's branch", async () => {
    const state = data.seed();
    state.projects = state.projects.map((p) => (p.id === 'p1' ? { ...p, worktree_from_head: true } : p));
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await draft(/unified-agent-manager/);
    expect(strip().textContent).toBe(`Project folderNew worktree${FOLDER}Local`);
    await user.click(screen.getByRole('button', { name: /^Local: / }));
    expect(strip().textContent).toBe('Project folderNew worktreeorigin/mainRemote');
  });

  test('the Project folder sends no place', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await folderDraft(/notes-site/);
    await send(user, 'Add a sitemap');
    expect(create.mock.calls[0][0].place).toBeUndefined();
  });

  test('a failed branch read says why', async () => {
    vi.spyOn(api, 'projectBranches').mockRejectedValue(new Error('git is not answering'));
    const { user } = await draft(/unified-agent-manager/);
    await user.click(screen.getByRole('button', { name: /^Branch / }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read the branches: git is not answering');
  });
});

describe('a started Thread', () => {
  test('in its own worktree: the worktree icon and its own branch, the branch it started from and the path on hover', async () => {
    const { user } = await openTask('t15');
    const wt = screen.getByRole('button', { name: 'Worktree from main, branch uam/remove-unused-exports' });
    expect(wt.textContent).toBe('uam/remove-unused-exports');
    expect(wt.parentElement!.textContent).toBe(wt.textContent);
    expect(screen.queryByRole('button', { name: /^Branch / })).toBeNull();
    await user.hover(wt);
    await waitFor(() =>
      expect(document.querySelector('[data-popup="tooltip"]')?.textContent).toBe(
        'Worktree from mainuam/remove-unused-exports/home/user/.uam/worktrees/unified-agent-manager/uam-remove-unused-exports',
      ),
    );
  });

  test('in the Project folder: the branch alone, and a switch that waits for the folder', async () => {
    const { user } = await openTask('t3');
    expect(strip().textContent).toBe(FOLDER);
    expect(screen.queryByText('Current branch')).toBeNull();
    const menu = await openBranches(user);
    expect(menu.getByText(/is working/).textContent).toBe(
      'Fix re-attach redraw regression is working. The branch can change when it finishes.',
    );
    expect(menu.queryAllByRole('option')).toEqual([]);
  });

  test('switches at once when the folder is free', async () => {
    guard({});
    const switchBranch = vi.spyOn(api, 'switchBranch').mockResolvedValue({} as SessionSummary);
    const { user } = await openTask('t3');
    let menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^fix\/vterm-focus-replay/ }));
    expect(switchBranch).toHaveBeenCalledWith('t3', { mode: 'switch', branch: 'fix/vterm-focus-replay' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Switch the branch' })).toBeNull());
    menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^New branch/ }));
    expect(switchBranch).toHaveBeenLastCalledWith('t3', { mode: 'branch' });
  });

  test('a Thread that is working blocks its own switch', async () => {
    guard({});
    const { user } = await openTask('t1');
    const menu = await openBranches(user);
    expect(menu.getByText('This thread is working. The branch can change when it finishes.')).toBeTruthy();
    expect(menu.queryAllByRole('option')).toEqual([]);
  });

  test('a refused switch says why in the menu', async () => {
    guard({});
    vi.spyOn(api, 'switchBranch').mockRejectedValue(new Error('2 files not committed'));
    const { user } = await openTask('t3');
    const menu = await openBranches(user);
    await user.click(menu.getByRole('option', { name: /^main/ }));
    expect((await menu.findByRole('alert')).textContent).toBe('2 files not committed');
  });
});

/** The mock with what its Project p1 cannot do. */
function projectCannot(...unavailable: Unavailable[]) {
  const state = data.seed();
  state.projects = state.projects.map((p) => (p.id === 'p1' ? { ...p, unavailable } : p));
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

describe('what the service says cannot work is not shown', () => {
  test('a Project that offers no place shows its branch as text: no choice, no menu', async () => {
    projectCannot('branch', 'switch', 'worktree', 'worktree_remote');
    await draft(/unified-agent-manager/);
    expect(screen.queryByRole('radiogroup', { name: 'Where this thread runs' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Branch / })).toBeNull();
    expect(screen.getByTitle(FOLDER).textContent).toBe(FOLDER);
  });

  test('without a worktree to make there is no New worktree choice; the folder keeps its branch menu', async () => {
    projectCannot('worktree', 'worktree_remote');
    guard({});
    const { user } = await draft(/unified-agent-manager/);
    expect(screen.queryByRole('radio', { name: 'New worktree' })).toBeNull();
    const menu = await openBranches(user);
    expect(menu.getAllByRole('option')[0].textContent).toBe(`New branch from ${FOLDER}`);
  });

  test("without origin's copy to start from there is no Local/Remote", async () => {
    projectCannot('worktree_remote');
    const { user } = await draft(/unified-agent-manager/);
    await user.click(screen.getByRole('radio', { name: 'New worktree' }));
    expect(screen.getByRole('button', { name: `Branch New branch from ${FOLDER}` })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Local|Remote): / })).toBeNull();
  });

  test('each menu lists only the branches it can use', async () => {
    guard({
      branches: [
        { name: 'free', remote: false },
        { name: 'in-another-worktree', remote: false, unavailable: ['switch', 'worktree'] },
        { name: FOLDER, remote: false, unavailable: ['worktree'] },
        { name: 'origin/free', remote: true, unavailable: ['switch', 'worktree'] },
        { name: 'origin/new', remote: true },
      ],
    });
    const names = (menu: Awaited<ReturnType<typeof openBranches>>) =>
      menu.getAllByRole('option').map((o) => o.textContent);
    const { user } = await folderDraft(/unified-agent-manager/);
    let menu = await openBranches(user);
    expect(names(menu)).toEqual([`New branch from ${FOLDER}`, 'free', FOLDER, 'origin/new']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('radio', { name: 'New worktree' }));
    menu = await openBranches(user);
    expect(names(menu)).toEqual(['New branch from origin/main', 'free', 'origin/new']);
  });

  test('a started Thread whose folder cannot change branch shows the branch as text', async () => {
    projectCannot('branch', 'switch', 'worktree', 'worktree_remote');
    await openTask('t3');
    expect(screen.queryByRole('button', { name: /^Branch / })).toBeNull();
    expect(screen.getByTitle(FOLDER).textContent).toBe(FOLDER);
  });
});
