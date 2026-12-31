import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, type Badge } from '../../src/api';
import { AppProvider, ProjectBadge, type AppContextValue } from '../../src/components/common';
import type { Connection } from '../../src/state';
import { AddProjectDialog, RemoveProjectDialog } from '../../src/components/Projects';
import { install } from '../../src/mock/install';
import {
  openMenu,
  openSearch,
  openTask,
  projectRow,
  renderApp,
  sidebar,
  type User,
  pickOption,
  openSubmenu,
} from './render';

async function addProjectDialog(user: User) {
  const side = await sidebar();
  await user.click(side.getByRole('button', { name: 'New thread' }));
  await user.click(await projectRow(/^Add a project/));
  return within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
}

/** The folder path field once the listing has filled it: a clear before then changes nothing, and the listing's path lands ahead of the typed text. */
/** The Add project dialog alone over the mock service, open until it closes itself. */
function AddProject() {
  const [open, setOpen] = useState(true);
  return <AddProjectDialog open={open} onClose={() => setOpen(false)} onAdded={() => {}} onExisting={() => {}} />;
}

/** Opens the Add project dialog on its own, without the sidebar that opens it in the app. */
async function addProjectAlone() {
  install();
  const user = userEvent.setup();
  render(<AddProject />);
  return { user, dialog: within(await screen.findByRole('dialog', { name: 'Choose a project folder' })) };
}

async function folderPath(dialog: ReturnType<typeof within>) {
  const path = await dialog.findByRole('textbox', { name: 'Folder path' });
  await waitFor(() => expect(path).not.toHaveProperty('value', ''));
  return path;
}

async function editProjectDialog(user: User, name: string) {
  const side = await sidebar();
  await user.click(side.getByRole('button', { name: 'Search threads' }));
  const picker = within(await screen.findByRole('dialog'));
  await user.click(picker.getByRole('button', { name: `Edit ${name}` }));
  return within(await screen.findByRole('dialog', { name: /Edit project/ }));
}

describe('add project', () => {
  test('a typed directory is reviewed before creation and Back preserves its name and folder', async () => {
    const { user } = renderApp();
    const requests = vi.spyOn(window, 'fetch');
    const projectWrites = () =>
      requests.mock.calls.filter(([url, init]) => url === '/api/projects' && init?.method === 'POST');
    const dialog = await addProjectDialog(user);
    const path = await folderPath(dialog);
    await user.clear(path);
    await user.type(path, '/home/user/projects/scratch');
    await user.click(dialog.getByRole('button', { name: 'Open folder path' }));
    await dialog.findByText('No folders here');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('dialog', { name: 'Add a project' });
    expect(projectWrites()).toHaveLength(0);
    expect(dialog.getByText('/home/user/projects/scratch', { selector: ':not(option)' })).toBeTruthy();
    await user.type(dialog.getByRole('textbox', { name: 'Project name' }), 'Scratch pad');
    await user.click(dialog.getByRole('button', { name: 'Back' }));
    await screen.findByRole('dialog', { name: 'Choose a project folder' });
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', false));
    expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveProperty('value', '/home/user/projects/scratch');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByRole('textbox', { name: 'Project name' })).toHaveProperty('value', 'Scratch pad');
    expect(projectWrites()).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull());
    expect(projectWrites()).toHaveLength(1);
    const suggestions = requests.mock.calls.filter(([url]) => String(url).endsWith('/icon'));
    expect(suggestions).toHaveLength(1);
    expect(JSON.parse(String(suggestions[0][1]?.body))).toEqual({ assign: true });
    requests.mockRestore();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Search threads' }));
    expect(await screen.findByRole('button', { name: /^Scratch pad / })).toBeTruthy();
  });

  test('a recent directory that already has a project selects that project after review', async () => {
    const { user } = renderApp();
    const dialog = await addProjectDialog(user);
    await pickOption(user, dialog.getByRole('combobox', { name: 'Recent folders' }), '/home/user/dotfiles');
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', false));
    expect(dialog.getByRole('textbox', { name: 'Folder path' })).toHaveProperty('value', '/home/user/dotfiles');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    await user.click(dialog.getByRole('button', { name: 'Add project' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Search threads in dotfiles' }).textContent).toBe('dotfiles'),
    );
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p2"');
  });

  test('a relative folder path is refused with the reason and cannot be selected', async () => {
    const { user, dialog } = await addProjectAlone();
    const path = await folderPath(dialog);
    await user.clear(path);
    await user.type(path, 'relative/path');
    expect(dialog.getByRole('button', { name: 'Open folder path' })).toHaveProperty('disabled', true);
    expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true);
    expect(
      dialog
        .getByRole('textbox', { name: 'Folder path', description: 'Enter an absolute folder path.' })
        .getAttribute('aria-invalid'),
    ).toBe('true');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a project folder' })).toBeNull());
  });

  test('in a folder past the listing cap, the filter asks the server and finds a folder the listing left out', async () => {
    const original = api.listDirs;
    // The cap left archive out of the projects folder's listing.
    const list = vi.spyOn(api, 'listDirs').mockImplementation(async (path, hidden, filter) => {
      const listing = await original(path, hidden, filter);
      return filter || !path?.endsWith('/projects')
        ? listing
        : { ...listing, entries: listing.entries.filter((e) => e.name !== 'archive'), truncated: true };
    });
    try {
      const { user, dialog } = await addProjectAlone();
      const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
      await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
      expect(await dialog.findByText('Showing the first 1,000. Filter folders to search them all.')).toBeTruthy();
      expect(folders.queryByRole('option', { name: /^archive/ })).toBeNull();
      await user.type(dialog.getByRole('textbox', { name: 'Filter folders' }), 'arch');
      expect(await folders.findByRole('option', { name: /^archive/ })).toBeTruthy();
      expect(list).toHaveBeenLastCalledWith('/home/user/projects', false, 'arch');
    } finally {
      list.mockRestore();
    }
  });

  test('folders open immediately, filtering preserves browsing, and a selected folder supplies the default project name', async () => {
    const { user } = renderApp();
    const dialog = await addProjectDialog(user);
    const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
    // Home first; folders sorted, dot-folders hidden.
    const projects = await folders.findByRole('option', { name: /^projects/ });
    expect(folders.getByRole('option', { name: /^dotfiles.*git/ })).toBeTruthy();
    expect(folders.queryByRole('option', { name: /^\.config/ })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Show hidden' }));
    expect(await folders.findByRole('option', { name: /^\.config/ })).toBeTruthy();
    await user.dblClick(projects);
    expect(await folders.findByRole('option', { name: /^archive.*link/ })).toBeTruthy();
    const path = within(dialog.getByRole('navigation', { name: 'Folder path' }));
    expect(path.getByRole('button', { name: 'projects' }).getAttribute('aria-current')).toBe('location');
    await user.type(dialog.getByRole('textbox', { name: 'Filter folders' }), 'arch');
    expect(folders.queryByRole('option', { name: /^notes-site/ })).toBeNull();
    await user.click(folders.getByRole('option', { name: /^archive/ }));
    expect(folders.getByRole('option', { name: /^archive/ }).getAttribute('aria-selected')).toBe('true');
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByText('/home/user/projects/archive')).toBeTruthy();
    const name = dialog.getByRole('textbox', { name: 'Project name' });
    // Leaving the optional name empty lets the folder's own name become the Project name.
    await user.clear(name);
    const suggest = vi.spyOn(api, 'suggestProjectIcon');
    await user.click(dialog.getByRole('checkbox', { name: /Let AI choose an icon/ }));
    await user.click(dialog.getByRole('button', { name: 'Add project' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull());
    await user.click((await sidebar()).getByRole('button', { name: 'Search threads' }));
    expect(await screen.findByRole('button', { name: /^archive / })).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
  });

  test('a failed new folder keeps the keyboard in its name, so Esc closes only the New folder row', async () => {
    const { user, dialog } = await addProjectAlone();
    const folders = within(await dialog.findByRole('listbox', { name: 'Folders' }));
    await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(dialog.getByRole('button', { name: 'New folder' }));
    const name = await dialog.findByRole('textbox', { name: 'New folder name' });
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
    expect((await dialog.findByRole('alert')).textContent).toBe('A folder with this name already exists');
    await waitFor(() => expect(document.activeElement).toBe(name));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog.queryByRole('textbox', { name: 'New folder name' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
    expect(folders.getByRole('option', { name: /^archive/ })).toBeTruthy();
  });

  test('folder creation and keyboard navigation preserve the selection and refuse unreadable folders', async () => {
    const { user, dialog } = await addProjectAlone();
    const list = await dialog.findByRole('listbox', { name: 'Folders' });
    const folders = within(list);
    await user.dblClick(await folders.findByRole('option', { name: /^projects/ }));
    await folders.findByRole('option', { name: /^archive/ });
    await user.click(dialog.getByRole('button', { name: 'New folder' }));
    const name = await dialog.findByRole('textbox', { name: 'New folder name' });
    await user.type(name, 'archive{Enter}');
    expect((await dialog.findByRole('alert')).textContent).toBe('A folder with this name already exists');
    await user.clear(name);
    await user.type(name, 'fresh');
    expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true);
    fireEvent.keyDown(name, { key: 'Enter', ctrlKey: true });
    expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Create folder' }));
    expect(await folders.findByRole('option', { name: /^fresh/, selected: true })).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Continue' }));
    expect(dialog.getByText('/home/user/projects/fresh')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Back' }));
    const resumed = await dialog.findByRole('listbox', { name: 'Folders' });
    await waitFor(() => expect(resumed.getAttribute('aria-busy')).not.toBe('true'));
    const current = within(resumed);
    await current.findByRole('option', { name: /^archive/ });
    resumed.focus();
    await user.keyboard('{Home}');
    expect(current.getByRole('option', { name: /^archive/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{ArrowDown}');
    expect(current.getByRole('option', { name: /^fresh/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('u');
    expect(current.getByRole('option', { name: /^unified-agent-manager/ }).getAttribute('aria-selected')).toBe('true');
    await user.keyboard('{Backspace}');
    expect(await current.findByRole('option', { name: /^projects/ })).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Up' }));
    expect(await current.findByRole('option', { name: /^user/ })).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Root' }));
    await user.click(await current.findByRole('option', { name: /^root/ }));
    await user.keyboard('{Enter}');
    expect((await dialog.findByRole('status')).textContent).toBe("You don't have access to this folder");
    expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true);
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a project folder' })).toBeNull());
  });

  test('loading another folder blocks Continue and its keyboard shortcut until that listing arrives', async () => {
    const { user, dialog } = await addProjectAlone();
    const list = await dialog.findByRole('listbox', { name: 'Folders' });
    const projects = await within(list).findByRole('option', { name: /^projects/ });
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
      await user.dblClick(projects);
      await waitFor(() => expect(list.getAttribute('aria-busy')).toBe('true'));
      expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true);
      fireEvent.keyDown(list, { key: 'Enter', ctrlKey: true });
      expect(screen.queryByRole('dialog', { name: 'Add a project' })).toBeNull();
      release();
      await within(list).findByRole('option', { name: /^archive/ });
      await waitFor(() => expect(dialog.getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', false));
      await user.click(dialog.getByRole('button', { name: 'Continue' }));
      expect(dialog.getByText('/home/user/projects')).toBeTruthy();
    } finally {
      release();
      requests.mockRestore();
    }
  });
});

describe('edit project', () => {
  test('a discovered icon follows the project, leaves the picker usable and can be overridden or restored', async () => {
    const { user, mock } = renderApp();
    const dialog = await editProjectDialog(user, 'notes-site');
    const project = (await api.projects()).find((p) => p.name === 'notes-site')!;
    const group = dialog.getByRole('group', { name: 'Project icon' });
    const preview = () => group.querySelector('[data-project-icon]')!;
    const fallback = preview().getAttribute('data-project-icon');
    const update = (version: string) => {
      const image = { path: 'public/icon.svg', url: `/api/projects/p3/icon?v=${version}` };
      act(() => mock.broadcast('project', { project: { ...project, badge: { ...project.badge, image } } }));
      return image.url;
    };

    const first = update('1');
    await dialog.findByText('Using public/icon.svg');
    const img = preview().querySelector('img')!;
    expect(img.getAttribute('src')).toBe(first);
    expect(img.getAttribute('alt')).toBe('');
    fireEvent.error(img);
    expect(preview().getAttribute('data-project-icon')).toBe(fallback);
    const replacement = update('2');
    await waitFor(() => expect(preview().querySelector('img')?.getAttribute('src')).toBe(replacement));
    await user.click(dialog.getByRole('button', { name: 'Choose icon' }));
    const book = dialog.getByRole('radio', { name: 'Book' });
    expect(book.querySelector('img')).toBeNull();
    await user.click(book);
    expect(preview().getAttribute('data-project-icon')).toBe('book');
    await user.click(dialog.getByRole('button', { name: 'Use public/icon.svg' }));
    expect(preview().querySelector('img')?.getAttribute('src')).toBe(replacement);
    await user.click(dialog.getByRole('radio', { name: 'Cyan' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(async () => {
      const badge = (await api.projects()).find((p) => p.id === project.id)!.badge;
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

  test('project icons preview without saving, cancel cleanly and save a manual icon and colour', async () => {
    const { user } = renderApp();
    const suggest = vi.spyOn(api, 'suggestProjectIcon');
    let dialog = await editProjectDialog(user, 'notes-site');
    const saved = async () => (await api.projects()).find((p) => p.name === 'notes-site')!.badge;
    const original = await saved();
    const preview = () =>
      dialog
        .getByRole('group', { name: 'Project icon' })
        .querySelector('[data-project-icon]')
        ?.getAttribute('data-project-icon');
    const initial = preview();
    expect(initial).toBeTruthy();
    expect(suggest).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Regenerate' }));
    await waitFor(() => expect(preview()).not.toBe(initial));
    expect(suggest).toHaveBeenCalledWith(expect.any(String), { exclude: initial });
    expect(await saved()).toEqual(original);
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
    dialog = await editProjectDialog(user, 'notes-site');
    expect(preview()).toBe(initial);
    await user.click(dialog.getByRole('button', { name: 'Choose icon' }));
    await user.click(dialog.getByRole('radio', { name: 'Book' }));
    expect(preview()).toBe('book');
    await user.click(dialog.getByRole('radio', { name: 'Rocket' }));
    await user.click(dialog.getByRole('radio', { name: 'Cyan' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await saved()).toEqual({ ...original, icon: '🚀', color: 'cyan', pinned: true }));
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  test('renaming a project updates the sidebar', async () => {
    const { user } = renderApp();
    const dialog = await editProjectDialog(user, 'notes-site');
    const input = dialog.getByRole('textbox', { name: 'Name' });
    await user.clear(input);
    await user.type(input, 'blog');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
    const side = await sidebar();
    expect(side.getAllByRole('button', { name: /blog/ }).length).toBeGreaterThan(0);
  });

  test('a project branch prefix overrides the global one, and clearing it uses the global one again', async () => {
    const { user } = renderApp();
    const saved = async () => (await api.projects()).find((p) => p.name === 'notes-site')?.branch_prefix;
    let dialog = await editProjectDialog(user, 'notes-site');
    const input = dialog.getByRole('textbox', { name: 'Branch prefix' });
    expect(input.getAttribute('placeholder')).toBe('uam/');
    await user.type(input, 'team');
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await saved()).toBe('team/'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
    dialog = await editProjectDialog(user, 'notes-site');
    expect(dialog.getByRole('textbox', { name: 'Branch prefix' })).toHaveProperty('value', 'team/');
    await user.clear(dialog.getByRole('textbox', { name: 'Branch prefix' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(async () => expect(await saved()).toBeUndefined());
  });

  test('a project with unarchived tasks cannot be removed', async () => {
    const { user } = renderApp();
    const dialog = await editProjectDialog(user, 'notes-site');
    await user.click(dialog.getByRole('button', { name: 'Remove project' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove notes-site?' }));
    expect(
      confirm.getByText(/threads are not archived\. Archive every thread before removing this project\./),
    ).toBeTruthy();
    expect(confirm.getByRole('button', { name: 'Remove project' })).toHaveProperty('disabled', true);
  });

  test('a removal the server refuses shows its reason', async () => {
    const reason =
      '1 worktree of this project is still on disk (/home/user/dotfiles.worktrees/uam-x). Remove it under Settings → Projects & worktrees first.';
    const refuse = vi.spyOn(api, 'deleteProject').mockRejectedValue(new ApiError(409, reason));
    const onRemoved = vi.fn();
    try {
      render(
        <RemoveProjectDialog
          open
          onClose={() => {}}
          project={{
            id: 'p2',
            name: 'dotfiles',
            dir: '/home/user/dotfiles',
            created_at: '',
            badge: { text: 'DF', color: 'teal' },
          }}
          tasks={[]}
          onRemoved={onRemoved}
        />,
      );
      const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove dotfiles?' }));
      fireEvent.click(confirm.getByRole('button', { name: 'Remove project' }));
      expect((await confirm.findByRole('alert')).textContent).toBe(reason);
      expect(onRemoved).not.toHaveBeenCalled();
    } finally {
      refuse.mockRestore();
    }
  });

  test('previous sessions import one as a task and open it', async () => {
    const { user } = renderApp();
    const dialog = await editProjectDialog(user, 'dotfiles');
    await user.click(dialog.getByRole('button', { name: 'Previous sessions' }));
    const previous = within(await screen.findByRole('dialog', { name: 'Previous sessions in dotfiles' }));
    await user.click(await previous.findByRole('button', { name: 'Import Trim the zsh prompt' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Previous sessions in dotfiles' })).toBeNull());
    // Closing Edit project lands on the imported task, already open behind it.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Trim the zsh prompt'));
    expect(await screen.findByText('Imported from the CLI history: the conversation ended here.')).toBeTruthy();
  });

  test('Import all reports the conversations that could not be imported', async () => {
    const { user } = renderApp();
    const dialog = await editProjectDialog(user, 'unified-agent-manager');
    await user.click(dialog.getByRole('button', { name: 'Previous sessions' }));
    const previous = within(await screen.findByRole('dialog', { name: 'Previous sessions in unified-agent-manager' }));
    expect(await previous.findByText('In use by another client. Close it there, then refresh.')).toBeTruthy();
    expect(previous.getByRole('button', { name: 'Import Rename the tmux package' })).toHaveProperty('disabled', true);
    await user.click(previous.getByRole('button', { name: 'Import all (5)' }));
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
});

describe('project filter', () => {
  test('filtering to one project keeps only its tasks and is remembered', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'Search threads' }));
    const search = await screen.findByRole('searchbox', { name: 'Search threads' });
    await user.type(search, 'notes');
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(search);
    expect(search).toHaveProperty('value', '');
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(side.getByRole('button', { name: 'Search threads in notes-site' }).textContent).toBe('notes-site'),
    );
    expect(side.queryByRole('button', { name: /Fix re-attach redraw regression/ })).toBeNull();
    expect(side.getByRole('button', { name: /Accessibility pass on the post template/ })).toBeTruthy();
    expect(localStorage.getItem('uam.projectFilter')).toBe('"p3"');
  });

  test('a Project whose web address is known has Open on the web in the filter list; one without has no link', async () => {
    const { user } = renderApp();
    await user.click((await sidebar()).getByRole('button', { name: 'Search threads' }));
    const picker = within(await screen.findByRole('dialog'));
    const link = picker.getByRole('link', { name: 'Open notes-site on the web' });
    expect(link.getAttribute('href')).toBe('https://gitlab.example.com/web/notes-site');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    // dotfiles has no address: its row keeps its other buttons and gets no link, not a disabled one.
    expect(picker.getByRole('button', { name: 'Edit dotfiles' })).toBeTruthy();
    expect(picker.queryByRole('link', { name: /dotfiles/ })).toBeNull();
    expect(picker.getAllByRole('link')).toHaveLength(2);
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
    const { box, dialog } = await openSearch(user);
    const dotfiles = dialog.getByRole('button', { name: /^dotfiles / });
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.activeElement).toBe(dotfiles);
    await user.click(dotfiles);
    await user.type(box, 'release');
    expect(await dialog.findByText('No thread names match')).toBeTruthy();
    expect(await dialog.findByText('No conversation mentions it.')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: /^Remove .*dotfiles$/ }));
    expect(box).toHaveProperty('value', 'release');
    expect(document.activeElement).toBe(box);
    expect(
      await within(dialog.getByRole('list', { name: 'Matching threads' })).findByText('Sign the release archives'),
    ).toBeTruthy();
    expect(
      (await within(dialog.getAllByRole('list', { name: 'In conversations' })[0]).findAllByRole('button')).length,
    ).toBeGreaterThan(0);
  });

  test('phone search keeps the full scope for screen readers and has a text Close button', async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
    await user.click(screen.getByRole('button', { name: /^Show sidebar/ }));
    const drawer = within(await screen.findByRole('dialog', { name: 'Threads' }));
    await user.click(await drawer.findByRole('button', { name: 'Search threads' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Search threads' }));
    const box = dialog.getByRole('searchbox', { name: 'Search threads' });
    expect(box).toHaveProperty('placeholder', 'Search all');
    expect(box.getAttribute('aria-description')).toBe('Search projects, threads, conversations and settings');
    await user.click(dialog.getByRole('button', { name: /^dotfiles / }));
    expect(box).toHaveProperty('placeholder', 'Search');
    expect(box.getAttribute('aria-description')).toBe('Search threads, conversations and settings');
    const close = dialog.getByRole('button', { name: 'Close' });
    expect(close.textContent).toBe('Close');
    await user.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull());
  });

  test('Search supports keyboard project selection, clearing, and Escape back to the trigger', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const opener = side.getByRole('button', { name: 'Search threads' });
    const { box, dialog } = await openSearch(user);
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(dialog.getByRole('button', { name: /^dotfiles / }).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(box);
    await user.keyboard('{Backspace}');
    expect(dialog.getByRole('button', { name: 'All projects' }).getAttribute('aria-pressed')).toBe('true');
    await user.type(box, 'zzzz');
    await user.keyboard('{Enter}');
    expect(dialog.getByText('No thread names match')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  test('the task search lists only the matching Threads, and leaves the list as it is', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const { box, dialog } = await openSearch(user);
    await user.type(box, 'zsh');
    expect(await dialog.findByRole('button', { name: /Tidy zsh startup/ })).toBeTruthy();
    expect(dialog.queryByRole('button', { name: /Fix re-attach redraw regression/ })).toBeNull();
    // The list behind the dialog keeps every Thread.
    expect(side.getByRole('button', { name: /Fix re-attach redraw regression/, hidden: true })).toBeTruthy();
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
