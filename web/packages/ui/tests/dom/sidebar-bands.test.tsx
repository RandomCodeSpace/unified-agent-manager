// The sidebar below 960px: the rail stays down to the phone width, an opened sidebar takes a column
// from 760px and lays over the rail and the content below that; phones keep the drawer.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test } from 'vitest';
import { renderApp } from './render';

const RAIL_COLUMN = 'grid-cols-[var(--spacing-rail-collapsed)_minmax(0,1fr)]';
const SIDEBAR_COLUMN = 'grid-cols-[var(--sidebar-w,var(--spacing-rail))_minmax(0,1fr)]';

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
  const view = renderApp();
  await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
  return view;
}

const aside = () => document.querySelector('aside');
const shell = () => aside()!.parentElement!;
/** The sidebar's Thread list, once it is open and in reach. */
const list = () => document.querySelector('aside nav[aria-label="Threads"]')!.closest('[aria-hidden]');
const showButton = () => screen.getByRole('button', { name: /^Show sidebar/ });

describe('sidebar from 760 to 959px', () => {
  test('starts collapsed to the rail without touching the saved state, and opens into a column like on desktop', async () => {
    localStorage.setItem('uam.sidebar', 'true');
    const { user } = await start(945);
    expect(aside()).not.toBeNull();
    expect(shell().className).toContain(RAIL_COLUMN);
    expect(list()?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('dialog', { name: 'Threads' })).toBeNull();

    await user.click(showButton());
    await waitFor(() => expect(shell().className).toContain(SIDEBAR_COLUMN));
    expect(aside()!.hasAttribute('data-over')).toBe(false);
    expect(screen.getByRole('separator', { name: 'Resize sidebar' })).toBeTruthy();
    // A press on the content leaves a pushed sidebar open.
    fireEvent.pointerDown(document.querySelector('main')!);
    expect(shell().className).toContain(SIDEBAR_COLUMN);

    await user.click(within(aside()!).getByRole('button', { name: /^Hide sidebar/ }));
    await waitFor(() => expect(shell().className).toContain(RAIL_COLUMN));
    expect(localStorage.getItem('uam.sidebar')).toBe('true');

    // At 960px the saved desktop state comes back.
    await resizeTo(1200);
    await waitFor(() => expect(shell().className).toContain(SIDEBAR_COLUMN));
    // Entering the band again starts collapsed.
    await resizeTo(945);
    await waitFor(() => expect(shell().className).toContain(RAIL_COLUMN));
    expect(localStorage.getItem('uam.sidebar')).toBe('true');
  });

  test('a desktop collapse saved as false stays false after opening it in the band', async () => {
    localStorage.setItem('uam.sidebar', 'false');
    const { user } = await start(945);
    await user.click(showButton());
    await waitFor(() => expect(shell().className).toContain(SIDEBAR_COLUMN));
    await resizeTo(1200);
    await waitFor(() => expect(shell().className).toContain(RAIL_COLUMN));
    expect(localStorage.getItem('uam.sidebar')).toBe('false');
  });
});

describe('sidebar from the phone width to 759px', () => {
  test('lays over the rail and the content, and closes on Esc, a press outside and picking a Thread', async () => {
    const { user } = await start(700);
    expect(shell().className).toContain(RAIL_COLUMN);

    await user.click(showButton());
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(true));
    // The column keeps the rail's width: the content does not resize, and there is no scrim or resize handle.
    expect(shell().className).toContain(RAIL_COLUMN);
    expect(list()?.getAttribute('aria-hidden')).not.toBe('true');
    expect(screen.queryByRole('separator', { name: 'Resize sidebar' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Threads' })).toBeNull();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(showButton()));

    await user.click(showButton());
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(true));
    // A press inside the sidebar keeps it open; one on the content closes it.
    fireEvent.pointerDown(document.querySelector('aside nav[aria-label="Threads"]')!);
    expect(aside()!.hasAttribute('data-over')).toBe(true);
    fireEvent.pointerDown(document.querySelector('main')!);
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(false));

    await user.click(showButton());
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(true));
    const nav = within(document.querySelector<HTMLElement>('aside nav[aria-label="Threads"]')!);
    await user.click(await nav.findByRole('button', { name: /Fix re-attach redraw regression/ }));
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(false));
    expect(shell().className).toContain(RAIL_COLUMN);
  });

  test('one Esc closes it with a tip open inside: the tip does not keep the key', async () => {
    const { user } = await start(700);
    await user.click(showButton());
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(true));
    await user.hover(within(aside()!).getByRole('button', { name: /^New thread/ }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(aside()!.hasAttribute('data-over')).toBe(false));
  });
});

describe('sidebar on a phone', () => {
  test('keeps the drawer: no rail, and the header toggle opens the Threads drawer', async () => {
    const { user } = await start(390);
    expect(aside()).toBeNull();
    await user.click(showButton());
    expect(await screen.findByRole('dialog', { name: 'Threads' })).toBeTruthy();
  });

  test('Ctrl+B opens the Threads drawer and closes it again, but not while a menu is open in it', async () => {
    const { user } = await start(390);
    // A menu hides the rest of the page from assistive technology; the drawer's open state is its own.
    const shown = () => document.querySelector('[role="dialog"][aria-label="Threads"][data-open]');
    await user.keyboard('{Control>}b{/Control}');
    const drawer = await screen.findByRole('dialog', { name: 'Threads' });
    const row = await within(drawer).findByRole('button', { name: /Fix re-attach redraw regression/ });
    await user.pointer({ keys: '[MouseRight]', target: row });
    expect(await screen.findByRole('menu')).toBeTruthy();
    await user.keyboard('{Control>}b{/Control}');
    expect(shown()).not.toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await user.keyboard('{Control>}b{/Control}');
    await waitFor(() => expect(shown()).toBeNull());
  });

  test('one Esc closes the drawer with a tip open inside it', async () => {
    const { user } = await start(390);
    await user.click(showButton());
    const drawer = await screen.findByRole('dialog', { name: 'Threads' });
    await user.hover(within(drawer).getByRole('button', { name: /^New thread/ }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Threads"]:not([aria-hidden="true"])')).toBeNull(),
    );
  });
});
