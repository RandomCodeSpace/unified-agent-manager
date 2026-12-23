import type { ReactNode } from 'react';
import { MessageSquarePlus, Undo2 } from 'lucide-react';
import { cn } from '../../lib/cn';
import { hunkText } from '../../lib/lens';
import type { ReviewComment } from '../../lib/review';
import { Highlighted } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { CommentBox } from './comments';
import { changedWords, numberedLines, type Anchor, type DiffHunk, numbersAt, type QuietDiff } from './patch';
import type { CommentDrafts } from './useReview';

/** What the rows of a diff can do besides showing it: comments on their lines and Revert on each hunk. */
export interface LineNotes {
  /** The id of the comment glyph drawn once above the rows. */
  glyph: string;
  /** The comments of the file, each at the line it is on now. */
  comments: ReviewComment[];
  /** Those that are being written, likewise. */
  writing: ReviewComment[];
  drafts?: CommentDrafts;
  open?: (anchor: Anchor) => void;
  save: (comment: ReviewComment) => void;
  remove?: (id: string) => void;
  /** Reverts hunk `hi` from its patch text. */
  revert?: (hi: number, text: string) => void;
  /** The hunk whose revert is under way. */
  reverting?: number | null;
  /** Set while whitespace changes are hidden. */
  quiet?: QuietDiff;
}

const HIDDEN = 'This part has whitespace changes that are hidden. Show them to revert it.';

/** What a hunk's bar says: the unchanged lines before it, or the lines it covers when there are none; its header where the bar has no actions. */
export function hunkTitle(h: DiffHunk, notes?: LineNotes, prev?: DiffHunk): string {
  if (!notes?.revert && !notes?.open) return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`;
  const skipped = h.oldStart - (prev ? prev.oldStart + prev.oldLines : 1);
  if (skipped > 0) {
    const lines = skipped === 1 ? 'line' : 'lines';
    return notes.quiet?.after.has(h)
      ? `${skipped} ${lines}, whitespace changes hidden`
      : `${skipped} unchanged ${lines}`;
  }
  const [start, count] = h.newLines === 0 ? [h.oldStart, h.oldLines] : [h.newStart, h.newLines];
  return `Lines ${start}–${start + Math.max(0, count - 1)}`;
}

/** The rows of hunk h's lines [from, to), with the hunk's bar when from is 0: the unchanged lines before it, Comment and Revert. */
export function renderHunk(
  h: DiffHunk,
  hi: number,
  notes?: LineNotes,
  from = 0,
  to = h.lines.length,
  highlight = false,
  prev?: DiffHunk,
) {
  let [oldNo, newNo] = numbersAt(h, from);
  const rows: ReactNode[] = [];
  if (from === 0) {
    const first = notes?.open && numberedLines(h).find((l) => l.changed);
    rows.push(
      <tr key={`h${hi}`} className="hunk">
        <td colSpan={3}>
          {notes?.revert || notes?.open ? (
            <span className="sticky left-3 z-[1] flex items-center gap-2 pr-3 font-sans pointer-coarse:py-2">
              <span className="w-0 min-w-0 flex-1 truncate">{hunkTitle(h, notes, prev)}</span>
              {first && (
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => notes.open?.({ side: first.side, line: first.line, code: first.code })}
                >
                  <MessageSquarePlus />
                  Comment
                </Button>
              )}
              {notes.revert && notes.quiet?.mixed.has(h) && (
                <Tip label={HIDDEN} openOnClick>
                  <Button size="xs" variant="subtle" aria-label={`Revert. ${HIDDEN}`} aria-disabled>
                    <Undo2 />
                    Revert
                  </Button>
                </Tip>
              )}
              {notes.revert && !notes.quiet?.mixed.has(h) && (
                <Button
                  size="xs"
                  variant="subtle"
                  loading={notes.reverting === hi}
                  disabled={notes.reverting != null}
                  onClick={() => notes.revert?.(hi, hunkText(h))}
                >
                  <Undo2 />
                  Revert
                </Button>
              )}
            </span>
          ) : (
            <span className="sticky left-3 inline-block">{hunkTitle(h, notes)}</span>
          )}
        </td>
      </tr>,
    );
  }
  const words = highlight || h.lines.length > 2000 ? null : changedWords(h, from, to);
  h.lines.slice(from, to).forEach((line, offset) => {
    const li = from + offset;
    const sign = line[0] ?? ' ';
    const text = line.slice(1);
    let cls = 'ctx';
    let left: number | '' = '';
    let right: number | '' = '';
    if (sign === '+') {
      cls = 'add';
      right = newNo++;
    } else if (sign === '-') {
      cls = 'del';
      left = oldNo++;
    } else if (sign === '\\') {
      cls = 'meta';
    } else {
      left = oldNo++;
      right = newNo++;
    }
    const anchor: Anchor | null =
      right !== ''
        ? { side: 'new', line: right, code: text }
        : left !== ''
          ? { side: 'old', line: left, code: text }
          : null;
    const open = anchor && notes?.open;
    // A phone has room for one number column: the new number, and on a removed line its old one.
    const number = right === '' && left !== '' ? <span className="sm:hidden">{left}</span> : right;
    const label = anchor && `Comment on ${anchor.side === 'old' ? 'removed line' : 'line'} ${anchor.line}`;
    rows.push(
      <tr
        key={`${hi}-${li}`}
        className={cn(cls, open && 'takes-tap group/row cursor-pointer')}
        onClick={open ? () => open(anchor) : undefined}
      >
        <td className="num max-sm:hidden">{left}</td>
        <td className="num">
          {open ? (
            <button
              type="button"
              aria-label={label ?? undefined}
              // For a finger it also covers the number's padding and the sign: 44px wide. The rest of the line takes the tap too.
              className="group/line relative inline-flex min-h-[1lh] w-full items-center justify-end gap-1.5 text-inherit after:absolute after:inset-x-0 after:-inset-y-[3px] after:content-[''] focus-visible:-outline-offset-2 pointer-coarse:after:-left-2 pointer-coarse:after:right-[min(-6px,calc(100%-36px))]"
              onClick={(e) => {
                e.stopPropagation();
                open(anchor);
              }}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-3 text-file-link opacity-0 max-sm:hidden group-hover/row:opacity-100 group-focus-visible/line:opacity-100"
              >
                <use href={`#${notes.glyph}`} />
              </svg>
              {number}
            </button>
          ) : (
            number
          )}
        </td>
        <td className="code-cell">
          <span className="sign">{highlight ? '' : sign}</span>
          {highlight ? (
            <Highlighted language="diff" code={line} />
          ) : (
            (words?.get(li)?.map((p, i) =>
              p.changed ? (
                // As strong as the line's text allows while keeping 4.5:1 on the mark (theme.test.ts checks both). The
                // tint alone is faint against its line, so an underline in the line's colour marks the word too.
                <mark
                  key={i}
                  className={cn(
                    'rounded-xs text-inherit underline decoration-2 underline-offset-3',
                    sign === '+' ? 'bg-success/6 dark:bg-success/18' : 'bg-error/9 dark:bg-error/21',
                  )}
                >
                  {p.text}
                </mark>
              ) : (
                p.text
              ),
            ) ?? text)
          )}
        </td>
      </tr>,
    );
    if (!anchor || !notes) return;
    for (const c of notes.comments) {
      if (c.side !== anchor.side || c.line !== anchor.line) continue;
      rows.push(
        <tr key={`c-${c.id}`} className="note">
          <td colSpan={3} className="px-2 py-1 font-sans whitespace-normal">
            <div className="ml-6 mr-2 rounded-md bg-raised px-3 py-2 text-caption shadow-raised">
              <p className="whitespace-pre-wrap text-ink">{c.body}</p>
              <p className="mt-1 flex items-center gap-2 text-meta text-muted">
                <span className="flex-1">Your comment · goes out with the batch</span>
                {notes.remove && (
                  <Button size="sm" variant="subtle" onClick={() => notes.remove?.(c.id)}>
                    Remove
                  </Button>
                )}
              </p>
            </div>
          </td>
        </tr>,
      );
    }
    for (const c of notes.writing) {
      if (!notes.drafts || c.side !== anchor.side || c.line !== anchor.line) continue;
      rows.push(
        <tr key={`d-${hi}-${li}-${c.id}`} className="note">
          <td colSpan={3} className="px-2 py-1 font-sans whitespace-normal">
            <CommentBox
              label={label ?? 'Comment'}
              id={c.id}
              drafts={notes.drafts}
              onSave={(body) => notes.save({ ...c, body })}
            />
          </td>
        </tr>,
      );
    }
  });
  return rows;
}
