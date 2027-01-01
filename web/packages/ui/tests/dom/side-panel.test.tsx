// The panel at the right of a Thread as a whole: its width, and which Esc closes it.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { composer, openFromMenu, openTask, wide } from './render';

const panel = () => screen.getByRole('complementary', { name: 'Changes' });
const handle = () => screen.getByRole('separator', { name: 'Changes' });
async function openPanel() {
  wide();
  const rendered = await openTask('t1');
  await openFromMenu(rendered.user, /^Changes/);
  await screen.findByRole('complementary', { name: 'Changes' });
  return rendered;
}

test('the line of the panel changes its width, also with the keys, and the browser keeps it', async () => {
  const { user } = await openPanel();
  // happy-dom lays nothing out: the panel is 500px wide, in a part of the page of 1280px.
  panel().getBoundingClientRect = () => new DOMRect(0, 0, 500, 900);
  Object.defineProperty(panel().closest('.nd-workspace-area'), 'clientWidth', { configurable: true, value: 1280 });
  const line = handle();
  line.setPointerCapture = () => {};
  line.hasPointerCapture = () => false;
  // A press on it alone changes nothing.
  fireEvent.pointerDown(line, { pointerId: 1, button: 0, clientX: 640 });
  fireEvent.pointerUp(line, { pointerId: 1, clientX: 640 });
  expect(localStorage.getItem('uam.thread:panel')).toBeNull();
  fireEvent.keyDown(line, { key: 'ArrowRight' });
  expect(localStorage.getItem('uam.thread:panel')).toBe('484');
  // It is one width for all of its tabs.
  await user.click(screen.getByRole('tab', { name: 'Files' }));
  expect(screen.getByRole('separator', { name: 'Files' })).toBe(line);
  expect(localStorage.getItem('uam.thread:panel')).toBe('484');
});

test('full width ends as the panel closes, and as the window has no room for the button', async () => {
  const { user } = await openPanel();
  // The button that takes the place of the one that was pressed has the focus.
  await user.click(screen.getByRole('button', { name: 'Full width' }));
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show beside the thread, Esc' }));
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Full width' }));
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: 'Close the panel' }));
  await waitFor(() => expect(screen.queryByRole('tab')).toBeNull());
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('tab', { name: /^Changes/ });
  // Over the page in a window of 1000px, too.
  wide(1000);
  fireEvent(window, new Event('resize'));
  await screen.findByRole('dialog', { name: 'Changes' });
  await user.click(screen.getByRole('button', { name: 'Full width' }));
  expect(screen.getByRole('button', { name: 'Show beside the thread, Esc' })).toBeTruthy();
  await user.keyboard('{Escape}');
  expect(await screen.findByRole('button', { name: 'Full width' })).toBeTruthy();
  wide(900);
  fireEvent(window, new Event('resize'));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Full width' })).toBeNull());
  expect(screen.getByRole('dialog', { name: 'Changes' })).toBeTruthy();
});

test('in full width the message field is at the foot of each tab, in one line, with its text and its focus', async () => {
  const { user } = await openPanel();
  const field = composer();
  await user.type(field, 'Half a sentence');
  expect(panel().contains(field)).toBe(false);
  expect(screen.getByRole('button', { name: /^Branch/ })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Full width' }));
  // The same field, with Send, and without what the line below the text has.
  const foot = () => screen.getByRole('tabpanel');
  expect(foot().contains(field)).toBe(true);
  expect(field.value).toBe('Half a sentence');
  expect(within(foot()).getByRole('button', { name: /^Send/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Branch/ })).toBeNull();
  for (const name of ['Files', 'Terminal', 'Work', /^Changes/]) {
    await user.click(screen.getByRole('tab', { name }));
    await waitFor(() => expect(foot().contains(field)).toBe(true));
  }
  // Escape in it changes nothing while it has a text, and the text comes along beside the conversation.
  await user.type(field, ' more');
  await user.keyboard('{Escape}');
  expect(foot().contains(field)).toBe(true);
  await user.click(screen.getByRole('button', { name: /^Show beside the thread/ }));
  await waitFor(() => expect(panel().contains(field)).toBe(false));
  expect(field.value).toBe('Half a sentence more');
  // While it is empty, Escape shows the panel beside the conversation again, and the field keeps the focus on its way.
  await user.click(screen.getByRole('button', { name: 'Full width' }));
  await user.clear(field);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(panel().contains(field)).toBe(false));
  expect(document.activeElement).toBe(field);
  expect(composer()).toBe(field);
});

test('Ctrl+B leaves the sidebar alone while the panel lies over the page', async () => {
  const { user } = await openPanel();
  wide(1000);
  fireEvent(window, new Event('resize'));
  await screen.findByRole('dialog', { name: 'Changes' });
  const place = () => document.querySelector('.nd-workspace-side')!.outerHTML.slice(0, 300);
  const before = [place(), localStorage.getItem('uam.sidebar')];
  await user.keyboard('{Control>}b{/Control}');
  expect([place(), localStorage.getItem('uam.sidebar')]).toEqual(before);
  await user.click(screen.getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  await user.keyboard('{Control>}b{/Control}');
  await waitFor(() => expect([place(), localStorage.getItem('uam.sidebar')]).not.toEqual(before));
});

test('Esc closes the panel from inside it or with nothing focused, and not from the message field', async () => {
  const { user } = await openPanel();
  const open = () => screen.queryByRole('complementary', { name: 'Changes' });
  const close = within(panel()).getByRole('button', { name: 'Close the panel' });
  expect(close.title).toBe('Close the panel (Esc)');
  composer().focus();
  await user.keyboard('{Escape}');
  expect(open()).not.toBeNull();
  close.focus();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(open()).toBeNull());
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('complementary', { name: 'Changes' });
  (document.activeElement as HTMLElement).blur();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(open()).toBeNull());
});
