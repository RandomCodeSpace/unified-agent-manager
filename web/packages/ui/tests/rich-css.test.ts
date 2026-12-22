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

test('running text and every block a reply holds fill the pane at any width, so no reply mixes widths', () => {
  // Full width is the default (owner 2026-12-14): no measure holds text short of a wide pane.
  assert.doesNotMatch(css, /max-width: (?:min\(100%, )?\d+ch\)?;/);
  assert.doesNotMatch(css, /\.md > :is\(p, ul, ol/);
  // No callout, outline, quote or step list fits its content: one left edge, one width.
  assert.doesNotMatch(css, /\.transcript \.md :is\([^)]*\) \{\s*width: fit-content;/);
  assert.doesNotMatch(css, /\.md-(?:tiles|pair|timeline)\b/);
});

test("a reply's boxed blocks share the cards' raised ring: code and drawn diagrams too", () => {
  assert.match(rule("\n.transcript .md [class~='group/code']"), /box-shadow: var\(--shadow-raised\);/);
  assert.match(rule('  .md pre'), /box-shadow: var\(--shadow-raised\);/);
  assert.match(rule('  .md-outline'), /box-shadow: var\(--shadow-raised\);/);
  assert.match(rule('  .md blockquote'), /border-left: 2px solid var\(--color-hairline-strong\);/);
});

test('a file row draws added and removed as solid diff-coloured segments, each at least 3px', () => {
  assert.match(rule('  .md-file-bar'), /display: flex;[\s\S]*height: 6px;/);
  const segment = rule('  .md-file-bar > i');
  assert.match(segment, /min-width: 3px;/);
  assert.match(segment, /background: var\(--color-diff-add-text\);/);
  assert.match(css, /&\[data-side='del'\] \{\s*background: var\(--color-diff-del-text\);/);
  assert.doesNotMatch(rule('  .md-file-bar'), /error-wash/);
});

test("inline code in the owner's bubble sits on the raised tone, since the bubble is the sunken one", () => {
  assert.match(rule("  :root:not([data-theme='dark']) .md.md-own code"), /background: var\(--color-raised\);/);
});

test('a block formula is aligned left and scrolls sideways when wider than the pane', () => {
  assert.match(rule('  .md-math-block'), /overflow-x: auto;/);
  // Outside any layer: KaTeX's own centring rule is unlayered and would win over a layered one.
  assert.match(rule('\n.md-math-block .katex-display'), /text-align: left;/);
  assert.match(rule('\n.md-math-block .katex-display > .katex'), /text-align: left;/);
});

test('rows between hairlines span the reading width, so stacked lists draw rules of one length', () => {
  for (const list of ['.md-status', '.md-files', '.md-severity'])
    assert.doesNotMatch(css, new RegExp(`\\${list}[^{]*\\{\\s*width: fit-content;`), list);
});

test('a column of plain-text paths may wrap after a separator on a phone only', () => {
  const hidden = css.indexOf('.data-table .path-break { display: none; }');
  const phone = css.indexOf('@media (max-width: 640px) {\n    .data-table td[data-prose]');
  const block = css.slice(phone, css.indexOf('\n  }', phone));
  // Hidden first, so the phone rule after it wins.
  assert.ok(hidden >= 0 && phone > hidden);
  assert.match(block, /\.data-table \.path-break \{ display: inline; \}/);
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
