import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type Badge } from '../../src/api';
import { AppProvider, ProjectBadge, type AppContextValue } from '../../src/components/common';
import * as data from '../../src/mock/data';
import type { Connection } from '../../src/state';
import { RemoveProject } from '../../src/components/project/RemoveProject';
import {
  addPage,
  editProject,
  openMenu,
  openSearch,
  openSubmenu,
  openTask,
  projectRow,
  renderApp,
  sidebar,
  type User,
  openProjects,
  sectionRows,
  taskRow,
  wide,
} from './render';

/** Opens the page that adds a project, from the sidebar. */
async function openAdd(user: User) {
  // Home has it twice: over the list, as beside a thread, and in words beside the title.
  await user.click((await sidebar()).getAllByRole('button', { name: 'New thread' })[0]);
  await user.click(await projectRow(/^Add a project/));
  return addPage();
}

/** The same page alone, by its address, with the list of its folders. */
async function addAlone() {
  const { user } = renderApp('#add-project');
  const page = await addPage();
  const list = await page.findByRole('listbox', { name: 'Folders' });
  await within(list).findByRole('option', { name: /^projects/ });
  return { user, page, list, folders: within(list) };
}
type Page = Awaited<ReturnType<typeof addPage>>;

const pathField = (page: Page) => page.getByRole('textbox', { name: 'Folder path' });
const addButton = (page: Page) => page.getByRole('button', { name: 'Add project' });
/** The last part of the path: the folder that the project gets. */
const chosen = (page: Page) => page.getByRole('group', { name: 'Folder path' }).querySelector('[aria-current]');
const projectWrites = (requests: { mock: { calls: Parameters<typeof fetch>[] } }) =>
  requests.mock.calls.filter(([url, init]) => url === '/api/projects' && init?.method === 'POST');
const addGone = () => waitFor(() => expect(screen.queryByRole('region', { name: 'Add a project' })).toBeNull());

describe('add project', () => {
  test('a typed path has to be opened before Add project works, and the project gets the name and an icon', async () => {
    const { user } = renderApp();
    const requests = vi.spyOn(window, 'fetch');
    onTestFinished(() => requests.mockRestore());
    const page = await openAdd(user);
    await page.findByRole('option', { name: /^projects/ });
    await user.type(pathField(page), '/home/user/projects/scratch');
    expect(addButton(page)).toHaveProperty('disabled', true);
    expect(page.getByText('First open the path.')).toBeTruthy();
    fireEvent.keyDown(pathField(page), { key: 'Enter', ctrlKey: true });
    expect(projectWrites(requests)).toHaveLength(0);
    await user.click(page.getByRole('button', { name: 'Open' }));
    await page.findByText('No folders here');
    expect(chosen(page)?.textContent).toBe('scratch');
    expect(page.queryByText('First open the path.')).toBeNull();
    await user.type(page.getByRole('textbox', { name: 'Name' }), 'Scratch pad');
    expect(projectWrites(requests)).toHaveLength(0);
    await user.click(addButton(page));
    await addGone();
    expect(projectWrites(requests).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { dir: '/home/user/projects/scratch', name: 'Scratch pad' },
    ]);
    const suggestions = requests.mock.calls.filter(([url]) => String(url).endsWith('/icon'));
    expect(suggestions).toHaveLength(1);
    expect(JSON.parse(String(suggestions[0][1]?.body))).toEqual({ assign: true });
    expect((await openProjects(user)).getByRole('button', { name: /^Scratch pad / })).toBeTruthy();
  });

  test('what is written stays when the page closes, and is gone once the project is added', async () => {
    const { user } = renderApp('#add-project');
    let page = await addPage();
    await user.dblClick(await page.findByRole('option', { name: /^projects/ }));
    await page.findByRole('option', { name: /^scratch/ });
    await user.type(page.getByRole('textbox', { name: 'Name' }), 'Scratch pad');
    await user.click(page.getByRole('button', { name: 'New folder' }));
    await user.type(await page.findByRole('textbox', { name: 'Name of the new folder' }), 'fresh');
    await user.click(page.getByRole('button', { name: 'Close' }));
    await addGone();
    page = await openAdd(user);
    expect(page.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Scratch pad');
    expect(page.getByRole('textbox', { name: 'Name of the new folder' })).toHaveProperty('value', 'fresh');
    await user.click(page.getByRole('button', { name: 'Create' }));
    expect(await page.findByRole('option', { name: /^fresh/, selected: true })).toBeTruthy();
    await waitFor(() => expect(addButton(page)).toHaveProperty('disabled', false));
    await user.click(addButton(page));
    await addGone();
    page = await openAdd(user);
    expect(page.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', '');
    expect(page.queryByRole('textbox', { name: 'Name of the new folder' })).toBeNull();
  });

  test('a folder that has a project says so, and Add project shows the threads of that project', async () => {
    const { user, page, folders } = await addAlone();
    await user.click(folders.getByRole('option', { name: /^dotfiles.*is a project/ }));
    await user.click(addButton(page));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Projects: dotfiles' }).textContent).toBe('dotfiles'),
    );
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p2"');
    await addGone();
  });

  test('the recent folders open at a press, without those that have a project', async () => {
    const { user, page } = await addAlone();
    // One list for a narrow place, and one for the column.
    const recent = page.getAllByRole('list', { name: 'Recent folders' }).at(-1)!;
    const rows = within(recent).getAllByRole('button');
    expect(rows.map((row) => row.textContent?.trim())).toEqual(['scratch /home/user/projects']);
    await user.click(rows[0]);
    await waitFor(() => expect(chosen(page)?.textContent).toBe('scratch'));
    expect(page.getByRole('textbox', { name: 'Name' })).toHaveProperty('placeholder', 'scratch');
  });

  test('a path that is not there stays to be corrected, with the reason, and cannot be added', async () => {
    const { user, page, list, folders } = await addAlone();
    await user.type(pathField(page), '/home/user/project{Enter}');
    expect((await page.findByRole('alert')).textContent).toBe('This folder does not exist');
    expect(pathField(page)).toHaveProperty('value', '/home/user/project');
    expect(addButton(page)).toHaveProperty('disabled', true);
    expect(folders.getByRole('option', { name: /^projects/ })).toBeTruthy();
    await user.type(pathField(page), 's');
    expect(page.queryByRole('alert')).toBeNull();
    await user.keyboard('{Enter}');
    expect(await folders.findByRole('option', { name: /^archive/ })).toBeTruthy();
    expect(chosen(page)?.textContent).toBe('projects');
    expect(pathField(page)).toHaveProperty('value', '');
    expect(document.activeElement).toBe(list);
    await waitFor(() => expect(addButton(page)).toHaveProperty('disabled', false));
    // The next written path starts from the folder that shows now.
    await user.type(pathField(page), 'nowhere/at/all{Enter}');
    await page.findByRole('alert');
    await waitFor(() => expect(list.getAttribute('aria-busy')).not.toBe('true'));
    await new Promise((r) => setTimeout(r, 100));
    expect(page.getByRole('alert')).toBeTruthy();
    expect(pathField(page)).toHaveProperty('value', 'nowhere/at/all');
    expect(chosen(page)?.textContent).toBe('projects');
    await user.type(pathField(page), '{Escape}');
    await waitFor(() => expect(addButton(page)).toHaveProperty('disabled', false));
  });

  test('in a folder past the listing cap, the letters ask the server and find a folder the listing left out', async () => {
    const original = api.listDirs;
    // The cap left archive out of the projects folder's listing.
    const list = vi.spyOn(api, 'listDirs').mockImplementation(async (path, hidden, filter) => {
      const listing = await original(path, hidden, filter);
      return filter || !path?.endsWith('/projects')
        ? listing
        : { ...listing, entries: listing.entries.filter((e) => e.name !== 'archive'), truncated: true };
    });
    try {
      const { user, page, folders } = await addAlone();
      await user.type(pathField(page), '/home/user/projects{Enter}');
      expect(await page.findByText('Showing the first 1,000. Type a name to search them all.')).toBeTruthy();
      expect(folders.queryByRole('option', { name: /^archive/ })).toBeNull();
      await user.type(pathField(page), 'arch');
      expect(await folders.findByRole('option', { name: /^archive/ })).toBeTruthy();
      expect(list).toHaveBeenLastCalledWith('/home/user/projects', false, 'arch');
    } finally {
      list.mockRestore();
    }
  });

  test('folders open immediately, letters filter them, and a selected folder supplies the default name', async () => {
    const { user } = renderApp();
    const page = await openAdd(user);
    const folders = within(await page.findByRole('listbox', { name: 'Folders' }));
    // Home first; folders sorted, dot-folders hidden.
    const projects = await folders.findByRole('option', { name: /^projects/ });
    expect(folders.queryByRole('option', { name: /^\.config/ })).toBeNull();
    await user.click(page.getByRole('checkbox', { name: 'Hidden folders' }));
    expect(await folders.findByRole('option', { name: /^\.config/ })).toBeTruthy();
    await user.dblClick(projects);
    expect(await folders.findByRole('option', { name: /^archive.*link/ })).toBeTruthy();
    expect(folders.getByRole('option', { name: /^scratch.*git repository/ })).toBeTruthy();
    expect(chosen(page)?.textContent).toBe('projects');
    await user.type(pathField(page), 'arch');
    expect(folders.queryByRole('option', { name: /^notes-site/ })).toBeNull();
    expect(addButton(page)).toHaveProperty('disabled', true);
    expect(page.getByText('First choose a folder.')).toBeTruthy();
    await user.click(folders.getByRole('option', { name: /^archive/ }));
    expect(folders.getByRole('option', { name: /^archive/ }).getAttribute('aria-selected')).toBe('true');
    // Leaving the optional name empty lets the folder's own name become the name of the project.
    expect(page.getByRole('textbox', { name: 'Name' })).toHaveProperty('placeholder', 'archive');
    const suggest = vi.spyOn(api, 'suggestProjectIcon');
    await user.click(page.getByRole('checkbox', { name: /Let AI choose an icon/ }));
    await user.click(addButton(page));
    await addGone();
    expect((await openProjects(user)).getByRole('button', { name: /^archive / })).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
  });

  test('Enter after some letters opens the folder with that name, and a name in it opens too', async () => {
    const { user, page, folders } = await addAlone();
    await user.type(pathField(page), 'proj{Enter}');
    await folders.findByRole('option', { name: /^archive/ });
    expect(chosen(page)?.textContent).toBe('projects');
    await user.click(page.getByRole('button', { name: 'Up to the folder above' }));
    await folders.findByRole('option', { name: /^dotfiles/ });
    await user.type(pathField(page), 'projects/scratch{Enter}');
    await waitFor(() => expect(chosen(page)?.textContent).toBe('scratch'));
    expect(await page.findByText('No folders here')).toBeTruthy();
  });

  test('a failed new folder keeps the keyboard in its name, so Esc closes only the New folder row', async () => {
    const { user, page, folders } = await addAlone();
    await user.dblClick(folders.getByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(page.getByRole('button', { name: 'New folder' }));
    const name = await page.findByRole<HTMLInputElement>('textbox', { name: 'Name of the new folder' });
    // A browser moves focus off a field it disables, as the name is while the folder is made; Happy DOM keeps it.
    let moving = false;
    const watch = new MutationObserver(() => {
      if (moving || !name.disabled || document.activeElement !== name) return;
      moving = true;
      name.disabled = false;
      name.blur();
      name.disabled = true;
      moving = false;
    });
    watch.observe(name, { attributes: true, attributeFilter: ['disabled'] });
    onTestFinished(() => watch.disconnect());
    await user.type(name, 'archive{Enter}');
    expect((await page.findByRole('alert')).textContent).toBe('A folder with this name already exists');
    await waitFor(() => expect(document.activeElement).toBe(name));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('textbox', { name: 'Name of the new folder' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Add a project' })).toBeTruthy();
    expect(folders.getByRole('option', { name: /^archive/ })).toBeTruthy();
  });

  test('folder creation and keyboard navigation preserve the selection and refuse unreadable folders', async () => {
    const { user, page, list, folders } = await addAlone();
    const requests = vi.spyOn(window, 'fetch');
    onTestFinished(() => requests.mockRestore());
    await user.dblClick(folders.getByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(page.getByRole('button', { name: 'New folder' }));
    const name = await page.findByRole('textbox', { name: 'Name of the new folder' });
    await user.type(name, 'archive{Enter}');
    expect((await page.findByRole('alert')).textContent).toBe('A folder with this name already exists');
    await user.clear(name);
    await user.type(name, 'fresh');
    expect(addButton(page)).toHaveProperty('disabled', true);
    expect(page.getByText('First create the folder.')).toBeTruthy();
    fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
    expect(projectWrites(requests)).toHaveLength(0);
    await user.click(page.getByRole('button', { name: 'Create' }));
    expect(await folders.findByRole('option', { name: /^fresh/, selected: true })).toBeTruthy();
    expect(chosen(page)?.textContent).toBe('fresh');
    await waitFor(() => expect(list.getAttribute('aria-busy')).not.toBe('true'));
    await folders.findByRole('option', { name: /^archive/ });
    list.focus();
    await user.keyboard('{Home}');
    expect(folders.getByRole('option', { name: /^archive/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowDown}');
    expect(folders.getByRole('option', { name: /^fresh/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('u');
    expect(folders.getByRole('option', { name: /^unified-agent-manager/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Backspace}');
    expect(await folders.findByRole('option', { name: /^projects/ })).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Up to the folder above' }));
    expect(await folders.findByRole('option', { name: /^user/ })).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Up to the folder above' }));
    await user.click(await folders.findByRole('option', { name: /^root/ }));
    await user.keyboard('{Enter}');
    expect(await page.findByText("You don't have access to this folder")).toBeTruthy();
    expect(addButton(page)).toHaveProperty('disabled', true);
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(projectWrites(requests)).toHaveLength(0);
    await user.keyboard('{Escape}');
    await addGone();
  });

  test('loading another folder blocks Add project and its keyboard shortcut until that listing arrives', async () => {
    const { user, page, list, folders } = await addAlone();
    const fetch = window.fetch;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).includes('/api/fs/dirs?path=%2Fhome%2Fuser%2Fprojects')) await pending;
      return fetch(input, init);
    });
    try {
      await user.dblClick(folders.getByRole('option', { name: /^projects/ }));
      await waitFor(() => expect(list.getAttribute('aria-busy')).toBe('true'));
      expect(addButton(page)).toHaveProperty('disabled', true);
      fireEvent.keyDown(list, { key: 'Enter', ctrlKey: true });
      expect(projectWrites(requests)).toHaveLength(0);
      release();
      await folders.findByRole('option', { name: /^archive/ });
      await waitFor(() => expect(addButton(page)).toHaveProperty('disabled', false));
      fireEvent.keyDown(list, { key: 'Enter', ctrlKey: true });
      await addGone();
      expect(projectWrites(requests).map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
        { dir: '/home/user/projects' },
      ]);
    } finally {
      release();
      requests.mockRestore();
    }
  });

  test('a folder that the service refuses keeps the page with the reason under the button', async () => {
    const refuse = vi.spyOn(api, 'createProject').mockRejectedValue(new ApiError(400, 'the folder is not readable'));
    onTestFinished(() => refuse.mockRestore());
    const { user, page, folders } = await addAlone();
    await user.click(addButton(page));
    expect((await page.findByRole('alert')).textContent).toBe('the folder is not readable');
    // It is about that folder, and not about the next one.
    await user.click(folders.getByRole('option', { name: /^projects/ }));
    expect(page.queryByRole('alert')).toBeNull();
  });
});

const savedProject = async (id = 'p3') => (await api.projects()).find((p) => p.id === id)!;
const editGone = () => waitFor(() => expect(screen.queryByRole('region', { name: 'Edit project' })).toBeNull());

describe('edit project', () => {
  test('a discovered icon follows the project, leaves the choice usable and can be overridden or restored', async () => {
    const { user, mock } = renderApp();
    const page = await editProject(user, 'notes-site');
    const project = await savedProject();
    const button = page.getByRole('button', { name: 'Icon and color' });
    const preview = () => button.querySelector('[data-project-icon]')!;
    const fallback = preview().getAttribute('data-project-icon');
    const update = (version: string, badge: Partial<Badge> = {}) => {
      const image = { path: 'public/icon.svg', url: `/api/projects/p3/icon?v=${version}` };
      act(() => mock.broadcast('project', { project: { ...project, badge: { ...project.badge, ...badge, image } } }));
      return image.url;
    };

    const first = update('1');
    await page.findByText('Using public/icon.svg');
    const img = preview().querySelector('img')!;
    expect(img.getAttribute('src')).toBe(first);
    expect(img.getAttribute('alt')).toBe('');
    fireEvent.error(img);
    expect(preview().getAttribute('data-project-icon')).toBe(fallback);
    const replacement = update('2');
    await waitFor(() => expect(preview().querySelector('img')?.getAttribute('src')).toBe(replacement));
    await user.click(button);
    const icons = within(await screen.findByRole('dialog', { name: 'Icon and color' }));
    const book = icons.getByRole('radio', { name: 'Book' });
    await user.click(book);
    expect(preview().getAttribute('data-project-icon')).toBe('book');
    await waitFor(async () => expect((await savedProject()).badge).toMatchObject({ pinned: true, icon: 'book' }));
    await user.click(icons.getByRole('button', { name: 'Use the project’s icon file' }));
    await waitFor(async () => expect((await savedProject()).badge.pinned).toBe(false));
    const again = update('3', { icon: 'book', pinned: false });
    await waitFor(() => expect(preview().querySelector('img')?.getAttribute('src')).toBe(again));
    await user.click(icons.getByRole('radio', { name: 'Cyan' }));
    await waitFor(async () => {
      const { badge } = await savedProject();
      expect(badge).toMatchObject({ pinned: false, color: 'cyan', icon: 'book' });
      expect(badge.image).toBeUndefined();
    });
  });

  test('an icon that did not load is asked for again after a lost connection, not for another Thread', () => {
    const badge = { text: 'NS', color: 'teal', image: { path: 'icon.svg', url: '/api/projects/p3/icon?v=1' } } as Badge;
    const at = (connection: Connection) => (
      <AppProvider value={{ meta: null } as AppContextValue} connection={connection}>
        <ProjectBadge badge={badge} />
      </AppProvider>
    );
    const { container, rerender } = render(at('connected'));
    const img = () => container.querySelector('img');
    fireEvent.error(img()!);
    expect(img()).toBeNull();
    // Another Thread opens its own stream; the service was there all the time.
    rerender(at('connecting'));
    expect(img()).toBeNull();
    rerender(at('connected'));
    expect(img()).toBeNull();
    // Not while the service is away; once it is back, and the picture then stays.
    rerender(at('reconnecting'));
    expect(img()).toBeNull();
    rerender(at('connected'));
    expect(img()?.getAttribute('src')).toBe(badge.image!.url);
    fireEvent.load(img()!);
    rerender(at('connecting'));
    rerender(at('connected'));
    expect(img()).toBeTruthy();
    // The stream can outlive a request that failed as a phone woke.
    for (const [target, event] of [
      [window, 'online'],
      [document, 'visibilitychange'],
    ] as const) {
      fireEvent.error(img()!);
      expect(img()).toBeNull();
      fireEvent(target, new Event(event));
      expect(img(), event).toBeTruthy();
    }
  });

  test('a pressed icon and color are saved at once, and Undo brings back the ones from before the choice', async () => {
    const { user } = renderApp();
    const suggest = vi.spyOn(api, 'suggestProjectIcon');
    onTestFinished(() => suggest.mockRestore());
    const page = await editProject(user, 'notes-site');
    const original = (await savedProject()).badge;
    const button = page.getByRole('button', { name: 'Icon and color' });
    const preview = () => button.querySelector('[data-project-icon]')?.getAttribute('data-project-icon');
    const initial = preview();
    expect(initial).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
    await user.click(button);
    const icons = within(await screen.findByRole('dialog', { name: 'Icon and color' }));
    await user.click(icons.getByRole('radio', { name: 'Book' }));
    expect(preview()).toBe('book');
    await user.click(icons.getByRole('radio', { name: 'Rocket' }));
    await user.click(icons.getByRole('radio', { name: 'Cyan' }));
    await waitFor(async () =>
      expect((await savedProject()).badge).toEqual({ ...original, icon: 'rocket', color: 'cyan', pinned: true }),
    );
    await user.click(icons.getByRole('button', { name: 'Pick one for me' }));
    await waitFor(() => expect(preview()).toBe('package'));
    expect(suggest.mock.calls).toEqual([['p3', { exclude: 'rocket' }]]);
    await waitFor(async () => expect((await savedProject()).badge).toMatchObject({ icon: 'package', pinned: false }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Icon and color' })).toBeNull());
    await user.click(await page.findByRole('button', { name: 'Undo' }));
    expect(await page.findByText('Undone')).toBeTruthy();
    expect(preview()).toBe(initial);
    expect((await savedProject()).badge).toMatchObject({ color: original.color, pinned: false });
  });

  test('an emoji of an earlier version stays until another icon is chosen, and Undo brings it back', async () => {
    const { user } = renderApp();
    const old = { icon: '🐙', color: 'pink' as const, pinned: true };
    await api.updateProject('p3', { badge: old });
    const page = await editProject(user, 'notes-site');
    const button = page.getByRole('button', { name: 'Icon and color' });
    await waitFor(() => expect(button.textContent).toBe('🐙'));
    await user.click(button);
    const icons = within(await screen.findByRole('dialog', { name: 'Icon and color' }));
    const offered = within(icons.getByRole('radiogroup', { name: 'Icon' })).getAllByRole<HTMLInputElement>('radio');
    expect(offered).toHaveLength(30);
    expect(offered.filter((o) => o.checked || o.getAttribute('aria-checked') === 'true')).toEqual([]);
    await user.click(icons.getByRole('radio', { name: 'Turtle' }));
    await waitFor(async () => expect((await savedProject()).badge).toMatchObject({ ...old, icon: 'turtle' }));
    await user.keyboard('{Escape}');
    await user.click(await page.findByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect((await savedProject()).badge).toMatchObject(old));
    expect(button.textContent).toBe('🐙');
  });

  test('a new name is saved as its field is left, shows in the search, and Undo takes it back', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const input = page.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, '  blog ');
    expect((await savedProject()).name).toBe('notes-site');
    await user.tab();
    expect(await page.findByRole('heading', { level: 1, name: 'blog' })).toBeTruthy();
    expect(input).toHaveProperty('value', 'blog');
    await user.type((await openSearch(user)).box, 'blog');
    await waitFor(() => expect(sectionRows('Projects')).toHaveLength(1));
    await user.keyboard('{Escape}');
    await user.click(page.getByRole('button', { name: 'Undo' }));
    expect(await page.findByRole('heading', { level: 1, name: 'notes-site' })).toBeTruthy();
    expect((await savedProject()).name).toBe('notes-site');
  });

  test('a branch prefix of the project overrides the global one, and clearing it uses the global one again', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const input = page.getByRole('textbox', { name: 'Branch prefix' });
    expect(input.getAttribute('placeholder')).toBe('uam/');
    await user.type(input, 'team{Enter}');
    await waitFor(async () => expect((await savedProject()).branch_prefix).toBe('team/'));
    // The service adds the line at the end of it.
    await waitFor(() => expect(input).toHaveProperty('value', 'team/'));
    await user.clear(input);
    await user.tab();
    await waitFor(async () => expect((await savedProject()).branch_prefix).toBeUndefined());
  });

  test('the old name, written back while a new one is on its way, is saved after it', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const real = api.updateProject.bind(api);
    let answer = () => {};
    const save = vi
      .spyOn(api, 'updateProject')
      .mockImplementationOnce((...sent) => new Promise((resolve) => (answer = () => resolve(real(...sent)))));
    onTestFinished(() => save.mockRestore());
    const name = page.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
    await user.type(name, ' two{Enter}');
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await user.clear(name);
    await user.type(name, 'notes-site');
    await user.tab();
    answer();
    await waitFor(() =>
      expect(save.mock.calls.map(([, patch]) => patch.name)).toEqual(['notes-site two', 'notes-site']),
    );
    await waitFor(async () => expect((await savedProject()).name).toBe('notes-site'));
    expect(name.value).toBe('notes-site');
    expect(await page.findByText('Saved')).toBeTruthy();
  });

  test('Undo of a name that waited for the one before brings that one back', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const real = api.updateProject.bind(api);
    let answer = () => {};
    const save = vi
      .spyOn(api, 'updateProject')
      .mockImplementationOnce((...sent) => new Promise((resolve) => (answer = () => resolve(real(...sent)))));
    onTestFinished(() => save.mockRestore());
    const name = page.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Two{Enter}');
    await user.clear(name);
    await user.type(name, 'Three{Enter}');
    answer();
    await user.click(await page.findByRole('button', { name: 'Undo' }));
    expect(await page.findByText('Undone')).toBeTruthy();
    expect((await savedProject()).name).toBe('Two');
    expect(name.value).toBe('Two');
  });

  test('a slow save that fails after the old name is back says nothing', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    let fail: (e: Error) => void = () => {};
    const save = vi
      .spyOn(api, 'updateProject')
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    onTestFinished(() => save.mockRestore());
    const name = page.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
    await user.type(name, ' two{Enter}');
    fireEvent.change(name, { target: { value: 'notes-site' } });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    await act(async () => fail(new Error('the disk is full')));
    await user.tab();
    expect(page.queryByText(/^Saving/)).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  });

  test('a name that is written again while another one waits is the last one saved', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const real = api.updateProject.bind(api);
    let answer = () => {};
    const save = vi
      .spyOn(api, 'updateProject')
      .mockImplementationOnce((...sent) => new Promise((resolve) => (answer = () => resolve(real(...sent)))));
    onTestFinished(() => save.mockRestore());
    const name = page.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
    const names = () => save.mock.calls.map(([, patch]) => patch.name);
    const write = async (text: string) => {
      await user.clear(name);
      await user.type(name, text);
    };
    await write('Two{Enter}');
    await write('Three{Enter}');
    await write('Two');
    answer();
    await waitFor(() => expect(names()).toEqual(['Two', 'Three']));
    await waitFor(async () => expect((await savedProject()).name).toBe('Three'));
    expect(name.value).toBe('Two');
    await user.tab();
    await waitFor(() => expect(names()).toEqual(['Two', 'Three', 'Two']));
    await waitFor(async () => expect((await savedProject()).name).toBe('Two'));
    expect(await page.findByText('Saved')).toBeTruthy();
  });

  test('a value that is wrong stays with its reason, also when the page closes, and is not saved', async () => {
    const { user } = renderApp();
    let page = await editProject(user, 'notes-site');
    const link = (await savedProject()).branch_link;
    let field = page.getByRole('textbox', { name: 'Branch link' });
    await user.clear(field);
    await user.type(field, 'https://code.example.com/notes');
    // It is written and not left: Close saves it, and the reason comes to the page that shows then.
    await user.keyboard('{Escape}');
    await editGone();
    expect(
      await screen.findByText(
        /The branch link of notes-site is not saved: the branch link must contain \{branch\} exactly once/,
      ),
    ).toBeTruthy();
    expect((await savedProject()).branch_link).toBe(link);
    page = await editProject(user, 'notes-site');
    field = page.getByRole('textbox', { name: 'Branch link' });
    expect(field).toHaveProperty('value', 'https://code.example.com/notes');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(page.getByText(/^Not saved: the branch link must contain/)).toBeTruthy();
    await user.type(field, '/tree/{{branch}{Enter}');
    await waitFor(async () =>
      expect((await savedProject()).branch_link).toBe('https://code.example.com/notes/tree/{branch}'),
    );
    expect(field.getAttribute('aria-invalid')).toBeNull();
    expect(page.queryByText(/^Not saved/)).toBeNull();
  });

  test('a save that did not come through can be tried again, and the text stays', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const fail = vi.spyOn(api, 'updateProject').mockRejectedValueOnce(new ApiError(503, 'the service restarts'));
    onTestFinished(() => fail.mockRestore());
    const input = page.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, 'blog{Enter}');
    expect(await page.findByText('Not saved: the service restarts')).toBeTruthy();
    expect(input).toHaveProperty('value', 'blog');
    await user.click(page.getByRole('button', { name: 'Try again' }));
    await waitFor(async () => expect((await savedProject()).name).toBe('blog'));
  });

  test('its address opens the page over the thread, and Escape gives back the thread with its draft', async () => {
    const { user } = await openTask('t8');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await user.type(box, 'keep me');
    const page = await editProject(user, 'notes-site');
    await waitFor(() => expect(window.location.hash).toBe('#project=p3'));
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
    page.getByRole('textbox', { name: 'Name' }).focus();
    await user.keyboard('{Escape}');
    await editGone();
    await waitFor(() => expect(window.location.hash).toBe('#task=t8'));
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box);
    expect(box).toHaveProperty('value', 'keep me');
  });

  test('Back leaves the page, and the address of a project that is not there leaves the app at Home', async () => {
    const { user } = await openTask('t8');
    await editProject(user, 'notes-site');
    act(() => window.history.back());
    await editGone();
    await waitFor(() => expect(window.location.hash).toBe('#task=t8'));
    act(() => {
      window.location.hash = '#project=nowhere';
    });
    await waitFor(() => expect(window.location.hash).not.toBe('#project=nowhere'));
    expect(screen.queryByRole('region', { name: 'Edit project' })).toBeNull();
  });

  test('Usage takes the place of the page, and Back gives the page with what was written', async () => {
    const { user } = await openTask('t8');
    const page = await editProject(user, 'notes-site');
    const path = page.getByRole('textbox', { name: 'Path of one more folder' });
    await waitFor(() => expect(path).toHaveProperty('disabled', false));
    await user.type(path, '/srv/shared');
    expect(path).toHaveProperty('value', '/srv/shared');
    await user.click((await sidebar()).getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('region', { name: 'Usage' })).toBeTruthy();
    await editGone();
    expect(window.location.hash).toBe('#usage');
    act(() => window.history.back());
    const again = within(await screen.findByRole('region', { name: 'Edit project' }));
    expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull();
    expect(again.getByRole('textbox', { name: 'Path of one more folder' })).toHaveProperty('value', '/srv/shared');
  });

  test('a project with threads that are not archived says so before a press, and shows them', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const part = within(page.getByRole('region', { name: 'Remove project' }));
    expect(part.getByText(/First archive its threads: 5 of 6 are not archived\./)).toBeTruthy();
    expect(part.queryByRole('button', { name: 'Remove project' })).toBeNull();
    await user.click(part.getByRole('button', { name: 'Show the 5 threads' }));
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
  });

  test('Remove project asks at its place, and only a second press removes the project', async () => {
    const { user } = renderApp('#add-project');
    const add = await addPage();
    await user.dblClick(await add.findByRole('option', { name: /^projects/ }));
    await user.click(await add.findByRole('option', { name: /^scratch/ }));
    await user.click(addButton(add));
    await addGone();
    const page = await editProject(user, 'scratch');
    const part = within(page.getByRole('region', { name: 'Remove project' }));
    await user.click(part.getByRole('button', { name: 'Remove project' }));
    const question = () =>
      part.queryByRole('group', {
        name: 'Remove scratch from UAM? Its folder and the conversations of Copilot stay.',
      });
    const before = (await api.projects()).length;
    // The safe answer has the focus: a second press in the same place does no harm.
    expect(document.activeElement?.textContent).toBe('Keep it');
    await user.click(within(question()!).getByRole('button', { name: /^Keep it/ }));
    expect(question()).toBeNull();
    expect(await api.projects()).toHaveLength(before);
    await user.click(part.getByRole('button', { name: 'Remove project' }));
    await user.click(within(question()!).getByRole('button', { name: 'Remove project' }));
    await editGone();
    expect(await api.projects()).toHaveLength(before - 1);
    expect((await openProjects(user)).queryByRole('button', { name: 'Settings of scratch' })).toBeNull();
  });

  test('a removal the server refuses shows its reason', async () => {
    const reason =
      '1 worktree of this project is still on disk (/home/user/dotfiles.worktrees/uam-x). Remove it under Settings → Projects and worktrees first.';
    const refuse = vi.spyOn(api, 'deleteProject').mockRejectedValue(new ApiError(409, reason));
    const onRemoved = vi.fn();
    try {
      render(
        <RemoveProject
          project={{
            id: 'p2',
            name: 'dotfiles',
            dir: '/home/user/dotfiles',
            created_at: '',
            badge: { text: 'DF', color: 'teal' },
          }}
          threads={[]}
          onShowThreads={() => {}}
          onRemoved={onRemoved}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Remove project' }));
      const question = within(screen.getByRole('group', { name: /^Remove dotfiles from UAM\?/ }));
      fireEvent.click(question.getByRole('button', { name: 'Remove project' }));
      expect((await screen.findByRole('alert')).textContent).toBe(reason);
      expect(question.getByRole('button', { name: /^Keep it/ })).toBeTruthy();
      expect(onRemoved).not.toHaveBeenCalled();
    } finally {
      refuse.mockRestore();
    }
  });

  test('No Project keeps its name, and has only what it can use', async () => {
    const state = data.seed();
    state.projects.push({
      id: 'none',
      name: 'No Project',
      dir: '/home/user/.config/uam/scratch',
      created_at: '',
      badge: { text: 'NP', color: 'blue' },
      scratch: true,
    });
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = renderApp('#project=none');
    const page = within(await screen.findByRole('region', { name: 'Edit project' }));
    expect(page.getByRole('textbox', { name: 'Name' })).toHaveProperty('disabled', true);
    expect(page.getByText('Each thread has a folder of its own')).toBeTruthy();
    expect(page.queryByText(state.projects.at(-1)!.dir)).toBeNull();
    for (const name of ['Branch link', 'Branch prefix']) expect(page.queryByRole('textbox', { name }), name).toBeNull();
    for (const name of ['Folder access', 'Previous sessions', 'Remove project'])
      expect(page.queryByRole('region', { name }), name).toBeNull();
    expect(page.getByRole('switch', { name: /^Every skill/ })).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Icon and color' }));
    const icons = within(await screen.findByRole('dialog', { name: 'Icon and color' }));
    expect(icons.getByRole('button', { name: 'Pick one for me' })).toBeTruthy();
    expect(icons.queryByRole('button', { name: 'Use the project’s icon file' })).toBeNull();
  });

  test('previous sessions import one as a task and open it', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'dotfiles');
    await user.click(await page.findByRole('button', { name: 'Import Trim the zsh prompt' }));
    await editGone();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trim the zsh prompt'));
    expect(await screen.findByText('Imported from the CLI history: the conversation ended here.')).toBeTruthy();
  });

  test('Import all reports the conversations that could not be imported', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'unified-agent-manager');
    const previous = within(page.getByRole('region', { name: 'Previous sessions' }));
    expect(await previous.findByText('In use by another client. Close it there, then refresh.')).toBeTruthy();
    expect(previous.getByRole('button', { name: 'Import Rename the tmux package' })).toHaveProperty('disabled', true);
    // The first ones show; the others come with a press.
    expect(previous.getAllByRole('button', { name: /^Import (?!all)/ })).toHaveLength(3);
    await user.click(previous.getByRole('button', { name: '3 more' }));
    expect(previous.getAllByRole('button', { name: /^Import (?!all)/ })).toHaveLength(6);
    await user.click(previous.getByRole('button', { name: 'Import all 5' }));
    expect(await previous.findByText(/Importing \d of 5…/)).toBeTruthy();
    const alert = await previous.findByRole('alert', {}, { timeout: 8000 });
    expect(alert.textContent).toMatch(
      /^1 of 5 could not be imported\. Sketch the web attach flow: the recorded history could not be read/,
    );
    expect(await previous.findByRole('button', { name: 'Import Rename the tmux package' })).toBeTruthy();
    expect(previous.queryByRole('button', { name: 'Import Explain the vterm replay order' })).toBeNull();
    await user.click(previous.getByRole('button', { name: 'Refresh' }));
    expect(await previous.findByRole('button', { name: 'Import Sketch the web attach flow' })).toBeTruthy();
  });

  test('Cancel stops Import all after the session that runs', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'unified-agent-manager');
    const previous = within(page.getByRole('region', { name: 'Previous sessions' }));
    await user.click(await previous.findByRole('button', { name: 'Import all 5' }));
    await user.click(await previous.findByRole('button', { name: 'Cancel' }));
    // One came over, or two when the second one had started: the others are still there.
    const left = await previous.findByRole('button', { name: /^Import all [34]$/ }, { timeout: 4000 });
    expect(left).toBeTruthy();
    expect(previous.queryByRole('alert')).toBeNull();
  });

  test('the skills of new threads are all of them or the checked ones, also one that is not installed', async () => {
    const state = data.seed();
    state.projects.find((p) => p.id === 'p3')!.skills = ['gone', 'tdd'];
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    renderApp('#project=p3');
    const user = userEvent.setup();
    const page = within(await screen.findByRole('region', { name: 'Edit project' }));
    expect(await page.findByText('1 of 3 offered')).toBeTruthy();
    expect(page.getByText('(not installed)').parentElement!.textContent).toBe('gone (not installed)');
    await user.click(page.getByRole('checkbox', { name: /^research/ }));
    await waitFor(async () => expect((await savedProject()).skills).toEqual(['gone', 'research', 'tdd']));
    await user.click(page.getByRole('switch', { name: /^Every skill/ }));
    await waitFor(async () => expect((await savedProject()).skills).toBeUndefined());
    expect(page.queryByRole('list', { name: 'Skills' })).toBeNull();
    await user.click(page.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect((await savedProject()).skills).toEqual(['gone', 'research', 'tdd']));
  });

  test('an icon that UAM picked by itself says so', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    const suggest = vi.spyOn(api, 'suggestProjectIcon').mockResolvedValue({ icon: 'book', local: true });
    onTestFinished(() => suggest.mockRestore());
    await user.click(page.getByRole('button', { name: 'Icon and color' }));
    await user.click(await screen.findByRole('button', { name: 'Pick one for me' }));
    expect(await page.findByText('Saved. Picked locally.')).toBeTruthy();
  });

  test('a revoked folder of the project comes back with Undo', async () => {
    const { user } = renderApp();
    const page = await editProject(user, 'notes-site');
    await user.click(await page.findByRole('button', { name: 'Revoke access to /home/user/shared/assets' }));
    expect(await page.findByText(/^Grant removed\./)).toBeTruthy();
    expect(page.queryByRole('button', { name: /^Revoke access/ })).toBeNull();
    await user.click(page.getByRole('button', { name: 'Undo' }));
    expect(await page.findByRole('button', { name: 'Revoke access to /home/user/shared/assets' })).toBeTruthy();
  });
});

describe('project filter', () => {
  test('filtering to one project keeps only its tasks and is remembered', async () => {
    const { user } = renderApp('#task=t8');
    const { box, page } = await openSearch(user);
    await user.type(box, 'notes-site');
    await waitFor(() => expect(sectionRows('Projects')).toHaveLength(1));
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(box);
    expect(box).toHaveProperty('value', '');
    // The search goes on in the project, with its threads below.
    expect(page.getByRole('button', { name: /^Remove .*notes-site$/ })).toBeTruthy();
    await user.keyboard('{Escape}');
    const button = await screen.findByRole('button', { name: 'Search threads in notes-site' });
    expect(button.textContent).toBe('notes-site');
    const side = within(screen.getByRole('navigation', { name: 'Threads' }));
    expect(side.queryByRole('button', { name: /Fix re-attach redraw regression/ })).toBeNull();
    expect(side.getByRole('button', { name: /Accessibility pass on the post template/ })).toBeTruthy();
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
  });

  test('a Project whose web address is known has Open on the web in the projects of Home; one without has no link', async () => {
    const { user } = renderApp();
    const menu = await openProjects(user);
    const link = menu.getByRole('link', { name: 'Open notes-site on the web' });
    expect(link.getAttribute('href')).toBe('https://gitlab.example.com/web/notes-site');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    // dotfiles has no address: its row keeps its other buttons and gets no link, not a disabled one.
    expect(menu.getByRole('button', { name: 'Settings of dotfiles' })).toBeTruthy();
    expect(menu.queryByRole('link', { name: /dotfiles/ })).toBeNull();
    expect(menu.getAllByRole('link')).toHaveLength(2);
  });

  test('the Thread menu opens the Project on the web when its address is known, and has no such item otherwise', async () => {
    const known = await openTask('t8');
    await openMenu(known.user, 'Thread actions');
    // A link now: the browser opens it, and can copy its address.
    const link = (await openSubmenu(known.user, 'Open on the web')).getByRole('menuitem', { name: 'Project' });
    expect([link.tagName, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([
      'A',
      'https://gitlab.example.com/web/notes-site',
      '_blank',
      'noopener noreferrer',
    ]);
    known.unmount();
    const unknown = await openTask('t6');
    const menu = await openMenu(unknown.user, 'Thread actions');
    expect(menu.queryByRole('menuitem', { name: /on the web$/ })).toBeNull();
  });

  test('Search scopes thread names and conversations, then clears the scope without losing the query', async () => {
    const { user } = renderApp();
    const { box, page } = await openSearch(user);
    await user.type(box, 'dotfiles{Enter}');
    await user.type(box, 'release');
    const title = () => screen.getByRole('heading', { level: 1 }).textContent;
    await waitFor(() => expect(title()).toBe('Nothing found for “release”'));
    await user.click(page.getByRole('button', { name: /^Remove .*dotfiles$/ }));
    expect(box).toHaveProperty('value', 'release');
    expect(document.activeElement).toBe(box);
    await waitFor(() =>
      expect(sectionRows('Threads').some((row) => row.textContent.startsWith('Sign the release archives'))).toBe(true),
    );
    await waitFor(() => expect(sectionRows('In conversations')).not.toEqual([]));
  });

  test('on a phone the search field is on Home, and without words the list is back', async () => {
    wide(390, 844);
    const { user } = renderApp('#task=t8');
    await user.click(await screen.findByRole('button', { name: 'Home, 9 need you' }));
    const { box } = await openSearch(user);
    expect(box.getAttribute('aria-description')).toBe('Search projects, threads, conversations and settings');
    await user.type(box, 'zsh');
    await waitFor(() => expect(sectionRows('Threads')).toHaveLength(1));
    await user.clear(box);
    await waitFor(() => expect(taskRow('t1')).not.toBeNull());
    expect(document.activeElement).toBe(box);
  });

  test('Backspace in the empty field takes the project away; Back and Escape go to the view before', async () => {
    const { user } = renderApp('#task=t8');
    const { box, page } = await openSearch(user);
    await user.type(box, 'dotfiles{Enter}');
    expect(page.getByRole('button', { name: 'Projects: dotfiles' })).toBeTruthy();
    await user.keyboard('{Backspace}');
    expect(page.getByRole('button', { name: 'Projects: All projects' })).toBeTruthy();
    await user.type(box, 'zzzz{Enter}');
    expect(window.location.hash).toBe('#task=t8');
    await user.click(page.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('search-threads'));
    expect(screen.queryByRole('searchbox', { name: 'Search threads' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Accessibility pass on the post template');
  });

  test('the search lists only the matching Threads, and the list has them all again after it', async () => {
    const { user } = renderApp();
    const { box, page } = await openSearch(user);
    await user.type(box, 'zsh');
    await waitFor(() => expect(page.queryByRole('button', { name: /^Fix re-attach redraw regression/ })).toBeNull());
    expect(page.getByRole('button', { name: /^Tidy zsh startup/ })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(await page.findByRole('button', { name: /^Fix re-attach redraw regression/ })).toBeTruthy();
  });
});

test('existing project and task deletion stay bodyless', async () => {
  const fetchBefore = globalThis.fetch;
  const requests: RequestInit[] = [];
  globalThis.fetch = vi.fn(async (_input, init) => {
    requests.push(init!);
    return new Response(null, { status: 204 });
  });
  try {
    await api.deleteProject('example');
    await api.deleteSession('example');
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.body).toBeUndefined();
      expect(request.headers).toBeUndefined();
    }
  } finally {
    globalThis.fetch = fetchBefore;
  }
});
