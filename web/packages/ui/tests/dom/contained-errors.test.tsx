// A render error in one part of a Thread stays in that part: the rest of the transcript, the composer and the sidebar stay.
import { screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type * as ChangesModule from '../../src/components/Changes';
import type * as Common from '../../src/components/common';
import { composer, log, openChanges, openFromMenu, openTask, sidebar, withUam } from './render';

// One reply's markdown throws while it renders; every other reply renders as usual.
vi.mock('../../src/components/common', async (original) => {
  const actual = await original<typeof Common>();
  return {
    ...actual,
    Markdown: (props: Parameters<typeof actual.Markdown>[0]) => {
      if (props.text.includes('cannot render')) throw new Error('render failed');
      return actual.Markdown(props);
    },
  };
});

// The Changes sheet throws while panelThrows is set.
let panelThrows = false;
vi.mock('../../src/components/Changes', async (original) => {
  const actual = await original<typeof ChangesModule>();
  return {
    ...actual,
    ChangesSheet: (props: Parameters<typeof actual.ChangesSheet>[0]) => {
      if (panelThrows) throw new Error('panel failed');
      return actual.ChangesSheet(props);
    },
  };
});

test('a transcript row that throws is one muted line; the rest of the transcript and the composer stay', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { mock } = await openTask('t3');
  // A turn's sign-off speaks for the turn's end, which the new message moves: everything else stays as it was.
  const kept = log()
    .getAllByText(/./)
    .filter((node) => !node.closest('[data-history-anchor^="turn-head-"]'))
    .map((node) => node.textContent);
  mock.broadcast('item', {
    session_id: 't3',
    item: { id: 'next', kind: 'user', time: new Date().toISOString(), text: 'Go on.' },
  });
  mock.broadcast('item', {
    session_id: 't3',
    item: { id: 'broken', kind: 'assistant', time: new Date().toISOString(), text: 'This reply cannot render.' },
  });
  expect(await log().findByText('This message could not be shown.')).toBeTruthy();
  for (const text of kept)
    expect(log().getAllByText((_, node) => node?.textContent === text).length).toBeGreaterThan(0);
  expect(log().getAllByRole('button', { name: /this turn's details$/ }).length).toBeGreaterThan(0);
  expect(screen.queryByText(withUam('UAM could not show this page'))).toBeNull();
  expect(composer().disabled).toBe(false);
  await sidebar();
  // The row draws again once the reply changes.
  mock.broadcast('item', {
    session_id: 't3',
    item: { id: 'broken', kind: 'assistant', time: new Date().toISOString(), text: 'This reply renders now.' },
  });
  expect(await log().findByText('This reply renders now.')).toBeTruthy();
  expect(log().queryByText('This message could not be shown.')).toBeNull();
  // React still reports what it caught.
  await waitFor(() => expect(quiet).toHaveBeenCalled());
  quiet.mockRestore();
});

test('a side panel that throws is one muted line in its place; the conversation stays and the panel draws again in another Thread', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  panelThrows = true;
  const { user } = await openTask('t1');
  await openChanges(user, /^Changes 3 files\b.*Show them$/);
  expect(await screen.findByText('This panel could not be shown.')).toBeTruthy();
  expect(screen.queryByText(withUam('UAM could not show this page'))).toBeNull();
  expect(log().getAllByText(/./).length).toBeGreaterThan(0);
  expect(composer().disabled).toBe(false);
  // The list stands behind the panel.
  expect(document.querySelector('nav[aria-label="Threads"] [data-key="t1"]')).toBeTruthy();
  // Another Thread is another subject: its panel draws.
  panelThrows = false;
  const title = () => screen.getByRole('heading', { level: 1, hidden: true }).textContent;
  const before = title();
  window.location.hash = '#task=t3';
  await waitFor(() => expect(title()).not.toBe(before));
  await waitFor(() => expect(screen.queryByText('This panel could not be shown.')).toBeNull());
  await openFromMenu(user, /^Changes/);
  expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
  expect(screen.queryByText('This panel could not be shown.')).toBeNull();
  quiet.mockRestore();
});

test('a Changes panel that throws closes from its failure line, and opening it again draws it again', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  panelThrows = true;
  const { user } = await openTask('t1');
  await openFromMenu(user, /^Changes 3 files$/);
  expect(await screen.findByText('This panel could not be shown.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByText('This panel could not be shown.')).toBeNull());
  panelThrows = false;
  await openFromMenu(user, /^Changes 3 files$/);
  expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
  quiet.mockRestore();
});
