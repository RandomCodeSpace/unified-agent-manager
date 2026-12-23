import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parseSync } from 'vite';

const SRC = new URL('../src/', import.meta.url);

/** Texts for the agent, whose words are its own; the example data; and the composer, whose texts are not of one spelling yet. */
const ELSEWHERE = [/^mock\//, /^components\/composer\//, /^components\/Handoff\.tsx$/, /^lib\/aside\.ts$/];

/** A word with a capital that neither starts its text nor a sentence in it. */
const INSIDE = /[^\s.!?]["”')]?\s+Threads?\b/;

/** Every text of a source file: strings, the parts of templates, and the text between tags; comments and code are none. */
function texts(file: string): string[] {
  const code = readFileSync(new URL(file, SRC), 'utf8');
  if (!/\bThreads?\b/.test(code)) return [];
  const found: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; value?: unknown };
    if (n.type === 'ImportDeclaration') return;
    if ((n.type === 'Literal' || n.type === 'JSXText') && typeof n.value === 'string') found.push(n.value);
    if (n.type === 'TemplateElement') found.push((n.value as { cooked?: string }).cooked ?? '');
    Object.values(n).forEach(visit);
  };
  visit(parseSync(file, code).program);
  return found;
}

test('a thread has a small letter inside a sentence or a label: a capital stands only at its start', () => {
  const wrong = readdirSync(SRC, { recursive: true })
    .map((file) => String(file).replaceAll('\\', '/'))
    .filter((file) => /\.tsx?$/.test(file) && !ELSEWHERE.some((area) => area.test(file)))
    .flatMap((file) => texts(file).flatMap((text) => (INSIDE.test(text) ? `${file}: ${text.trim()}` : [])));
  assert.deepEqual(wrong, []);
});
