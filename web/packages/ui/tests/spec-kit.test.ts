import assert from 'node:assert/strict';
import test from 'node:test';
import { splitSpecKit } from '../src/lib/specKit.ts';

const added = 'Build this with the Spec Kit skills of this project: specify, clarify, plan and tasks.';

test('splitSpecKit parts the text of the owner from what the service added', () => {
  assert.deepEqual(splitSpecKit(`Export as CSV.\n\nWith a range.\n\n${added} Do not commit.`), {
    own: 'Export as CSV.\n\nWith a range.',
    added: `${added} Do not commit.`,
    choice: 'all',
  });
  assert.equal(splitSpecKit(`Export as CSV.\n\n${added} Then stop and tell me.`)?.choice, 'plan');
  assert.equal(splitSpecKit(added)?.own, '');
  assert.equal(splitSpecKit('Export as CSV.'), null);
  assert.equal(splitSpecKit(`What does "${added}" do?`), null);
});
