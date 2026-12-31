import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { rowLines } from './look';
import { findNewThread, newThreadIn, projectRow, renderApp, sidebar } from './render';

test('New thread opens the page of the only project, in the sidebar and with Alt+N', async () => {
  const state = data.seed();
  state.projects = [state.projects[2]];
  state.tasks = [];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = renderApp();
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(rail.getByRole('button', { name: 'New thread' }));
  await findNewThread('notes-site');
  await user.keyboard('{Escape}');
  expect(newThreadIn()).toBeNull();
  await user.keyboard('{Alt>}n{/Alt}');
  await findNewThread('notes-site');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('Add project from the page of a new thread keeps the keyboard in the folder list, and closing it returns there', async () => {
  const { user } = renderApp('#new=p3');
  await findNewThread('notes-site');
  for (let round = 0; round < 2; round++) {
    await user.click(await projectRow(/^Add a project/));
    const dialog = await screen.findByRole('dialog', { name: 'Choose a project folder' });
    const folders = await within(dialog).findByRole('listbox', { name: 'Folders' });
    await waitFor(() => expect(document.activeElement).toBe(folders));
    await new Promise((r) => setTimeout(r, 300));
    expect(document.activeElement).toBe(folders);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const row = await projectRow(/^Add a project/);
    await waitFor(() => expect(document.activeElement).toBe(row));
  }
});

test('Start has a new routine of the project, and the text of the thread is there again after it', async () => {
  const { user } = renderApp('#new=p1');
  await findNewThread('unified-agent-manager');
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'keep me');
  await user.click(screen.getByRole('button', { name: 'Start: now' }));
  await user.click(await screen.findByRole('menuitem', { name: /^On a schedule/ }));
  const editor = within(await screen.findByRole('region', { name: 'New routine' }));
  expect(editor.getByRole('button', { name: 'Project: unified-agent-manager' })).toBeTruthy();
  await user.click(editor.getByRole('button', { name: 'Close new routine' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'New routine' })).toBeNull());
  await user.click((await sidebar()).getByRole('button', { name: 'New thread' }));
  await user.click(await projectRow(/unified-agent-manager/));
  await findNewThread('unified-agent-manager');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('keep me');
});

test('Search lists a Project in one row, name over its folder, and ends in key hints', async () => {
  const state = data.seed();
  const project = state.projects[2];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  localStorage.clear();
  history.replaceState(null, '', '/');
  const { user } = renderApp();
  const rail = await sidebar();
  await user.click(rail.getByRole('button', { name: 'Search threads' }));
  const search = await screen.findByRole('dialog', { name: 'Search threads' });
  const scope = search.querySelector<HTMLElement>(`[data-scope="${project.id}"]`)!;
  const box = scope.parentElement!;
  expect(box.hasAttribute('data-two')).toBe(true);
  expect(rowLines(box)).toEqual([project.name, project.dir]);
  // The trailing slot holds the Project's actions.
  expect(within(box).getByRole('button', { name: `Routines of ${project.name}` })).toBeTruthy();
  expect(within(search).getByText(/Navigate$/)).toBeTruthy();
});
