import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestionKey } from '../src/lib/assist.ts';

test('replies are suggested only after a completed turn that ends with the answer', () => {
  const items = [
    { id: 'u', kind: 'user' },
    { id: 'a', kind: 'assistant' },
    { id: 's', kind: 'assistant', agent_id: 'sub' },
  ];
  const done = { stage: 'active', state: 'completed', queued: 0, pending: 0 };
  assert.equal(suggestionKey(done, items), 'a');
  assert.equal(suggestionKey({ ...done, state: 'working' }, items), '');
  assert.equal(suggestionKey({ ...done, pending: 1 }, items), '');
  assert.equal(suggestionKey({ ...done, queued: 1 }, items), '');
  assert.equal(suggestionKey({ ...done, stage: 'settled' }, items), '');
  assert.equal(suggestionKey(done, [...items, { id: 't', kind: 'tool' }]), '');
  assert.equal(suggestionKey(done, [...items, { id: 'r', kind: 'reasoning' }]), 'a');
  // UAM kept the prompt cache since: that is nothing of the agent's.
  assert.equal(suggestionKey(done, [...items, { id: 'k', kind: 'notice', kept_cache: true }]), 'a');
  assert.equal(suggestionKey(done, [...items, { id: 'n', kind: 'notice' }]), '');
});
