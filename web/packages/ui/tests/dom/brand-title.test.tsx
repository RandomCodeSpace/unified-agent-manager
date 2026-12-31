// The UAM logo and title reflect work across projects and the current view.
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Markdown } from '../../src/components/common';
import { Login } from '../../src/components/Login';
import { renderApp, sidebar } from './render';

describe('the UAM logo', () => {
  test('the same standalone mark opens and closes the sidebar', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const hide = side.getByRole('button', { name: /^Hide sidebar/ });
    expect(hide.querySelector('svg')).toBeTruthy();
    expect(hide.textContent).not.toContain('UAM');
    expect(hide.querySelectorAll('svg [data-arrow]')).toHaveLength(1);
    const home = within(await screen.findByRole('region', { name: 'Home' }));
    expect(home.getByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(home.queryByText('UAM')).toBeNull();
    await user.click(hide);
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    const show = rail.getByRole('button', { name: /^Show sidebar/ });
    expect(show.querySelector('svg')).toBeTruthy();
    expect(show.textContent).not.toContain('UAM');
  });

  test('sign in names UAM accessibly and shows the standalone mark', () => {
    render(<Login onLoggedIn={() => {}} />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Sign in to UAM' });
    expect(heading.querySelector('svg [data-arrow]')).toBeTruthy();
    expect(heading.querySelector('[title]')?.getAttribute('title')).toBe('UAM');
    expect(heading.textContent).toBe('Sign in');
  });
});

describe('the tab title', () => {
  test('keeps the Needs you and working counts while naming the current view', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working'));
    await user.click(side.getByRole('button', { name: /^Doctor: add terminal line.*unified-agent-manager/ }));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Doctor: add terminal line'));
  });

  test('a Task still waiting for a title, and a new Task, read UAM - New task', async () => {
    const { user } = renderApp('#task=t7');
    const side = await sidebar();
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - New thread'));
    await user.click(side.getByRole('button', { name: /^Doctor: add terminal line.*unified-agent-manager/ }));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Doctor: add terminal line'));
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - New thread'));
  });

  test('names Settings and Routines', async () => {
    const { user } = renderApp('#settings');
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Settings'));
    // The window has a Close button of its own until the view is there and brings one.
    await screen.findByRole('heading', { level: 1, name: /Settings/ });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working'));
    await user.click((await sidebar()).getByRole('button', { name: 'New thread' }));
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    await waitFor(() => expect(document.title).toBe('(9) UAM · 4 working - Routines'));
  });
});

describe('UAM named in the conversation', () => {
  test('prose shows only the mark for each UAM; code, links, tool names and other Markdown do not', () => {
    const text = 'UAM cannot read this, so **ask UAM** again. `UAM` [UAM](https://example.dev) uam_send UAMX';
    const { container, rerender } = render(<Markdown text={text} uam />);
    expect(container.querySelectorAll('svg')).toHaveLength(2);
    expect(container.textContent).toBe('UAM cannot read this, so ask UAM again. UAM UAM uam_send UAMX');
    rerender(<Markdown text={text} />);
    expect(container.querySelectorAll('svg')).toHaveLength(0);
  });

  test('lower-case uam keeps its spelling behind the mark, except inside a command, path, file or tool name', () => {
    const text =
      'Ask uam, then **uam** again. Run uam-deploy-web, read ~/.config/uam and uam.log, call uam_send, `uam` [uam](https://example.dev) uamx.';
    const { container } = render(<Markdown text={text} uam />);
    expect(container.querySelectorAll('svg')).toHaveLength(2);
    expect(container.querySelectorAll('[data-arrow]')).toHaveLength(0);
    expect(container.querySelector('.sr-only')?.textContent).toBe('uam');
    expect(container.querySelector('[data-uam-name]')?.getAttribute('title')).toBe('UAM');
    expect(container.textContent).toBe(
      'Ask uam, then uam again. Run uam-deploy-web, read ~/.config/uam and uam.log, call uam_send, uam uam uamx.',
    );
    // A one-line reply takes the fast path; the name ends its sentence.
    expect(render(<Markdown text="This is uam." uam />).container.querySelectorAll('svg')).toHaveLength(1);
  });
});
