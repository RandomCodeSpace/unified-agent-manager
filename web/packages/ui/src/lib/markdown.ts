import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

// Text shown as typed (user messages and the draft) keeps dollar signs literal.
export const plainParser = unified().use(remarkParse).use(remarkGfm).freeze();

// Do not turn a path, identifier, hostname, email or CLI invocation into a logo.
export const UAM_NAME =
  /(?<![\p{L}\p{M}\p{N}_./~@#$=\\-])(UAM|uam(?![ \t]+(?:--?\w|(?:web|version|help|source)\b)))(?![\p{L}\p{M}\p{N}_/@=\\-]|\.[\p{L}\p{N}_]|:[\w/])/u;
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

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/**
 * `ref` without a trailing `:line`, `:line:column` or `:line-line` (as compilers and agents cite a
 * place in a file: `src/a.go:12`, `src/a.go:12-20`, `a.ts:3:5:`) or a bare trailing `:`, with the
 * first line as a `#L<line>` fragment, a range as `#L<line>-L<line>`. Only a file-like remainder (a
 * "/" or a `.ext` ending) loses it, so `tel:123` stays an address; a ref with its own `?` or
 * `#` keeps everything.
 */
function splitLine(ref: string): { ref: string; hash: string } {
  const m = /[?#]/.test(ref) ? null : /:(?:(\d+)(?:-(\d+)|:\d+)?:?)?$/.exec(ref);
  const rest = m ? ref.slice(0, m.index) : ref;
  return m && (rest.includes('/') || /\.[A-Za-z0-9]{1,10}$/.test(rest))
    ? { ref: rest, hash: m[1] ? `#L${m[1]}${m[2] ? `-L${m[2]}` : ''}` : '' }
    : { ref, hash: '' };
}

/** Text percent-decoded (agent, file or fragment text); a malformed escape keeps the text as written. */
export function decodePath(p: string, decode: (text: string) => string = decodeURIComponent): string {
  try {
    return decode(p);
  } catch {
    return p;
  }
}

/**
 * The file path a markdown `src` or `href` names on the host, or null when it is a web
 * address (`https:`, `data:`, `blob:`, `mailto:`, ...). Agents write `![](shot.png)`,
 * `![](./shots/a.png)`, `![](/home/me/x.png)` and `file:///home/me/x.png`; all of those
 * are paths for the service to serve from the Task's directory, percent-decoded. Windows
 * drive letters are not paths here: the service runs on Linux.
 */
export function localPath(ref: string | undefined): string | null {
  if (!ref) return null;
  if (/^file:\/\//i.test(ref)) {
    try {
      return decodeURIComponent(new URL(ref).pathname) || null;
    } catch {
      return null;
    }
  }
  if (SCHEME.test(splitLine(ref).ref)) return null;
  return decodePath(ref);
}

const realWorkdirs = new Map<string, string>();

/** Records the Task folder `workdir`'s real path, so `taskFile` maps absolute paths written through it too. */
export function registerRealWorkdir(workdir: string, real: string | undefined) {
  if (real && real !== workdir) realWorkdirs.set(workdir.replace(/(?<!\/)\/+$/, ''), real.replace(/(?<!\/)\/+$/, ''));
}

/**
 * The file a markdown link names, as a "/"-separated path relative to the Task's folder
 * `workdir` with the link's `#fragment` (a `:line` suffix becomes `#L<line>`), or null when it is a web address or lies outside
 * the folder. A relative path is relative to `base`, a folder of the Task's folder ("" is
 * the folder itself, as for a reply; a Markdown file's own folder when one renders); a path
 * is percent-decoded, as markdown encodes it, and its `?query` dropped.
 */
export function taskFile(
  ref: string | undefined,
  workdir: string | undefined,
  base = '',
): { path: string; hash: string } | null {
  if (!ref || !localPath(ref)) return null;
  const line = splitLine(ref);
  ref = line.ref;
  let p = localPath(ref)!;
  const hash = /#.*/s.exec(ref)?.[0] ?? line.hash;
  // Cut before decoding, so an escaped `%23` stays in the name.
  if (!/^file:/i.test(ref)) p = decodePath(ref.replace(/[?#].*/s, ''));
  if (p.startsWith('/')) {
    const dir = workdir?.replace(/(?<!\/)\/+$/, '');
    const real = dir && realWorkdirs.get(dir);
    const root = [dir, real].find((root) => root && p.startsWith(`${root}/`));
    if (!root) return null;
    p = p.slice(root.length + 1);
  } else if (base && p) p = `${base}/${p}`;
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.length ? { path: parts.join('/'), hash } : null;
}

/**
 * Whether an inline code span's text may name a file: no whitespace, no scheme, at most
 * 300 characters, and a "/" or a `.ext` ending (1–10 letters or digits), before a `#fragment`
 * too. Calls (`foo()`), globs (`*.ts`), flags (`--force`), versions (`v1.2.3`), home paths
 * (`~/x`) and variables (`$HOME/x`) are not; `package.json`, `src/a.go:12`, `a.go#L10`,
 * folders (`out/`) and route files (`app/[id]/page.tsx`, `src/(app)/x.ts`, `app/$id.tsx`)
 * are. The Task's folder decides the rest.
 */
export function looksLikePath(text: string): boolean {
  text = splitLine(text).ref;
  const folder = /[^/]\/$/.test(text);
  if (folder) text = text.slice(0, -1);
  if (!text || text.length > 300 || /[\s{}*?<>|"'`\\]/.test(text) || SCHEME.test(text)) return false;
  // Brackets, parentheses and `$` only as route folder or file names: in a path that is no call.
  if (/[()[\]$]/.test(text) && (!text.includes('/') || text.endsWith(')'))) return false;
  if (/^[-~$]/.test(text) || text.endsWith('/') || /^v?\d+(\.\d+)+$/i.test(text)) return false;
  return folder || text.includes('/') || /\.[A-Za-z0-9]{1,10}(?:#[^#]*)?$/.test(text);
}

/**
 * The file of the Task folder `workdir` an inline code span names, as `taskFile` maps a
 * link, or null when the text does not look like a path. Code is literal: a `%` is part of
 * the name, never an escape, and so is a `#` unless what precedes it ends in an extension
 * (`docs/README.md#install`), as in `a#b.txt`.
 */
export function codeFile(text: string, workdir: string | undefined): { path: string; hash: string } | null {
  if (!looksLikePath(text)) return null;
  let ref = text.replaceAll('%', '%25');
  const at = ref.indexOf('#');
  if (at >= 0 && !/\.[A-Za-z0-9]{1,10}$/.test(ref.slice(0, at))) ref = ref.replaceAll('#', '%23');
  return taskFile(ref, workdir);
}

/** Paths in inline code and link targets, as written. */
const MENTION = /`([^`\n]{1,300})`|\]\(([^)\s]{1,2048})\)/g;

/**
 * For the files a reply names that share a base name, the shortest tail of each path that tells it apart from the
 * others (`review-1201/README.md` beside `README.md`), by the path as written. Names that appear once are not listed.
 */
export function sameNameTails(text: string): Map<string, string> {
  const byName = new Map<string, Set<string>>();
  for (const [, code, href] of text.matchAll(MENTION)) {
    const written = code !== undefined ? (looksLikePath(code) ? code : null) : localPath(href);
    if (!written) continue;
    const path = splitLine(written)
      .ref.replace(/[?#].*/s, '')
      .replace(/^(?:\.\/)+/, '')
      .replace(/\/$/, '');
    const name = path.split('/').pop();
    if (!name) continue;
    byName.set(name, (byName.get(name) ?? new Set()).add(path));
  }
  const tails = new Map<string, string>();
  for (const paths of byName.values()) {
    if (paths.size < 2) continue;
    const split = [...paths].map((p) => p.split('/'));
    for (const parts of split) {
      let k = 1;
      const tail = (segs: string[], n: number) => segs.slice(-n).join('/');
      while (k < parts.length && split.some((o) => o !== parts && tail(o, k) === tail(parts, k))) k++;
      tails.set(parts.join('/'), tail(parts, k));
    }
  }
  return tails;
}

/** The tail `tails` gives the file at `path` (relative to the Task's folder): the longest written path it ends with. */
export function tailOf(tails: ReadonlyMap<string, string> | null, path: string): string | undefined {
  let best: string | undefined;
  for (const written of tails?.keys() ?? []) {
    if ((path === written || path.endsWith(`/${written}`)) && (!best || written.length > best.length)) best = written;
  }
  return best === undefined ? undefined : tails!.get(best);
}

/** Strips common inline Markdown (`code`, **bold**, __bold__, [text](url)) to plain text for previews. */
export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^[\]\n]+)\]\([^()\n]+\)/g, '$1')
    .replace(
      /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<!\w)__([^_\n]+)__(?!\w)/g,
      (_, code: string | undefined, bold: string | undefined, under: string | undefined) => code ?? bold ?? under ?? '',
    );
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
