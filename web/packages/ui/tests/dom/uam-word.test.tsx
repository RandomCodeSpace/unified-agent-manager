// Labels and help say "UAM" in letters. The mark stays on the logo and where it marks what UAM itself did in a
// conversation (uam-prompts.test.tsx, uam-tool.test.tsx).
import { render, screen, waitFor, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { Note } from '../../src/components/common';
import { SETTINGS_PAGES } from '../../src/components/SettingsNav';
import { Dialog } from '../../src/components/ui/dialog';
import { renderApp, sidebar } from './render';

const marks = (root: ParentNode = document) => root.querySelectorAll('[data-uam-name]').length;

test('no Settings page draws the mark in its name, its labels or its help', async () => {
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  const main = document.querySelector('main')!;
  for (const page of SETTINGS_PAGES) {
    // SDD has a page only while its feature is on.
    const open = screen.queryByRole('button', { name: page.label, exact: true });
    if (!open) continue;
    await user.click(open);
    await waitFor(() => expect(main.querySelector('[aria-busy=true]')).toBeNull());
    expect(marks(main), page.label).toBe(0);
  }
  expect(screen.getByRole('button', { name: 'UAM and access' }).textContent).toContain('UAM and access');
});

test('dialogs and help lines write the word', async () => {
  render(
    <Dialog open onOpenChange={() => {}} title="Restart UAM?" description="UAM comes back by itself.">
      <Note>UAM keeps the page.</Note>
    </Dialog>,
  );
  const dialog = await screen.findByRole('dialog', { name: 'Restart UAM?' });
  expect(within(dialog).getByText('UAM comes back by itself.')).toBeTruthy();
  expect(within(dialog).getByText('UAM keeps the page.')).toBeTruthy();
  expect(marks()).toBe(0);
});

test("the logo's menu writes Restart UAM in letters", async () => {
  const { user } = renderApp();
  await sidebar();
  await user.pointer({ keys: '[MouseRight]', target: document.querySelector('#sidebar-hide')! });
  const item = await screen.findByRole('menuitem', { name: /Restart UAM/ });
  expect(item.textContent).toContain('Restart UAM');
  expect(marks(item)).toBe(0);
});
