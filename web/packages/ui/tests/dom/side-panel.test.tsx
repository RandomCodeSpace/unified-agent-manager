// What UAM adds to Nodaic's panel at the right of a Thread: the wide state, and which Esc closes it.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { composer, openFromMenu, openTask, wide } from './render';

const panel = () => screen.getByRole('complementary', { name: 'Changes' });
const handle = () => screen.getByRole('separator', { name: 'Changes' });
/** The place of the panel, which says whether it is wide for now. */
const isWide = () => panel().parentElement!.hasAttribute('data-wide');

async function openPanel() {
  wide();
  const rendered = await openTask('t1');
  await openFromMenu(rendered.user, /^Changes/);
  await screen.findByRole('complementary', { name: 'Changes' });
  return rendered;
}

test('widen and restore are temporary, and a divider edit takes over while wide', async () => {
  const { user } = await openPanel();
  // happy-dom lays nothing out: the panel is 500px wide, in a part of the page of 1280px.
  panel().getBoundingClientRect = () => new DOMRect(0, 0, 500, 900);
  Object.defineProperty(panel().closest('.nd-workspace-area'), 'clientWidth', { configurable: true, value: 1280 });
  expect(isWide()).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Widen details' }));
  expect(isWide()).toBe(true);
  expect(localStorage.getItem('uam.thread:panel')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Restore details width' }));
  expect(isWide()).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Widen details' }));
  // A press on the divider changes nothing.
  const line = handle();
  line.setPointerCapture = () => {};
  line.hasPointerCapture = () => false;
  fireEvent.pointerDown(line, { pointerId: 1, button: 0, clientX: 640 });
  fireEvent.pointerUp(line, { pointerId: 1, clientX: 640 });
  expect(isWide()).toBe(true);
  expect(localStorage.getItem('uam.thread:panel')).toBeNull();
  fireEvent.keyDown(line, { key: 'ArrowRight' });
  expect(isWide()).toBe(false);
  expect(localStorage.getItem('uam.thread:panel')).toBe('484');
  expect(screen.getByRole('button', { name: 'Widen details' })).toBeTruthy();
});

test('a panel that closes while wide opens at its own width again, and a narrow window has no wide state', async () => {
  const { user } = await openPanel();
  await user.click(screen.getByRole('button', { name: 'Widen details' }));
  await user.click(screen.getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull());
  await openFromMenu(user, /^Changes/);
  await screen.findByRole('complementary', { name: 'Changes' });
  await waitFor(() => expect(isWide()).toBe(false));
  expect(screen.getByRole('button', { name: 'Widen details' })).toBeTruthy();
  wide(900);
  fireEvent(window, new Event('resize'));
  await screen.findByRole('dialog', { name: 'Changes' });
  expect(screen.queryByRole('button', { name: /^(Widen details|Restore details width)$/ })).toBeNull();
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
  const close = within(panel()).getByRole('button', { name: 'Close changes' });
  expect(close.title).toBe('Close changes (Esc)');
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
