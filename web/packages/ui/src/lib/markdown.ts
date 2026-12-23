import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { UAM_NAME } from './words.ts';

// Text shown as typed (user messages and the draft) keeps dollar signs literal.
export const plainParser = unified().use(remarkParse).use(remarkGfm).freeze();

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
  const root = plainParser.parse(text);
  type DraftNode = { type: string; children?: DraftNode[]; position?: typeof root.position };
  function visit(node: DraftNode) {
    if (node.type === 'link' || node.type === 'linkReference') return;
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position;
      if (start.offset != null && end.offset != null) collect(start.offset, end.offset);
    } else node.children?.forEach(visit);
  }
  visit(root);
  return found;
}

// Streaming markdown in blocks (ADR 0004 renders provider text as markdown while it streams).
// A block that a blank line and an unindented line have closed cannot change as more text
// arrives, so it is parsed once; only the tail block is parsed again per delta. No DOM.

// The fence run is whole (the lookaheads), so the rest cannot take its characters back.
const FENCE = /^ {0,3}((?:`{3,}(?!`))|(?:~{3,}(?!~)))(.*)$/;
const LIST_ITEM = /^([*+-]|\d{1,9}[.)])([ \t]|$)/;
// Constructs that reach across blank lines at the top level (reference and footnote
// definitions, HTML blocks of CommonMark types 1–5): such a text is one block.
const WHOLE = /^ {0,3}(\[[^\]]+\]:|<!--|<\?|<![a-z]|<!\[CDATA\[|<(pre|script|style|textarea)(\s|>|$))/im;

/**
 * The text split into top-level blocks whose markdown renders exactly as the whole text does.
 * A boundary is a blank line outside a code fence followed by a line that is neither
 * indented (a list item's continuation, indented code) nor a list item (a loose list
 * stays one list). The blank lines themselves are dropped.
 */
const LABEL_LINE = /^\*\*[^*\n]{1,60}(?::\*\*|\*\*:)/;
// The second label of a side-by-side pair ("**Cons**" after "**Pros**" and its list) stays in the pair's block.
// Paragraphs that open `**1. …**`, `**2. …**` stay in one block, with the text between them: they render as one step list.
const NUMBERED_LINE = /^\*\*\d{1,2}\.\s/;
// A heading or rule ends a step run (richMarkdown.ts numberedSteps).
const RUN_END = /^ {0,3}(#{1,6}(\s|$)|([-*_])( *\3){2,} *$)/;
const PAIR_SECOND = /^\*\*(cons|drop|don['’]t|disadvantages|against)(?::\*\*|\*\*:?)\s*$/i;

export function splitBlocks(text: string): string[] {
  if (WHOLE.test(text)) return [text];
  const lines = text.split('\n');
  const blocks: string[] = [];
  let start = 0;
  let fence: { char: string; size: number } | null = null;
  let blank = -1;
  // stepAhead[i]: a numbered step line is at or after i, before any heading or rule.
  const stepAhead: boolean[] = [];
  for (let i = lines.length - 1, ahead = false; i >= 0; i--) {
    if (NUMBERED_LINE.test(lines[i])) ahead = true;
    else if (RUN_END.test(lines[i])) ahead = false;
    stepAhead[i] = ahead;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const m = FENCE.exec(line);
      if (m?.[1].startsWith(fence.char) && m[1].length >= fence.size && !m[2].trim()) fence = null;
      continue;
    }
    if (!line.trim()) {
      if (blank < 0) blank = i;
      continue;
    }
    // The last line may still be arriving: bare digits may yet become an ordered list item.
    const undecided = i === lines.length - 1 && /^\d{1,9}$/.test(line);
    // A run of `**Label:** value` paragraphs stays one block: it renders as one facts grid (richMarkdown.ts); so do a Pros/Cons pair and numbered bold steps.
    const labels =
      (LABEL_LINE.test(line) && LABEL_LINE.test(lines[start])) ||
      (NUMBERED_LINE.test(lines[start]) && stepAhead[i]) ||
      PAIR_SECOND.test(line);
    if (blank >= 0 && blank > start && !undecided && !labels && !/^[ \t]/.test(line) && !LIST_ITEM.test(line)) {
      blocks.push(lines.slice(start, blank).join('\n'));
      start = i;
    }
    blank = -1;
    const m = FENCE.exec(line);
    if (m && !(m[1].startsWith('`') && m[2].includes('`'))) fence = { char: m[1][0], size: m[1].length };
  }
  blocks.push(lines.slice(start).join('\n'));
  return blocks;
}

export type SimpleInline =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'strong'; value: string };

const BLOCK_OPEN = /^(?:[-+*#>|=]|\d{1,9}[.)](?:\s|$))/;
const UNSAFE_PROSE = /[<>[\]&~\\_@|]|:\/\/|www\.|mailto:|xmpp:/i;
const ALNUM = /^[A-Za-z0-9]$/;

/**
 * Zero-alloc scanner for a single-line paragraph containing only plain text, single-backtick
 * `inline code`, and unambiguous `**bold**` (flanked by alphanumeric characters inside, matching
 * CommonMark §6.2). Returns null whenever any block syntax, link, URL, HTML, entity, escape,
 * underline emphasis, strikethrough, or unclosed delimiter may apply so the caller falls back to unified.
 */
export function parseSimpleParagraph(raw: string): SimpleInline[] | null {
  if (!raw || raw.includes('\n') || raw.includes('\r') || raw[0] === ' ' || raw[0] === '\t') return null;
  const text = raw.trimEnd();
  if (!text || BLOCK_OPEN.test(text)) return null;
  const out: SimpleInline[] = [];
  let start = 0;
  const pushPlain = (end: number): boolean => {
    if (end <= start) return true;
    const value = text.slice(start, end);
    if (UNSAFE_PROSE.test(value)) return false;
    out.push({ kind: 'text', value });
    return true;
  };
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (ch === '`') {
      if (text[i + 1] === '`') return null;
      const close = text.indexOf('`', i + 1);
      if (close <= i + 1 || text[close + 1] === '`') return null;
      const code = text.slice(i + 1, close);
      if (code.length >= 2 && code[0] === ' ' && code[code.length - 1] === ' ') return null;
      if (!pushPlain(i)) return null;
      out.push({ kind: 'code', value: code });
      i = close + 1;
      start = i;
    } else if (ch === '*') {
      if (text[i + 1] !== '*' || !ALNUM.test(text[i + 2] ?? '')) return null;
      const close = text.indexOf('**', i + 2);
      if (close < 0 || text[close + 2] === '*') return null;
      const inner = text.slice(i + 2, close);
      if (
        inner.includes('*') ||
        inner.includes('`') ||
        !ALNUM.test(inner[inner.length - 1]) ||
        UNSAFE_PROSE.test(inner)
      )
        return null;
      if (!pushPlain(i)) return null;
      out.push({ kind: 'strong', value: inner });
      i = close + 2;
      start = i;
    } else {
      i++;
    }
  }
  if (!pushPlain(text.length)) return null;
  return out;
}

/**
 * True when the fenced block spanning `text[start, end)` has its closing fence: same character,
 * at least as long as the opening (CommonMark). While a reply streams, an open fence parses as
 * a code block that runs to the end of the text, and a diagram of half a fence is noise.
 */
export function fenceClosed(text: string, start: number, end: number): boolean {
  const block = text.slice(start, end);
  const open = /^[ \t>]*(`{3,}|~{3,})/.exec(block);
  if (!open) return true; // an indented code block has no fence to close
  const close = /\n[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(block);
  return !!close && close[1].startsWith(open[1][0]) && close[1].length >= open[1].length;
}
