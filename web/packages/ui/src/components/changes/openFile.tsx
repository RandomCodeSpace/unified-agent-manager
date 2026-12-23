import { useEffect, useId, useMemo, useState } from 'react';
import { Copy, Ellipsis, Eye, GitCommitHorizontal, ShieldAlert, Undo2 } from 'lucide-react';
import { useApi } from '../../ApiContext';
import { describeError, type ChangeFile, type FileDiff as FileDiffData } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { fileDigest, riskOf, type ReviewComment } from '../../lib/review';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Menu, type ActionItem } from '../ui/menu';
import { Tip } from '../ui/tooltip';
import { AwayComment } from './comments';
import { Counts, splitPath } from './fileFacts';
import { useKeptScroll } from '../ui/side-panel';
import { FileView } from './fileView';
import { filePatch, lineIndex, numberedLines, placeOf, withoutWhitespace, type Anchor } from './patch';
import type { CommentDrafts } from './useReview';

/** The open file: its path and what to know about it, Viewed and its actions, and its diff with Revert and Comment on each change. */
export function OpenFile({
  sessionId,
  file: f,
  viewed,
  onViewed,
  onOpenFile,
  comments,
  drafts,
  onComment,
  onRemoveComment,
  onRevert,
  onRevertFile,
  draftLine,
  hideWhitespace,
  onHideWhitespace,
  onAsked,
}: Readonly<{
  sessionId: string;
  file: ChangeFile;
  viewed: 'viewed' | 'changed' | 'unviewed';
  onViewed: (viewed: boolean) => void;
  /** Opens the file in the viewer; unset for a file outside the Thread's folder. */
  onOpenFile?: (opener: HTMLElement) => void;
  comments: ReviewComment[];
  drafts?: CommentDrafts;
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment: (id: string) => void;
  onRevert?: (path: string, hunk: string) => Promise<void>;
  onRevertFile?: () => void;
  draftLine?: number;
  hideWhitespace: boolean;
  onHideWhitespace: (hide: boolean) => void;
  onAsked?: () => void;
}>) {
  const api = useApi();
  const viewedId = useId();
  const [diff, setDiff] = useState<{ key: string; file: FileDiffData | null; error: string | null } | null>(null);
  const key = `${f.path}\n${fileDigest(f)}`;
  // Read again only when the file's digest moves; the last diff stays on screen meanwhile.
  useEffect(() => {
    if (diff?.key === key) return;
    const controller = new AbortController();
    api.changeFile(sessionId, 'task', f.path, controller.signal).then(
      (file) => setDiff({ key, file, error: null }),
      (e: unknown) => {
        if (!controller.signal.aborted) setDiff({ key, file: diff?.file ?? null, error: describeError(e) });
      },
    );
    return () => controller.abort();
  }, [api, sessionId, f.path, key, diff?.key, diff?.file]);
  const file = diff?.file ?? null;
  const patch = useMemo(() => filePatch(file), [file]);
  const hunks = patch && !(patch instanceof Error) ? patch.hunks : null;
  const fileComments = useMemo(() => comments.filter((c) => c.path === f.path), [comments, f.path]);
  /** The comments that are being written in this file. */
  const writing = useMemo(
    () => (onComment && drafts?.all.filter((c) => c.path === f.path)) || [],
    [onComment, drafts, f.path],
  );
  const noted = writing.length + fileComments.length > 0;
  const lines = useMemo(() => (noted && hunks ? hunks.flatMap(numberedLines) : []), [noted, hunks]);
  const filtered = useMemo(
    () => (hideWhitespace && hunks ? withoutWhitespace(hunks) : undefined),
    [hideWhitespace, hunks],
  );
  // The whole diff shows while the filter would hide a line that is asked for, or one with a comment that is not sent.
  const whole = useMemo(() => {
    if (!filtered || !hunks) return false;
    const hides = (at: Pick<Anchor, 'side' | 'line'>) => lineIndex(filtered.hunks, at) < 0 && lineIndex(hunks, at) >= 0;
    return (
      (draftLine !== undefined && hides({ side: 'new', line: draftLine })) ||
      [...writing, ...fileComments].some((c) => {
        const at = placeOf(lines, c);
        return at && hides(at);
      })
    );
  }, [filtered, hunks, lines, draftLine, writing, fileComments]);
  const quiet = whole ? undefined : filtered;
  // A whole file is reverted only when all that goes was on screen: not with a change hidden, nor before the diff of
  // the file as it is now is read, nor when that read failed.
  const unseen = hideWhitespace && ((f.only_whitespace && !whole) || quiet?.hides || diff?.key !== key || !!diff.error);
  const [, copy] = useCopied();
  const items: ActionItem[] = [
    { key: 'copy', label: 'Copy path', icon: <Copy />, onSelect: () => copy(f.path) },
    ...(onRevertFile
      ? [
          {
            key: 'revert',
            label: 'Revert file…',
            icon: <Undo2 />,
            onSelect: onRevertFile,
            disabled: unseen,
            reason: unseen ? 'Whitespace changes are hidden. Show them to revert the file.' : undefined,
          },
        ]
      : []),
    ...(f.session_tracked
      ? [
          {
            key: 'revert',
            label: 'Revert file…',
            icon: <Undo2 />,
            onSelect: () => {},
            disabled: true,
            reason: 'Recorded by session tracking; revert is only offered for edit-tool changes',
          },
        ]
      : f.no_revert
        ? [
            {
              key: 'revert',
              label: 'Revert file…',
              icon: <Undo2 />,
              onSelect: () => {},
              disabled: true,
              reason: 'In no commit and not created by this thread; reverting would remove content it did not write',
            },
          ]
        : []),
  ];
  const risk = riskOf(f.path);
  const { dir, name } = splitPath(f.path);
  const scroller = useKeptScroll('diff');
  // The file changed since: their lines are not in the diff any more, or cannot be told from others.
  const away = file ? writing.filter((c) => !placeOf(lines, c)) : [];
  return (
    <section data-change-file={f.path} aria-label={f.path} className="flex min-h-40 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-3 py-1.5">
        {/* The list beside it holds the status letter: the head is the name, its counts and what is exceptional. */}
        <div className="flex min-h-8 flex-wrap items-center gap-x-2 text-caption text-muted">
          <p className="min-w-0 text-ui break-all text-muted" translate="no">
            {dir}
            <span className="font-semibold text-ink">{name}</span>
          </p>
          <Counts file={f} />
          {f.old_path && <span className="min-w-0 break-all">{`${f.status} from ${f.old_path}`}</span>}
          {risk && (
            <span className="inline-flex shrink-0 items-center gap-1 text-meta text-warning" title={risk.detail}>
              <ShieldAlert aria-hidden="true" className="size-3" />
              {risk.label}
            </span>
          )}
          {quiet?.hides && (
            <span className="shrink-0 text-meta text-muted">
              {quiet.hunks.length ? 'Whitespace changes hidden' : 'Only whitespace'}
            </span>
          )}
          {viewed === 'changed' && <span className="shrink-0 text-meta text-warning">Changed since viewed</span>}
          {f.committed && (
            <Tip
              label={
                f.committed === 'committed'
                  ? 'All of this change is in commits.'
                  : 'Part of this change is in commits; the rest is not committed yet.'
              }
            >
              <span className="inline-flex shrink-0 items-center gap-1 text-meta text-muted">
                <GitCommitHorizontal aria-hidden="true" className="size-3" />
                {f.committed === 'committed' ? 'Committed' : 'Partly committed'}
              </span>
            </Tip>
          )}
          {f.session_tracked && (
            <Tip label="The provider's session tracking lists this file, so this thread's session saw it change (a shell command, say). No edit tool touched it.">
              <span className="shrink-0 text-meta text-muted">Session tracking</span>
            </Tip>
          )}
          {/* Viewed, Open and the menu wrap as one group, so "⋯" never lands on a line alone. */}
          <div className="ml-auto flex shrink-0 items-center gap-2 pointer-coarse:gap-5">
            <div className="flex shrink-0 items-center gap-1.5 rounded-sm px-1.5 py-1 hover:bg-fill-hover pointer-coarse:min-h-11">
              <Checkbox
                id={viewedId}
                aria-label={`Viewed ${f.path}`}
                checked={viewed === 'viewed'}
                onCheckedChange={onViewed}
              />
              <label htmlFor={viewedId} className="cursor-pointer" aria-hidden="true">
                Viewed
              </label>
            </div>
            {onOpenFile && (
              <Tip label="Open file">
                <Button
                  size="icon-sm"
                  aria-label={`Open ${f.path}`}
                  className="text-muted"
                  disabled={f.status === 'deleted'}
                  onClick={(e) => onOpenFile(e.currentTarget)}
                >
                  <Eye />
                </Button>
              </Tip>
            )}
            <Menu.Root modal={false}>
              <Menu.Trigger
                render={<Button size="icon-sm" aria-label={`Actions for ${f.path}`} className="text-muted" />}
              >
                <Ellipsis />
              </Menu.Trigger>
              <Menu.Content align="end">
                <Menu.Actions items={items} />
                <Menu.Separator />
                <Menu.SwitchItem checked={hideWhitespace} onCheckedChange={onHideWhitespace}>
                  Hide whitespace changes
                </Menu.SwitchItem>
              </Menu.Content>
            </Menu.Root>
          </div>
        </div>
      </div>
      {/* Over the diff, not in it: a line that goes while its comment is written takes the box out of no reader's sight. */}
      {drafts && onComment && away.length > 0 && (
        <div className="max-h-1/2 shrink-0 overflow-y-auto px-3">
          {away.map((c) => (
            <AwayComment
              key={c.id}
              at={c}
              drafts={drafts}
              why="changed or is not in the diff any more"
              onComment={onComment}
            />
          ))}
        </div>
      )}
      {/* Its place comes back once there is something to scroll. The panel's own background again: the browser scrolls only an opaque pane without drawing the page anew (css.test.ts). */}
      <div
        ref={diff?.file ? scroller : undefined}
        data-diff-scroller=""
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-canvas px-3 pb-3"
      >
        <div className="overflow-hidden rounded-md bg-raised shadow-raised">
          <FileView
            path={f.path}
            file={file}
            patch={patch}
            error={diff?.error ?? null}
            bare
            comments={fileComments}
            drafts={drafts}
            onComment={onComment}
            onRemoveComment={onRemoveComment}
            onRevert={onRevert}
            draftLine={draftLine}
            quiet={quiet}
            onAsked={onAsked}
          />
        </div>
      </div>
    </section>
  );
}
