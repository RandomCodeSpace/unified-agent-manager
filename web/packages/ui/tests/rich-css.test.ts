import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';

const base = fileURLToPath(new URL('../src', import.meta.url));
const css = readFileSync(`${base}/index.css`, 'utf8');
/** The declarations of the rule whose selector list is exactly `selector`. */
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule for ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

test('prose links are underlined at rest, 1px in their colour at 40%, 3px below; a file chip is not', () => {
  const link = rule('  .md a:not(.text-file-link)');
  assert.match(link, /text-decoration-line: underline;/);
  assert.match(link, /text-decoration-thickness: 1px;/);
  assert.match(link, /text-decoration-color: color-mix\(in srgb, currentColor 40%, transparent\);/);
  assert.match(link, /text-underline-offset: 3px;/);
});

test('Pros and Cons columns sit side by side at up to 320px each, not spread across the reading width', () => {
  assert.match(rule('  .md .md-pair'), /grid-template-columns: repeat\(2, minmax\(0, 320px\)\);/);
});

test('rows between hairlines span the reading width, so stacked lists draw rules of one length', () => {
  const fit = /\.transcript \.md :is\(([^)]*)\) \{\s*width: fit-content;/.exec(css);
  assert.ok(fit);
  for (const list of ['.md-status', '.md-files', '.md-severity']) assert.ok(!fit[1].includes(list), list);
});

test('on a phone a column of sentences keeps 16 characters a line; a table folds only when marked', async () => {
  assert.match(css, /@media \(max-width: 640px\) \{\s*\.data-table td\[data-prose\] \{ min-width: 16ch; \}/);
  const styles = await compile(css, { base, onDependency() {} });
  const built = styles.build(['data-fold:max-h-[32rem]', 'pointer-coarse:data-fold:max-h-none']);
  const folded = built.indexOf('.data-fold\\:max-h-\\[32rem\\][data-fold]');
  const coarse = built.indexOf('.pointer-coarse\\:data-fold\\:max-h-none[data-fold]');
  // Same specificity, so the later rule decides: a touch screen never caps the table.
  assert.ok(folded >= 0 && coarse > folded, built);
});
