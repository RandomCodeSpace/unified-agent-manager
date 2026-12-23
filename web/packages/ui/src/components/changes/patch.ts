// The lines of a parsed diff: their numbers, where a comment is among them, and their changed words.
import { diffArrays, diffWordsWithSpace, parsePatch, structuredPatch, type StructuredPatch } from 'diff';
import type { FileDiff } from '../../api';
import type { ReviewComment } from '../../lib/review';

export type DiffHunk = StructuredPatch['hunks'][number];

/** A file's diff as hunks: null where it has none to show (binary, over its limit), an error where it cannot be read. */
export function filePatch(file: FileDiff | null): StructuredPatch | null | Error {
  if (!file || file.binary || file.truncated || file.counts_unknown) return null;
  try {
    if (file.patch) return parsePatch(file.patch)[0] ?? null;
    return structuredPatch(file.path, file.path, file.before ?? '', file.after ?? '');
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/** A diff without its whitespace changes. */
export interface QuietDiff {
  hunks: DiffHunk[];
  /** The hunks that show as unchanged a line whose white space did change: reverting one would undo what is not seen, or leave it half done. */
  mixed: ReadonlySet<DiffHunk>;
  /** The hunks with such a line between them and the one before. */
  after: ReadonlySet<DiffHunk>;
  /** Whether it hides any. */
  hides: boolean;
}

/** Unchanged lines kept on each side of a change, as git keeps them. */
const CONTEXT = 3;
/** A hunk with more changes than this, white space aside, is shown as it is: comparing it could take seconds. */
const QUIET_EDITS = 2000;
/** A line without the white space git's --ignore-all-space ignores. */
const packed = (line: string) => line.replace(/[ \t\r\n]+/g, '');

/**
 * The hunks of a real diff without the changes in white space alone. A line changed that way reads as unchanged, as the
 * file has it now; the hunks left keep their real line numbers, and one with no such line is a part of the real diff.
 */
export function withoutWhitespace(real: readonly DiffHunk[]): QuietDiff {
  const hunks: DiffHunk[] = [];
  const mixed = new Set<DiffHunk>(),
    after = new Set<DiffHunk>();
  let hides = false,
    pending = false;
  const push = (h: DiffHunk) => {
    if (pending) after.add(h);
    pending = false;
    hunks.push(h);
  };
  for (const h of real) {
    const rows = quietRows(h);
    if (!rows) {
      push(h);
      continue;
    }
    hides = true;
    // Each run of changes with its context; runs whose contexts touch are one hunk.
    const runs: [from: number, to: number][] = [];
    for (const [i, r] of rows.entries()) {
      if (r.lines[0][0] === ' ') continue;
      const last = runs.at(-1);
      if (last && i - CONTEXT <= last[1]) last[1] = i + CONTEXT + 1;
      else runs.push([Math.max(0, i - CONTEXT), i + CONTEXT + 1]);
    }
    let oldNo = h.oldStart,
      newNo = h.newStart,
      run = 0,
      open: DiffHunk | null = null;
    for (const [i, r] of rows.entries()) {
      while (run < runs.length && i >= runs[run][1]) run++;
      if (run < runs.length && i >= runs[run][0]) {
        if (i === runs[run][0]) {
          open = { oldStart: oldNo, oldLines: 0, newStart: newNo, newLines: 0, lines: [] };
          push(open);
        }
        open!.lines.push(...r.lines);
        if (r.lines[0][0] !== '+') open!.oldLines++;
        if (r.lines[0][0] !== '-') open!.newLines++;
        if (r.hidden) mixed.add(open!);
      } else if (r.hidden) pending = true;
      if (r.lines[0][0] !== '+') oldNo++;
      if (r.lines[0][0] !== '-') newNo++;
    }
  }
  return { hunks, mixed, after, hides };
}

/** The rows of a hunk with its whitespace changes as unchanged lines (`hidden`), each with its "No newline" mark; null when it has none. */
function quietRows(h: DiffHunk): { lines: string[]; hidden?: boolean }[] | null {
  if (!['-', '+'].every((sign) => h.lines.some((line) => line[0] === sign))) return null;
  const was: string[][] = [],
    now: string[][] = [];
  let sides: string[][][] = [];
  for (const line of h.lines) {
    const sign = line[0] ?? ' ';
    if (sign === '\\') {
      // The mark belongs to the line before it, on the side or sides that line is on.
      for (const side of sides) side.at(-1)?.push(line);
      continue;
    }
    sides = sign === '-' ? [was] : sign === '+' ? [now] : [was, now];
    for (const side of sides) side.push([line.slice(1)]);
  }
  const parts = diffArrays(
    was.map(([text]) => packed(text)),
    now.map(([text]) => packed(text)),
    { maxEditLength: QUIET_EDITS },
  );
  if (!parts) return null;
  const row = (sign: string, [text, ...mark]: string[], hidden?: boolean) => ({
    lines: [sign + text, ...mark],
    hidden,
  });
  let o = 0,
    n = 0;
  const rows = parts.flatMap((p) =>
    p.value.map(() => {
      if (p.removed) return row('-', was[o++]);
      if (p.added) return row('+', now[n++]);
      const before = was[o++],
        after = now[n++];
      return row(' ', after, before.join('\n') !== after.join('\n'));
    }),
  );
  return rows.some((r) => r.hidden) ? rows : null;
}

/** Where a comment goes: one line on one side of the diff, with its text when the comment was started. */
export type Anchor = Pick<ReviewComment, 'line' | 'side' | 'code'>;

/** Each line's comment anchor: its new-side number, or its old-side one for a removed line; `changed` for added and removed lines. */
export function numberedLines(h: DiffHunk): (Anchor & { changed: boolean })[] {
  let oldNo = h.oldStart,
    newNo = h.newStart;
  return h.lines.flatMap((line): (Anchor & { changed: boolean })[] => {
    const sign = line[0] ?? ' ';
    if (sign === '\\') return [];
    if (sign === '-') return [{ side: 'old', line: oldNo++, code: line.slice(1), changed: true }];
    if (sign === '+') return [{ side: 'new', line: newNo++, code: line.slice(1), changed: true }];
    oldNo++;
    return [{ side: 'new', line: newNo++, code: line.slice(1), changed: false }];
  });
}

/** Text that moved further than this can be another line with the same text. */
const NEAR = 100;

/**
 * Where a comment goes in the diff as it is now, whose lines (numberedLines) are given: on its line while that has the
 * text it is about, else on the line near it with that text. Null where that is not certain.
 */
export function placeOf(lines: readonly Anchor[], at: Anchor): Anchor | null {
  const side = lines.filter((l) => l.side === at.side);
  const here = side.find((l) => l.line === at.line);
  if (here?.code === at.code) return here;
  // A brace alone says nothing.
  if (!/[\p{L}\p{N}]/u.test(at.code)) return null;
  const same = side.filter((l) => l.code === at.code);
  return same.length === 1 && Math.abs(same[0].line - at.line) <= NEAR ? same[0] : null;
}

const counted = new WeakMap<DiffHunk, (readonly [old: number, now: number])[]>();

/** The old and the new number at a hunk's line, counted once for the hunk: its rows come in slices. */
export function numbersAt(h: DiffHunk, at: number): readonly [old: number, now: number] {
  let all = counted.get(h);
  if (!all) {
    let [old, now] = [h.oldStart, h.newStart];
    all = h.lines.map((line) => {
      const here = [old, now] as const;
      if (!'+\\'.includes(line[0] ?? ' ')) old++;
      if (!'-\\'.includes(line[0] ?? ' ')) now++;
      return here;
    });
    counted.set(h, all);
  }
  return all[at] ?? [h.oldStart, h.newStart];
}

/** The lines of a diff [from, to), counting across its hunks, as the part of each hunk they are in; `at` counts to the first of a part. */
export function partsOf(hunks: StructuredPatch['hunks'], from: number, to: number) {
  const parts: { h: DiffHunk; hi: number; from: number; to: number; at: number }[] = [];
  let start = 0;
  for (const [hi, h] of hunks.entries()) {
    const end = start + h.lines.length;
    if (end > from && start < to)
      parts.push({
        h,
        hi,
        from: Math.max(from, start) - start,
        to: Math.min(to, end) - start,
        at: Math.max(from, start),
      });
    start = end;
    if (start >= to) break;
  }
  return parts;
}

/** Where the line of a comment is in the diff, counting lines across its hunks; -1 when it is not there. */
export function lineIndex(hunks: StructuredPatch['hunks'], at: Pick<Anchor, 'side' | 'line'>): number {
  let start = 0;
  for (const h of hunks) {
    const [first, count] = at.side === 'old' ? [h.oldStart, h.oldLines] : [h.newStart, h.newLines];
    if (at.line >= first && at.line < first + count) {
      // An unchanged line is commented by its new number, so the old side has removed lines alone.
      const [counted, own] = at.side === 'old' ? [' -', '-'] : [' +', ' +'];
      let no = first;
      for (const [i, line] of h.lines.entries()) {
        const sign = line[0] ?? ' ';
        if (!counted.includes(sign)) continue;
        if (no++ === at.line) return own.includes(sign) ? start + i : -1;
      }
    }
    start += h.lines.length;
  }
  return -1;
}

/** Lines longer than this, or runs longer than this many lines, are not compared word by word. */
const WORD_LINE = 400;
const WORD_RUN = 40;

/** Where the change that holds line `at` starts, its removed lines and then its added ones; a run too long to compare is not followed to its start. */
function changeStart(lines: readonly string[], at: number): number {
  let start = at;
  const back = (sign: string) => {
    for (let n = 0; n <= WORD_RUN && lines[start - 1]?.[0] === sign; n++) start--;
  };
  if (lines[at]?.[0] === '+') back('+');
  back('-');
  return start;
}

/**
 * The changed words of a hunk's lines [from, to): each run of removed lines is paired line by line with the added lines after it,
 * and each pair compared word by word. Index → the line's text in parts, the changed parts marked.
 */
export function changedWords(h: DiffHunk, from: number, to: number): Map<number, { text: string; changed: boolean }[]> {
  const out = new Map<number, { text: string; changed: boolean }[]>();
  for (let i = changeStart(h.lines, from); i < Math.min(to, h.lines.length);) {
    if (h.lines[i][0] !== '-') {
      i++;
      continue;
    }
    const dels: number[] = [],
      adds: number[] = [];
    while (i < h.lines.length && h.lines[i][0] === '-') dels.push(i++);
    while (i < h.lines.length && h.lines[i][0] === '+') adds.push(i++);
    if (dels.length > WORD_RUN || adds.length > WORD_RUN) continue;
    if (i <= from) continue;
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      if (![dels[k], adds[k]].some((n) => n >= from && n < to)) continue;
      const before = h.lines[dels[k]].slice(1),
        after = h.lines[adds[k]].slice(1);
      if (before.length > WORD_LINE || after.length > WORD_LINE) continue;
      const parts = diffWordsWithSpace(before, after);
      out.set(
        dels[k],
        parts.filter((p) => !p.added).map((p) => ({ text: p.value, changed: !!p.removed })),
      );
      out.set(
        adds[k],
        parts.filter((p) => !p.removed).map((p) => ({ text: p.value, changed: !!p.added })),
      );
    }
  }
  return out;
}
