// A finished turn whose own record failed (mock t-chart, its outcome or reply changed) stays Finished: what it found is no state.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openTask } from './render';
import { onScreen } from './look';

afterEach(() => vi.restoreAllMocks());

/** The mock with t-chart changed by `change`. */
function withChart(change: (task: ReturnType<typeof data.seed>['tasks'][number]) => void) {
  const state = data.seed();
  change(state.tasks.find((t) => t.id === 't-chart')!);
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

// The header's state is its card's fill and name (DESIGN.md Thread header), with no tooltip of its own.
const bar = () => screen.getByRole('group', { name: /^State: / });
const row = () => onScreen('nav[aria-label="Threads"] [data-key="t-chart"]')[0]!;

test('failed tests in the outcome stay Finished', async () => {
  withChart((t) => {
    t.outcome = 'Charted the commits; tests fail; 1 command failed';
  });
  await openTask('t-chart');
  const state = await screen.findByRole('group', { name: 'State: Finished' });
  expect(state.hasAttribute('title')).toBe(false);
  expect(within(state).getByText('Finished').getAttribute('data-rung')).toBe('done');
  // Read, it rests: its row has its Project, and no colour.
  await waitFor(() => expect(within(row()).getByText('unified-agent-manager')).toBeTruthy());
  expect(row().dataset.tone).toBeUndefined();
  expect(row().textContent).not.toMatch(/tests fail/i);
});

test("a reply claim the turn's record contradicts leaves the Thread Finished", async () => {
  withChart((t) => {
    const reply = t.items.filter((i) => i.kind === 'assistant').at(-1)!;
    reply.text = `${reply.text}\n\nAll tests pass.`;
    // Only the record proves a claim wrong: the turn's own test run failed.
    t.items.splice(t.items.indexOf(reply), 0, {
      id: 'red-tests',
      kind: 'tool',
      time: reply.time,
      tool: {
        name: 'bash',
        status: 'completed',
        input: JSON.stringify({ command: 'go test ./...' }),
        exit_code: 1,
        output: 'FAIL',
      },
    });
  });
  await openTask('t-chart');
  expect(within(await screen.findByRole('group', { name: 'State: Finished' })).getByText('Finished')).toBeTruthy();
});

test('failed commands alone are no state: the turn stays Finished, green', async () => {
  withChart((t) => {
    t.outcome = 'Charted the commits; 2 commands failed';
  });
  await openTask('t-chart');
  await screen.findByRole('group', { name: 'State: Finished' });
  expect(within(bar()).getByText('Finished').getAttribute('data-rung')).toBe('done');
  expect(row().textContent).not.toContain('failed');
});

test('a clean finished turn says Finished in the header, green on its glyph alone', async () => {
  await openTask('t-chart');
  await screen.findByRole('group', { name: 'State: Finished' });
  const label = within(bar()).getByText('Finished');
  // Done: the glyph alone in green, the word muted (css.test.ts); read, so the check, not the unread eye.
  expect(label.getAttribute('data-rung')).toBe('done');
  expect(label.querySelector('.lucide-circle-check')).not.toBeNull();
});
