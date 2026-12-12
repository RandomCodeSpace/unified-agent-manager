import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } from '../../src/lib/useSidebar';
import { renderApp, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

function shellEl(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-sidebar-resize-preview]')!.parentElement!;
}

function previewEl(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-sidebar-resize-preview]')!;
}

describe('desktop sidebar width resize', () => {
  test('dragging moves only the divider preview and commits width on release', async () => {
    renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    handle.setPointerCapture = vi.fn();
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH));
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);
    expect(previewEl().classList.contains('hidden')).toBe(true);

    // Pointer down shows the preview without changing the committed width.
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: SIDEBAR_DEFAULT_WIDTH });
    expect(document.body.classList.contains('cursor-col-resize')).toBe(true);
    expect(document.body.classList.contains('select-none')).toBe(true);
    expect(previewEl().classList.contains('hidden')).toBe(false);
    expect(previewEl().style.getPropertyValue('--sidebar-preview-x')).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);

    // Pointer move updates only the preview position; committed width and storage stay put until release.
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 444 });
    expect(previewEl().style.getPropertyValue('--sidebar-preview-x')).toBe('444px');
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH));
    expect(localStorage.getItem('uam.sidebar.width')).toBeNull();

    // Pointer up hides the preview and commits the final clamped width once.
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 444 });
    expect(previewEl().classList.contains('hidden')).toBe(true);
    expect(document.body.classList.contains('cursor-col-resize')).toBe(false);
    expect(document.body.classList.contains('select-none')).toBe(false);
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe('444px');
    expect(handle.getAttribute('aria-valuenow')).toBe('444');
    expect(localStorage.getItem('uam.sidebar.width')).toBe('444');
  });

  test('pointer cancel discards preview without committing width', async () => {
    renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    handle.setPointerCapture = vi.fn();

    fireEvent.pointerDown(handle, { pointerId: 2, button: 0, clientX: SIDEBAR_DEFAULT_WIDTH });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 300 });
    expect(previewEl().style.getPropertyValue('--sidebar-preview-x')).toBe('300px');
    fireEvent.pointerCancel(handle, { pointerId: 2 });

    expect(previewEl().classList.contains('hidden')).toBe(true);
    expect(document.body.classList.contains('cursor-col-resize')).toBe(false);
    expect(document.body.classList.contains('select-none')).toBe(false);
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe(`${SIDEBAR_DEFAULT_WIDTH}px`);
    expect(localStorage.getItem('uam.sidebar.width')).toBeNull();
  });

  test('keyboard arrows, Home, End, Enter and double-click adjust and reset width', async () => {
    renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH + 16));
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe(`${SIDEBAR_DEFAULT_WIDTH + 16}px`);

    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH + 16 - 64));

    fireEvent.keyDown(handle, { key: 'Home' });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_MIN_WIDTH));

    fireEvent.keyDown(handle, { key: 'End' });
    const max = handle.getAttribute('aria-valuemax')!;
    expect(handle.getAttribute('aria-valuenow')).toBe(max);

    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH));

    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH + 64));
    fireEvent.doubleClick(handle);
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH));
  });

  test('collapsing mid-drag cleans up cursor, selection and preview, and hides the handle', async () => {
    const { user } = renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    handle.setPointerCapture = vi.fn();

    fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: SIDEBAR_DEFAULT_WIDTH });
    expect(document.body.classList.contains('cursor-col-resize')).toBe(true);
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull());
    expect(document.body.classList.contains('cursor-col-resize')).toBe(false);
    expect(document.body.classList.contains('select-none')).toBe(false);
    expect(previewEl().classList.contains('hidden')).toBe(true);
  });

  test('narrow mobile layout omits the desktop resize handle and preview', async () => {
    const prev = window.innerWidth;
    try {
      window.innerWidth = 390;
      renderApp();
      await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
      expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
      expect(document.querySelector('[data-sidebar-resize-preview]')).toBeNull();
    } finally {
      window.innerWidth = prev;
    }
  });

  test('restores saved desktop sidebar width immediately on mount', async () => {
    localStorage.setItem('uam.sidebar.width', '460');
    renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(handle.getAttribute('aria-valuenow')).toBe('460');
    expect(shellEl().style.getPropertyValue('--sidebar-w')).toBe('460px');
  });

  test('still resizes cleanly when localStorage is blocked', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    renderApp();
    await sidebar();
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_DEFAULT_WIDTH + 16));
  });
});
