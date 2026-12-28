import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { MOTION_KEY, MOTION_NOTICED_KEY } from '../../src/lib/motion';
import { renderApp } from './render';

const rail = () => within(screen.getByRole('navigation', { name: 'Settings sections' }));

/** The text a control's aria-describedby points at. */
const description = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');

/** A browser whose OS asks for reduced motion, until the returned spy is restored. */
function reducedMotion() {
  const original = window.matchMedia.bind(window);
  return vi
    .spyOn(window, 'matchMedia')
    .mockImplementation((query) =>
      query === '(prefers-reduced-motion: reduce)'
        ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
        : original(query),
    );
}

test('every rail group is named by its label, a label with spaces too', async () => {
  renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const names = [
    ...screen.getByRole('navigation', { name: 'Settings sections' }).querySelectorAll('[role="group"]'),
  ].map((g) => {
    // `aria-labelledby` is a list of ids: each one must exist.
    const parts = (g.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent);
    return parts.includes(undefined) ? undefined : parts.join(' ');
  });
  expect(names).toEqual(expect.arrayContaining([expect.stringMatching(/^Models & AI/), 'This browser']));
  expect(names.every(Boolean)).toBe(true);
});

test('Output styles is a page of its own under Threads, and Find a setting finds it', async () => {
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const group = rail().getByRole('group', { name: 'Threads' });
  await user.click(within(group).getByRole('button', { name: 'Output styles' }));
  expect(await screen.findByRole('region', { name: 'Output styles' })).toBeTruthy();
  // Commits & pull requests does not hold the styles card.
  await user.click(rail().getByRole('button', { name: 'Commits & pull requests', exact: true }));
  await screen.findByRole('region', { name: 'Commits & pull requests' });
  expect(screen.queryByRole('region', { name: 'Output styles' })).toBeNull();
  for (const words of ['output style', 'tone', 'simplified technical english']) {
    await user.clear(rail().getByRole('searchbox', { name: 'Find a setting' }));
    await user.type(rail().getByRole('searchbox', { name: 'Find a setting' }), words);
    expect(rail().getByRole('button', { name: 'Output styles' })).toBeTruthy();
    expect(rail().queryByRole('button', { name: 'Commits & pull requests', exact: true })).toBeNull();
  }
});

test('the two pages about alerts say where an alert goes, and the words of their old names still find them', async () => {
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const find = rail().getByRole('searchbox', { name: 'Find a setting' });
  const pages = () =>
    [...document.querySelectorAll<HTMLElement>('[data-settings-page]')].map((page) => page.dataset.settingsPage);
  expect(rail().getByRole('button', { name: 'Alerts to a web address' })).toBeTruthy();
  await user.type(find, 'alerts');
  await waitFor(() => expect(pages()).toEqual(expect.arrayContaining(['alerts', 'browser'])));
  await user.clear(find);
  await user.type(find, 'Appearance & alerts');
  await waitFor(() => expect(pages()).toEqual(['browser']));
});

test('with the OS asking for reduced motion, Settings → Motion carries a dot until it is viewed, once', async () => {
  const media = reducedMotion();
  localStorage.setItem(MOTION_KEY, 'on');
  try {
    const { user } = renderApp();
    const gear = await screen.findByRole('button', { name: 'Settings' });
    expect(description(gear)).toContain('Your system asks for reduced motion');
    await user.click(gear);
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    const page = rail().getByRole('button', { name: 'Appearance & notifications' });
    expect(description(page)).toBe('Your system asks for reduced motion; Motion can match it');
    await user.click(page);
    await waitFor(() => expect(page.getAttribute('aria-describedby')).toBeNull());
    expect(localStorage.getItem(MOTION_NOTICED_KEY)).toBe('1');
    // Motion stays Always on: the dot points at the choice, it does not make it.
    expect(localStorage.getItem(MOTION_KEY)).toBe('on');
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() =>
      expect(description(screen.getByRole('button', { name: 'Settings' }))).not.toContain('reduced motion'),
    );
  } finally {
    media.mockRestore();
  }
});

test('no Motion dot without the OS request', async () => {
  renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  expect(
    rail().getByRole('button', { name: 'Appearance & notifications' }).getAttribute('aria-describedby'),
  ).toBeNull();
});

test('no Motion dot with Match system already chosen', async () => {
  localStorage.setItem(MOTION_KEY, 'system');
  const media = reducedMotion();
  try {
    renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(
      rail().getByRole('button', { name: 'Appearance & notifications' }).getAttribute('aria-describedby'),
    ).toBeNull();
  } finally {
    media.mockRestore();
  }
});

test('the rail says More below while pages are below its foot, and not once it is read to its end', async () => {
  const watched = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        const report = (visible: boolean) =>
          this.callback([{ target, isIntersecting: visible } as IntersectionObserverEntry], this as never);
        watched.set(target, report);
        report(false);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  onTestFinished(() => vi.unstubAllGlobals());
  renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const nav = screen.getByRole('navigation', { name: 'Settings sections' });
  await waitFor(() => expect(within(nav).getByText('More below')).toBeTruthy());
  const end = [...watched.keys()].find((el) => el.parentElement === nav)!;
  act(() => watched.get(end)!(true));
  await waitFor(() => expect(within(nav).queryByText('More below')).toBeNull());
});

test('on a phone a page shows its title once, in the head, and a switch sits on its label line', async () => {
  const original = window.matchMedia.bind(window);
  const media = vi
    .spyOn(window, 'matchMedia')
    .mockImplementation((query) =>
      query === '(min-width: 768px)'
        ? ({ matches: false, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
        : original(query),
    );
  onTestFinished(() => media.mockRestore());
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await user.click(rail().getByRole('button', { name: /^Conversation/ }));
  const page = await screen.findByRole('region', { name: 'Conversation' });
  // The section's own heading names the region; the phone hides its row, as the sheet's head names the page.
  const title = within(page).getByRole('heading', { level: 2, name: 'Conversation' }).closest('[data-page-title]');
  expect(title).not.toBeNull();
  expect(title!.closest('[class*="[data-page-title]]:hidden"]')).not.toBeNull();
  const row = within(page).getByRole('switch', { name: 'Suggest replies' }).closest('[data-setting]')!;
  expect(row.className).toContain('max-sm:flex-nowrap');
  // A switch with a number beside it when it is on sits there too.
  const limit = within(page).getByRole('switch', { name: 'Limit the threads that work at the same time' });
  expect(limit.closest('[data-setting]')!.className).toContain('max-sm:flex-nowrap');
  // The hidden title leaves no empty line, and a page with help says its first sentence instead, the whole behind its tip.
  expect(title!.closest('[data-page-head]')).not.toBeNull();
  await user.click(screen.getByRole('button', { name: 'All settings' }));
  await user.click(rail().getByRole('button', { name: /^Models/ }));
  const models = await screen.findByRole('region', { name: 'Models' });
  expect(models.querySelector('[data-page-help]')?.textContent).toBe(
    'Hidden models leave the selection menus, and agents cannot use them for subagents.',
  );
  expect(within(models).getByRole('button', { name: 'About Models' })).toBeTruthy();
  expect(models.querySelector('[data-page-head]')).toBeNull();
});
