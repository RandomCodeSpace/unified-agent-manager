// Rich blocks from plain Markdown (DESIGN.md Rich replies): fixed rules that match exact
// Markdown shapes and mark them for the renderer. The text itself is never changed, so the
// stored reply, Copy and the model's history keep the Markdown as written; only the view differs.
// A shape that does not match exactly renders as ordinary Markdown.

import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { fileKind } from './fileIcons';
import { looksLikePath } from './filePaths';
import { displayMath, MATH_OPTIONS, texDelimiters } from './math';
import { namesPage } from './plainPaths';
import { fileLabel } from './preview';

interface MdNode {
  type: string;
  value?: string;
  ordered?: boolean | null;
  checked?: boolean | null;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  position?: { start: { column: number; offset?: number } };
}

export const CALLOUTS = ['note', 'tip', 'important', 'warning', 'caution', 'question', 'blocker'] as const;
export type CalloutKind = (typeof CALLOUTS)[number];

const ALERT = /^\[!(note|tip|important|warning|caution|question|blocker)\][ \t]*(?:\r?\n|$)/i;

const markProps = (node: MdNode, props: Record<string, unknown>, hName?: string) => {
  node.data = { ...node.data, ...(hName ? { hName } : {}), hProperties: { ...node.data?.hProperties, ...props } };
};

/** `> [!WARNING]` (GitHub alerts): the marker goes, the quote is marked with its kind. */
function alert(node: MdNode) {
  const para = node.children?.[0];
  const first = para?.type === 'paragraph' ? para.children?.[0] : undefined;
  const m = first?.type === 'text' ? ALERT.exec(first.value ?? '') : null;
  if (!m || !para?.children || !first) return;
  first.value = (first.value ?? '').slice(m[0].length);
  if (!first.value) para.children.shift();
  if (para.children[0]?.type === 'break') para.children.shift();
  if (!para.children.length) node.children!.shift();
  markProps(node, { dataCallout: m[1].toLowerCase() });
}

/** The item's lead when its first paragraph opens with bold text, else null. */
function boldLead(item: MdNode): MdNode | null {
  const para = item.children?.[0];
  const lead = para?.type === 'paragraph' ? para.children?.[0] : undefined;
  return lead?.type === 'strong' ? lead : null;
}

const plain = (nodes: MdNode[] = []): string => nodes.map((n) => n.value ?? plain(n.children)).join('');

interface Fact {
  label: MdNode[];
  value: MdNode[];
  rest: MdNode[];
}

// "**Label** — value": an em or en dash between spaces (a hyphen stays prose).
const DASH = /^\s+[—–]\s+/;
// A date ("2026-10-28", optionally with a time) or a clock time ("06:58", "14:02:10", "9:05 pm").
const WHEN =
  /^(\d{4}-[01]\d-[0-3]\d(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?[ap]m)?)(?=$|[\s,:—–-])/i;

/** A paragraph that opens `**Label:** value` (the colon inside or right after the bold) or `**Label** — value`, split into its label and value. */
function labelled(para: MdNode | undefined): Omit<Fact, 'rest'> | null {
  const lead = para?.type === 'paragraph' ? para.children?.[0] : undefined;
  if (lead?.type !== 'strong') return null;
  const after = para!.children!.slice(1);
  const label = [...(lead.children ?? [])];
  const last = label.at(-1);
  let value: MdNode[];
  if (last?.type === 'text' && last.value?.trimEnd().endsWith(':')) {
    label[label.length - 1] = { ...last, value: last.value.trimEnd().slice(0, -1) };
    value = after;
  } else if (after[0]?.type === 'text' && after[0].value?.startsWith(':')) {
    value = [{ ...after[0], value: after[0].value.slice(1) }, ...after.slice(1)];
  } else if (after[0]?.type === 'text' && DASH.test(after[0].value ?? '')) {
    value = [{ ...after[0], value: after[0].value!.replace(DASH, '') }, ...after.slice(1)];
  } else return null;
  if (value[0]?.type === 'text') value[0] = { ...value[0], value: value[0].value!.trimStart() };
  const text = plain(label).trim();
  // A label that opens with a date or a time is an event, as written ("**2026-10-05 — `6b37ea6`:** Seeded"), not a fact.
  return text && !WHEN.test(text) ? { label, value: value.filter((n) => n.type !== 'text' || n.value) } : null;
}

/** A figure split into its number and unit: "14.6 MB" → 14.6, "MB"; null when it is not one. */
function figureOf(text: string): { n: number; unit: string; decimals: number } | null {
  const m = /^([-+−]?\d[\d,]*(?:\.(\d+))?)\s?(%|[a-zA-Z]{1,5})?$/.exec(text.trim());
  return m
    ? { n: Number(m[1].replaceAll(',', '').replace('−', '-')), unit: m[3] ?? '', decimals: m[2]?.length ?? 0 }
    : null;
}

/**
 * A fact's value that reads "old → new" (or "->"), as text alone with one arrow, both sides figures in one unit:
 * the old value struck, an arrow, the new in bold, and the signed change. Else the value as written: an arrow
 * between words is a flow or a mapping ("browser → server"), not a change.
 */
function change(value: MdNode[]): MdNode[] {
  if (value.length !== 1 || value[0].type !== 'text') return value;
  // One change only: a value listing several ("1 → 2, size 3 → 4") stays as written.
  if (value[0].value!.split(/→|->/).length !== 2) return value;
  const m = /^(.+?)\s*(?:→|->)\s*(.+)$/.exec(value[0].value!.trim());
  const [a, b] = m ? [figureOf(m[1]), figureOf(m[2])] : [null, null];
  if (!m || !a || !b || a.unit !== b.unit) return value;
  const out: MdNode[] = [
    { type: 'delete', children: [{ type: 'text', value: m[1] }] },
    {
      type: 'arrow',
      data: { hName: 'span', hProperties: { className: ['md-arrow'], ariaLabel: 'to' } },
      children: [{ type: 'text', value: '→' }],
    },
    { type: 'strong', children: [{ type: 'text', value: m[2] }] },
  ];
  if (a.n !== b.n) {
    const d = b.n - a.n;
    const words = `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(Math.max(a.decimals, b.decimals))}${b.unit ? (b.unit === '%' ? '%' : ` ${b.unit}`) : ''}`;
    out.push({
      type: 'delta',
      data: { hName: 'span', hProperties: { className: ['md-delta'] } },
      children: [{ type: 'text', value: words }],
    });
  }
  return out;
}

/** Facts as a label/value grid. */
function factsNode(node: MdNode, rows: Fact[]) {
  markProps(node, { className: ['md-facts'] }, 'dl');
  node.children = rows.map((row) => ({
    type: 'fact',
    data: { hName: 'div' },
    children: [
      { type: 'paragraph', data: { hName: 'dt' }, children: row.label },
      { type: 'paragraph', data: { hName: 'dd' }, children: [...change(row.value), ...row.rest] },
    ],
  }));
}

/** A bullet list whose every item opens `**Label:** value`: facts. */
function factList(list: MdNode) {
  const items = list.children ?? [];
  if (list.ordered || items.length < 2 || items.some((i) => i.checked != null)) return false;
  const rows: Fact[] = [];
  for (const item of items) {
    const row = labelled(item.children?.[0]);
    const rest = item.children?.slice(1) ?? [];
    if (!row || (!row.value.length && !rest.length)) return false;
    rows.push({ ...row, rest });
  }
  factsNode(list, rows);
  return true;
}

/** A paragraph's phrasing split at its line breaks (soft newlines in text, and hard breaks). */
function lines(nodes: MdNode[]): MdNode[][] {
  const out: MdNode[][] = [[]];
  for (const n of nodes) {
    if (n.type === 'break') out.push([]);
    else if (n.type !== 'text' || !n.value?.includes('\n')) out.at(-1)!.push(n);
    else
      n.value.split('\n').forEach((part, i) => {
        if (i) out.push([]);
        if (part) out.at(-1)!.push({ ...n, value: part });
      });
  }
  return out;
}

/**
 * Facts in their place: two or more paragraphs in a row that each open `**Label:** value`,
 * or one paragraph whose every line (two or more) does.
 */
function factParagraphs(parent: MdNode) {
  const out: MdNode[] = [];
  let run: Fact[] = [];
  const flush = () => {
    if (run.length >= 2) {
      const node: MdNode = { type: 'facts' };
      factsNode(node, run);
      out.splice(out.length - run.length, run.length, node);
    }
    run = [];
  };
  for (const child of parent.children ?? []) {
    const rows =
      child.type === 'paragraph'
        ? lines(child.children ?? []).map((line) => labelled({ type: 'paragraph', children: line }))
        : [];
    if (rows.length >= 2 && rows.every((r) => r?.value.length)) {
      flush();
      const node: MdNode = { type: 'facts' };
      factsNode(
        node,
        rows.map((r) => ({ ...r!, rest: [] })),
      );
      out.push(node);
      continue;
    }
    const row = labelled(child);
    if (row?.value.length) run.push({ ...row, rest: [] });
    else flush();
    out.push(child);
  }
  flush();
  parent.children = out;
}

/** An item's first paragraph and its first text when that opens the paragraph. */
function leadText(item: MdNode): MdNode | undefined {
  const para = item.children?.[0];
  const first = para?.type === 'paragraph' ? para.children?.[0] : undefined;
  return first?.type === 'text' ? first : undefined;
}

const STATUS_LEAD = /^(✅|✔|☑|❌|✖|✗|❎|⚠|⏭)\uFE0F?\s*/u;
const STATUS_OF: Record<string, string> = {
  '✅': 'ok',
  '✔': 'ok',
  '☑': 'ok',
  '❌': 'fail',
  '✖': 'fail',
  '✗': 'fail',
  '❎': 'fail',
  '⚠': 'warn',
  '⏭': 'skip',
};
/** The order a status list's count line names its states: what failed first, what passed last. */
export const STATUS_ORDER = ['fail', 'warn', 'skip', 'ok'] as const;

/** A bullet list whose every item opens with ✅ ❌ ⚠️ (or ✔ ✗ ⏭): each item's mark gives way to its state, in the order written. */
function statusList(list: MdNode): boolean {
  const items = list.children ?? [];
  if (list.ordered || items.length < 2 || items.some((i) => i.checked != null)) return false;
  const leads = items.map((i) => {
    const text = leadText(i);
    const m = text ? STATUS_LEAD.exec(text.value ?? '') : null;
    return m && text ? { text, m } : null;
  });
  if (leads.some((l) => !l)) return false;
  items.forEach((item, i) => {
    const { text, m } = leads[i]!;
    text.value = text.value!.slice(m[0].length);
    markProps(item, { dataStatus: STATUS_OF[m[1]] });
  });
  markProps(list, { className: ['md-status'] });
  return true;
}

const SEVERITY: Record<string, string> = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  p0: 'critical',
  p1: 'high',
  p2: 'medium',
  p3: 'low',
};
/** The order a severity list's count line names its levels, most severe first. */
export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'] as const;

// A bold lead that opens with the level and goes on: "**Medium — Negative amounts** (`a.py:25`): …", "**High: Token leak**".
const SEVERITY_LEAD = /^(critical|high|medium|low|p[0-3])(?:\s+[—–]\s+|:\s+)(?=\S)/i;

/** An item's severity: a bold label that is the level alone (`**High:** text`), or a bold lead that opens with it. */
function severityOf(item: MdNode): { level: string; label: string; strip: () => void } | null {
  const para = item.children?.[0];
  const row = labelled(para);
  const label = row && plain(row.label).trim();
  if (row && label && SEVERITY[label.toLowerCase()] && row.value.length)
    return { level: SEVERITY[label.toLowerCase()], label, strip: () => (para!.children = row.value) };
  const lead = boldLead(item);
  const first = lead?.children?.[0];
  const m = first?.type === 'text' ? SEVERITY_LEAD.exec(first.value ?? '') : null;
  if (!m || !first) return null;
  return {
    level: SEVERITY[m[1].toLowerCase()],
    label: m[1],
    strip: () => (first.value = first.value!.slice(m[0].length)),
  };
}

/** A bullet list whose every item opens with a severity (Critical, High, Medium, Low or P0–P3): the level leaves the text for the row's own, in the order written. */
function severityList(list: MdNode): boolean {
  const items = list.children ?? [];
  if (list.ordered || items.length < 2 || items.some((i) => i.checked != null)) return false;
  const rows = items.map(severityOf);
  if (rows.some((r) => !r)) return false;
  items.forEach((item, i) => {
    const { level, label, strip } = rows[i]!;
    strip();
    markProps(item, { dataSeverity: level, dataLabel: label });
  });
  markProps(list, { className: ['md-severity'] });
  return true;
}

// A table column headed Severity (levels) or Status or Result (outcomes): its cells in their tone.
const LEVEL_TONE: Record<string, string> = {
  critical: 'text-error',
  high: 'text-error',
  medium: 'text-warning',
  low: 'text-muted',
};
const OUTCOME_TONE: Record<string, string> = {
  pass: 'text-success',
  passed: 'text-success',
  ok: 'text-success',
  done: 'text-success',
  fixed: 'text-success',
  fail: 'text-error',
  failed: 'text-error',
  error: 'text-error',
  warning: 'text-warning',
  skipped: 'text-muted',
};
const MARK_TONE: Record<string, string> = {
  ok: 'text-success',
  fail: 'text-error',
  warn: 'text-warning',
  skip: 'text-muted',
};

/** An outcome cell's tone: an outcome word ("Passed"), or text that opens with a status mark (✅ ❌ ⚠️ ⏭). */
function outcomeTone(text: string): string | undefined {
  const mark = STATUS_LEAD.exec(text);
  return mark ? MARK_TONE[STATUS_OF[mark[1]]] : OUTCOME_TONE[text.toLowerCase()];
}

/** A table with a Severity, Status or Result column: each cell of it that names a level or an outcome, in its tone. */
function toneTable(table: MdNode) {
  const [head, ...rows] = table.children ?? [];
  head?.children?.forEach((th, col) => {
    const name = plain(th.children).trim().toLowerCase();
    const toneOf =
      name === 'severity'
        ? (text: string) => LEVEL_TONE[SEVERITY[text.toLowerCase()]]
        : name === 'status' || name === 'result'
          ? outcomeTone
          : null;
    if (!toneOf) return;
    for (const row of rows) {
      const cell = row.children?.[col];
      const tone = cell && toneOf(plain(cell.children).trim());
      if (!cell || !tone) continue;
      cell.children = [
        {
          type: 'tone',
          data: { hName: 'span', hProperties: { className: ['font-semibold', tone] } },
          children: cell.children,
        },
      ];
    }
  });
}

const COUNTS = /^\s*\(\+(\d+)\s*[−-](\d+)\)/;

/**
 * Whether inline code names a file for a file row: it looks like a path and has a "/" or a known file type
 * (`go.mod`, `README.md`). `Inventory.add` and `api.example.com` look like paths but are a method and a host.
 */
function filePath(text: string): boolean {
  if (!looksLikePath(text)) return false;
  const name = text.replace(/[:#].*$/, '');
  return name.includes('/') || fileKind(name) !== 'file' || fileLabel(name).format !== 'file';
}

/**
 * A list whose every item opens with inline code naming a file, then optionally "(+12 −3)": file rows with the
 * counts drawn. The words after the path ("— 1,764 lines", ": newest first") are the row's note, without their separator.
 */
function fileList(list: MdNode): boolean {
  const items = list.children ?? [];
  if (items.length < 2 || items.some((i) => i.checked != null)) return false;
  const paths = items.map((i) => {
    const para = i.children?.[0];
    const code = para?.type === 'paragraph' ? para.children?.[0] : undefined;
    return code?.type === 'inlineCode' && filePath(code.value ?? '') ? { para: para!, path: code.value! } : null;
  });
  if (paths.some((p) => !p)) return false;
  items.forEach((item, i) => {
    const { para, path } = paths[i]!;
    const after = para.children![1];
    const m = after?.type === 'text' ? COUNTS.exec(after.value ?? '') : null;
    if (m && after) {
      after.value = after.value!.slice(m[0].length);
      if (!after.value) para.children!.splice(1, 1);
    }
    const note = para.children!.slice(1);
    if (note[0]?.type === 'text') note[0] = { ...note[0], value: note[0].value!.replace(/^\s*(?:[—–-]\s|:)?\s*/, '') };
    if (!note[0]?.value && note[0]?.type === 'text') note.shift();
    if (note.length)
      para.children = [
        para.children![0],
        { type: 'text', value: ' ' },
        { type: 'fileNote', data: { hName: 'span', hProperties: { className: ['md-file-note'] } }, children: note },
      ];
    markProps(item, { dataPath: path, ...(m ? { dataAdd: Number(m[1]), dataDel: Number(m[2]) } : {}) });
  });
  markProps(list, { className: ['md-files'] });
  return true;
}

// An option's letter at the start of its bold lead: "A", "A.", "A)", "A:", "A ·", "A —", "Option A".
const LETTER = /^(?:Option\s+([A-H])\b|([A-H])(?:[.):]|\s*·|\s+[—–]|$))\s*/;
const PICK = /\b(?:pick|choose) one\b/i;

/**
 * Choices, not steps: a list of 2–8 items whose bold leads run A, B, C… (the letter moves to the gutter),
 * or a numbered list of bold leads right after a line that says "pick one" or "choose one". Drawn like
 * steps with the letter, or the number the agent wrote (its text and the answer refer to it), in the gutter.
 */
function choices(list: MdNode, prev: MdNode | undefined): boolean {
  const items = list.children ?? [];
  if (items.length < 2 || items.length > 8 || !items.every(boldLead)) return false;
  const letters = items.map((item) => LETTER.exec(plain(boldLead(item)!.children).trim()));
  const lettered = letters.every((m, i) => m && (m[1] ?? m[2]) === 'ABCDEFGH'[i]);
  if (!lettered && !(list.ordered && prev?.type === 'paragraph' && PICK.test(plain(prev.children)))) return false;
  items.forEach((item, i) => {
    const lead = boldLead(item)!;
    const first = lead.children?.[0];
    const m = letters[i];
    // The letter is drawn in the gutter: take it off the lead when the lead's text starts with it.
    if (lettered && m && first?.type === 'text' && first.value?.trimStart().startsWith(m[0].trim())) {
      first.value = first.value.trimStart().slice(m[0].length);
      if (!first.value) lead.children!.shift();
      if (!lead.children!.length) item.children![0].children!.shift();
    }
    markProps(item, {
      dataOption: lettered ? 'ABCDEFGH'[i] : String(((list as { start?: number | null }).start ?? 1) + i),
    });
  });
  markProps(list, { className: ['md-steps', 'md-options'] });
  return true;
}

// A count, never an item's number: "#2213456789 passed", "!72 failed" and "pipeline 2283401 failed" name GitLab items.
const TALLY =
  /(?<![#!&\w,]|\b(?:pipeline|job|issue|MR|merge request|epic)\s+)(\d[\d,]*)\s+(passed|failed|skipped|errors?)\b/gi;
const TALLY_ORDER = ['failed', 'errors', 'skipped', 'passed'];

/** A paragraph with counts of two or more kinds ("979 passed, 3 skipped, 1 failed"): marked as a tally, failures first. */
function tally(para: MdNode): boolean {
  const counts = new Map<string, number>();
  for (const m of plain(para.children).matchAll(TALLY)) {
    const kind = m[2].toLowerCase().replace(/^error$/, 'errors');
    counts.set(kind, (counts.get(kind) ?? 0) + Number(m[1].replaceAll(',', '')));
  }
  if (counts.size < 2) return false;
  markProps(para, {
    dataTally: TALLY_ORDER.filter((k) => counts.has(k))
      .map((k) => `${counts.get(k)} ${k}`)
      .join(','),
  });
  return true;
}

/** A tally's failures toned where the sentence says them ("1 failed" in bold error colour): the counts show once, in the reply's words. */
function toneFailures(node: MdNode) {
  node.children = node.children?.flatMap((kid): MdNode[] => {
    if (kid.type !== 'text') {
      if (kid.type !== 'inlineCode') toneFailures(kid);
      return [kid];
    }
    const out: MdNode[] = [];
    let at = 0;
    for (const m of kid.value!.matchAll(TALLY)) {
      if (!/^(?:failed|errors?)$/i.test(m[2]) || !/[1-9]/.test(m[1])) continue;
      if (m.index > at) out.push({ type: 'text', value: kid.value!.slice(at, m.index) });
      out.push({
        type: 'tallyFail',
        data: { hName: 'span', hProperties: { className: ['font-semibold', 'text-error'] } },
        children: [{ type: 'text', value: m[0] }],
      });
      at = m.index + m[0].length;
    }
    if (!out.length) return [kid];
    if (at < kid.value!.length) out.push({ type: 'text', value: kid.value!.slice(at) });
    return out;
  });
}

// A line of command output: it opens with a commit hash ("6e04270c4 feat: …"), a count ("1764 server.go") or a date.
const LOG_LINE = /^(?:[0-9a-f]{7,40}|\d[\d,.:-]*)\s+\S/;

/**
 * Output pasted as plain text (`git log --oneline`, `wc -l`): a paragraph of text alone whose every line (two or
 * more) opens like a log line keeps its lines. Other prose keeps Markdown's rule that a single newline is a space.
 */
function logLines(para: MdNode) {
  const only = para.children?.length === 1 ? para.children[0] : undefined;
  const rows = only?.type === 'text' ? only.value!.split('\n') : [];
  if (rows.length < 2 || !rows.every((row) => LOG_LINE.test(row))) return;
  para.children = rows.flatMap((value, i) => [...(i ? [{ type: 'break' }] : []), { type: 'text', value }]);
}

// Section heads that say what was not proven, in warning; only these two vouch, in success.
const HEAD_WARN = new Set(['unverified', 'not verified', 'not run', 'not tested', 'untested', 'still open', 'blocked']);
const HEAD_OK = new Set(['verified', 'tested']);

/**
 * A line of bold text alone directly followed by a list is the list's head when it says what was or was
 * not verified: an eyebrow in its tone, without its trailing colon. Any other bold line stays as written.
 */
function heads(parent: MdNode) {
  const kids = parent.children ?? [];
  kids.forEach((kid, i) => {
    const label = boldLine(kid);
    if (!label || kids[i + 1]?.type !== 'list') return;
    const tone = HEAD_WARN.has(label) ? 'warn' : HEAD_OK.has(label) ? 'ok' : undefined;
    if (!tone) return;
    // "**Verified:**" or "**Verified**:": the colon goes; the strong's text is plain (boldLine read it).
    const strong = kid.children![0];
    kid.children = [strong];
    const last = strong.children?.at(-1);
    if (last?.type === 'text') last.value = last.value!.replace(/\s*:\s*$/, '');
    markProps(kid, { className: ['md-head'], dataTone: tone });
  });
}

/** A paragraph that opens with bold text starting "N. ": its number and the length of that prefix. */
function stepNumber(node: MdNode | undefined): { n: number; prefix: number } | null {
  const lead = node?.type === 'paragraph' ? node.children?.[0] : undefined;
  const first = lead?.type === 'strong' ? lead.children?.[0] : undefined;
  const m = first?.type === 'text' ? /^(\d{1,2})\.\s+/.exec(first.value ?? '') : null;
  return m ? { n: Number(m[1]), prefix: m[0].length } : null;
}

/**
 * Paragraphs that open `**1. Title**`, `**2. …**` (numbered from 1, no gap) are steps: each takes the
 * blocks up to the next numbered one; nothing after the last. A heading or rule ends the run.
 */
function numberedSteps(parent: MdNode) {
  const kids = parent.children ?? [];
  for (let i = 0; i < kids.length; i++) {
    if (stepNumber(kids[i])?.n !== 1) continue;
    const starts = [i];
    for (let j = i + 1; j < kids.length; j++) {
      const step = stepNumber(kids[j]);
      if (step) {
        if (step.n !== starts.length + 1) break;
        starts.push(j);
      } else if (kids[j].type === 'heading' || kids[j].type === 'thematicBreak') break;
    }
    if (starts.length < 2) continue;
    const items: MdNode[] = starts.map((start, k) => {
      const group = kids.slice(start, k + 1 < starts.length ? starts[k + 1] : start + 1);
      const lead = group[0].children![0];
      const first = lead.children![0];
      first.value = first.value!.slice(stepNumber(group[0])!.prefix);
      if (!first.value) lead.children!.shift();
      // The text on the lines under the title stays under it, not run on after it.
      const para = group[0].children!;
      const after = para[1];
      if (after?.type === 'text' && after.value?.startsWith('\n'))
        para.splice(1, 1, { type: 'break' }, { ...after, value: after.value.slice(1) });
      return { type: 'listItem', checked: null, children: group };
    });
    const list: MdNode = { type: 'list', ordered: true, children: items };
    Object.assign(list, { start: 1, spread: false });
    for (const item of items) Object.assign(item, { spread: false });
    steps(list);
    kids.splice(i, starts.at(-1)! + 1 - i, list);
  }
}

/** A numbered list whose every item opens with bold text: steps. */
function steps(list: MdNode) {
  const items = list.children ?? [];
  if (!list.ordered || items.length < 2 || !items.every(boldLead)) return;
  markProps(list, { className: ['md-steps'] });
}

/** A paragraph that is bold text alone ("**Pros**", "**Pros:**", "**Pros**:"): its label in lower case, else null. */
function boldLine(node: MdNode | undefined): string | null {
  if (node?.type !== 'paragraph') return null;
  const [lead, after] = node.children ?? [];
  if (
    lead?.type !== 'strong' ||
    node.children!.length > 2 ||
    (after && (after.type !== 'text' || after.value!.trim() !== ':'))
  )
    return null;
  return plain(lead.children).trim().replace(/:$/, '').replace('’', "'").toLowerCase();
}

const LEADS = new Set(['tl;dr', 'tldr', 'summary', 'result', 'in short', 'bottom line']);

/** A reply that opens `**TL;DR:** …` (Summary, Result, …) in one line: the gist set apart above the detail, its label as a caption. */
function summaryLead(tree: MdNode) {
  const para = tree.children?.[0];
  const row = labelled(para);
  if (!row?.value.length || !LEADS.has(plain(row.label).trim().toLowerCase())) return;
  // A paragraph of `**Label:** value` lines is facts, not a lead.
  if (lines(para!.children ?? []).length > 1) return;
  tree.children![0] = {
    type: 'lead',
    data: { hName: 'div', hProperties: { className: ['md-lead'] } },
    children: [
      { type: 'paragraph', data: { hProperties: { className: ['md-lead-label'] } }, children: row.label },
      { type: 'paragraph', children: row.value },
    ],
  };
}

/**
 * The remark plugin; run it only on text that has finished arriving, so a block changes shape once.
 * `first`: whether this text opens the reply (a streamed reply renders in blocks, and only the first may hold its lead).
 * `tally`: false for text a person wrote (a user message), whose counts are not test results the agent reported.
 */
export function remarkRich(options: { first?: boolean; tally?: boolean } = {}) {
  const visit = (node: MdNode) => {
    node.children?.forEach(visit);
    if (node.type === 'blockquote') alert(node);
    if (node.type === 'table') toneTable(node);
    const tallied = node.type === 'paragraph' && options.tally !== false && tally(node);
    if (node.type === 'paragraph') logLines(node);
    if (tallied) toneFailures(node);
    // Lists from their parent, so a list sees the line before it ("pick one:").
    node.children?.forEach((list, i) => {
      if (
        list.type !== 'list' ||
        statusList(list) ||
        severityList(list) ||
        fileList(list) ||
        choices(list, node.children![i - 1]) ||
        factList(list)
      )
        return;
      steps(list);
    });
  };
  return (tree: MdNode) => {
    visit(tree);
    if (options.first !== false) summaryLead(tree);
    numberedSteps(tree);
    const paragraphs = (node: MdNode) => {
      // A facts grid's own rows are done; a value that opens in bold is not another fact.
      if (node.data?.hName === 'dl' || !node.children) return;
      factParagraphs(node);
      node.children.forEach(paragraphs);
    };
    paragraphs(tree);
    heads(tree);
  };
}

// A reply's text parsed as its view parses it: the same grammar, then the rich rules.
const parsed = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, MATH_OPTIONS)
  .use(() => displayMath)
  .use(remarkRich)
  .freeze();
const hasImage = (node: MdNode): boolean =>
  node.type === 'image' || node.type === 'imageReference' || !!node.children?.some(hasImage);

/**
 * Whether a reply is prose alone (DESIGN.md process notes): every block of its parsed Markdown is a plain
 * paragraph. A heading, list, table, code block (a chart's or a diagram's fence is one), display math, quote, rule, image
 * or any block the rich rules reshape (facts, a lead, a tally) makes it more than prose; so does no text.
 */
export function proseOnly(text: string): boolean {
  const tree = parsed.runSync(parsed.parse(texDelimiters(text))) as MdNode;
  return (
    !!tree.children?.length && tree.children.every((node) => node.type === 'paragraph' && !node.data && !hasImage(node))
  );
}

const LINKS = new Set(['link', 'linkReference', 'image', 'imageReference']);
const hasLink = ({ type, value, children }: MdNode): boolean =>
  LINKS.has(type) || (!!value && namesPage(value, type === 'inlineCode')) || !!children?.some(hasLink);

/**
 * Whether a text is plain paragraphs, also with a lead or a tally, but without a link, an image, or the path of a file to
 * look at (a page, a PDF, a table). A path to source only names what the agent works on.
 */
export function plainWords(text: string): boolean {
  const { children = [] } = parsed.runSync(parsed.parse(texDelimiters(text))) as MdNode;
  return children.length > 0 && children.every((node) => node.type === 'paragraph' && !hasLink(node));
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

/** A long reply's sections, for an index above them, and its title when it opens with a `# Title`. */
export interface Outline {
  title: string | null;
  sections: string[];
}

/** Heading text as it reads: emphasis, code marks and link targets dropped. */
const headingText = (raw: string) =>
  raw
    .replace(/\s+#+\s*$/, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .trim();

/** The words of a line that is a section's heading (`## Section`); '' for any other line. */
const sectionText = (line: string): string => headingText(/^## (.+)$/.exec(line)?.[1] ?? '');

/**
 * A reply with three or more `## Section` headings (outside code fences): its outline, titled when its first
 * heading is a `# Title`. Null with fewer sections, or when a reply without that title has a `#` heading later.
 */
export function outlineOf(text: string): Outline | null {
  let title: string | null = null;
  let first = true;
  const sections: string[] = [];
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f && (!fence || f[1].startsWith(fence))) fence = fence ? null : f[1];
    if (fence || f) continue;
    const h = /^(#{1,6}) (.+)$/.exec(line);
    if (!h || !headingText(h[2])) continue;
    if (h[1] === '#') {
      if (first) title = headingText(h[2]);
      else if (title === null) return null;
    } else if (h[1] === '##') sections.push(sectionText(line));
    first = false;
  }
  return sections.length >= 3 ? { title, sections } : null;
}

/** Marks the headings that `outlineOf` counts in `source`, so that its index finds each by its number. */
export function markSections(root: MdNode, source: string) {
  for (const node of root.children ?? []) {
    const at = node.position?.start;
    // Not one of a list or a quote, nor one that a line of dashes makes.
    if (node.type === 'heading' && at?.column === 1 && sectionText(source.slice(at.offset).split('\n', 1)[0]))
      markProps(node, { 'data-section': '' });
  }
}
