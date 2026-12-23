import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asideWith, withQuote } from '../src/lib/quote.ts';

test('a quote goes after the draft, line by line, with room to go on', () => {
  assert.equal(withQuote('', 'one'), '> one\n\n');
  assert.equal(withQuote('Look: \n', 'one  \n\n  two\r\nthree'), 'Look:\n\n> one\n>\n>   two\n> three\n\n');
});

test('a side question starts with the quote, and one being typed takes more', () => {
  const first = asideWith('btw', 'a draft', 'one\ntwo');
  assert.equal(first, '/btw > one\n> two\n\n');
  assert.equal(asideWith('btw', `${first}Why? `, 'three'), '/btw > one\n> two\n\nWhy?\n\n> three\n\n');
});

test('a very long selection is cut, so that the question stays under the limit', () => {
  const text = asideWith('btw', '', '語'.repeat(9000));
  assert.ok(text.endsWith('…\n\n'));
  assert.ok(new TextEncoder().encode(text).length < 14 << 10);
});
