import { Diff, Text, parseDiff, type DiffDraft, type DiffHunk as ShownHunk, type DiffPosition } from '@nodaic/ui';
import { MessageSquarePlus, Undo2 } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { FileDiff as FileDiffData } from '../../api';
import { hunkText } from '../../lib/lens';
import type { ReviewComment } from '../../lib/review';
import { numberedLines, placeOf, type DiffHunk, type QuietDiff, type filePatch } from './patch';
import type { CommentDrafts } from './useReview';

const NONE: ReviewComment[] = [];
const NO_HUNKS: ShownHunk[] = [];
const HIDDEN = 'This part has whitespace changes that are hidden. Show them to revert it.';
const KINDS = { '+': 'added', '-': 'removed', ' ': 'context' } as const;

/** Each hunk as the diff shows it, made once, so a new version of the file draws only what is new. */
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
  file: FileDiffData | null,
  patch: ReturnType<typeof filePatch>,
  quiet: QuietDiff | undefined,
): { state: 'loading' } | { state: 'binary' | 'unchanged' | 'whitespace' | 'failed'; message: string } | null {
  if (!file) return { state: 'loading' };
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

type Commenting = ((comment: Omit<ReviewComment, 'id'>) => void) | undefined;

/** The comments that are being written on a file. */
const written = (path: string, all: ReviewComment[], onComment: Commenting) =>
  onComment ? all.filter((c) => c.path === path).map((c) => ({ ...c, text: c.body })) : [];

/** The same with each letter: only the file draws again, not the whole panel. */
const useLive = (drafts: CommentDrafts | undefined) =>
  useSyncExternalStore(drafts?.subscribe ?? never, drafts?.live ?? none);
const never = () => () => {};
const none = () => NONE;

/** What a diff needs for the comments that are being written on it. `open` makes a new one at a line. */
function commenting(
  path: string,
  writing: (ReviewComment & DiffDraft)[],
  drafts: CommentDrafts | undefined,
  onComment: Commenting,
  open?: (at: DiffDraft) => void,
) {
  if (!onComment || !drafts) return {};
  return {
    drafts: writing,
    onDraftsChange: (next: readonly DiffDraft[]) => {
      for (const c of writing) {
        const now = next.find((d) => d.id === c.id);
        if (!now) drafts.close(c.id);
        else if (now.text !== c.text) drafts.write(c.id, now.text);
      }
      const added = next.find((d) => !writing.some((c) => c.id === d.id));
      if (added) open?.(added);
    },
    onCommentAdd: (draft: DiffDraft) => {
      const code = writing.find((c) => c.id === draft.id)?.code ?? '';
      onComment({ path, side: draft.side, line: draft.line, code, body: draft.text.trim() });
      drafts.close(draft.id);
    },
    commentPlaceholder: 'What should the agent change here?',
    commentAddLabel: 'Add comment',
    // An update of the page waits while a comment is written.
    'data-draft': writing.some((c) => c.text.trim()) ? '' : undefined,
  };
}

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
  position,
  onPosition,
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
  /** Where the reader left the lines. */
  position?: DiffPosition;
  onPosition?: (position: DiffPosition) => void;
}>) {
  const own = patch instanceof Error ? undefined : patch?.hunks;
  const lines = useMemo(() => own?.flatMap(numberedLines) ?? [], [own]);
  // Each comment at the line it is on in this version of the file; one whose line is not known is not here.
  const placed = useMemo(
    () =>
      comments.flatMap((c) => {
        const at = placeOf(lines, c);
        return at ? [{ ...c, line: at.line, text: c.body, detail: 'Not sent yet' }] : [];
      }),
    [lines, comments],
  );
  // One that is being written stays, also without its line.
  const live = useLive(drafts);
  const writing = useMemo(
    () =>
      written(path, live, onComment).map((c) => ({
        ...c,
        ...((file && placeOf(lines, c)) ??
          (file ? { lostReason: 'Its line changed or is not in the diff any more.' } : {})),
      })),
    [lines, path, file, live, onComment],
  );
  const hunks = useMemo(
    () =>
      (quiet?.hunks ?? own)?.map((h) => shownHunk(h, quiet?.after.has(h) ? 'whitespace changes hidden' : undefined)) ??
      NO_HUNKS,
    [quiet, own],
  );
  const [reverting, setReverting] = useState<DiffHunk | null>(null);
  const open = ({ side, line }: Pick<ReviewComment, 'side' | 'line'>) => {
    const code = lines.find((l) => l.side === side && l.line === line)?.code ?? '';
    // Asked for where it is already, a box keeps its text.
    if (!writing.some((c) => !('lostReason' in c) && c.side === side && c.line === line))
      drafts?.open({ path, side, line, code });
  };
  const ask = useEffectEvent((line: number) => {
    if (lines.some((l) => l.side === 'new' && l.line === line)) open({ side: 'new', line });
    onAsked?.();
  });
  useEffect(() => {
    // Also a diff without lines answers it: the box does not open with a later version.
    if (draftLine !== undefined && file) ask(draftLine);
  }, [draftLine, file, lines]);

  const said = stateOf(path, file, patch, quiet);
  const note = said?.state === 'loading' ? undefined : said?.message;
  const content = error
    ? { state: 'failed' as const, message: note ? `${error} ${note}` : error, hunks: said ? undefined : hunks }
    : !said
      ? { hunks }
      : said.state === 'loading'
        ? { state: said.state }
        : said.state === 'failed'
          ? { state: said.state, message: said.message }
          : { state: said.state, message: said.message };
  return (
    <Diff
      path={path}
      oldPath={file?.old_path}
      status={STATUS[status] ?? 'changed'}
      added={counts?.additions}
      removed={counts?.deletions}
      aside={aside}
      {...content}
      scroll="box"
      className="min-h-0"
      defaultPosition={position}
      onPositionChange={onPosition}
      hunkActions={(hunk) => {
        const h = real.get(hunk);
        const comment = () => {
          const first = h && numberedLines(h).find((l) => l.changed);
          if (first) open(first);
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
      comments={placed}
      onCommentRemove={onRemoveComment && ((c) => onRemoveComment(c.id))}
      {...commenting(path, writing, drafts, onComment, open)}
    />
  );
}

/** A file that has no changes any more, with the comments that are being written on it. */
export function AwayFile({
  path,
  drafts,
  onComment,
}: Readonly<{ path: string; drafts: CommentDrafts; onComment: (comment: Omit<ReviewComment, 'id'>) => void }>) {
  const writing = written(path, useLive(drafts), onComment).map((c) => ({
    ...c,
    lostReason: 'Its line has no changes any more.',
  }));
  return (
    <Diff
      path={path}
      state="unchanged"
      message="This file has no changes any more."
      {...commenting(path, writing, drafts, onComment)}
    />
  );
}

/** The recorded change of one edit, in the conversation. */
export function InlinePatch({ path, text }: Readonly<{ path: string; text: string }>) {
  const file = useMemo(() => parseDiff(text).files[0], [text]);
  if (file?.state !== 'ready') return <Text tone="neutral">This recorded diff has no supported textual hunks.</Text>;
  return <Diff {...file} path={path} size="small" />;
}
