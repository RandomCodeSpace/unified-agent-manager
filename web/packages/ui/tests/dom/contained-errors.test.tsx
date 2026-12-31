// A render error in one part of a Thread stays in that part: the rest of the transcript, the composer and the sidebar stay.
import { act, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type * as ChangesModule from '../../src/components/Changes';
import { talked } from './details';
import { composer, log, openChanges, openFromMenu, openTask, sidebar, withUam } from './render';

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

test('an item that no entry can be made of is one line; the rest of the conversation and the composer stay', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { mock } = await openTask('t3');
  // The check of what the last reply claims comes a moment after the conversation.
  await log().findByRole('button', { name: 'Steps' });
  const kept = talked();
  const send = (id: string, kind: string, text?: string) =>
    act(() => mock.broadcast('item', { session_id: 't3', item: { id, kind, time: new Date().toISOString(), text } }));
  // A notice of UAM with a time that is no time, as a damaged record has.
  const broken = (text: unknown) => send('broken', 'user', text as string);
  broken({ not: 'words' });
  expect(await log().findByText('This message cannot be shown.')).toBeTruthy();
  expect(talked().slice(0, kept.length)).toEqual(kept);
  expect(screen.queryByText(withUam('UAM could not show this page'))).toBeNull();
  expect(composer().disabled).toBe(false);
  await sidebar();
  // The line goes once the item can be read.
  broken('This one can be read.');
  expect(await log().findByText('This one can be read.')).toBeTruthy();
  expect(log().queryByText('This message cannot be shown.')).toBeNull();
  // The page still reports what it caught.
  expect(quiet).toHaveBeenCalled();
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
