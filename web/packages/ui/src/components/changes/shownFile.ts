// A changed file and its diff as the view of the lines takes them.
import type { CodeFile, DiffHunk as ShownHunk } from '@nodaic/ui';
import type { ChangeFile, FileDiff } from '../../api';
import { fileDigest } from '../../lib/review';
import type { ReadDiff } from './diffReader';
import {
  filePatch,
  lineIndex,
  numberedLines,
  placeOf,
  withoutWhitespace,
  type Anchor,
  type DiffHunk,
  type QuietDiff,
} from './patch';

const KINDS = { '+': 'added', '-': 'removed', ' ': 'context' } as const;

/** The hunk of the diff behind one that shows. */
const real = new WeakMap<ShownHunk, DiffHunk>();
export const realHunk = (h: ShownHunk): DiffHunk | undefined => real.get(h);

const shownHunk = (h: DiffHunk, title?: string): ShownHunk => {
  const hunk: ShownHunk = {
    oldStart: h.oldStart,
    newStart: h.newStart,
    title,
    lines: h.lines.map((line) =>
      line[0] === '\\'
        ? { kind: 'no-newline' }
        : { kind: KINDS[(line[0] ?? ' ') as keyof typeof KINDS] ?? 'context', text: line.slice(1) },
    ),
  };
  real.set(hunk, h);
  return hunk;
};

/** A diff, read one time. What only the reader without whitespace needs is made when it is asked for. */
class ParsedDiff {
  readonly patch: ReturnType<typeof filePatch>;
  readonly hunks: readonly DiffHunk[];
  readonly shown: readonly ShownHunk[];
  #lines?: readonly Anchor[];
  #quiet?: { diff: QuietDiff; shown: readonly ShownHunk[] };

  constructor(file: FileDiff) {
    this.patch = filePatch(file);
    this.hunks = this.patch && !(this.patch instanceof Error) ? this.patch.hunks : [];
    this.shown = this.hunks.map((h) => shownHunk(h));
  }

  /** Each line with its number, for the comments. */
  get lines(): readonly Anchor[] {
    return (this.#lines ??= this.hunks.flatMap(numberedLines));
  }

  get quiet() {
    if (!this.#quiet) {
      const diff = withoutWhitespace(this.hunks);
      const shown = diff.hunks.map((h) => shownHunk(h, diff.after.has(h) ? 'whitespace changes hidden' : undefined));
      this.#quiet = { diff, shown };
    }
    return this.#quiet;
  }
}

const parsed = new WeakMap<FileDiff, ParsedDiff>();
export function parsedDiff(file: FileDiff): ParsedDiff {
  let own = parsed.get(file);
  if (!own) parsed.set(file, (own = new ParsedDiff(file)));
  return own;
}

/** Whether the diff without whitespace would hide one of these lines. */
function hides(diff: ParsedDiff, places: readonly Anchor[]): boolean {
  return places.some((c) => {
    const at = placeOf(diff.lines, c);
    return at && lineIndex(diff.quiet.diff.hunks, at) < 0 && lineIndex(diff.hunks, at) >= 0;
  });
}

const STATUS: Record<string, 'added' | 'removed' | 'renamed'> = {
  added: 'added',
  untracked: 'added',
  deleted: 'removed',
  renamed: 'renamed',
};

/** What the view says in place of the lines; null when there are lines. */
function noLines(path: string, file: FileDiff, diff: ParsedDiff, quiet: QuietDiff | undefined) {
  if (file.truncated)
    return { state: 'unchanged', message: 'The diff exceeded its size limit and is unavailable.' } as const;
  if (file.binary) return { state: 'binary', message: 'Binary file: no textual diff is available.' } as const;
  if (file.counts_unknown)
    return {
      state: 'unchanged',
      message: 'Line counts and a textual diff are unavailable for this change.',
    } as const;
  if (diff.patch instanceof Error)
    return { state: 'failed', message: `Could not parse diff: ${diff.patch.message}` } as const;
  if (!diff.hunks.length)
    return {
      state: 'unchanged',
      message: file.old_path ? `Renamed from ${file.old_path}: no textual changes.` : `No textual changes in ${path}.`,
    } as const;
  if (quiet && !quiet.hunks.length)
    return { state: 'whitespace', message: `Only whitespace changed in ${path}.` } as const;
  return null;
}

export interface ShownFile {
  code: CodeFile;
  /** The diff without its whitespace changes, when that is what shows. */
  quiet?: QuietDiff;
  /** All that a revert of the file takes back is on the screen. */
  seen: boolean;
}

/** `places`: the lines of the comments in this file, which show also when they are a whitespace change. */
export function shownFile(
  f: ChangeFile,
  read: ReadDiff | undefined,
  { viewed, hideWhitespace, places }: { viewed: boolean; hideWhitespace: boolean; places: readonly Anchor[] },
): ShownFile {
  const facts = {
    path: f.path,
    oldPath: read?.file?.old_path ?? f.old_path,
    status: STATUS[f.status] ?? ('changed' as const),
    added: f.binary || f.counts_unknown ? undefined : f.additions,
    removed: f.binary || f.counts_unknown ? undefined : f.deletions,
    viewed,
  };
  if (!read) return { code: { ...facts, state: 'waiting' }, seen: false };
  const { file, error } = read;
  if (!file) return { code: { ...facts, state: 'failed', message: error }, seen: false };
  const diff = parsedDiff(file);
  const whole = !hideWhitespace || !diff.hunks.length || hides(diff, places);
  const quiet = whole ? undefined : diff.quiet;
  const said = noLines(f.path, file, diff, quiet?.diff);
  const hunks = quiet?.shown ?? diff.shown;
  const isNew = read.digest === fileDigest(f);
  const seen = !hideWhitespace || (!quiet?.diff.hides && !(f.only_whitespace && !whole) && isNew && !error);
  if (error) {
    const message = said ? `${error} ${said.message}` : error;
    return { code: { ...facts, state: 'failed', message, ...(said ? {} : { hunks }) } as CodeFile, seen };
  }
  if (said) return { code: { ...facts, ...said }, quiet: quiet?.diff, seen };
  return { code: isNew ? { ...facts, hunks } : { ...facts, state: 'loading', hunks }, quiet: quiet?.diff, seen };
}
