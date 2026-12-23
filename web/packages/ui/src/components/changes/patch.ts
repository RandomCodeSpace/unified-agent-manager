// The lines of a parsed diff: their numbers, where a comment is among them, and their changed words.
import { diffWordsWithSpace, type StructuredPatch } from 'diff';
import type { ReviewComment } from '../../lib/review';

export type DiffHunk = StructuredPatch['hunks'][number];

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

/**
 * The changed words of a hunk's lines [from, to): each run of removed lines is paired line by line with the added lines after it,
 * and each pair compared word by word. Index → the line's text in parts, the changed parts marked.
 */
export function changedWords(h: DiffHunk, from: number, to: number): Map<number, { text: string; changed: boolean }[]> {
  const out = new Map<number, { text: string; changed: boolean }[]>();
  for (let i = 0; i < h.lines.length;) {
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
    if (dels[0] >= to) break;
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
