import { ChevronDown, ListEnd, Pencil, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { modelName, type Meta, type QueuedPrompt, type SessionDetail } from '../../api';
import { cn } from '../../lib/cn';
import { effortLabel } from '../../lib/composer';
import { peerText } from '../../lib/transcript';
import { QueuedExtras } from '../Attachments';
import { Summary } from '../common';
import { Button } from '../ui/button';
import { Collapse, usePresence } from '../ui/collapse';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Popover } from '../ui/popover';
import { Textarea } from '../ui/textarea';
import { ownQueued, queuedLabel, sizeWords } from './shared';
import { QueuedText } from './UamMentions';

/** Removing a waiting message loses it: red text that warms to the error tint on hover, confirmed first. */
const REMOVE =
  'text-error not-aria-disabled:hover:bg-error-tint not-aria-disabled:hover:text-error not-aria-disabled:active:bg-error-tint-press';

export function ComposerQueue({
  session,
  meta,
  queue,
  subagent,
  busy,
  locked,
  action,
}: Readonly<{
  session: SessionDetail;
  meta: Meta | null;
  queue: QueuedPrompt[];
  subagent: boolean;
  busy: string | null;
  locked: boolean;
  action: (label: string, op: () => Promise<unknown>) => Promise<void>;
}>) {
  const api = useApi();
  // Cancelling a queued prompt or clearing the queue loses its text, so each is confirmed first (DESIGN.md Confirmations).
  const discard = useConfirm<
    { kind: 'one'; id: string; text: string; label: string } | { kind: 'all'; count: number }
  >();
  function confirmDiscard() {
    const d = discard.target;
    if (!d) return;
    discard.close();
    void action('queue', () =>
      d.kind === 'one' ? api.cancelQueued(session.id, d.id) : api.queueAction(session.id, 'clear'),
    );
  }
  // The queue strip opens and closes through the shared height collapse: it stays mounted through its
  // exit, showing the last queue, and a strip present when the composer mounts (a Task switch) does not grow in.
  const queueStrip = usePresence(queue.length > 0);
  const [shownQueue, setShownQueue] = useState(queue);
  if (queue.length > 0 && queue !== shownQueue) setShownQueue(queue);
  const [queueAtMount] = useState(queue.length > 0);
  // One waiting message's text, edited in its row; it ends when the message leaves the queue.
  const [queueEdit, setQueueEdit] = useState<{ id: string; text: string } | null>(null);
  if (queueEdit && !queue.some((q) => q.request_id === queueEdit.id)) setQueueEdit(null);
  /** The confirmation for a discard: the one prompt, or the whole queue. */
  function describeDiscard(): string {
    if (discard.target?.kind !== 'all') return 'Cancel this waiting message?';
    return discard.target.count === 1
      ? 'Clear the waiting message?'
      : `Clear ${discard.target.count} waiting messages?`;
  }
  /** What cancelling loses: the text, or for a prompt of only attachments or files, just its sending. */
  function describeDiscardLoss(): string {
    if (discard.target?.kind === 'all') return 'Their text is not kept; nothing else changes.';
    return discard.target?.text
      ? 'Its text is not kept; nothing else changes.'
      : 'It will not be sent; nothing else changes.';
  }

  return (
    <>
      {!subagent && queueStrip.mounted && (
        <Collapse open={queue.length > 0} appear={!queueAtMount} onClosed={queueStrip.onClosed}>
          <QueueStrip
            count={shownQueue.length}
            editing={!!queueEdit}
            controls={
              <>
                <span className="min-w-0 flex-1 truncate">
                  {session.queue_paused
                    ? 'Paused'
                    : shownQueue[0]?.compact_first
                      ? 'Sent after compacting'
                      : 'Sent after this turn'}
                </span>
                {session.queue_paused && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-6"
                    disabled={!!busy || locked}
                    onClick={() => void action('queue', () => api.queueAction(session.id, 'resume'))}
                  >
                    Resume
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="subtle"
                  className={cn('h-6', REMOVE)}
                  disabled={!!busy || locked}
                  onClick={() => discard.ask({ kind: 'all', count: shownQueue.length })}
                >
                  Clear
                </Button>
              </>
            }
          >
            <ol
              aria-label="Queued messages"
              className={cn('flex flex-col pb-1', shownQueue.length > 1 ? 'gap-3' : 'gap-0.5')}
            >
              {shownQueue.map((q, i) => (
                <li key={q.request_id} className="flex items-start gap-2 text-ui text-body">
                  <span className="mt-0.5 w-4 shrink-0 text-right text-caption tabular-nums text-muted">{i + 1}</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {/* Edited where it waits: its place, files and settings stay; only the words change. */}
                    {q.from ? (
                      <details>
                        <Summary className="text-caption text-muted">
                          <span className="truncate">
                            {q.from.reply ? 'Reply from ' : 'Message from '}
                            {q.from.from_name || 'another thread'}
                          </span>
                        </Summary>
                        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {peerText(q.text)}
                        </div>
                      </details>
                    ) : queueEdit?.id === q.request_id ? (
                      <>
                        <Textarea
                          // eslint-disable-next-line jsx-a11y/no-autofocus -- The owner just pressed Edit on this row.
                          autoFocus
                          rows={2}
                          aria-label="Edit waiting message"
                          value={queueEdit.text}
                          readOnly={!!busy}
                          onChange={(e) => setQueueEdit({ id: q.request_id, text: e.target.value })}
                        />
                        <span className="flex justify-end gap-2">
                          <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setQueueEdit(null)}>
                            Cancel edit
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={busy === 'queue-edit'}
                            disabled={
                              !!busy || locked || (!queueEdit.text.trim() && !q.files?.length && !q.attachments?.length)
                            }
                            onClick={() =>
                              void action('queue-edit', async () => {
                                await api.editQueued(session.id, q.request_id, queueEdit.text);
                                setQueueEdit(null);
                              })
                            }
                          >
                            Save
                          </Button>
                        </span>
                      </>
                    ) : (
                      q.text && (
                        <span
                          className={
                            shownQueue.length > 1 ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'truncate'
                          }
                          title={q.text}
                        >
                          <QueuedText text={q.text} />
                        </span>
                      )
                    )}
                    {q.settings && !q.from && (
                      <span className="text-caption text-muted">
                        {modelName(meta, session.provider, q.settings.model)} · {effortLabel(q.settings.effort)} effort
                        · {sizeWords(q.settings.context_size)}
                      </span>
                    )}
                    <QueuedExtras files={q.files} attachments={q.attachments} />
                  </div>
                  {ownQueued(q) && queueEdit?.id !== q.request_id && (
                    <Button
                      size="icon-sm"
                      variant="subtle"
                      className="text-muted"
                      aria-label={`Edit waiting message: ${queuedLabel(q)}`}
                      disabled={!!busy || locked}
                      onClick={() => setQueueEdit({ id: q.request_id, text: q.text })}
                    >
                      <Pencil />
                    </Button>
                  )}
                  <Button
                    size="icon-sm"
                    variant="subtle"
                    className={REMOVE}
                    aria-label={`Cancel waiting message: ${queuedLabel(q)}`}
                    disabled={!!busy || locked}
                    onClick={() => discard.ask({ kind: 'one', id: q.request_id, text: q.text, label: queuedLabel(q) })}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ol>
          </QueueStrip>
        </Collapse>
      )}
      {(discard.target || discard.props.open) && (
        <AlertDialog
          {...discard.props}
          title={describeDiscard()}
          description={describeDiscardLoss()}
          confirmLabel={discard.target?.kind === 'all' ? 'Clear all' : 'Cancel message'}
          cancelLabel="Keep"
          onConfirm={confirmDiscard}
        >
          {discard.target?.kind === 'one' && (
            <p
              className="mt-3 line-clamp-3 rounded-sm bg-sunken px-3 py-2 text-ui text-ink"
              title={discard.target.label}
            >
              {discard.target.label}
            </p>
          )}
        </AlertDialog>
      )}
    </>
  );
}

function QueueStrip({
  count,
  editing,
  controls,
  children,
}: Readonly<{ count: number; editing: boolean; controls: ReactNode; children: ReactNode }>) {
  const row = 'flex items-center gap-2 px-3.5 py-1.5 text-caption text-muted';
  const label = (
    <>
      <ListEnd aria-hidden="true" className="size-3.5" />
      <span className="tabular-nums">{count} waiting</span>
      <ChevronDown
        aria-hidden="true"
        className="size-3.5 group-open/queue:rotate-180 group-aria-expanded/queue:rotate-180"
      />
    </>
  );
  if (count === 1) {
    return (
      <details className="group/queue" open>
        <summary className={cn(row, 'list-none select-none [&::-webkit-details-marker]:hidden')}>
          <span className="flex items-center gap-1.5 font-medium text-warning">{label}</span>
          {controls}
        </summary>
        <div className="px-3.5">{children}</div>
      </details>
    );
  }
  return (
    <div className={row}>
      {/* If another message arrives during an inline edit, keep the draft visible in the popup. */}
      <Popover.Root defaultOpen={editing}>
        <Popover.Trigger render={<Button size="xs" variant="warning" className="group/queue rounded-full px-2.5" />}>
          {label}
        </Popover.Trigger>
        <Popover.Content className="w-[30rem] max-h-[min(60dvh,var(--available-height))] gap-2">
          <Popover.Title>Queued messages</Popover.Title>
          <div className="-mx-3 overflow-y-auto overscroll-contain px-3 py-1">{children}</div>
        </Popover.Content>
      </Popover.Root>
      {controls}
    </div>
  );
}
