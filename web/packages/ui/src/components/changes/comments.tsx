import { Row, Separator } from '@nodaic/ui';
import { X } from 'lucide-react';
import type { ReviewComment } from '../../lib/review';
import { Note } from '../common';
import { Button } from '../ui/button';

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
      <Separator className="mx-3" />
      {n > 0 && (
        <ul className="max-h-32 overflow-y-auto overflow-x-hidden px-1 pt-1">
          {comments.map((c) => (
            <li key={c.id} className="flex items-center gap-1 text-caption">
              <Row size="small" className="min-w-0 flex-1" title={c.body} onClick={() => onOpen(c.path)}>
                <span className="block truncate text-caption">
                  <span className="font-mono text-caption text-ink">
                    {c.path.split('/').at(-1)}:{c.line}
                  </span>{' '}
                  {c.body}
                </span>
              </Row>
              <Button
                size="icon-sm"
                aria-label={`Remove comment on ${c.path} line ${c.line}`}
                tone="neutral"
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
