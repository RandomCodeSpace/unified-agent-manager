// Read and run real component source in node tests. TypeScript 7 (the native compiler) ships no
// JavaScript API, so this uses Vite's own Oxc parser and transformer: `parseSync` gives an ESTree
// tree with source offsets, `transformWithOxc` removes the types (and compiles JSX when asked), and
// `moduleRunnerTransform` turns a module's imports and exports into calls the caller answers, read
// at use like CommonJS `require` bindings.
import { runInNewContext } from 'node:vm';
import { moduleRunnerTransform, parseSync, transformWithOxc } from 'vite';

/** Parses TSX (or plain JS with `lang: 'jsx'`) and returns the program and a source-text reader. */
export function parse(filename, code, lang = 'tsx') {
  const { program, errors } = parseSync(filename, code, { lang });
  if (errors.length) throw new Error(`${filename}: ${errors[0].message}`);
  return { program, text: (node) => code.slice(node.start, node.end) };
}

/** Calls `visit` on every node below `node`, parents first. */
export function walk(node, visit) {
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') walk(child, visit);
    } else if (value && typeof value.type === 'string') walk(value, visit);
  }
}

/** The code without its types. JSX is kept as written unless `jsx` asks for a runtime. */
export async function stripTypes(code, filename, jsx = 'preserve') {
  return (await transformWithOxc(code, filename, { jsx, target: 'es2022' })).code;
}

/**
 * Runs `code` (TS or TSX) as a module in a new context and returns its exports. Free names resolve
 * against `context`; each import is answered by `load(specifier)`.
 */
export async function runModule(
  code,
  filename,
  {
    jsx,
    context = {},
    load = (name) => {
      throw new Error(`unexpected import ${name}`);
    },
  } = {},
) {
  const js = await stripTypes(code, filename, jsx);
  const body = (await moduleRunnerTransform(js, null, `/${filename}`, js)).code;
  const exports = {};
  const run = runInNewContext(
    `'use strict';(async (__vite_ssr_exportName__, __vite_ssr_import__, __vite_ssr_dynamic_import__, __vite_ssr_exportAll__, __vite_ssr_import_meta__) => {\n${body}\n})`,
    context,
  );
  await run(
    (name, get) => Object.defineProperty(exports, name, { enumerable: true, configurable: true, get }),
    async (name) => load(name),
    async (name) => load(name),
    (source) => Object.assign(exports, source),
    {},
  );
  return exports;
}
