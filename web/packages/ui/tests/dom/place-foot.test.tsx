// Where a Thread runs, under the composer (footer A, blocks). Mock p1: t1 works in its folder, t3 is finished there, t15 runs in
// its own worktree; the folder is on feat/web-project-defaults-and-sidebar-revamp.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type BranchList, type SessionSummary, type Unavailable } from '../../src/api';
import * as data from '../../src/mock/data';
import {
  closeModels,
  composer,
  fill,
  findNewThread,
  openModels,
  openTask,
  projectRow,
  renderApp,
  sidebar,
  type User,
} from './render';

afterEach(() => vi.restoreAllMocks());

const FOLDER = 'feat/web-project-defaults-and-sidebar-revamp';

async function draft(project: RegExp) {
  const r = renderApp();
  const side = await sidebar();
  await r.user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
  await r.user.click(await projectRow(project));
  await screen.findByRole('textbox', { name: 'Message' });
  return r;
}

/** The control that says where a new Thread runs. */
const place = () => screen.getByRole('button', { name: /^Place: / });
const face = () => place().getAttribute('aria-label')!.replace('Place: ', '');

type Menu = Awaited<ReturnType<typeof openPlaces>>;
async function openPlaces(user: User) {
  await user.click(place());
  const menu = within(await screen.findByRole('dialog', { name: 'Where the thread runs' }));
  await waitFor(() => expect(menu.queryByText('Reading branches…')).toBeNull());
  return menu;
}
/** The accessible names of the rows: the place, the branch and what is said beside it. */
const rows = (menu: Menu) => menu.getAllByRole('option').map((o) => o.getAttribute('aria-label') ?? o.textContent);
const placeRow = (menu: Menu, name: RegExp) => menu.getByRole('option', { name });
async function pickPlace(user: User, name: RegExp) {
  const menu = await openPlaces(user);
  await user.click(placeRow(menu, name));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Where the thread runs' })).toBeNull());
}
const AS_IT_IS = /^Project folder .*/;

/** A draft whose owner picked the Project folder over the new worktree it starts with. */
async function folderDraft(project: RegExp) {
  const r = await draft(project);
  const menu = await openPlaces(r.user);
  await r.user.click(menu.getAllByRole('option', { name: AS_IT_IS })[0]);
  await waitFor(() => expect(face()).toMatch(/^Project folder on /));
  return r;
}

/** The strip under the composer of a started Thread: the element after the composer's form. */
const strip = () => screen.getByRole('button', { name: /^Branch / }).parentElement!;

async function openBranches(user: User) {
  await user.click(screen.getByRole('button', { name: /^Branch / }));
  const menu = within(await screen.findByRole('dialog', { name: 'Switch the branch' }));
  await waitFor(() => expect(menu.queryByText('Reading branches…')).toBeNull());
  return menu;
}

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
  test('one control says where it runs, and the menu names the Thread that keeps the folder on its branch', async () => {
    const { user } = await folderDraft(/unified-agent-manager/);
    expect(face()).toBe(`Project folder on ${FOLDER}`);
    expect(place().textContent).toBe(`Project folder on${FOLDER}`);
    const menu = await openPlaces(user);
    expect(menu.getByText('Fix re-attach redraw regression').parentElement!.textContent).toBe(
      'Fix re-attach redraw regression is working. The branch can change when it finishes.',
    );
    // The folder cannot change while it works, so only the folder as it is and the new worktrees are listed.
    expect(rows(menu)).toEqual([
      'New worktree with a new branch, from origin/main the newest commit there',
      `New worktree with a new branch, from ${FOLDER} as the folder has it`,
      `Project folder As it is, on ${FOLDER}`,
    ]);
    expect(menu.getByRole('option', { selected: true }).textContent).toBe(`As it is, on ${FOLDER}`);
    // The name says it too: the branch alone is the same for both.
    expect(menu.getByRole('option', { name: `Project folder As it is, on ${FOLDER}` })).toBeTruthy();
  });

  test('every control of the field has an accessible name and a visible name or tooltip; Tab reaches the place and shows its tooltip', async () => {
    const { user } = await draft(/notes-site/);
    const form = composer().closest('form')!;
    const chips = [...within(form).getAllByRole('button'), place()];
    // Every chip is named for assistive tech; one without visible words shows a tooltip.
    expect([
      ...within(form).getAllByRole('button', { name: /\S/ }),
      screen.getByRole('button', { name: /^Place: \S/ }),
    ]).toHaveLength(chips.length);
    for (const chip of chips.filter((c) => !c.textContent?.trim())) {
      await user.hover(chip);
      await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBeTruthy());
      await user.unhover(chip);
    }
    while (document.activeElement !== place()) await user.tab();
    // A long branch is cut on the button; the tooltip has all of it.
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(face()));
  });

  test('Tab or Esc in Find a branch closes the menu and leaves focus on the place', async () => {
    guard({});
    const { user } = await folderDraft(/unified-agent-manager/);
    const menu = () => screen.queryByRole('dialog', { name: 'Where the thread runs' });
    for (const key of ['{Tab}', '{Shift>}{Tab}{/Shift}', '{Escape}']) {
      place().focus();
      await user.keyboard('{Enter}');
      const find = await within(await screen.findByRole('dialog')).findByRole('combobox', { name: 'Find a branch' });
      await waitFor(() => expect(document.activeElement).toBe(find));
      await user.keyboard(key);
      await waitFor(() => expect(menu()).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(place()));
    }
  });

  test('Esc closes the menu also while the focus is still on the place, just after it opened', async () => {
    guard({});
    const { user } = await folderDraft(/unified-agent-manager/);
    const gone = () =>
      waitFor(() => expect(screen.queryByRole('dialog', { name: 'Where the thread runs' })).toBeNull());
    await openPlaces(user);
    fireEvent.keyDown(place(), { key: 'Escape' });
    await gone();
    // A press on the button still opens it once and closes it once.
    await openPlaces(user);
    await user.click(place());
    await gone();
  });

  test('uncommitted files leave only a new branch for the folder, which is sent with the first message', async () => {
    guard({ uncommitted: 4 });
    const create = vi.spyOn(api, 'createSession');
    const { user } = await folderDraft(/unified-agent-manager/);
    const menu = await openPlaces(user);
    expect(menu.getByText('4 files not committed. Commit them to switch to another branch.')).toBeTruthy();
    // Only a new branch takes the changes along, so it is the only other row of the folder.
    expect(rows(menu).filter((row) => !row.startsWith('New worktree'))).toEqual([
      `Project folder As it is, on ${FOLDER}`,
      `Project folder New branch, from ${FOLDER}`,
    ]);
    const fresh = menu.getAllByRole('option').at(-1)!;
    expect(fresh.textContent).toBe(`New branch, from ${FOLDER}`);
    await user.click(fresh);
    expect(face()).toBe(`New branch in the folder, from ${FOLDER}`);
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
      await pickPlace(user, /^Switch the folder to feat\/settings-rail/);
      await user.clear(composer());
      await user.type(composer(), '@redraw_');
    }
    expect(screen.getByRole('listbox', { name: 'Threads and files' })).toBeTruthy();
    expect(screen.queryByRole('option', option)).toBeNull();
    expect(composer().hasAttribute('aria-activedescendant')).toBe(false);
  });

  test('an existing local or remote branch is switched to by the first message, and the @ picker lists it', async () => {
    guard({});
    const create = vi.spyOn(api, 'createSession');
    const files = vi.spyOn(api, 'projectFiles');
    const { user } = await folderDraft(/unified-agent-manager/);
    await pickPlace(user, /^Switch the folder to feat\/settings-rail/);
    expect(face()).toBe('Project folder, switched to feat/settings-rail');
    const menu = await openPlaces(user);
    const chosen = placeRow(menu, /^Switch the folder to feat\/settings-rail/);
    expect(chosen.getAttribute('aria-selected')).toBe('true');
    // The checked row holds the highlight on open.
    const find = menu.getByRole('combobox', { name: 'Find a branch' });
    await waitFor(() => expect(find.getAttribute('aria-activedescendant')).toBe(chosen.id));
    await user.type(find, 'release/1.4');
    // The search also finds the branch for a new worktree; the folder's own row is the second one.
    await user.click(placeRow(menu, /^Switch the folder to origin\/release\/1\.4/));
    expect(face()).toBe('Project folder, switched to origin/release/1.4');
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
    expect(face()).toBe('New worktree from origin/main');
    const menu = await openPlaces(user);
    // The new branches first, origin's checked, then the existing ones; no guard.
    const options = menu.getAllByRole('option');
    expect(rows(menu).slice(0, 2)).toEqual([
      'New worktree with a new branch, from origin/main the newest commit there',
      `New worktree with a new branch, from ${FOLDER} as the folder has it`,
    ]);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(placeRow(menu, /^New worktree on a branch that exists origin\/main/)).toBeTruthy();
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

  test('starts in the Project folder where Settings say so; a new worktree is one choice away', async () => {
    const state = data.seed();
    state.settings.threads_in_folder = true;
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await draft(/unified-agent-manager/);
    expect(face()).toBe(`Project folder on ${FOLDER}`);
    await pickPlace(user, /, from origin\/main /);
    expect(face()).toBe('New worktree from origin/main');
  });

  test('a new worktree on an existing branch checks it out, and its Thread shows that branch', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await draft(/unified-agent-manager/);
    await pickPlace(user, /^New worktree on a branch that exists origin\/main/);
    expect(face()).toBe('New worktree on origin/main');
    await pickPlace(user, /, from origin\/main /);
    expect(face()).toBe('New worktree from origin/main');
    await pickPlace(user, /^New worktree on a branch that exists fix\/vterm-focus-replay/);
    await send(user, 'Finish the replay fix');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'worktree', branch: 'fix/vterm-focus-replay' });
    const wt = await screen.findByRole('button', { name: 'Worktree on fix/vterm-focus-replay' });
    expect(wt.textContent).toBe('fix/vterm-focus-replay');
  });

  test("a new worktree starts from origin's default branch, or from the Project folder's branch", async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await draft(/unified-agent-manager/);
    await pickPlace(user, /as the folder has it$/);
    expect(face()).toBe(`New worktree from ${FOLDER}`);
    await pickPlace(user, /the newest commit there$/);
    expect(face()).toBe('New worktree from origin/main');
    await pickPlace(user, /as the folder has it$/);
    await send(user, 'Go on from here');
    expect(create.mock.calls[0][0].place).toEqual({ mode: 'worktree', base: FOLDER, about: 'Go on from here' });
  });

  test("Copilot's worktreeBaseRef: head starts a new worktree from the Project folder's branch", async () => {
    const state = data.seed();
    state.projects = state.projects.map((p) => (p.id === 'p1' ? { ...p, worktree_from_head: true } : p));
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await draft(/unified-agent-manager/);
    expect(face()).toBe(`New worktree from ${FOLDER}`);
    await pickPlace(user, /the newest commit there$/);
    expect(face()).toBe('New worktree from origin/main');
  });

  test('the Project folder sends no place', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = await folderDraft(/notes-site/);
    await send(user, 'Add a sitemap');
    expect(create.mock.calls[0][0].place).toBeUndefined();
  });

  test('a failed branch read says why, and the places without a branch to choose stay', async () => {
    vi.spyOn(api, 'projectBranches').mockRejectedValue(new Error('git is not answering'));
    const { user } = await draft(/unified-agent-manager/);
    await user.click(place());
    expect((await screen.findByRole('alert')).textContent).toBe('Could not read the branches: git is not answering');
    expect(screen.getAllByRole('option').length).toBeGreaterThan(2);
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
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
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
    expect(menu.queryByRole('combobox', { name: 'Find a branch' })).toBeNull();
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
    expect(screen.queryByRole('button', { name: /^Place: / })).toBeNull();
    expect(screen.getByTitle(`Project folder on ${FOLDER}`).textContent).toBe(`Project folder on ${FOLDER}`);
  });

  test('without a worktree to make there is no place for one; the folder keeps its branches', async () => {
    projectCannot('worktree', 'worktree_remote');
    guard({});
    const { user } = await draft(/unified-agent-manager/);
    expect(face()).toBe(`Project folder on ${FOLDER}`);
    const menu = await openPlaces(user);
    expect(rows(menu).filter((row) => /worktree/.test(row))).toEqual([]);
    expect(menu.getAllByRole('option')[1].textContent).toBe(`New branch, from ${FOLDER}`);
  });

  test("without origin's copy to start from, a new worktree starts from the folder's branch alone", async () => {
    projectCannot('worktree_remote');
    const { user } = await draft(/unified-agent-manager/);
    const menu = await openPlaces(user);
    expect(rows(menu).filter((row) => /new branch/.test(row))).toEqual([
      `New worktree with a new branch, from ${FOLDER} as the folder has it`,
    ]);
    await user.keyboard('{Escape}');
    await pickPlace(user, /as the folder has it$/);
    expect(face()).toBe(`New worktree from ${FOLDER}`);
  });

  test('each place lists only the branches it can use', async () => {
    guard({
      branches: [
        { name: 'free', remote: false },
        { name: 'in-another-worktree', remote: false, unavailable: ['switch', 'worktree'] },
        { name: FOLDER, remote: false, unavailable: ['worktree'] },
        { name: 'origin/free', remote: true, unavailable: ['switch', 'worktree'] },
        { name: 'origin/new', remote: true },
      ],
    });
    const { user } = await folderDraft(/unified-agent-manager/);
    let menu = await openPlaces(user);
    const existing = () => rows(menu).filter((row) => /^(Switch|New worktree on)/.test(row));
    expect(existing()).toEqual(['Switch the folder to free', 'Switch the folder to origin/new']);
    // A search finds a branch for each place.
    await user.type(menu.getByRole('combobox', { name: 'Find a branch' }), 'free');
    expect(rows(menu)).toEqual(['New worktree on a branch that exists free', 'Switch the folder to free']);
    await user.keyboard('{Escape}');
    await pickPlace(user, /the newest commit there$/);
    menu = await openPlaces(user);
    expect(existing()).toEqual([
      'New worktree on a branch that exists free',
      'New worktree on a branch that exists origin/new',
    ]);
  });

  test('a started Thread whose folder cannot change branch shows the branch as text', async () => {
    projectCannot('branch', 'switch', 'worktree', 'worktree_remote');
    await openTask('t3');
    expect(screen.queryByRole('button', { name: /^Branch / })).toBeNull();
    expect(screen.getByTitle(FOLDER).textContent).toBe(FOLDER);
  });
});

test('a draft keeps its permissions and its place after a reload, and an empty one starts on the defaults', async () => {
  const open = async () => {
    const view = renderApp('#new=p1');
    await findNewThread('unified-agent-manager');
    return view;
  };
  const allowsAll = async ({ user }: Awaited<ReturnType<typeof open>>, choose = false) => {
    const radio = (await openModels(user)).getByRole<HTMLInputElement>('radio', { name: 'Allow all' });
    const was = radio.checked;
    if (choose) await user.click(radio);
    await closeModels(user);
    return was;
  };
  const first = await open();
  expect(await allowsAll(first, true)).toBe(false);
  first.unmount();

  // Nothing was written, so there is no draft that the choice belongs to.
  const second = await open();
  expect(await allowsAll(second, true)).toBe(false);
  await fill(second.user, composer(), 'Remove the old pages');
  const start = face();
  await second.user.click(placeRow(await openPlaces(second.user), /As it is, on/));
  await waitFor(() => expect(face()).not.toBe(start));
  const chosen = face();
  await waitFor(() => expect(localStorage.getItem('uam.draft.new.p1') ?? '').toContain('Remove the old pages'));
  second.unmount();

  const third = await open();
  expect(composer().value).toBe('Remove the old pages');
  expect(face()).toBe(chosen);
  expect(await allowsAll(third)).toBe(true);
});
