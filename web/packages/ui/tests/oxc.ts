// Read and run real component source in node tests. TypeScript 7 (the native compiler) ships no
// JavaScript API, so this uses Vite's own Oxc parser and transformer: `parseSync` gives an ESTree
// tree with source offsets, `transformWithOxc` removes the types (and compiles JSX when asked), and
// `moduleRunnerTransform` turns a module's imports and exports into calls the caller answers, read
// at use like CommonJS `require` bindings.
import { runInNewContext } from 'node:vm';
import {
  moduleRunnerTransform,
  parseSync,
  transformWithOxc,
  type ESTree,
  type OxcOptions,
  type ParserOptions,
} from 'vite';

/** Parses TSX (or plain JS with `lang: 'jsx'`) and returns the program and a source-text reader. */
export function parse(filename: string, code: string, lang: ParserOptions['lang'] = 'tsx') {
  const { program, errors } = parseSync(filename, code, { lang });
  if (errors.length) throw new Error(`${filename}: ${errors[0].message}`);
  return { program, text: (node: ESTree.Node) => code.slice(node.start, node.end) };
}

/** Calls `visit` on every node below `node`, parents first. */
export function walk(node: ESTree.Node, visit: (node: ESTree.Node) => void) {
  visit(node);
  const isNode = (v: unknown): v is ESTree.Node =>
    !!v && typeof v === 'object' && 'type' in v && typeof v.type === 'string';
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (isNode(child)) walk(child, visit);
    } else if (isNode(value)) walk(value, visit);
  }
}

/** The code without its types. JSX is kept as written unless `jsx` asks for a runtime. */
export async function stripTypes(code: string, filename: string, jsx: OxcOptions['jsx'] = 'preserve') {
  return (await transformWithOxc(code, filename, { jsx, target: 'es2022' })).code;
}

/**
 * Runs `code` (TS or TSX) as a module in a new context and returns its exports. Free names resolve
 * against `context`; each import is answered by `load(specifier)`.
 */
export async function runModule(
  code: string,
  filename: string,
  {
    jsx,
    context = {},
    load = (name) => {
      throw new Error(`unexpected import ${name}`);
    },
  }: { jsx?: OxcOptions['jsx']; context?: object; load?: (name: string) => unknown } = {},
) {
  const js = await stripTypes(code, filename, jsx);
  const transformed = await moduleRunnerTransform(js, null, `/${filename}`, js);
  if (!transformed) throw new Error(`Failed to transform ${filename}`);
  const body = transformed.code;
  const exports: Record<string, unknown> = {};
  const run = runInNewContext(
    `'use strict';(async (__vite_ssr_exportName__, __vite_ssr_import__, __vite_ssr_dynamic_import__, __vite_ssr_exportAll__, __vite_ssr_import_meta__) => {\n${body}\n})`,
    context,
  );
  await run(
    (name: string, get: () => unknown) =>
      Object.defineProperty(exports, name, { enumerable: true, configurable: true, get }),
    async (name: string) => load(name),
    async (name: string) => load(name),
    (source: object) => Object.assign(exports, source),
    {},
  );
  return exports;
}
