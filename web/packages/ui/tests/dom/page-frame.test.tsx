import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PageFrame } from '../../src/components/PageFrame';
import { linkedPage } from '../../src/lib/framedPage';

const PUBLISHED = '/api/sessions/task/artifacts/0123456789abcdef/v/1/';
const link = (path: unknown, search: unknown = '', hash: unknown = '') => ({ path, search, hash });

test('a link opens only a file of the same folder, with its own parameters and not those of the route', () => {
  expect(linkedPage(PUBLISHED, link('details.html', '?id=3', '#top'))).toBe(`${PUBLISHED}details.html?id=3#top`);
  expect(linkedPage(PUBLISHED, link('sub/../a%20b.html'))).toBe(`${PUBLISHED}a%20b.html`);
  expect(linkedPage(PUBLISHED, link('data.csv', '?download=1&specs=1&id=3'))).toBe(`${PUBLISHED}data.csv?id=3`);
  const file = '/api/sessions/task/files/view/report/index.html';
  expect(linkedPage(file, link('report/details.html'))).toBe('/api/sessions/task/files/view/report/details.html');
  expect(linkedPage(`${file}?specs=1`, link('report/b.html', '?id=3'))).toBe(
    '/api/sessions/task/files/view/report/b.html?id=3&specs=1',
  );
  for (const path of ['../2/', '..\\2\\', '%2e%2e/2/', '../../../../../../settings', '../'])
    expect(linkedPage(PUBLISHED, link(path)), path).toBeNull();
  // The folder's own address stands before the path, so no path names another host or scheme.
  for (const path of ['//host.example/a', 'https://host.example/a', 'javascript:alert(1)'])
    expect(linkedPage(PUBLISHED, link(path)), path).toMatch(new RegExp(`^${PUBLISHED}`));
  for (const bad of [link(3), link('a.html', null), link('a.html', '', {}), {}])
    expect(linkedPage(PUBLISHED, bad)).toBeNull();
  expect(linkedPage('/api/sessions/task/file-grants/1/key', link('a.html'))).toBeNull();
});

let answer: () => Response | Promise<Response>;
const asked: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  answer = () => new Response(null, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    asked.push(String(input));
    return answer();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const show = (name?: 'uam-page') => {
  render(<PageFrame url={PUBLISHED} name={name} title="Page" sandbox="allow-scripts" />);
  const frame = () => screen.getByTitle<HTMLIFrameElement>('Page');
  return {
    frame,
    tell: (data: unknown, source: Window = frame().contentWindow!) =>
      window.dispatchEvent(new MessageEvent('message', { source, data })),
    loaded: async () => {
      fireEvent.load(frame());
      await act(() => vi.advanceTimersByTimeAsync(1100));
    },
  };
};

test('the frame opens the page that its own page asks for, each time it asks', async () => {
  const { frame, tell } = show('uam-page');
  tell({ type: 'uam:page-ready' });
  tell({ type: 'uam:page-link', ...link('details.html') }, window);
  tell(null);
  tell({ type: 'uam:page-link', ...link('../../../') });
  expect(frame().getAttribute('src')).toBe(PUBLISHED);
  tell({ type: 'uam:page-link', ...link('details.html') });
  expect(frame().getAttribute('src')).toBe(`${PUBLISHED}details.html`);
});

test('a page that does not answer says why in place of the frame, and Try again asks for the same page', async () => {
  const { frame, tell, loaded } = show('uam-page');
  tell({ type: 'uam:page-ready' });
  await loaded();
  expect(asked).toEqual([]);
  // The linked page is gone.
  answer = () => Response.json({ error: 'file not found' }, { status: 404 });
  tell({ type: 'uam:page-link', ...link('gone.html') });
  await loaded();
  expect(asked[0]).toBe(`${PUBLISHED}gone.html`);
  expect(screen.getByRole('alert').textContent).toBe(
    'Could not load this page: This file is no longer available.Try again',
  );
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(frame().getAttribute('src')).toBe(`${PUBLISHED}gone.html`);
  // A sign-in page of another host answers the check with a refusal of the browser.
  answer = () => Promise.reject(new TypeError('Failed to fetch'));
  await loaded();
  expect(screen.getByRole('alert').textContent).toMatch(/^Could not load this page: Could not reach the server/);
  // The page is there, but it did not run in the frame.
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  answer = () => new Response(null, { headers: { 'Content-Type': 'text/html' } });
  await loaded();
  expect(screen.getByRole('alert').textContent).toBe('Could not load this page.Try again');
});

test('a file without a page, a page that left by itself and a temporary file are no failures', async () => {
  const { frame, tell, loaded } = show('uam-page');
  answer = () => new Response(null, { headers: { 'Content-Type': 'image/png' } });
  tell({ type: 'uam:page-ready' });
  tell({ type: 'uam:page-link', ...link('chart.png') });
  await loaded();
  expect(asked).toHaveLength(1);
  await loaded();
  expect(asked).toHaveLength(1);
  expect(frame()).toBeTruthy();
});

test('a frame without a name watches nothing', async () => {
  const { frame, tell, loaded } = show();
  tell({ type: 'uam:page-link', ...link('details.html') });
  await loaded();
  expect(asked).toEqual([]);
  expect(frame().getAttribute('src')).toBe(PUBLISHED);
});
