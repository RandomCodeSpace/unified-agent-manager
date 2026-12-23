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
import { Counts, splitPath } from './fileFacts';
import { FileView } from './fileView';
import { filePatch, lineIndex, withoutWhitespace } from './patch';

/** The open file: its path and what to know about it, Viewed and its actions, and its diff with Revert and Comment on each change. */
export function OpenFile({
  sessionId,
  file: f,
  viewed,
  onViewed,
  onOpenFile,
  comments,
  onComment,
  onRemoveComment,
  onRevert,
  onRevertFile,
  draftLine,
  hideWhitespace,
  onHideWhitespace,
}: Readonly<{
  sessionId: string;
  file: ChangeFile;
  viewed: 'viewed' | 'changed' | 'unviewed';
  onViewed: (viewed: boolean) => void;
  /** Opens the file in the viewer; unset for a file outside the Thread's folder. */
  onOpenFile?: (opener: HTMLElement) => void;
  comments: ReviewComment[];
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemoveComment: (id: string) => void;
  onRevert?: (hunk: string) => Promise<void>;
  onRevertFile?: () => void;
  draftLine?: number;
  hideWhitespace: boolean;
  onHideWhitespace: (hide: boolean) => void;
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
  const quiet = useMemo(() => {
    if (!hideWhitespace || !patch || patch instanceof Error) return undefined;
    const shown = withoutWhitespace(patch.hunks);
    // A line asked for shows with the whole diff when it is a hidden one.
    const lost = draftLine !== undefined && lineIndex(shown.hunks, { side: 'new', line: draftLine }) < 0;
    return lost ? undefined : shown;
  }, [hideWhitespace, patch, draftLine]);
  // A whole file is reverted only when all that goes was on screen: not with a change hidden, nor before the diff of
  // the file as it is now is read, nor when that read failed.
  const unseen = hideWhitespace && (f.only_whitespace || quiet?.hides || diff?.key !== key || !!diff.error);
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
  const fileComments = useMemo(() => comments.filter((c) => c.path === f.path), [comments, f.path]);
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
      {/* The panel's own background again: the browser scrolls only an opaque pane without drawing the page anew (css.test.ts). */}
      <div data-diff-scroller="" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-canvas px-3 pb-3">
        <div className="overflow-hidden rounded-md bg-raised shadow-raised">
          <FileView
            path={f.path}
            file={file}
            patch={patch}
            error={diff?.error ?? null}
            bare
            comments={fileComments}
            onComment={onComment}
            onRemoveComment={onRemoveComment}
            onRevert={onRevert}
            draftLine={draftLine}
            quiet={quiet}
          />
        </div>
      </div>
    </section>
  );
}
