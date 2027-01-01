import assert from 'node:assert/strict';
import test from 'node:test';
import {
  answered,
  answerFromComposer,
  answerPlaceholder,
  choiceParts,
  fieldHint,
  formAnswers,
} from '../src/lib/answer.ts';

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
  const can = (q: { custom: boolean }, choices: string[], typed: string) =>
    formAnswers([q], [{ choices, typed }]) !== null;
  assert.equal(can(both, [], ''), false);
  assert.equal(can(both, [], '  '), false);
  assert.equal(can(both, [], 'yes'), true);
  assert.equal(can(optionsOnly, [], 'yes'), false);
  assert.equal(can(optionsOnly, ['npm'], ''), true);
});

test('a form sends one answer per question, and waits while one cannot be sent', () => {
  const qs = [both, optionsOnly, { custom: true, field: { name: 'notes', type: 'string' } }];
  assert.deepEqual(
    formAnswers(qs, [
      { choices: ['npm'], typed: '' },
      { choices: ['Lint', 'Unit tests'], typed: '' },
      { choices: [], typed: ' ship it ' },
    ]),
    [['npm'], ['Lint', 'Unit tests'], ['ship it']],
  );
  assert.deepEqual(
    formAnswers(qs, [
      { choices: [], typed: 'bun' },
      { choices: ['Lint'], typed: '' },
      { choices: [], typed: '' },
    ]),
    [['bun'], ['Lint'], []],
  );
  assert.equal(
    formAnswers(qs, [
      { choices: [], typed: '' },
      { choices: ['Lint'], typed: '' },
    ]),
    null,
  );
});

test('a question counts as answered by a pick, or by typed text where it takes free text', () => {
  assert.equal(answered(both, { choices: [], typed: ' ' }), false);
  assert.equal(answered(both, { choices: [], typed: 'bun' }), true);
  assert.equal(answered(optionsOnly, { choices: [], typed: 'bun' }), false);
  assert.equal(answered(optionsOnly, { choices: ['npm'], typed: '' }), true);
  assert.equal(answered(both, undefined), false);
});

test('the placeholder invites a typed answer, which replaces a staged option', () => {
  assert.equal(answerPlaceholder({}), 'Type your answer…');
  assert.equal(answerPlaceholder({ choices: ['CSV', 'Markdown'] }), 'Or type your own answer…');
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
  assert.notEqual(formAnswers([optionalCount], [{ choices: [], typed: '' }]), null);
  assert.deepEqual(answerFromComposer(optionalCount, '  ', []), [[]]);
  assert.deepEqual(answerFromComposer(optionalCount, '3', []), [['3']]);
  assert.equal(formAnswers([requiredName], [{ choices: [], typed: '' }]), null);
  assert.equal(answerFromComposer(requiredName, '', []), null);
});

test('only valid values count toward a completed form', () => {
  const tags = { custom: true, field: { name: 'tags', type: 'array', required: true, min_items: 2, max_items: 3 } };
  assert.equal(answerFromComposer(tags, '', ['a']), null);
  assert.equal(answerFromComposer(tags, '', ['a', 'b', 'c', 'd']), null);
  assert.deepEqual(answerFromComposer(tags, '', ['a', 'b']), [['a', 'b']]);
  assert.equal(answered(requiredName, { choices: [], typed: '🥝' }), false);
  assert.equal(answered(requiredName, { choices: [], typed: '🥝a' }), true);
  for (const invalid of ['0', '6', '1.5', 'NaN', 'Infinity', '0x2', '3abc']) {
    assert.equal(answerFromComposer(optionalCount, invalid, []), null);
  }
  for (const [format, bad, good] of [
    ['email', 'plain', 'a@example.com'],
    ['uri', 'docs', 'https://example.com'],
    ['date', '2027-02-29', '2028-02-29'],
    ['date-time', '2027-01-01T05:00', '2027-01-01T05:00:00Z'],
  ]) {
    const q = { custom: true, field: { name: 'input', type: 'string', required: true, format } };
    assert.equal(answerFromComposer(q, bad, []), null);
    assert.deepEqual(answerFromComposer(q, good, []), [[good]]);
  }
});

test('a form field says what it takes', () => {
  assert.equal(answerPlaceholder(optionalCount), 'Type a number, or leave it empty…');
  assert.equal(answerPlaceholder(requiredName), 'Type your answer…');
  assert.equal(fieldHint(optionalCount.field), '1 to 5');
  assert.equal(fieldHint(requiredName.field), 'required, at least 2 characters');
  assert.equal(fieldHint({ name: 'n', type: 'integer' }), 'whole number');
  assert.equal(
    fieldHint({ name: 'e', type: 'string', format: 'email', max_length: 80 }),
    'at most 80 characters',
    'the browser has a field of its own for an address, a link and a date',
  );
  assert.equal(fieldHint({ name: 'd', type: 'string', format: 'date-time' }), 'date and time (RFC 3339)');
  assert.equal(fieldHint({ name: 't', type: 'array', required: true, max_items: 2 }), 'required, at most 2 choices');
  assert.equal(fieldHint({ name: 'c', type: 'string', min_length: 6, max_length: 6 }), '6 characters');
  assert.equal(fieldHint(undefined), '');
});
