// An open Thread draws again for its own changes only: what other Threads and the account do leaves it alone.
import { act } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { log, openTask } from './render';

// Each hook is called once a render by the one component it counts.
const draws = vi.hoisted(() => ({ thread: 0, composer: 0 }));
vi.mock('../../src/components/GitLabStrip', async (original) => {
  const actual = await original<typeof import('../../src/components/GitLabStrip')>();
  return {
    ...actual,
    useGitLabOrigin: (...args: Parameters<typeof actual.useGitLabOrigin>) => {
      draws.thread++;
      return actual.useGitLabOrigin(...args);
    },
  };
});
vi.mock('../../src/components/Assist', async (original) => {
  const actual = await original<typeof import('../../src/components/Assist')>();
  return {
    ...actual,
    useSuggestion: (...args: Parameters<typeof actual.useSuggestion>) => {
      draws.composer++;
      return actual.useSuggestion(...args);
    },
  };
});

/** Long enough for a streamed batch (STREAM_BATCH_MS) and the next step of the growing texts. */
const batch = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 420)));

/** The reads of an opened Thread draw it as they come in: the counts start once they are done. */
async function quiet() {
  for (let still = 0; still < 3; still = draws.thread || draws.composer ? 0 : still + 1) {
    draws.thread = draws.composer = 0;
    await batch();
  }
}

let mock: Awaited<ReturnType<typeof openTask>>['mock'];
let sessions: SessionSummary[];
beforeEach(async () => {
  ({ mock } = await openTask('t15'));
  sessions = (await (await fetch('/api/sessions')).json()) as SessionSummary[];
  await quiet();
});

test('updates of another Thread and of the usage draw neither the open Thread nor its composer', async () => {
  const other = sessions.find((s) => s.id === 't3')!;
  for (const [i, state] of (['working', 'completed', 'working'] as const).entries()) {
    mock.broadcast('session', { session: { ...other, state, updated_at: new Date(Date.now() + i).toISOString() } });
    mock.broadcast('usage', { usage: { quotas: [], stale: false } });
    await batch();
  }
  expect(draws).toEqual({ thread: 0, composer: 0 });
});

test('a Thread that this one started draws the composer when it begins to work, not with each of its updates', async () => {
  const child = { ...sessions.find((s) => s.id === 't3')!, spawned_by: 't15' };
  const update = async (state: SessionSummary['state'], at: number) => {
    mock.broadcast('session', { session: { ...child, state, updated_at: new Date(Date.now() + at).toISOString() } });
    await batch();
  };
  await update('completed', 0);
  expect(draws).toEqual({ thread: 0, composer: 0 });
  await update('working', 1);
  expect(draws.composer).toBeGreaterThan(0);
  await quiet();
  await update('working', 2);
  await update('working', 3);
  expect(draws).toEqual({ thread: 0, composer: 0 });
});

test('words of an answer that grows draw neither the Thread nor its composer, and its end draws the Thread once', async () => {
  const item = { id: 'streamed', kind: 'assistant', time: new Date().toISOString(), text: 'One', partial: true };
  mock.broadcast('item', { session_id: 't15', append: true, item });
  await log().findByText('One');
  await quiet();
  for (let i = 0; i < 3; i++) {
    for (const text of [' and', ' more'])
      mock.broadcast('delta', { session_id: 't15', item_id: 'streamed', kind: 'assistant', text });
    await batch();
  }
  await log().findByText('One and more and more and more');
  expect(draws).toEqual({ thread: 0, composer: 0 });
  // The words that wait come with the item that ends the answer, in one picture.
  mock.broadcast('delta', { session_id: 't15', item_id: 'streamed', kind: 'assistant', text: ' and the' });
  const { partial: _, ...whole } = item;
  mock.broadcast('item', {
    session_id: 't15',
    item: { ...whole, text: 'One and more and more and more and the end.' },
  });
  await log().findByText('One and more and more and more and the end.');
  await batch();
  expect(draws.thread).toBe(1);
});
