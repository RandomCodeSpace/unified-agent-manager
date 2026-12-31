import { Menu, MenuCheckboxItem, MenuSeparator, Tag, Text } from '@nodaic/ui';
import { useContext, useEffect, useMemo, useState } from 'react';
import { Copy, Ellipsis, Eye, ShieldAlert, Undo2 } from 'lucide-react';
import { useApi } from '../../ApiContext';
import { describeError, type ChangeFile, type FileDiff as FileDiffData } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { PlaceContext, placeName } from '../../lib/panelTabs';
import { fileDigest, riskOf, type ReviewComment } from '../../lib/review';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Tip } from '../ui/tooltip';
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
  const place = useContext(PlaceContext);
  return (
    <div data-change-file={f.path} className="flex min-h-40 min-w-0 flex-1 flex-col px-3 pt-1.5 pb-3">
      <FileView
        path={f.path}
        file={file}
        status={f.status}
        counts={f.binary || f.counts_unknown ? undefined : f}
        patch={patch}
        error={diff?.error ?? null}
        comments={fileComments}
        drafts={drafts}
        onComment={onComment}
        onRemoveComment={onRemoveComment}
        onRevert={onRevert}
        draftLine={draftLine}
        quiet={quiet}
        onAsked={onAsked}
        onAgain={() => setDiff((d) => d && { ...d, key: '' })}
        memory={place ? `${placeName(place)} ${f.path}` : undefined}
        aside={
          <span className="flex flex-wrap items-center gap-2 pointer-coarse:mr-0.5 pointer-coarse:gap-5">
            {risk && (
              <Tip label={risk.detail}>
                <Tag tone="warning">
                  <ShieldAlert aria-hidden="true" />
                  {risk.label}
                </Tag>
              </Tip>
            )}
            {quiet?.hides && quiet.hunks.length > 0 && <Tag variant="plain">Whitespace changes hidden</Tag>}
            {viewed === 'changed' && (
              <Tag variant="plain" tone="warning">
                Changed since viewed
              </Tag>
            )}
            {f.committed && (
              <Tip
                label={
                  f.committed === 'committed'
                    ? 'All of this change is in commits.'
                    : 'Part of this change is in commits; the rest is not committed yet.'
                }
              >
                <Tag variant="plain">{f.committed === 'committed' ? 'Committed' : 'Partly committed'}</Tag>
              </Tip>
            )}
            {f.session_tracked && (
              <Tip label="The provider's session tracking lists this file, so this thread's session saw it change (a shell command, say). No edit tool touched it.">
                <Tag variant="plain">Session tracking</Tag>
              </Tip>
            )}
            <Checkbox aria-label={`Viewed ${f.path}`} checked={viewed === 'viewed'} onCheckedChange={onViewed}>
              <Text as="span" size="s" tone="neutral">
                Viewed
              </Text>
            </Checkbox>
            {onOpenFile && (
              <Tip label="Open file">
                <Button
                  size="icon-sm"
                  aria-label={`Open ${f.path}`}
                  tone="neutral"
                  disabled={f.status === 'deleted'}
                  onClick={(e) => onOpenFile(e.currentTarget)}
                >
                  <Eye />
                </Button>
              </Tip>
            )}
            <Menu
              align="end"
              trigger={
                <Button size="icon-sm" aria-label={`Actions for ${f.path}`} tone="neutral">
                  <Ellipsis />
                </Button>
              }
            >
              <ActionItems items={items} />
              <MenuSeparator />
              <MenuCheckboxItem mark="switch" checked={hideWhitespace} onCheckedChange={onHideWhitespace}>
                Hide whitespace changes
              </MenuCheckboxItem>
            </Menu>
          </span>
        }
      />
    </div>
  );
}
