// What the owner sees when the page or the service fails: a render error gets one full-page
// message instead of a blank page, and a failed save of the Threads a strip until a save succeeds.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { AppFailed } from '../../src/UamApp';
import { VisualBoundary } from '../../src/components/VisualBoundary';
import { showNotices } from './notices';
import { renderApp, sidebar, withUam } from './render';

describe('a render error', () => {
  test.each([
    ['an Error', new Error('cannot read properties of undefined'), 'cannot read properties of undefined'],
    ['a value', 'broken', 'broken'],
  ])('shows the last page with its message, Load again and a report (%s thrown)', async (_kind, thrown, message) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = userEvent.setup();
    const Boom = () => {
      throw thrown;
    };
    const view = render(
      <VisualBoundary fallback={(fault) => <AppFailed fault={fault} />}>
        <Boom />
      </VisualBoundary>,
    );
    const alert = view.getByRole('alert');
    expect(alert.querySelector('h1')?.textContent).toBe('UAM cannot draw this page');
    expect(view.getByText(message)).toBeTruthy();
    expect(view.getByRole('button', { name: 'Load again' })).toBeTruthy();
    expect(alert.textContent).not.toMatch(/at Boom/);
    // The report has what the page leaves out, but not the address of the service.
    await user.click(await view.findByRole('button', { name: 'Copy the report' }));
    const report = await navigator.clipboard.readText();
    expect(report).toContain(message);
    expect(report).toMatch(/at Boom/);
    expect(report).not.toContain(window.location.origin);
    // React reports what it caught to the console.
    expect(quiet).toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe('saved entries this version cannot use', () => {
  const text = (entries: string) =>
    withUam(`This UAM version cannot use ${entries}. They stay saved unchanged. Update UAM to use them again.`);

  test('are told once, until other entries are counted', () => {
    const view = showNotices({ unreadable: '' });
    expect(view.container.textContent).toBe('');
    view.set({ unreadable: '1 routine' });
    expect(view.getByText(text('1 routine'))).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Close' }));
    expect(view.container.textContent).toBe('');
    view.unmount();

    const later = showNotices({ unreadable: '1 routine' });
    expect(later.container.textContent).toBe('');
    later.set({ unreadable: '2 routines' });
    expect(later.getByText(text('2 routines'))).toBeTruthy();
  });

  test('are still told and can be dismissed when the browser refuses storage', () => {
    const refuse = () => {
      throw new DOMException('refused', 'SecurityError');
    };
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    const view = showNotices({ unreadable: '1 project' });
    fireEvent.click(view.getByRole('button', { name: 'Close' }));
    expect(view.container.textContent).toBe('');
    get.mockRestore();
    set.mockRestore();
  });
});

describe('a failed save', () => {
  test('shows a strip over the pane until a save succeeds', async () => {
    const { mock } = renderApp();
    await sidebar();
    const strip = withUam(
      'Threads could not be saved: read sessions.json: no space left on device. UAM tries again every 30 seconds.',
    );
    mock.broadcast('save_status', { save_error: 'read sessions.json: no space left on device' });
    expect(await screen.findByText(strip)).toBeTruthy();
    mock.broadcast('save_status', {});
    await waitFor(() => expect(screen.queryByText(strip)).toBeNull());
  });
});
