import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { rowLines } from './look';
import { renderApp, sidebar } from './render';

test('sidebar New offers the only project and other actions while Alt+N opens its draft directly', async () => {
  const state = data.seed();
  state.projects = [state.projects[2]];
  state.tasks = [];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = renderApp();
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(rail.getByRole('button', { name: 'New thread' }));
  const picker = within(await screen.findByRole('dialog', { name: 'New thread' }));
  expect(picker.getByRole('option', { name: /notes-site/ })).toBeTruthy();
  expect(picker.getByRole('button', { name: 'New routine' })).toBeTruthy();
  expect(picker.getByRole('button', { name: 'All routines' })).toBeTruthy();
  await user.click(picker.getByRole('button', { name: 'Add project' }));
  expect(await screen.findByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.keyboard('{Alt>}n{/Alt}');
  expect(await screen.findByText('New thread in notes-site')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Add project from New thread keeps the keyboard in the folder list, and closing it returns to New thread', async () => {
  const { user } = renderApp();
  const opener = (await sidebar()).getByRole('button', { name: 'New thread' });
  for (let round = 0; round < 2; round++) {
    await user.click(opener);
    const picker = within(await screen.findByRole('dialog', { name: 'New thread' }));
    await user.click(picker.getByRole('button', { name: 'Add project' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose a project folder' });
    const folders = await within(dialog).findByRole('listbox', { name: 'Folders' });
    await waitFor(() => expect(document.activeElement).toBe(folders));
    // The palette's own focus return comes after the dialog took focus.
    await new Promise((r) => setTimeout(r, 300));
    expect(document.activeElement).toBe(folders);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  }
});

test('New routine opens the filtered editor even without matches and All routines clears its scope', async () => {
  localStorage.setItem('uam.projectFilter', JSON.stringify('p1'));
  const { user } = renderApp();
  const side = await sidebar();
  const open = async () => {
    await user.click(side.getByRole('button', { name: 'New thread' }));
    return within(await screen.findByRole('dialog', { name: 'New thread' }));
  };
  const picker = await open();
  await user.type(picker.getByRole('combobox', { name: 'Search projects' }), 'zzzz');
  expect(picker.getByText('No project matches')).toBeTruthy();
  await user.click(picker.getByRole('button', { name: 'New routine' }));
  const editor = within(await screen.findByRole('dialog', { name: 'New routine' }));
  expect(editor.getByText('Each run starts a thread in unified-agent-manager.')).toBeTruthy();
  await user.click(editor.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click((await open()).getByRole('button', { name: 'New routine' }));
  expect(await screen.findByRole('dialog', { name: 'New routine' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click((await open()).getByRole('button', { name: 'All routines' }));
  expect(await screen.findByRole('region', { name: 'Broken link check' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Dependency check' })).toBeTruthy();
  expect(window.location.hash).toBe('#routines');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Search and New thread list a Project in one row, name over its folder, and end in the same key hints', async () => {
  const state = data.seed();
  const project = state.projects[2];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  localStorage.clear();
  history.replaceState(null, '', '/');
  const { user } = renderApp();
  const rail = await sidebar();
  // The words of each key hint, in order.
  const hints = (dialog: HTMLElement) =>
    within(dialog)
      .getByText(/Navigate$/)
      .parentElement!.textContent!.replaceAll(/\s+/g, ' ');

  await user.click(rail.getByRole('button', { name: 'Search threads' }));
  const search = await screen.findByRole('dialog', { name: 'Search threads' });
  const scope = search.querySelector<HTMLElement>(`[data-scope="${project.id}"]`)!;
  const box = scope.parentElement!;
  expect(box.hasAttribute('data-two')).toBe(true);
  expect(rowLines(box)).toEqual([project.name, project.dir]);
  // The trailing slot holds the Project's actions.
  expect(within(scope.parentElement!).getByRole('button', { name: `Routines of ${project.name}` })).toBeTruthy();
  const searchHints = hints(search);
  expect(searchHints).toContain('Navigate');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await user.click(rail.getByRole('button', { name: 'New thread' }));
  const picker = await screen.findByRole('dialog', { name: 'New thread' });
  const option = within(picker).getByRole('option', { name: new RegExp(project.name) });
  expect(option.hasAttribute('data-two')).toBe(true);
  expect(rowLines(option)).toEqual([project.name, project.dir]);
  expect(hints(picker)).toBe(searchHints);
});
