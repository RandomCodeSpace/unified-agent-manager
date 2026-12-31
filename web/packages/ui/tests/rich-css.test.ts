import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const base = fileURLToPath(new URL('../src', import.meta.url));
const css = readFileSync(`${base}/index.css`, 'utf8');
test('running text and every block a reply holds fill the pane at any width, so no reply mixes widths', () => {
  // Full width is the default (owner 2026-12-14): no measure holds text short of a wide pane.
  assert.doesNotMatch(css, /max-width: (?:min\(100%, )?\d+ch\)?;/);
});

// The table is Nodaic's; its styles hold what UAM's own table rules held.
const prose = readFileSync(fileURLToPath(import.meta.resolve('@nodaic/ui/css/prose.css')), 'utf8');

test('a column of plain-text paths may wrap after a separator on a phone only', () => {
  const table = readFileSync(`${base}/components/DataTable.tsx`, 'utf8');
  // Hidden from the phone width up, where the break points would let a desktop table wrap a path.
  assert.match(table, /className="path-break sm:hidden">\s*<wbr \/>/);
});

test('a column of sentences keeps 16 characters a line; a long table folds, but never on a touch screen', () => {
  assert.match(prose, /\.nd-prose-table \[data-nd-long\]\{min-inline-size:16ch\}/);
  assert.match(prose, /\.nd-prose-table \[data-nd-long=text\]\{min-inline-size:12rem\}/);
  // Only past 12 rows, and only with a mouse.
  assert.match(
    prose,
    /@media not \(pointer:coarse\)\{\.nd-prose-table:is\([^{]*nth-child\(13\)\)\)\{[^}]*max-block-size:31\.875rem;/,
  );
});
