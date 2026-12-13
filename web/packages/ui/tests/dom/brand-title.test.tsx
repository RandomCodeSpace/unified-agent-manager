// The UAM wordmark and title reflect work across projects and the current view.
import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { Markdown } from '../../src/components/common';
import { Login } from '../../src/components/Login';
import { renderApp, sidebar } from './render';

describe('the UAM wordmark', () => {
  test('the sidebar toggle shows the mark with UAM; Home, without a hero, repeats neither; the collapsed rail shows the mark alone', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    const hide = side.getByRole('button', { name: /^Hide sidebar/ });
    expect(hide.querySelector('svg')).toBeTruthy();
    expect(hide.textContent).toContain('UAM');
    const home = within(await screen.findByRole('region', { name: 'Home' }));
    expect(home.getByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(home.queryByText('UAM')).toBeNull();
    await user.click(hide);
    const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
    const show = rail.getByRole('button', { name: /^Show sidebar/ });
    expect(show.querySelector('svg')).toBeTruthy();
    expect(show.textContent).not.toContain('UAM');
  });

  test('the sign-in page shows the mark with UAM', () => {
    render(<Login onLoggedIn={() => {}} />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Sign in to UAM' });
    const brand = heading.previousElementSibling!;
    expect(brand.querySelector('svg')).toBeTruthy();
    expect(brand.textContent).toBe('UAM');
  });
});

describe('the tab title', () => {
  test('keeps the Needs you and working counts while naming the current view', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working'));
    await user.click(side.getByRole('button', { name: /unified-agent-manager.*Doctor: add terminal line/ }));
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Doctor: add terminal line'));
  });

  test('a Task still waiting for a title, and a new Task, read UAM - New task', async () => {
    const { user } = renderApp('#task=t7');
    const side = await sidebar();
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - New thread'));
    await user.click(side.getByRole('button', { name: /unified-agent-manager.*Doctor: add terminal line/ }));
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Doctor: add terminal line'));
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - New thread'));
  });

  test('names Settings and Routines', async () => {
    const { user } = renderApp('#settings');
    const close = await screen.findByRole('button', { name: 'Close settings' });
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Settings'));
    await user.click(close);
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working'));
    await user.click((await sidebar()).getByRole('button', { name: 'New thread' }));
    await user.click(await screen.findByRole('button', { name: 'All routines' }));
    await waitFor(() => expect(document.title).toBe('(7) UAM · 4 working - Routines'));
  });
});

describe('UAM named in the conversation', () => {
  test('prose puts the mark before each UAM; code, links, tool names and other Markdown do not', () => {
    const text = 'UAM cannot read this, so **ask UAM** again. `UAM` [UAM](https://example.dev) uam_send UAMX';
    const { container, rerender } = render(<Markdown text={text} uam />);
    expect(container.querySelectorAll('svg')).toHaveLength(2);
    expect(container.textContent).toBe('UAM cannot read this, so ask UAM again. UAM UAM uam_send UAMX');
    rerender(<Markdown text={text} />);
    expect(container.querySelectorAll('svg')).toHaveLength(0);
  });

  test('lower-case uam reads as the mark and AM, except inside a command, path, file or tool name', () => {
    const text =
      'Ask uam, then **uam** again. Run uam-deploy-web, read ~/.config/uam and uam.log, call uam_send, `uam` [uam](https://example.dev) uamx.';
    const { container } = render(<Markdown text={text} uam />);
    expect(container.querySelectorAll('svg')).toHaveLength(2);
    expect(container.textContent).toBe(
      'Ask UAM, then UAM again. Run uam-deploy-web, read ~/.config/uam and uam.log, call uam_send, uam uam uamx.',
    );
    // A one-line reply takes the fast path; the name ends its sentence.
    expect(render(<Markdown text="This is uam." uam />).container.querySelectorAll('svg')).toHaveLength(1);
  });
});
