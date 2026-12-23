import { useEffect, useRef, type RefObject } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { ReviewComment } from '../../lib/review';
import { Note } from '../common';
import { Button, rowClass } from '../ui/button';
import { Textarea } from '../ui/textarea';

/** An update of the page waits while a comment is written (`data-draft`). */
const markDraft = (box: HTMLTextAreaElement) => box.toggleAttribute('data-draft', !!box.value.trim());

/** What is written of the open comment, and the line it is for: its box's label. */
export type Written = { on: string; text: string } | null;

/** Where a comment on a line is written, under that line. `textRef` keeps its text while the diff around it is drawn again; the box of another line starts empty, and takes the focus. */
export function CommentBox({
  label,
  textRef,
  onSave,
  onCancel,
}: Readonly<{
  label: string;
  textRef: RefObject<Written>;
  onSave: (body: string) => void;
  onCancel: () => void;
}>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    if (textRef.current?.on !== label) {
      textRef.current = { on: label, text: '' };
      ref.current.focus({ preventScroll: true });
    }
    ref.current.value = textRef.current.text;
    markDraft(ref.current);
  }, [textRef, label]);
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
          textRef.current = { on: label, text: e.target.value };
          markDraft(e.target);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <span className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit">
          Add comment
        </Button>
      </span>
    </form>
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
