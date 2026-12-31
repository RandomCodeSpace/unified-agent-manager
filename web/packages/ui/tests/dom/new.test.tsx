import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { findNewThread, newThreadIn, openProjects, projectRow, renderApp, sidebar } from './render';

test('New thread opens the page of the only project, in the sidebar and with Alt+N', async () => {
  const state = data.seed();
  state.projects = [state.projects[2]];
  state.tasks = [];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = renderApp();
  const list = within(await screen.findByRole('navigation', { name: 'Threads' }));
  await user.click(await list.findByRole('button', { name: 'New thread' }));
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
  const editor = within(await screen.findByRole('dialog', { name: 'New routine' }));
  expect(editor.getByText('Each run starts a thread in unified-agent-manager.')).toBeTruthy();
  await user.click(editor.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await user.click((await sidebar()).getByRole('button', { name: 'New thread' }));
  await user.click(await projectRow(/unified-agent-manager/));
  await findNewThread('unified-agent-manager');
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('keep me');
});

test('the projects of Home stand in one row each, name over its folder, with what can be done beside it', async () => {
  localStorage.clear();
  const { user } = renderApp();
  const menu = await openProjects(user);
  const row = menu.getByRole('button', { name: /^notes-site / });
  expect(row.textContent).toContain('/home/user/projects/notes-site');
  expect(menu.getByRole('button', { name: 'Routines of notes-site' })).toBeTruthy();
  expect(menu.getByRole('button', { name: 'Settings of notes-site' })).toBeTruthy();
});
