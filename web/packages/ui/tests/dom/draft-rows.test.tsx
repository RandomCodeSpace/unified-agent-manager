// What was typed and not sent is a draft in the list of threads: a new thread has a row of its own, and a thread says it.
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { composer, fill, findNewThread, openTask, renderApp, sidebar } from './render';

beforeEach(() => localStorage.clear());

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
const draft = (words: string) => new RegExp(`^${words} `);

test('a new thread that was not sent has a row, the next new thread starts empty, and a press brings each text back', async () => {
  const { user } = renderApp('#new=p3');
  await findNewThread('notes-site');
  await fill(user, box(), 'Add a sitemap');
  const list = await sidebar();
  expect(list.queryByRole('button', { name: draft('Add a sitemap') })).toBeNull();

  // At once: the pause of typing is not over.
  await user.click(list.getByRole('button', { name: 'New thread' }));
  await waitFor(() => expect(box().value).toBe(''));
  expect(window.location.hash).toBe('#new=p3/2');
  const first = await list.findByRole('button', { name: draft('Add a sitemap') });
  expect(first.textContent).toContain('notes-site');
  expect(first.textContent).toMatch(/now/);

  await fill(user, box(), 'Fix the feed');
  await user.click(first);
  await waitFor(() => expect(box().value).toBe('Add a sitemap'));
  expect(window.location.hash).toBe('#new=p3');
  expect(list.queryByRole('button', { name: draft('Add a sitemap') })).toBeNull();
  await user.click(await list.findByRole('button', { name: draft('Fix the feed') }));
  await waitFor(() => expect(box().value).toBe('Fix the feed'));
});

test('a sent draft leaves the other one in the list', async () => {
  const { user, mock } = renderApp('#new=p3');
  await findNewThread('notes-site');
  await fill(user, box(), 'Add a sitemap');
  const list = await sidebar();
  await user.click(list.getByRole('button', { name: 'New thread' }));
  await waitFor(() => expect(box().value).toBe(''));
  await fill(user, box(), 'Fix the feed');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(mock.received.map((r) => r.route)).toContain('prompt'));
  expect(mock.received.find((r) => r.route === 'prompt')!.body.text).toBe('Fix the feed');
  await waitFor(() => expect(window.location.hash).toMatch(/^#task=/));
  expect(list.getByRole('button', { name: draft('Add a sitemap') })).toBeTruthy();
  expect(localStorage.getItem('uam.new.p3/2')).toBeNull();
});

test('Discard takes a draft away, and Undo brings it back with its choices', async () => {
  localStorage.setItem('uam.draft.new.p3', JSON.stringify({ text: 'Add a sitemap', files: [], attachments: [] }));
  localStorage.setItem('uam.start.p3', JSON.stringify({ chosen: { mode: 'yolo' } }));
  const { user } = renderApp();
  const list = await sidebar();
  const row = (await list.findByRole('button', { name: draft('Add a sitemap') })).closest('li')!;
  const discard = async () => {
    await user.hover(row);
    await user.click(await list.findByRole('button', { name: /^Discard draft/ }));
  };
  await discard();
  await waitFor(() => expect(localStorage.getItem('uam.draft.new.p3')).toBeNull());
  expect(localStorage.getItem('uam.start.p3')).toBeNull();
  await user.click(await list.findByRole('button', { name: /^Undo/ }));
  await user.click(await list.findByRole('button', { name: draft('Add a sitemap') }));
  await waitFor(() => expect(box().value).toBe('Add a sitemap'));
  expect(JSON.parse(localStorage.getItem('uam.start.p3')!)).toEqual({ chosen: { mode: 'yolo' } });
});

test('the row of a thread says what waits in it, when nothing more urgent stands there', async () => {
  const { user } = renderApp();
  await openTask('t21');
  await fill(user, composer(), 'also check the tests');
  await openTask('t2');
  const list = await sidebar();
  const row = await waitFor(() => {
    const found = list.getAllByRole('button').find((b) => b.dataset.key === 't21');
    expect(found?.textContent).toContain('also check the tests');
    return found!;
  });
  expect(row.querySelector('[data-draft-words]')).toBeTruthy();
});

test('before the first thread the list is there for its draft', async () => {
  const state = data.seed();
  state.tasks = [];
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  localStorage.setItem('uam.draft.new.p3', JSON.stringify({ text: 'Add a sitemap', files: [], attachments: [] }));
  const { user } = renderApp();
  await user.click(await screen.findByRole('button', { name: draft('Add a sitemap') }));
  await waitFor(() => expect(box().value).toBe('Add a sitemap'));
});
