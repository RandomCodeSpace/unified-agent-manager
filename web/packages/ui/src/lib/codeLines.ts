import type { CodeKind, CodeToken } from '@nodaic/ui';
import type { HighlightTree } from './highlight';

export type CodeLine = readonly CodeToken[];

/** What a highlight.js class says about a part of the code; a class that is not here is plain. */
const KINDS: Record<string, CodeKind> = {
  comment: 'comment',
  quote: 'comment',
  meta: 'comment',
  keyword: 'keyword',
  'selector-tag': 'keyword',
  doctag: 'keyword',
  name: 'keyword',
  tag: 'keyword',
  string: 'string',
  regexp: 'string',
  symbol: 'string',
  'template-tag': 'string',
  bullet: 'string',
  number: 'number',
  literal: 'number',
  link: 'number',
  attr: 'name',
  attribute: 'name',
  variable: 'name',
  'template-variable': 'name',
  built_in: 'name',
  type: 'name',
  params: 'name',
  'selector-class': 'name',
  'selector-id': 'name',
  'selector-attr': 'name',
  'selector-pseudo': 'name',
  title: 'heading',
  section: 'heading',
  strong: 'heading',
  addition: 'added',
  deletion: 'removed',
};

function kindOf(className: unknown, around: CodeKind | undefined): CodeKind | undefined {
  if (!Array.isArray(className)) return around;
  for (const name of className) {
    const kind = KINDS[String(name).replace(/^hljs-/, '')];
    if (kind) return kind;
  }
  return around;
}

/** The highlighted code as lines of tokens. */
export function codeLines(tree: HighlightTree): CodeLine[] {
  const lines: CodeToken[][] = [[]];
  const add = (text: string, kind: CodeKind | undefined) => {
    if (!text) return;
    const line = lines.at(-1)!;
    const last = line.at(-1);
    if (last && last.kind === kind) last.text += text;
    else line.push(kind ? { text, kind } : { text });
  };
  const read = (nodes: HighlightTree['children'], kind: CodeKind | undefined) => {
    for (const node of nodes) {
      if (node.type === 'text')
        node.value.split('\n').forEach((text, i) => {
          if (i) lines.push([]);
          add(text, kind);
        });
      else if (node.type === 'element') read(node.children, kindOf(node.properties.className, kind));
    }
  };
  read(tree.children, undefined);
  return lines;
}

const same = (a: CodeLine, b: CodeLine) =>
  a.length === b.length && a.every((token, i) => token.text === b[i].text && token.kind === b[i].kind);

/** Keeps the arrays of the lines that did not change, so that a block that grows draws only its new lines. */
export function lineKeeper(): (lines: readonly CodeLine[]) => readonly CodeLine[] {
  let last: readonly CodeLine[] = [];
  return (lines) => (last = lines.map((line, i) => (last[i] && same(last[i], line) ? last[i] : line)));
}
