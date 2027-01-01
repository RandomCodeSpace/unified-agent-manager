// The sidebar below 960px: the rail stays down to the phone width, an opened sidebar takes a column
// from 760px and lays over the rail and the content below that. A phone has none: there Home is the list.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { openProjects, renderApp, seedUnread } from './render';

afterEach(() => vi.restoreAllMocks());

function atWidth(width: number) {
  const before = window.innerWidth;
  onTestFinished(() => {
    window.innerWidth = before;
  });
  window.innerWidth = width;
}

/** Happy DOM's media query lists start from "no match" and report only a change from their last report: a resize at the old width first syncs them. */
async function resizeTo(width: number) {
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
  window.innerWidth = width;
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
}

async function start(width: number) {
  atWidth(width);
  const view = renderApp('#task=t3');
  await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' });
  return view;
}

/** The place of the sidebar in the frame: beside the content (`wide`, `narrow`), over it, or the phone's drawer. */
const side = () => document.querySelector('.nd-workspace-side')!;
const place = () => side().getAttribute('data-place');
const opened = () => side().hasAttribute('data-open');
/** The sidebar itself, open or not. */
const bar = () => document.querySelector<HTMLElement>('.nd-workspace-sidebar[aria-label="Threads"]')!;
const rail = () => screen.queryByRole('navigation', { name: 'Sidebar' });
const showButton = () => screen.getByRole('button', { name: /^Show sidebar/ });
/** The list of threads can be used: it is there and nothing around it is out of reach. */
const listInReach = () => !bar().querySelector('nav[aria-label="Threads"]')!.closest('[inert], [aria-hidden="true"]');

describe('sidebar from 760 to 959px', () => {
  test('starts collapsed to the rail without touching the saved state, and opens into a column like on desktop', async () => {
    localStorage.setItem('uam.sidebar', 'true');
    const { user } = await start(945);
    expect(place()).toBe('narrow');
    expect(opened()).toBe(false);
    expect(rail()).not.toBeNull();
    expect(listInReach()).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Threads' })).toBeNull();

    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    expect(place()).toBe('narrow');
    expect(listInReach()).toBe(true);
    expect(rail()).toBeNull();
    expect(screen.getByRole('separator', { name: 'Threads' })).toBeTruthy();
    // A press on the content leaves a pushed sidebar open.
    fireEvent.click(screen.getByRole('main'));
    expect(opened()).toBe(true);

    await user.click(within(bar()).getByRole('button', { name: /^Hide sidebar/ }));
    await waitFor(() => expect(opened()).toBe(false));
    expect(rail()).not.toBeNull();
    expect(localStorage.getItem('uam.sidebar')).toBe('true');

    // At 960px the saved desktop state comes back.
    await resizeTo(1200);
    await waitFor(() => expect(opened()).toBe(true));
    expect(place()).toBe('wide');
    // Entering the band again starts collapsed.
    await resizeTo(945);
    await waitFor(() => expect(opened()).toBe(false));
    expect(localStorage.getItem('uam.sidebar')).toBe('true');
  });

  test('a desktop collapse saved as false stays false after opening it in the band', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = await start(945);
    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    await resizeTo(1200);
    await waitFor(() => expect(opened()).toBe(false));
    expect(localStorage.getItem('uam.sidebar')).toBe('false');
  });
});

describe('sidebar from the phone width to 759px', () => {
  test('lays over the rail and the content, and closes on Esc, a press outside and picking a Thread', async () => {
    const { user } = await start(700);
    expect(opened()).toBe(false);

    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    // It lies over the content, which does not resize, and there is no scrim or resize handle.
    expect(place()).toBe('over');
    expect(listInReach()).toBe(true);
    expect(screen.queryByRole('separator', { name: 'Threads' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Threads' })).toBeNull();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(opened()).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(showButton()));

    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    // A press inside the sidebar keeps it open; one on the content closes it.
    fireEvent.click(bar().querySelector('nav[aria-label="Threads"]')!);
    expect(opened()).toBe(true);
    fireEvent.click(screen.getByRole('main'));
    await waitFor(() => expect(opened()).toBe(false));

    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    await user.click(await within(bar()).findByRole('button', { name: /Fix re-attach redraw regression/ }));
    await waitFor(() => expect(opened()).toBe(false));
  });

  test('one Esc closes it with a tip open inside: the tip does not keep the key', async () => {
    const { user } = await start(700);
    await user.click(showButton());
    await waitFor(() => expect(opened()).toBe(true));
    await user.hover(within(bar()).getByRole('button', { name: 'New thread' }));
    await waitFor(() => expect(document.querySelector('[role="tooltip"]')).not.toBeNull());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(opened()).toBe(false));
  });
});

describe('the list on a phone', () => {
  const title = () => screen.getByRole('heading', { level: 1 }).textContent;
  const home = () => screen.getByRole('button', { name: 'Home, 9 need you' });

  test('has no sidebar and no rail: the logo at the start of the head, with the number, opens Home in the full width', async () => {
    const { user } = await start(390);
    expect(rail()).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Threads' })).toBeNull();
    await user.click(home());
    await waitFor(() => expect(title()).toBe('All threads 20'));
    expect(window.location.hash).toBe('');
    // One list, not a drawer over another one.
    expect(screen.getAllByRole('navigation', { name: 'Threads' })).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Fix re-attach redraw regression/ }));
    await waitFor(() => expect(title()).toBe('Fix re-attach redraw regression'));
  });

  test('Ctrl+B opens it too, but not while a menu is open', async () => {
    const { user } = await start(390);
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    expect(await screen.findByRole('menu')).toBeTruthy();
    await user.keyboard('{Control>}b{/Control}');
    expect(window.location.hash).toBe('#task=t3');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(title()).toBe('All threads 20'));
  });

  test('the menu of the projects has what a wide page has beside the title', async () => {
    seedUnread();
    const { user } = await start(390);
    await user.click(home());
    const menu = await openProjects(user);
    expect(menu.getByRole('button', { name: 'Routines' })).toBeTruthy();
    await user.click(menu.getByRole('button', { name: /^Mark \d+ as read$/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const again = await openProjects(user);
    expect(again.queryByRole('button', { name: /^Mark \d+ as read$/ })).toBeNull();
    await user.click(again.getByRole('button', { name: 'Routines' }));
    await waitFor(() => expect(window.location.hash).toBe('#routines'));
  });
});
