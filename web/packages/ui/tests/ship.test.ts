import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionSummary, Ship } from '../src/api';
import { shipStuck, shipWords, shipping } from '../src/lib/ship.ts';
import { needsYouCount, taskStatus } from '../src/lib/tasks.ts';

const ship = (extra: Partial<Ship>): Ship => ({ state: 'checks', base: 'main', merge: true, ...extra });
const round = { round: 1, of: 2 };

test('a Ship says where it is in few words', () => {
  for (const [state, words] of [
    [{ state: 'opening' }, 'Opening'],
    [{ state: 'checks' }, 'Checks running'],
    [{ state: 'checks', reason: 'review' }, 'Reviewing'],
    [{ state: 'fixing', ...round }, 'Fixing checks (round 1 of 2)'],
    [{ state: 'fixing', reason: 'discussions', ...round }, 'Answering review (round 1 of 2)'],
    [{ state: 'fixing', reason: 'commits', ...round }, 'Pushing commits (round 1 of 2)'],
    [{ state: 'fixing', reason: 'files', ...round }, 'Checking changed files (round 1 of 2)'],
    [{ state: 'fixing', reason: 'review', ...round }, 'Checking findings (round 1 of 2)'],
    [{ state: 'fixing' }, 'Working on it'],
    [{ state: 'conflict', round: 2, of: 2 }, 'Conflict (round 2 of 2)'],
    [{ state: 'waiting', reason: 'approval' }, 'Waiting for approval'],
    [{ state: 'waiting', reason: 'draft' }, 'Waiting: still a draft'],
    [{ state: 'waiting', reason: 'discussions' }, 'Waiting for open discussions'],
    [{ state: 'waiting', reason: 'policy' }, 'Waiting: blocked by a rule'],
    [{ state: 'waiting' }, 'Waiting'],
    [{ state: 'ready' }, 'Ready to merge'],
    [{ state: 'merging' }, 'Merging'],
    [{ state: 'merging', reason: 'refused' }, 'Merge refused, trying again'],
    [{ state: 'merged' }, 'Merged'],
    [{ state: 'needs_you', reason: 'x' }, 'Needs you'],
    [{ state: 'needs_you', held: 'stopped' }, 'On hold: stopped'],
    [{ state: 'checks', held: 'budget' }, 'On hold: budget reached'],
    [{ state: 'conflict', held: 'queue', ...round }, 'On hold: queue paused'],
  ] as [Partial<Ship>, string][])
    assert.equal(shipWords(ship(extra(state))), words);
});
const extra = (s: Partial<Ship>) => s;

test('only a stuck Ship counts as needs you, and its row says why', () => {
  const thread = (s?: Ship) =>
    ({ id: 't', state: 'completed', updated_at: '2026-09-20T10:00:00Z', ship: s }) as SessionSummary;
  const stuck = thread(ship({ state: 'needs_you', reason: 'still failing after 2 rounds: unit' }));
  assert.equal(
    needsYouCount([
      thread(),
      thread(ship({ state: 'waiting', reason: 'approval' })),
      thread(ship({ state: 'needs_you', held: 'stopped' })),
      stuck,
      { ...stuck, stage: 'settled' },
    ]),
    1,
  );
  // Whatever its last turn came to: every Thread that does not work now says so.
  for (const state of ['completed', 'interrupted', 'failed', 'cancelled', 'closed', 'idle'] as const)
    assert.deepEqual(taskStatus({ ...stuck, state }, true), {
      label: 'Ship stuck',
      text: 'Ship stuck: still failing after 2 rounds: unit',
      tone: 'attention',
    });
  assert.equal(taskStatus({ ...stuck, state: 'working' }, true).label, 'Working');
  assert.equal(taskStatus({ ...stuck, state: 'awaiting_answer' }, true).label, 'Needs answer');
  assert.equal(shipStuck(thread()), false);
  assert.equal(shipping(thread()), false);
  assert.equal(shipping(thread(ship({ state: 'merged' }))), false);
  assert.equal(shipping(stuck), true);
});
