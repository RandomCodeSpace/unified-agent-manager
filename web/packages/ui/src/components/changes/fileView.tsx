import { useEffect, useEffectEvent, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { parsePatch, type StructuredPatch } from 'diff';
import { MessageSquarePlus } from 'lucide-react';
import type { FileDiff as FileDiffData } from '../../api';
import type { ReviewComment } from '../../lib/review';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { renderHunk, type LineNotes } from './hunk';
import { filePatch, numberedLines, placeOf, type Anchor, type QuietDiff } from './patch';
import { DiffRows } from './rows';
import type { CommentDrafts } from './useReview';

const NONE: ReviewComment[] = [];

/** One file's diff; the file panel's Diff view shows it without review marks or comments. */
export function FileView({
  path,
  file,
  error,
  viewed,
  onViewed,
  comments = NONE,
  drafts,
  onComment,
  onRemoveComment,
  onRevert,
  bare = false,
  draftLine,
  quiet,
  patch: given,
  onAsked,
}: Readonly<{
  path: string;
  file: FileDiffData | null;
  /** `file` as hunks (filePatch), from a caller that has them. */
  patch?: ReturnType<typeof filePatch>;
  error: string | null;
  viewed?: boolean;
  onViewed?: (viewed: boolean) => void;
  comments?: ReviewComment[];
  /** The comments that are being written, in this file and in others. */
  drafts?: CommentDrafts;
  /** Absent where comments cannot be sent (a settled or archived Task). */
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment?: (id: string) => void;
  /** Reverts one hunk (its patch text) of the file; absent where the Thread cannot change files. */
  onRevert?: (path: string, hunk: string) => Promise<void>;
  /** Without its own head: the file card above says which file it is. */
  bare?: boolean;
  /** A new-side line whose comment box opens once the diff is in; `onAsked` follows. */
  draftLine?: number;
  onAsked?: () => void;
  /** The diff without its whitespace changes, shown in its place. */
  quiet?: QuietDiff;
}>) {
  const own = useMemo(() => (given === undefined ? filePatch(file) : null), [given, file]);
  const patch = given === undefined ? own : given;
  // Each comment at the line it is on in this version of the file; one whose line is not known is not here.
  const placed = useMemo(() => {
    const writing = (onComment && drafts?.all.filter((c) => c.path === path)) || NONE;
    if (!patch || patch instanceof Error || (!comments.length && !writing.length))
      return { comments: NONE, writing: NONE };
    const all = patch.hunks.flatMap(numberedLines);
    const place = (c: ReviewComment) => {
      const at = placeOf(all, c);
      return at ? [{ ...c, line: at.line }] : [];
    };
    return { comments: comments.flatMap(place), writing: writing.flatMap(place) };
  }, [patch, path, comments, drafts, onComment]);
  const open = useMemo(
    () =>
      onComment && drafts
        ? ({ side, line, code }: Anchor) => {
            // Asked for where it is already, a box keeps its text.
            if (!placed.writing.some((c) => c.side === side && c.line === line))
              drafts.open({ path, side, line, code });
          }
        : undefined,
    [onComment, drafts, placed, path],
  );
  const ask = useEffectEvent((line: number, { hunks }: StructuredPatch) => {
    const at = hunks.flatMap(numberedLines).find((l) => l.side === 'new' && l.line === line);
    if (at) open?.(at);
    onAsked?.();
  });
  useEffect(() => {
    if (draftLine !== undefined && patch && !(patch instanceof Error)) ask(draftLine, patch);
  }, [draftLine, patch]);
  const [reverting, setReverting] = useState<number | null>(null);
  // The comment glyph is drawn once (below) and referenced from every line: thousands of inline icons are what makes a long diff slow to mount.
  const glyph = useId();
  // One object per change, so the mounted slices of a long diff are left alone until a comment moves.
  const lines = useMemo<LineNotes>(
    () => ({
      glyph,
      ...placed,
      drafts,
      open:
        open &&
        ((anchor) => {
          // A click that ends a text selection is for copying, not commenting.
          if (!globalThis.getSelection?.()?.toString()) open(anchor);
        }),
      save: (comment) => {
        onComment?.(comment);
        drafts?.close(comment.id);
      },
      remove: onRemoveComment,
      reverting,
      revert: onRevert
        ? (hi, text) => {
            setReverting(hi);
            onRevert(path, text)
              .catch(() => {})
              .finally(() => setReverting(null));
          }
        : undefined,
      quiet,
    }),
    [placed, drafts, open, glyph, onComment, onRemoveComment, path, onRevert, reverting, quiet],
  );

  const warning = error ? (
    <Note tone="error" role="alert" className="p-3">
      {error}
    </Note>
  ) : null;
  if (!file) return warning ?? <Skeleton label="Loading the diff…" rows={6} className="gap-2 p-3" />;
  if (file.truncated)
    return (
      <>
        {warning}
        <Note className="p-3">The diff exceeded its size limit and is unavailable.</Note>
      </>
    );
  if (file.binary)
    return (
      <>
        {warning}
        <Note className="p-3">Binary file: no textual diff is available.</Note>
      </>
    );
  if (file.counts_unknown)
    return (
      <>
        {warning}
        <Note className="p-3">Line counts and a textual diff are unavailable for this change.</Note>
      </>
    );
  if (patch instanceof Error)
    return (
      <>
        {warning}
        <Note tone="error" className="p-3">
          Could not parse diff: {patch.message}
        </Note>
      </>
    );
  if (!patch || patch.hunks.length === 0) {
    return (
      <>
        {warning}
        <Note className="p-3">
          {file.old_path ? `Renamed from ${file.old_path}: no textual changes.` : `No textual changes in ${path}.`}
        </Note>
      </>
    );
  }

  const hunks = quiet?.hunks ?? patch.hunks;
  if (!hunks.length)
    return (
      <>
        {warning}
        <Note className="p-3">{`Only whitespace changed in ${path}.`}</Note>
      </>
    );

  // The gutter is as wide as the longest line number, so its columns can stay put while a long line scrolls (index.css .diff).
  const digits = Math.max(
    2,
    ...hunks.map((h) => String(Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)).length),
  );
  return (
    <>
      {warning}
      <div className="diff animate-fade-in" translate="no" style={{ '--num': `${digits}ch` } as CSSProperties}>
        {!bare && (
          <div className="head">
            <span className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                {file.old_path ? `${file.old_path} → ${file.path}` : file.path}
              </span>
              {onViewed && (
                <label
                  htmlFor={`${glyph}-viewed`}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 font-sans text-caption pointer-coarse:min-h-11"
                >
                  <Checkbox id={`${glyph}-viewed`} checked={!!viewed} onCheckedChange={onViewed} />
                  Viewed
                </label>
              )}
            </span>
            {onComment && <span className="block font-sans text-meta">Select a line to comment on it.</span>}
          </div>
        )}
        {onComment && (
          <svg width="0" height="0" aria-hidden="true" className="absolute">
            <symbol id={glyph} viewBox="0 0 24 24">
              <MessageSquarePlus />
            </symbol>
          </svg>
        )}
        <DiffRows hunks={hunks} notes={lines} />
      </div>
    </>
  );
}

/** The same diff renderer as Changes, mounted only for an open native edit. */
export function InlinePatch({ path, text }: Readonly<{ path: string; text: string }>) {
  const patch = useMemo(() => {
    try {
      return parsePatch(text)[0] ?? null;
    } catch {
      return null;
    }
  }, [text]);
  const [all, setAll] = useState(false);
  if (!patch || !patch.hunks.length)
    return <p className="text-caption text-muted">This recorded diff has no supported textual hunks.</p>;
  const total = patch.hunks.reduce((n, h) => n + h.lines.length + 1, 0);
  let remaining = all ? Infinity : 400;
  const rows: ReactNode[] = [];
  for (const [index, h] of patch.hunks.entries()) {
    if (remaining <= 0) break;
    const shown = Math.max(0, Math.min(h.lines.length, remaining - 1));
    remaining -= shown + 1;
    rows.push(...renderHunk(h, index, undefined, 0, shown, true));
  }
  const digits = Math.max(
    2,
    ...patch.hunks.map((h) => String(Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)).length),
  );
  return (
    <div style={{ contentVisibility: 'auto' }}>
      <table className="diff" translate="no" style={{ '--num': `${digits}ch` } as CSSProperties}>
        <caption>{path}</caption>
        <tbody>{rows}</tbody>
      </table>
      {!all && total > 400 && (
        <Button size="sm" variant="subtle" onClick={() => setAll(true)}>
          Show all {total} lines
        </Button>
      )}
    </div>
  );
}
