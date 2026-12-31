import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { SETTINGS_PAGES } from '../../src/components/SettingsNav';
import * as data from '../../src/mock/data';
import { renderApp } from './render';

/** Rows that a list repeats for each model, host, Project or domain: they are data, not settings. */
const LIST = 'li, [role="group"][aria-label$=" models"]';

/** What the open page has on screen of `selector`: beside the rail, in no hidden page or closed part. */
const onPage = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => !el.closest('nav, [hidden], [inert], [style*="display: none"]'),
  );

/** What a label says, without the description that some labels hold as well. */
function labelText(label: HTMLElement) {
  const copy = label.cloneNode(true) as HTMLElement;
  const note = label.querySelector('[aria-describedby]')?.getAttribute('aria-describedby');
  if (note) copy.querySelector(`#${CSS.escape(note)}`)?.remove();
  return copy.textContent;
}

/** The names of the open page's switches and fields, as their labels say them. */
function shownLabels(): string[] {
  const names = [
    // The label of a radio button is a value of a setting, not a setting.
    ...onPage('[data-setting] [id$="-label"], label:not(:has([type="radio"]))').map(
      (el) => [el, labelText(el)] as const,
    ),
    ...onPage('[role="switch"]').map((el) => [el, el.getAttribute('aria-label')] as const),
  ];
  return [...new Set(names.filter(([el, name]) => name?.trim() && !el.closest(LIST)).map(([, name]) => name!.trim()))];
}

// It looks at each setting of each page, so it takes longer than other tests.
test('Find a setting finds every switch and field that Settings shows', async () => {
  const state = data.seed();
  Object.assign(state.settings, {
    backups: true,
    open_issues: true,
    thread_limit: 4,
  });
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
  const pages = [...document.querySelectorAll<HTMLElement>('[data-settings-page]')];
  const shown: { page: string; label: string }[] = [];
  for (const { dataset } of pages) {
    const page = SETTINGS_PAGES.find((p) => p.id === dataset.settingsPage)!.label;
    await user.click(rail.getByRole('button', { name: page, exact: true }));
    await waitFor(() => {
      expect(onPage('section, h2, h3').length).toBeGreaterThan(0);
      expect(onPage('[aria-busy="true"]')).toEqual([]);
    });
    shown.push(...shownLabels().map((label) => ({ page, label })));
  }
  expect(shown.length).toBeGreaterThan(50);
  const find = rail.getByRole('searchbox', { name: 'Find a setting' });
  const missing = shown.filter(({ page, label }) => {
    fireEvent.change(find, { target: { value: label } });
    return !rail
      .queryAllByRole('option')
      // The first line of a result is its page.
      .some((o) => o.textContent!.startsWith(`${page} `) || o.textContent!.includes(`› ${page} `));
  });
  expect(missing.map((s) => `${s.page}: ${s.label}`)).toEqual([]);
}, 60_000);
