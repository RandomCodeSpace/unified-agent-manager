import { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { ReviewComment } from '../../lib/review';
import { Note } from '../common';
import { Button, rowClass } from '../ui/button';
import { Textarea } from '../ui/textarea';
import type { CommentDrafts } from './useReview';

/** An update of the page waits while a comment is written (`data-draft`). */
const markDraft = (box: HTMLTextAreaElement) => box.toggleAttribute('data-draft', !!box.value.trim());

/** Where a comment on a line is written, under that line. One that comes back has its text, and leaves the focus where it is: with the reader when they were writing. */
export function CommentBox({
  label,
  id,
  drafts: { textOf, fresh: freshRef, caret: caretRef, write, close },
  onSave,
}: Readonly<{ label: string; id: string; drafts: CommentDrafts; onSave: (body: string) => void }>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const at = caretRef.current?.id === id ? caretRef.current.at : null;
    if (freshRef.current === id || at) box.focus({ preventScroll: true });
    if (freshRef.current === id) freshRef.current = null;
    box.value = textOf(id);
    if (at) box.setSelectionRange(...at);
    markDraft(box);
    return () => {
      // A new diff draws the box anew, also in the middle of a word: the next letter is for it.
      if (document.activeElement !== box) return;
      caretRef.current = { id, at: [box.selectionStart, box.selectionEnd] };
      queueMicrotask(() => (caretRef.current = null));
    };
  }, [id, textOf, freshRef, caretRef]);
  const save = () => {
    const body = ref.current?.value.trim() ?? '';
    if (body) onSave(body);
  };
  return (
    <form
      className="ml-6 mr-2 flex flex-col gap-1.5 rounded-md bg-raised p-2 shadow-raised"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Textarea
        ref={ref}
        rows={3}
        aria-label={label}
        placeholder="What should the agent change here?"
        className="min-h-0 px-2 py-1.5"
        onChange={(e) => {
          write(id, e.target.value);
          markDraft(e.target);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') {
            e.stopPropagation();
            close(id);
          }
        }}
      />
      <span className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="subtle" onClick={() => close(id)}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit">
          Add comment
        </Button>
      </span>
    </form>
  );
}

/** A comment that is being written, when its line does not show: its box stands by itself, and says why. */
export function AwayComment({
  at,
  drafts,
  why,
  onComment,
}: Readonly<{
  at: ReviewComment;
  drafts: CommentDrafts;
  /** "is not in the diff any more" */
  why: string;
  onComment: (comment: Omit<ReviewComment, 'id'>) => void;
}>) {
  const line = `${at.side === 'old' ? 'Removed line' : 'Line'} ${at.line}`;
  return (
    <section aria-label="Unfinished comment" className="flex shrink-0 flex-col gap-1 pb-2">
      <Note className="break-words">{`${line} of ${at.path} ${why}. Your comment stays here.`}</Note>
      <CommentBox
        label={`Comment on ${line.toLowerCase()} of ${at.path}`}
        id={at.id}
        drafts={drafts}
        onSave={(body) => {
          onComment({ ...at, body });
          drafts.close(at.id);
        }}
      />
    </section>
  );
}

/** The collected line comments and the one action that sends them to the Task as a single message. */
export function CommentBatch({
  comments,
  working,
  sending,
  note,
  onOpen,
  onRemove,
  onSend,
}: Readonly<{
  comments: ReviewComment[];
  working: boolean;
  sending: boolean;
  note: { tone: 'error' | 'info'; text: string } | null;
  onOpen: (path: string) => void;
  onRemove: (id: string) => void;
  onSend: () => void;
}>) {
  const n = comments.length;
  return (
    <section aria-label="Review comments" className="shrink-0">
      <div className="fade-rule mx-3" aria-hidden="true" />
      {n > 0 && (
        <ul className="max-h-32 overflow-y-auto overflow-x-hidden px-1 pt-1">
          {comments.map((c) => (
            <li key={c.id} className="flex items-center gap-1 text-caption">
              <button
                type="button"
                className={cn(rowClass, 'block w-auto flex-1 truncate text-caption pointer-coarse:min-h-11')}
                title={c.body}
                onClick={() => onOpen(c.path)}
              >
                <span className="font-mono text-code-sm text-ink">
                  {c.path.split('/').at(-1)}:{c.line}
                </span>{' '}
                {c.body}
              </button>
              <Button
                size="icon-sm"
                aria-label={`Remove comment on ${c.path} line ${c.line}`}
                className="text-muted"
                onClick={() => onRemove(c.id)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        {n > 0 && (
          <span className="min-w-0 flex-1 text-caption text-muted">
            {working ? 'Goes out after this turn, as one message.' : 'Goes to the thread as one message.'}
          </span>
        )}
        {note && (
          <Note tone={note.tone} role={note.tone === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1">
            {note.text}
          </Note>
        )}
        {n > 0 && (
          <Button variant="primary" size="md" loading={sending} onClick={onSend}>
            Send {n} {n === 1 ? 'comment' : 'comments'} to the thread
          </Button>
        )}
      </div>
    </section>
  );
}
