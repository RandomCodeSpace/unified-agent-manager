import { CodeFiles, Text, parseDiff, type CodeFile, type DiffHunk as ShownHunk } from '@nodaic/ui';
import { MessageSquarePlus, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react';
import type { FileDiff as FileDiffData } from '../../api';
import { hunkText } from '../../lib/lens';
import type { ReviewComment } from '../../lib/review';
import { numberedLines, type DiffHunk, type QuietDiff, type filePatch } from './patch';
import { useRemarks } from './remarks';
import type { CommentDrafts } from './useReview';

const NONE: ReviewComment[] = [];
const NO_HUNKS: ShownHunk[] = [];
const HIDDEN = 'This part has whitespace changes that are hidden. Show them to revert it.';
const KINDS = { '+': 'added', '-': 'removed', ' ': 'context' } as const;

/** Each hunk as the view shows it, made once, so a new version of the file draws only what is new. */
const shown = new WeakMap<DiffHunk, ShownHunk>();
const real = new WeakMap<ShownHunk, DiffHunk>();
function shownHunk(h: DiffHunk, title?: string): ShownHunk {
  let hunk = shown.get(h);
  if (!hunk || hunk.title !== title) {
    hunk = {
      oldStart: h.oldStart,
      newStart: h.newStart,
      title,
      lines: h.lines.map((line) =>
        line[0] === '\\'
          ? { kind: 'no-newline' }
          : { kind: KINDS[(line[0] ?? ' ') as keyof typeof KINDS] ?? 'context', text: line.slice(1) },
      ),
    };
    shown.set(h, hunk);
    real.set(hunk, h);
  }
  return hunk;
}

/** What the view of a file says in place of its lines. */
function stateOf(
  path: string,
  file: FileDiffData,
  patch: ReturnType<typeof filePatch>,
  quiet: QuietDiff | undefined,
): { state: 'binary' | 'unchanged' | 'whitespace' | 'failed'; message: string } | null {
  if (file.truncated) return { state: 'unchanged', message: 'The diff exceeded its size limit and is unavailable.' };
  if (file.binary) return { state: 'binary', message: 'Binary file: no textual diff is available.' };
  if (file.counts_unknown)
    return { state: 'unchanged', message: 'Line counts and a textual diff are unavailable for this change.' };
  if (patch instanceof Error) return { state: 'failed', message: `Could not parse diff: ${patch.message}` };
  if (!patch?.hunks.length)
    return {
      state: 'unchanged',
      message: file.old_path ? `Renamed from ${file.old_path}: no textual changes.` : `No textual changes in ${path}.`,
    };
  if (quiet && !quiet.hunks.length) return { state: 'whitespace', message: `Only whitespace changed in ${path}.` };
  return null;
}

const STATUS: Record<string, 'added' | 'removed' | 'renamed'> = {
  added: 'added',
  untracked: 'added',
  deleted: 'removed',
  renamed: 'renamed',
};

/** The parts of a file cannot be reverted this long after a revert. */
const REVERT_REST_MS = 700;

/** One file's diff in Changes, with what belongs to the file at its head (`aside`), the comments on its lines and Revert on each hunk. */
export function FileView({
  path,
  file,
  status,
  counts,
  aside,
  patch,
  error,
  comments = NONE,
  drafts,
  onComment,
  onRemoveComment,
  onRevert,
  draftLine,
  quiet,
  onAsked,
  onAgain,
  memory,
}: Readonly<{
  path: string;
  file: FileDiffData | null;
  status: string;
  counts?: { additions: number; deletions: number };
  aside?: ReactNode;
  /** `file` as hunks (filePatch). */
  patch: ReturnType<typeof filePatch>;
  error: string | null;
  comments?: ReviewComment[];
  /** The comments that are being written, in this file and in others. */
  drafts?: CommentDrafts;
  /** Absent where comments cannot be sent (a settled or archived Task). */
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment?: (id: string) => void;
  /** Reverts one hunk (its patch text) of the file; absent where the Thread cannot change files. */
  onRevert?: (path: string, hunk: string) => Promise<void>;
  /** A new-side line whose comment box opens once the diff is in; `onAsked` follows. */
  draftLine?: number;
  onAsked?: () => void;
  /** The diff without its whitespace changes, shown in its place. */
  quiet?: QuietDiff;
  /** Reads the diff again after a failure. */
  onAgain?: () => void;
  /** The name of this view, which keeps where the reader left the lines. */
  memory?: string;
}>) {
  const own = patch instanceof Error ? undefined : patch?.hunks;
  const lines = useMemo(() => own?.flatMap(numberedLines) ?? [], [own]);
  const linesOf = useCallback(() => (file ? lines : null), [file, lines]);
  const mine = useMemo(() => drafts && { ...drafts, all: drafts.all.filter((c) => c.path === path) }, [drafts, path]);
  const remarks = useRemarks({ linesOf, comments, drafts: mine, onComment, onRemove: onRemoveComment });
  const hunks = useMemo(
    () =>
      (quiet?.hunks ?? own)?.map((h) => shownHunk(h, quiet?.after.has(h) ? 'whitespace changes hidden' : undefined)) ??
      NO_HUNKS,
    [quiet, own],
  );
  const [reverting, setReverting] = useState<DiffHunk | null>(null);
  const ask = useEffectEvent((line: number) => {
    if (lines.some((l) => l.side === 'new' && l.line === line)) remarks.open({ path, side: 'new', line });
    onAsked?.();
  });
  useEffect(() => {
    // Also a diff without lines answers it: the box does not open with a later version.
    if (draftLine !== undefined && file) ask(draftLine);
  }, [draftLine, file, lines]);

  const facts = {
    path,
    oldPath: file?.old_path,
    status: STATUS[status] ?? ('changed' as const),
    added: counts?.additions,
    removed: counts?.deletions,
  };
  const said = file && stateOf(path, file, patch, quiet);
  let content: CodeFile;
  if (error) {
    const message = said ? `${error} ${said.message}` : error;
    content = file && !said ? { ...facts, state: 'failed', message, hunks } : { ...facts, state: 'failed', message };
  } else if (said) content = { ...facts, ...said };
  else content = file ? { ...facts, hunks } : { ...facts, state: 'loading' };
  return (
    <CodeFiles
      label={`Changes of ${path}`}
      className="min-h-0"
      files={[content]}
      aside={() => aside}
      onNeedLines={error ? onAgain : undefined}
      memory={memory}
      hunkActions={(hunk) => {
        const h = real.get(hunk);
        const comment = () => {
          const first = h && numberedLines(h).find((l) => l.changed);
          if (first) remarks.open({ path, ...first });
        };
        return [
          ...(onComment && drafts && h ? [{ label: 'Comment', icon: <MessageSquarePlus />, onClick: comment }] : []),
          ...(onRevert && h
            ? [
                {
                  label: 'Revert',
                  icon: <Undo2 />,
                  busy: reverting === h,
                  offReason: quiet?.mixed.has(h)
                    ? HIDDEN
                    : reverting && reverting !== h
                      ? 'A different part is reverted now.'
                      : undefined,
                  onClick: () => {
                    setReverting(h);
                    // The next part takes the place of this one, under the pointer and with the focus: a second press on the
                    // same place reverts nothing.
                    onRevert(path, hunkText(h))
                      .catch(() => {})
                      .finally(() => setTimeout(() => setReverting(null), REVERT_REST_MS));
                  },
                },
              ]
            : []),
        ];
      }}
      onLinesPress={remarks.onLinesPress}
      places={remarks.places}
      renderPlace={remarks.renderPlace}
    />
  );
}

/** A file that has no changes any more, with the comments that are being written on it. */
export function AwayFile({
  path,
  drafts,
  onComment,
}: Readonly<{ path: string; drafts: CommentDrafts; onComment: (comment: Omit<ReviewComment, 'id'>) => void }>) {
  const mine = useMemo(() => ({ ...drafts, all: drafts.all.filter((c) => c.path === path) }), [drafts, path]);
  const { places, renderPlace } = useRemarks({ linesOf: noLines, comments: NONE, drafts: mine, onComment });
  return (
    <CodeFiles
      label={`Changes of ${path}`}
      files={[{ path, state: 'unchanged', message: 'This file has no changes any more.' }]}
      places={places}
      renderPlace={renderPlace}
    />
  );
}
const noLines = () => [];

/** The recorded change of one edit, in the conversation. */
export function InlinePatch({ path, text }: Readonly<{ path: string; text: string }>) {
  const files = useMemo(() => {
    const file = parseDiff(text).files[0];
    return file?.state === 'ready' ? [{ ...file, path }] : null;
  }, [path, text]);
  if (!files) return <Text tone="neutral">This recorded diff has no supported textual hunks.</Text>;
  return <CodeFiles label={`Changes of ${path}`} files={files} size="small" />;
}
