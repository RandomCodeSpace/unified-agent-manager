import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { AppContextValue } from '../../src/components/common';
import { AppContext } from '../../src/components/common';
import { ComposerTools } from '../../src/components/ComposerTools';
import type { SessionDetail } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { openTask } from './render';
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
  [50_000, 'text-accent'],
  [168_000, 'text-attention'],
  [192_000, 'text-error'],
])(
  'at %i tokens the ring says the share, in a tone once it is nearly full, and opens the Context tab',
  async (used, tone) => {
    contextAt(used);
    const { user } = await openTask('t3');
    const pct = Math.round((used / 200_000) * 100);
    const ring = document.getElementById('composer-tools')!;
    expect(ring.getAttribute('aria-label')).toBe(`Context ${pct}% used. Usage and agent`);
    expect(ring.querySelector('circle:last-of-type')!.getAttribute('class')).toContain(tone);
    // The number stays quiet until the context is nearly full; the permission button never says it.
    expect(within(ring).getByText(`${pct}%`).className.includes(tone)).toBe(pct >= 80);
    expect(screen.getByRole('button', { name: 'Permissions: Safe' })).toBeTruthy();
    // Its tip has the tokens.
    await user.hover(ring);
    await waitFor(() =>
      expect(document.querySelector('[data-popup="tooltip"]')?.textContent).toContain(`${used / 1000}K of 200K tokens`),
    );
    await user.click(ring);
    const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
    expect(panel.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true');
  },
);
