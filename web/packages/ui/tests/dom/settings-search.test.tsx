import { fireEvent, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { SETTINGS_PAGES } from '../../src/components/SettingsNav';
import * as data from '../../src/mock/data';
import { openSettings, pageList, toPage } from './settings-page';

/** Rows that a list repeats for each model, host, project or domain: they are data, not settings. */
const LIST = 'li, [role="group"][aria-label$=" models"], [data-setting^="style "]';

/** The names of the open page's settings, as their rows say them. */
const shownNames = (page: HTMLElement) => [
  ...new Set(
    [...page.querySelectorAll<HTMLElement>('.nd-setting-title')]
      .filter((el) => !el.closest(LIST))
      // Without a version: "Copilot CLI 1.0.92".
      .map((el) => (el.querySelector('label') ?? el).textContent.trim().replace(/ [\d.]+$/, '')),
  ),
];

// It looks at each setting of each page, so it takes longer than other tests.
test('Find a setting finds every setting that Settings shows', async () => {
  const state = data.seed();
  Object.assign(state.settings, {
    backups: true,
    open_issues: true,
    own_prompt: true,
    thread_limit: 4,
    spec_kit: true,
    my_browser: true,
    my_computer: true,
  });
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = await openSettings();
  const shown: { page: string; name: string }[] = [];
  for (const { label } of SETTINGS_PAGES) {
    await toPage(user, label);
    const page = document.querySelector<HTMLElement>(`section[aria-label="${label}"]`)!;
    await waitFor(() => expect(page.querySelector('[aria-busy="true"]')).toBeNull());
    shown.push(...shownNames(page).map((name) => ({ page: label, name })));
  }
  expect(shown.length).toBeGreaterThan(50);
  const list = await pageList();
  const find = list.getByRole('searchbox', { name: 'Find a setting' });
  const missing = shown.filter(({ page, name }) => {
    fireEvent.change(find, { target: { value: name } });
    // What a result says first is its page.
    return !list.queryAllByRole('option').some((o) => o.getAttribute('aria-label')?.startsWith(`${page} `));
  });
  expect(missing.map((s) => `${s.page}: ${s.name}`)).toEqual([]);
}, 60_000);
