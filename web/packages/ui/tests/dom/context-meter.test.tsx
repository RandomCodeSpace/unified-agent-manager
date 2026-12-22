import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { AppContextValue } from '../../src/components/common';
import { AppContext } from '../../src/components/common';
import { ComposerTools } from '../../src/components/ComposerTools';
import type { SessionDetail } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { openMenu, openTask } from './render';
import { toolsButton } from './tools';

const session = {
  provider: 'copilot',
  context: { used: 50_000, limit: 200_000 },
  capabilities: {},
} as unknown as SessionDetail;

function draw(compact_threshold?: number, open?: number) {
  const app = {
    settings: { send_default: 'steer', terminal: false, compact_threshold },
    usage: null,
  } as unknown as AppContextValue;
  return render(
    <AppContext.Provider value={app}>
      <ComposerTools session={{ ...session, compact_threshold: open }} onAgent={() => {}}>
        {toolsButton}
      </ComposerTools>
    </AppContext.Provider>,
  );
}

test('the Context tab says where compaction starts', async () => {
  const view = draw(60);
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect((await screen.findByText(/Compacts at/)).textContent).toBe('Compacts at 60% (120K tokens)');
  view.unmount();
  draw();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect((await screen.findByText(/Compacts at/)).textContent).toBe('Compacts at 80% (160K tokens)');
});

test('an open conversation shows the threshold it opened with, not a later setting', async () => {
  // Settings now say 50%; the conversation opened at 80% and keeps it until it reopens.
  draw(50, 80);
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect((await screen.findByText(/Compacts at/)).textContent).toBe('Compacts at 80% (160K tokens)');
});

/** Thread t3 with `used` of 200K tokens in its context. */
function contextAt(used: number) {
  const state = mockData.seed();
  state.tasks.find((t) => t.id === 't3')!.context = { used, limit: 200_000 };
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
}

test.each([
  [50_000, null],
  [168_000, 'text-attention'],
  [192_000, 'text-error'],
])('at %i tokens the settings chip names the context only when it is nearly full', async (used, tone) => {
  contextAt(used);
  const { user } = await openTask('t3');
  const pct = Math.round((used / 200_000) * 100);
  const chip = document.getElementById('composer-settings')!;
  if (tone) {
    expect(chip.getAttribute('aria-label')).toBe(`Settings: Default · Safe · Context ${pct}%`);
    expect(within(chip).getByText(`Context ${pct}%`).className).toContain(tone);
  } else {
    expect(chip.getAttribute('aria-label')).toBe('Settings: Default · Safe');
  }
  // Its menu always has the row that opens the Context tab, with the share used.
  const menu = await openMenu(user, /^Settings:/);
  await user.click(menu.getByRole('menuitem', { name: `Context ${pct}% used` }));
  expect(await screen.findByRole('dialog', { name: 'Tools' })).toBeTruthy();
});
