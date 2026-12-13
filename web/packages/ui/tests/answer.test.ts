import assert from 'node:assert/strict';
import test from 'node:test';
import { answerFromComposer, answerPlaceholder, canAnswer, choiceParts, fieldHint } from '../src/lib/answer.ts';

const both = { custom: true };
const optionsOnly = { custom: false };

test('the answer is the typed text or the staged options, never both and nothing beside them', () => {
  assert.deepEqual(answerFromComposer(both, '', ['Retry once']), [['Retry once']]);
  assert.deepEqual(answerFromComposer(both, '', ['npm', 'yarn']), [['npm', 'yarn']]);
  assert.deepEqual(answerFromComposer(both, ' Once, then fail. ', []), [['Once, then fail.']]);
  assert.deepEqual(answerFromComposer(both, 'bun', ['npm']), [['bun']]);
  assert.equal(answerFromComposer(both, '   ', []), null);
});

test('a question without free text takes only an option', () => {
  assert.equal(answerFromComposer(optionsOnly, 'npm please', []), null);
  assert.deepEqual(answerFromComposer(optionsOnly, 'npm please', ['pnpm']), [['pnpm']]);
  assert.equal(answerFromComposer(optionsOnly, '', []), null);
});

test('the result never shares arrays with the input', () => {
  const staged = ['npm'];
  const out = answerFromComposer(both, '', staged);
  out[0].push('extra');
  assert.deepEqual(staged, ['npm']);
});

test('Answer is enabled by a staged option, or by typed text where free text is allowed', () => {
  assert.equal(canAnswer(both, [], ''), false);
  assert.equal(canAnswer(both, [], '  '), false);
  assert.equal(canAnswer(both, [], 'yes'), true);
  assert.equal(canAnswer(optionsOnly, [], 'yes'), false);
  assert.equal(canAnswer(optionsOnly, ['npm'], ''), true);
});

test('the placeholder invites a typed answer, which replaces a staged option', () => {
  assert.equal(answerPlaceholder(both, false), 'Type your answer…');
  assert.equal(answerPlaceholder(both, true), 'Or type your own answer…');
  assert.equal(answerPlaceholder(optionsOnly, false), 'Choose an option above…');
  assert.equal(
    answerPlaceholder({ custom: true, choices: ['CSV', 'Markdown'] }, false),
    'Choose an option above, or type your answer…',
  );
});

test('a choice splits into its label and what picking it changes; "(Recommended)" is a mark, not words', () => {
  assert.deepEqual(choiceParts('West (Recommended) — Largest region, 31% of Q3 sales.'), {
    label: 'West',
    consequence: 'Largest region, 31% of Q3 sales.',
    recommended: true,
    destructive: false,
  });
  assert.deepEqual(choiceParts('Keep it – the next run overwrites it (recommended)'), {
    label: 'Keep it',
    consequence: 'the next run overwrites it',
    recommended: true,
    destructive: false,
  });
  assert.deepEqual(choiceParts('pnpm (RECOMMENDED)  '), {
    label: 'pnpm',
    consequence: '',
    recommended: true,
    destructive: false,
  });
  // Only a label that ends with the mark is recommended; a dash inside a word or a flag splits nothing.
  assert.equal(choiceParts('Recommended defaults').recommended, false);
  assert.equal(choiceParts('(Recommended) first').recommended, false);
  assert.equal(choiceParts('rm -rf build').consequence, '');
  assert.equal(choiceParts('re-run the build').label, 're-run the build');
});

test('only a label that starts by destroying something is destructive', () => {
  assert.equal(choiceParts('Yes, delete it — the 12 Dec snapshot is gone').destructive, true);
  assert.equal(choiceParts('Overwrite the file').destructive, true);
  assert.equal(choiceParts('Force push').destructive, true);
  assert.equal(choiceParts("No, don't delete it").destructive, false);
  assert.equal(choiceParts('Keep it — nothing is deleted').destructive, false);
  assert.equal(choiceParts('Removed lines only').destructive, false);
});

const optionalCount = { custom: true, field: { name: 'count', type: 'integer', minimum: 1, maximum: 5 } };
const requiredName = { custom: true, field: { name: 'name', type: 'string', required: true, min_length: 2 } };

test('an optional form field may be sent empty; a required one may not', () => {
  assert.equal(canAnswer(optionalCount, [], ''), true);
  assert.deepEqual(answerFromComposer(optionalCount, '  ', []), [[]]);
  assert.deepEqual(answerFromComposer(optionalCount, '3', []), [['3']]);
  assert.equal(canAnswer(requiredName, [], ''), false);
  assert.equal(answerFromComposer(requiredName, '', []), null);
});

test('a form field says what it takes', () => {
  assert.equal(answerPlaceholder(optionalCount, false), 'Type a number, or leave it empty…');
  assert.equal(answerPlaceholder(requiredName, false), 'Type your answer…');
  assert.equal(fieldHint(optionalCount.field), 'Optional · whole number · 1 to 5');
  assert.equal(fieldHint(requiredName.field), 'Required · at least 2 characters');
  assert.equal(
    fieldHint({ name: 'e', type: 'string', format: 'email', max_length: 80 }),
    'Optional · email address · at most 80 characters',
  );
  assert.equal(fieldHint({ name: 't', type: 'array', required: true, max_items: 2 }), 'Required · at most 2 choices');
  assert.equal(fieldHint(undefined), null);
});
