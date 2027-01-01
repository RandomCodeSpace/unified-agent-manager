import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { keepOldSizes } from '../../src/lib/oldSizes';
import { renderApp, sidebar, wide } from './render';

afterEach(() => vi.restoreAllMocks());

/** The width until the reader chooses one, and the narrowest one. */
const NORMAL = 320;
const MIN = 240;

const handle = () => screen.getByRole('separator', { name: 'Threads' });

/** The width the frame gives the sidebar. */
const width = () => document.querySelector<HTMLElement>('.nd-workspace-side')!.style.getPropertyValue('--nd-size');

/** happy-dom lays nothing out: the sidebar takes the width it was given, also when the frame first asks for it. */
async function openPage() {
  const asked = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.tagName === 'DIV' || this.getAttribute('aria-label') !== 'Threads') return asked.call(this);
    return new DOMRect(0, 0, parseFloat(width()) || NORMAL, 768);
  });
  // Beside a view: Home has the list in the full width, at the same size.
  const rendered = renderApp('#task=t10');
  await sidebar();
  return rendered;
}

/** The handle with the pointer capture that happy-dom lacks. */
function draggable() {
  const line = handle();
  line.setPointerCapture = vi.fn();
  line.hasPointerCapture = () => false;
  return line;
}

describe('desktop sidebar width resize', () => {
  test('dragging moves only the divider and commits the width on release', async () => {
    await openPage();
    const line = draggable();
    expect(line.getAttribute('aria-valuenow')).toBe(String(NORMAL));
    expect(width()).toBe(`${NORMAL}px`);

    fireEvent.pointerDown(line, { pointerId: 1, button: 0, clientX: NORMAL });
    // The pointer move shifts only the line; the width and the storage stay until the release.
    fireEvent.pointerMove(line, { pointerId: 1, clientX: 444 });
    expect(line.style.getPropertyValue('--nd-shift')).toBe('124px');
    expect(line.getAttribute('aria-valuenow')).toBe('444');
    expect(width()).toBe(`${NORMAL}px`);
    expect(localStorage.getItem('uam:sidebar')).toBeNull();

    fireEvent.pointerUp(line, { pointerId: 1, clientX: 444 });
    expect(line.style.getPropertyValue('--nd-shift')).toBe('');
    expect(line.hasAttribute('data-drag')).toBe(false);
    expect(width()).toBe('444px');
    expect(localStorage.getItem('uam:sidebar')).toBe('444');
  });

  test('pointer cancel discards the drag without a commit', async () => {
    await openPage();
    const line = draggable();
    fireEvent.pointerDown(line, { pointerId: 2, button: 0, clientX: NORMAL });
    fireEvent.pointerMove(line, { pointerId: 2, clientX: 300 });
    expect(line.style.getPropertyValue('--nd-shift')).toBe('-20px');
    fireEvent.pointerCancel(line, { pointerId: 2 });

    expect(line.style.getPropertyValue('--nd-shift')).toBe('');
    expect(line.hasAttribute('data-drag')).toBe(false);
    expect(line.getAttribute('aria-valuenow')).toBe(String(NORMAL));
    expect(width()).toBe(`${NORMAL}px`);
    expect(localStorage.getItem('uam:sidebar')).toBeNull();
  });

  test('keyboard arrows, Home, End, Enter and double-click adjust and reset the width', async () => {
    await openPage();
    const line = handle();

    fireEvent.keyDown(line, { key: 'ArrowRight' });
    expect(width()).toBe(`${NORMAL + 16}px`);

    fireEvent.keyDown(line, { key: 'ArrowLeft', shiftKey: true });
    expect(width()).toBe(`${NORMAL + 16 - 64}px`);

    fireEvent.keyDown(line, { key: 'Home' });
    expect(width()).toBe(`${MIN}px`);

    // The widest one leaves 480px of this window to the rest.
    fireEvent.keyDown(line, { key: 'End' });
    expect(width()).toBe(`${window.innerWidth - 480}px`);

    fireEvent.keyDown(line, { key: 'Enter' });
    expect(width()).toBe(`${NORMAL}px`);
    expect(localStorage.getItem('uam:sidebar')).toBe(String(NORMAL));

    fireEvent.keyDown(line, { key: 'ArrowRight', shiftKey: true });
    expect(width()).toBe(`${NORMAL + 64}px`);
    fireEvent.doubleClick(line);
    expect(width()).toBe(`${NORMAL}px`);
  });

  test('collapsing mid-drag drops the drag and hides the handle', async () => {
    const { user } = await openPage();
    const line = draggable();
    fireEvent.pointerDown(line, { pointerId: 3, button: 0, clientX: NORMAL });
    fireEvent.pointerMove(line, { pointerId: 3, clientX: 420 });
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(screen.queryByRole('separator', { name: 'Threads' })).toBeNull());
    expect(line.style.getPropertyValue('--nd-shift')).toBe('');
    expect(document.body.className).toBe('');
    expect(width()).toBe(`${NORMAL}px`);
    expect(localStorage.getItem('uam:sidebar')).toBeNull();
  });

  test('narrow mobile layout omits the resize handle', async () => {
    wide(390);
    renderApp('#task=t10');
    await screen.findByRole('heading', { level: 1, name: 'Bump dependencies' });
    expect(screen.queryByRole('separator', { name: 'Threads' })).toBeNull();
  });

  test('restores the saved sidebar width on mount', async () => {
    localStorage.setItem('uam:sidebar', '460');
    await openPage();
    expect(width()).toBe('460px');
  });

  test('the sizes chosen before the new frame are kept, and a newer one is not written over', () => {
    localStorage.setItem('uam.sidebar.width', '460');
    localStorage.setItem('uam.panel.terminal-h', '352');
    localStorage.setItem('uam.panel.changes', '400');
    localStorage.setItem('uam.thread:panel', '500');
    keepOldSizes();
    expect({ ...localStorage }).toEqual({
      'uam:sidebar': '460',
      'uam:bottom': '352',
      'uam.thread:panel': '500',
    });
  });
});

describe('the width of the list on Home', () => {
  /** The list of Home has no size of its own in happy-dom: its part is a column of the grid. */
  const list = () =>
    screen.getByRole('navigation', { name: 'Threads' }).parentElement!.style.getPropertyValue('--list');

  test('the line at its end moves it, and a thread opens with the same width', async () => {
    renderApp('');
    await screen.findByRole('list', { name: 'Unsettled threads' });
    const line = draggable();
    expect(list()).toBe(`${NORMAL}px`);

    fireEvent.pointerDown(line, { pointerId: 1, button: 0, clientX: NORMAL });
    fireEvent.pointerMove(line, { pointerId: 1, clientX: 444 });
    expect(line.style.getPropertyValue('--nd-shift')).toBe('124px');
    expect(list()).toBe(`${NORMAL}px`);
    fireEvent.pointerUp(line, { pointerId: 1, clientX: 444 });
    expect(line.hasAttribute('data-drag')).toBe(false);
    expect(list()).toBe('444px');
    expect(width()).toBe('444px');
    expect(localStorage.getItem('uam:sidebar')).toBe('444');
  });

  test('a cancelled drag changes nothing, and the keys work as beside a thread', async () => {
    renderApp('');
    await screen.findByRole('list', { name: 'Unsettled threads' });
    const line = draggable();
    fireEvent.pointerDown(line, { pointerId: 1, button: 0, clientX: NORMAL });
    fireEvent.pointerMove(line, { pointerId: 1, clientX: 444 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(line, { pointerId: 1, clientX: 444 });
    expect(list()).toBe(`${NORMAL}px`);
    expect(line.getAttribute('aria-valuenow')).toBe(String(NORMAL));

    fireEvent.keyDown(line, { key: 'ArrowRight' });
    expect(list()).toBe(`${NORMAL + 16}px`);
    fireEvent.keyDown(line, { key: 'Home' });
    expect(list()).toBe(`${MIN}px`);
    fireEvent.doubleClick(line);
    expect(list()).toBe(`${NORMAL}px`);
    expect(localStorage.getItem('uam:sidebar')).toBe(String(NORMAL));
  });
});

// Last: the widths that a blocked storage did not take stay in memory for the page.
test('still resizes when localStorage is blocked', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('Blocked', 'SecurityError');
  });
  await openPage();
  fireEvent.keyDown(handle(), { key: 'ArrowRight' });
  expect(width()).toBe(`${NORMAL + 16}px`);
});
