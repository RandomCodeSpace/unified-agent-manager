import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { namesPage } from './plainPaths.ts';
import { UAM_NAME } from './words.ts';

// What UAM must know about a Markdown text apart from its picture, which Nodaic draws.

const parser = unified().use(remarkParse).use(remarkGfm).freeze();
type Root = ReturnType<typeof parser.parse>;
interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  position?: Root['position'];
}
/** What the text itself says at a node. */
const written = (text: string, node: MdNode) =>
  text.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);

const names = new RegExp(UAM_NAME.source, 'gu');

/** Ranges refer to the original UTF-16 string, never the decoded Markdown or rendered text. */
export function uamMentions(text: string): { index: number; text: string }[] {
  if (!UAM_NAME.test(text)) return [];
  const found: { index: number; text: string }[] = [];
  const collect = (start: number, end: number) => {
    for (const match of text.slice(start, end).matchAll(names)) {
      found.push({ index: start + match.index, text: match[0] });
    }
  };
  // Most keystrokes need no Markdown parse. Consult the same parser as sent messages for code and links.
  if (!/[`~[<]|:\/\/|www\.|^ {4}|^\t/m.test(text)) {
    collect(0, text.length);
    return found;
  }
  function visit(node: MdNode) {
    if (node.type === 'link' || node.type === 'linkReference') return;
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position;
      if (start.offset != null && end.offset != null) collect(start.offset, end.offset);
    } else node.children?.forEach(visit);
  }
  visit(parser.parse(text));
  return found;
}

/** The first block of a text, and the rest. A text whose links stand in definitions stays whole. */
export function firstBlock(text: string): [string, string] {
  const { children } = parser.parse(text) as MdNode;
  const [first] = children ?? [];
  if (!first?.position || children?.some((node) => /definition/i.test(node.type))) return [text, ''];
  const end = first.position.end.offset ?? text.length;
  return [text.slice(0, end).trim(), text.slice(end).trim()];
}

const hasImage = (node: MdNode): boolean =>
  node.type === 'image' || node.type === 'imageReference' || !!node.children?.some(hasImage);

/** The text's blocks when each of them is a paragraph of words: no list, table, code, quote or formula of its own. */
function paragraphs(text: string): MdNode[] | null {
  const { children = [] } = parser.parse(text) as MdNode;
  const isWords = (node: MdNode) => node.type === 'paragraph' && !/^\s*(?:\$\$|\\\[)/m.test(written(text, node));
  return children.length && children.every(isWords) ? children : null;
}

/** `**Label:** value`, `**Label**: value` or `**Label** — value`. */
const LABELLED = /^\*\*([^*\n]{1,60}?)(?::\*\*|\*\*:|\*\*\s+[—–](?=\s))\s*\S/;
/** A label that opens with a date or a time is an event, not a fact. */
const isFact = (line: string) => !/^(?:\d{4}-\d\d-\d\d|\d{1,2}:\d\d)/.test(LABELLED.exec(line)?.[1] ?? '0:00');
const LEAD = /^(?:tl;?dr|summary|result|in short|bottom line)$/i;
/** A count, never an item's number: "#2213456789 passed" and "pipeline 2283401 failed" name GitLab items. */
const TALLY =
  /(?<![#!&\w,]|\b(?:pipeline|job|issue|MR|merge request|epic)\s+)\d[\d,]*\s+(passed|failed|skipped|error)s?\b/gi;

/** Whether paragraphs show as a form of their own: facts, a lead or numbered steps. */
function hasForm(texts: string[]): boolean {
  const facts = texts.map((text) => text.split('\n').every(isFact));
  return (
    LEAD.test(LABELLED.exec(texts[0])?.[1] ?? '') ||
    facts.some((is, i) => is && (facts[i + 1] || texts[i].includes('\n'))) ||
    (texts.some((text) => /^\*\*1\.\s/.test(text)) && texts.some((text) => /^\*\*2\.\s/.test(text)))
  );
}
/** Whether a paragraph has counts of a test run, of more than one kind. */
const isTally = (text: string) => new Set([...text.matchAll(TALLY)].map((m) => m[1].toLowerCase())).size > 1;

/**
 * Whether a reply is prose alone (DESIGN.md process notes): every block of its Markdown is a plain paragraph. A heading,
 * list, table, code block (a chart's or a diagram's fence is one), display math, quote, rule or image makes it more than
 * prose, and so do a form of paragraphs (`hasForm`) and the counts of a test run; so does no text.
 */
export function proseOnly(text: string): boolean {
  const blocks = paragraphs(text);
  const texts = blocks?.map((node) => written(text, node)) ?? [];
  return !!blocks && !blocks.some(hasImage) && !hasForm(texts) && !texts.some(isTally);
}

const LINKS = new Set(['link', 'linkReference', 'image', 'imageReference']);
const hasLink = ({ type, value, children }: MdNode): boolean =>
  LINKS.has(type) || (!!value && namesPage(value, type === 'inlineCode')) || !!children?.some(hasLink);

/**
 * Whether a text is plain paragraphs, without a link, an image, or the path of a file to look at (a page, a PDF, a table).
 * A path to source only names what the agent works on.
 */
export function plainWords(text: string): boolean {
  const blocks = paragraphs(text);
  return !!blocks && !blocks.some(hasLink) && !hasForm(blocks.map((node) => written(text, node)));
}

/** One command of a shell fence and the output lines under it. */
export interface Command {
  command: string;
  output: string[];
}

/**
 * A shell fence written as a session: its first line and at least one more start with `$ `, each
 * command followed by its output lines (blank lines dropped). Null for any other fence.
 */
export function commandsOf(text: string): Command[] | null {
  const lines = text.replace(/\n$/, '').split('\n');
  if (!lines[0]?.startsWith('$ ')) return null;
  const out: Command[] = [];
  for (const line of lines) {
    if (line.startsWith('$ ')) out.push({ command: line.slice(2), output: [] });
    else if (line.trim()) out.at(-1)!.output.push(line);
  }
  return out.length >= 2 ? out : null;
}
