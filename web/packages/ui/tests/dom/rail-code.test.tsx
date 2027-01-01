// What a press opens while its code is on its way, on the rail and on Home: the press waits for it as long as its page is
// there, and the button stays.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { renderApp } from './render';

const path = '../../src/components/ui/windows';
let come = () => {};
beforeEach(() => {
  localStorage.setItem('uam.sidebar', 'false');
  const wait = new Promise<void>((resolve) => (come = resolve));
  vi.resetModules();
  vi.doMock(path, () => wait.then(() => vi.importActual(path)));
});
afterEach(() => vi.doUnmock(path));

/** The app with the code of its windows held back until `come`. */
async function waiting() {
  const { renderApp: open } = (await import('./render')) as { renderApp: typeof renderApp };
  const { user } = open('#task=t3');
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  const button = await rail.findByRole('button', { name: 'All threads' });
  return { user, rail, button };
}
const arrive = () =>
  act(async () => {
    come();
    await vi.importActual(path);
    await new Promise((r) => setTimeout(r, 50));
  });
const list = () => screen.queryByRole('dialog', { name: 'All threads' });

test('a press opens the list when its code comes, at the same button, which gets the focus back', async () => {
  const { user, rail, button } = await waiting();
  await user.click(button);
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(button);
  await arrive();
  await waitFor(() => expect(list()).not.toBeNull());
  expect(rail.getByRole('button', { name: 'All threads' })).toBe(button);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(list()).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(button));
  // The pointer still rests on the button, and the list stays closed.
  await act(() => new Promise((r) => setTimeout(r, 300)));
  expect(list()).toBeNull();
  // From now on a press opens and closes it at once.
  await user.click(button);
  await waitFor(() => expect(list()).not.toBeNull());
  await user.click(button);
  await waitFor(() => expect(list()).toBeNull());
});

test('Esc ends a press that waits, and the focus stays', async () => {
  const { user, button } = await waiting();
  await user.click(button);
  await user.keyboard('{Escape}');
  await arrive();
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(button);
});

test('a move to another view ends a press that waits', async () => {
  const { user, rail, button } = await waiting();
  await user.click(button);
  await user.click(rail.getByRole('button', { name: /^Home/ }));
  await arrive();
  expect(list()).toBeNull();
});

/** Home with the projects of its head asked for, before their code is here. */
async function projectsAsked() {
  localStorage.setItem('uam.sidebar', 'true');
  localStorage.setItem('uam.projectFilter', '"p3"');
  const { renderApp: open } = (await import('./render')) as { renderApp: typeof renderApp };
  const { user } = open();
  const projects = await screen.findByRole('button', { name: /^Projects: / });
  const start = await screen.findByRole('button', { name: /^Write a new thread/ });
  await waitFor(() => expect(start.matches(':disabled, [aria-disabled="true"]')).toBe(false));
  await user.click(projects);
  return { user, projects, start };
}
const projectList = () => document.querySelector('[role="dialog"][aria-label="Projects"]');

test('the projects of Home do not open over the page of a new thread', async () => {
  const { user, start } = await projectsAsked();
  await user.click(start);
  await waitFor(() => expect(window.location.hash).toBe('#new=p3'));
  await arrive();
  // Its page comes with the same code.
  await screen.findByRole('textbox', { name: 'Message' });
  expect(projectList()).toBeNull();
});

test('the projects of Home open when their code comes', async () => {
  const { projects } = await projectsAsked();
  expect(projects.getAttribute('aria-expanded')).toBe('true');
  await arrive();
  await waitFor(() => expect(projectList()).not.toBeNull());
});

test('a search over the page ends a press that waits below it', async () => {
  const { user, rail, button } = await waiting();
  await user.click(button);
  await user.click(rail.getByRole('button', { name: 'Search threads' }));
  await screen.findByRole('searchbox', { name: 'Search threads' });
  await arrive();
  expect(document.querySelector('[role="dialog"][aria-labelledby]')).toBeNull();
});
