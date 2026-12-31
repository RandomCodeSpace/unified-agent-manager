import { LineRemark, LineRemarkField, type CodeLines, type CodePlace } from '@nodaic/ui';
import { useMemo, useSyncExternalStore } from 'react';
import type { ReviewComment } from '../../lib/review';
import { placeOf, type Anchor } from './patch';
import type { CommentDrafts } from './useReview';

const NO_COMMENTS: ReviewComment[] = [];
const never = () => () => {};
const none = () => NO_COMMENTS;
/** A line that no file has: the remark stands at the head of its file. */
const NOWHERE = -1;

/** The field of one comment that is being written. Each letter draws this alone. */
function DraftField({
  comment,
  at,
  drafts,
  lost,
  onAdd,
}: Readonly<{
  comment: ReviewComment;
  /** Where its line is now. */
  at: number;
  drafts: CommentDrafts;
  lost: boolean;
  onAdd: (comment: Omit<ReviewComment, 'id'>) => void;
}>) {
  const live = useSyncExternalStore(drafts.subscribe ?? never, drafts.live ?? none);
  const { id, path, side, line, code } = lost ? comment : { ...comment, line: at };
  const body = live.find((d) => d.id === id)?.body ?? comment.body;
  return (
    <LineRemarkField
      label={`Comment on ${side === 'old' ? 'removed line' : 'line'} ${line}`}
      value={body}
      onValueChange={(next) => drafts.write(id, next)}
      onAdd={() => {
        onAdd({ path, side, line, code, body: body.trim() });
        drafts.close(id);
      }}
      onCancel={() => drafts.close(id)}
      placeholder="What should the agent change here?"
      addLabel="Add comment"
      reason={lost ? lostReason(comment) : undefined}
      // An update of the page waits while a comment is written.
      data-draft={body.trim() ? '' : undefined}
    />
  );
}

const lostReason = (c: ReviewComment) =>
  `${c.side === 'old' ? 'Removed line' : 'Line'} ${c.line}: it changed, or it is not in the changes any more.`;

/** What the lines of the changes need for the comments on them: the ones to send, and the ones that are being written. */
export function useRemarks({
  linesOf,
  comments,
  drafts,
  onComment,
  onRemove,
}: Readonly<{
  /** The lines of a file as they are now (numberedLines); null until they are read. */
  linesOf: (path: string) => readonly Anchor[] | null;
  comments: readonly ReviewComment[];
  drafts?: CommentDrafts;
  /** Absent where comments cannot be sent (a settled or archived Thread). */
  onComment?: (comment: Omit<ReviewComment, 'id'>) => void;
  onRemove?: (id: string) => void;
}>) {
  const all = drafts?.all;
  const places = useMemo(
    () =>
      [...comments, ...(onComment && all ? all : [])].map((c): CodePlace => {
        const lines = linesOf(c.path);
        const at = lines ? placeOf(lines, c) : c;
        return { id: c.id, path: c.path, side: c.side, line: at?.line ?? NOWHERE };
      }),
    [linesOf, comments, all, onComment],
  );
  const open = (at: Pick<CodeLines, 'path' | 'side' | 'line'>) => {
    const code = linesOf(at.path)?.find((l) => l.side === at.side && l.line === at.line)?.code ?? '';
    // Asked for where it is already, a field keeps its text.
    const isOpen = places.some(
      (p) => p.path === at.path && p.side === at.side && p.line === at.line && all?.some((d) => d.id === p.id),
    );
    if (!isOpen) drafts?.open({ path: at.path, side: at.side, line: at.line, code });
  };
  const renderPlace = ({ id, line }: CodePlace, isLost: boolean) => {
    const sent = comments.find((c) => c.id === id);
    if (sent)
      return (
        <LineRemark
          text={sent.body}
          detail="Not sent yet"
          reason={isLost ? lostReason(sent) : undefined}
          onRemove={onRemove && (() => onRemove(id))}
        />
      );
    const draft = all?.find((d) => d.id === id);
    return draft && drafts && onComment ? (
      <DraftField comment={draft} at={line} drafts={drafts} lost={isLost} onAdd={onComment} />
    ) : null;
  };
  return {
    places,
    renderPlace,
    open,
    onLinesPress: onComment && drafts ? (at: CodeLines) => open(at) : undefined,
  };
}
