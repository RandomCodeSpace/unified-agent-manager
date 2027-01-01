// The search over a thread: what it covers keeps its picture, and is out of reach until the search ends.
import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { onScreen } from './look';
import { composer, renderApp, sidebar, wide } from './render';

beforeEach(() => wide());

const frame = () => document.querySelector<HTMLElement>('main')!.closest('.nd-workspace')!.parentElement!;
const field = () => screen.getByRole('searchbox', { name: 'Search threads' });

test('the thread below keeps its picture, but gets no focus, and the search gives it back where it was', async () => {
  const { user } = renderApp('#task=t3');
  await waitFor(() => expect(composer()).not.toBeNull());
  await user.click((await sidebar()).getByRole('button', { name: 'Search threads' }));
  expect(document.activeElement).toBe(field());
  expect(frame().matches('[data-below][aria-hidden="true"]:not([data-behind])')).toBe(true);
  expect(screen.getAllByRole('main')).toHaveLength(1);
  // A script that asks for the focus in the thread, as a question that arrives there does.
  await user.type(field(), 'dot');
  composer()!.focus();
  expect(document.activeElement).toBe(field());
  await user.keyboard('files');
  expect(field()).toHaveProperty('value', 'dotfiles');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(frame().hasAttribute('data-below')).toBe(false));
  await waitFor(() => expect(document.activeElement?.id).toBe('search-threads'));
  expect(document.activeElement?.closest('[data-behind]')).toBeNull();
  composer()!.focus();
  expect(document.activeElement).toBe(composer());
});

test('opens and closes without a change in the list beside the thread', async () => {
  const { user } = renderApp('#task=t3');
  const list = (await sidebar()).getByRole('list', { name: 'Unsettled threads' }).closest('nav')!;
  const changes: MutationRecord[] = [];
  const watch = new MutationObserver((records) => void changes.push(...records));
  watch.observe(list, { subtree: true, childList: true, attributes: true, characterData: true });
  await user.click(within(list).getByRole('button', { name: 'Search threads' }));
  await user.type(field(), 're');
  expect(onScreen('nav ul[aria-label="Results"] [data-key]').length).toBeGreaterThan(0);
  await user.keyboard('{Escape}');
  await waitFor(() => expect(frame().hasAttribute('data-below')).toBe(false));
  watch.disconnect();
  // Only the tip of the button that the pointer pressed, and the ages, which all change at each full minute.
  const element = (node: Node) => (node instanceof Element ? node : node.parentElement);
  expect(
    changes
      .filter(({ target }) => !element(target)?.closest('#search-threads, time'))
      .map((c) => `${c.type}: ${c.target.textContent}`),
  ).toEqual([]);
});
