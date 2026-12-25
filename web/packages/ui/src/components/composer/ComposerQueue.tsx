import { ChevronDown, ListEnd, Pencil, X } from 'lucide-react';
import { memo, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { LIVE, modelName, type Meta, type QueuedPrompt, type SessionDetail } from '../../api';
import { isConstitution, splitSpecKit } from '../../lib/specKit';
import { effortLabel } from '../../lib/composer';
import { waitingWhy } from '../../lib/tasks';
import { peerText } from '../../lib/transcript';
import { QueuedExtras } from '../Attachments';
import { Summary, useApp } from '../common';
import { Button } from '../ui/button';
import { Collapse, usePresence } from '../ui/collapse';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Popover } from '../ui/popover';
import { Textarea } from '../ui/textarea';
import { Tip } from '../ui/tooltip';
import { ownQueued, queuedFrom, queuedLabel, queuedWords, sizeWords } from './shared';
import { TokenNote } from './TokenNote';
import { QueuedText } from './UamMentions';
import { takeOutOf, useTokenNames } from './useTokens';

/** Such a message waits for the owner: sending it again may repeat it. */
const UNCHECKED = 'UAM could not check if this message arrived.';
const UNCHECKED_LATER = 'UAM could not check if a later message arrived.';

/** Why the owner's waiting message cannot join the running turn; '' when it can. The service refuses it the same way. */
function sendNowOff(session: SessionDetail, q: QueuedPrompt): string {
  if (session.budget?.reached) return 'The budget is reached.';
  if (q.compact_first) return 'It waits for the compaction.';
  if (q.spec_kit || splitSpecKit(q.text) || isConstitution(q.text)) return 'It starts a turn of its own.';
  const other = [
    q.settings && q.settings.model !== session.model && 'model',
    q.settings && q.settings.effort !== (session.effort ?? '') && 'effort',
    q.settings && (q.settings.context_size || 'default') !== (session.context_size || 'default') && 'context size',
  ].filter(Boolean);
  return other.length ? `It has another ${other.join(' and ')} than the running turn, so it goes after it.` : '';
}

/** Send now on the owner's own waiting message, while a turn runs. One that cannot go now is dimmed, and its tooltip says why (a tap shows it too). */
function SendNow({
  off,
  name,
  disabled,
  onSend,
}: Readonly<{ off: string; name: string; disabled: boolean; onSend: () => void }>) {
  return (
    <Tip label={off || 'Gives it to the running turn'} openOnClick={!!off}>
      <Button
        size="xs"
        variant="subtle"
        className="shrink-0"
        aria-label={`Send now: ${name}${off && `. ${off}`}`}
        aria-disabled={off ? true : undefined}
        disabled={disabled}
        onClick={() => !off && onSend()}
      >
        Send now
      </Button>
    </Tip>
  );
}

/** A waiting message's words, edited where it waits: its place, files and settings stay. */
function QueuedEdit({
  q,
  text,
  busy,
  locked,
  onText,
  onCancel,
  onSave,
}: Readonly<{
  q: QueuedPrompt;
  text: string;
  busy: string | null;
  locked: boolean;
  onText: (text: string) => void;
  onCancel: () => void;
  onSave: () => void;
}>) {
  const field = useRef<HTMLTextAreaElement>(null);
  const tokens = useTokenNames(text);
  const cannotSave = !!busy || locked || (!text.trim() && !q.files?.length && !q.attachments?.length);
  return (
    <>
      {tokens && (
        <TokenNote
          names={tokens}
          text="message"
          warning="The agent and the model can read it, and it stays in the history."
          send="Save anyway"
          busy={!!busy}
          cannotSend={cannotSave}
          onTakeOut={() => field.current && takeOutOf(field.current, onText)}
          onSend={onSave}
        />
      )}
      <Textarea
        ref={field}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- The owner just pressed Edit on this row.
        autoFocus
        rows={2}
        aria-label="Edit waiting message"
        data-draft={text === queuedWords(q) ? undefined : ''}
        value={text}
        readOnly={!!busy}
        onChange={(e) => onText(e.target.value)}
      />
      <span className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={!!busy} onClick={onCancel}>
          Cancel edit
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={busy === 'queue-edit'}
          disabled={cannotSave || !!tokens}
          onClick={onSave}
        >
          Save
        </Button>
      </span>
    </>
  );
}

/** Memoized: a keystroke changes nothing of the queue. */
export const ComposerQueue = memo(ComposerQueueView);

function ComposerQueueView({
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
  const { openAccount } = useApp();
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
  // The pause does not hold a message that waits to start before the rest of its queue.
  const waiting = session.waiting?.retry ? undefined : session.waiting;
  const paused = !!session.queue_paused && !waiting;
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
            first={shownQueue[0] ? queuedLabel(shownQueue[0]) : ''}
            note={
              shownQueue.some((q) => q.unchecked) ? (
                <span className="text-warning">{shownQueue[0].unchecked ? UNCHECKED : UNCHECKED_LATER}</span>
              ) : (
                waiting && waitingWhy(waiting)
              )
            }
            editing={!!queueEdit}
            controls={
              <>
                {/* After this turn goes without saying; a pause, a worktree's setup or a compaction first does not. */}
                {(paused || session.setup_started_at || shownQueue[0]?.compact_first) && (
                  <span className="shrink-0">
                    {paused ? 'Paused' : session.setup_started_at ? 'Sent after the setup' : 'Sent after compacting'}
                  </span>
                )}
                {waiting?.reason === 'account' && openAccount && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-6"
                    onClick={() => openAccount(session.provider || 'copilot')}
                  >
                    Sign in
                  </Button>
                )}
                {waiting && waiting.reason !== 'account' && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-6"
                    disabled={!!busy || locked}
                    onClick={() => void action('queue', () => api.steerQueued(session.id, shownQueue[0].request_id))}
                  >
                    Start now
                  </Button>
                )}
                {paused && (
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
                  className="h-6"
                  disabled={!!busy || locked}
                  onClick={() => discard.ask({ kind: 'all', count: shownQueue.length })}
                >
                  Clear
                </Button>
              </>
            }
          >
            <ol aria-label="Queued messages" className="flex flex-col gap-3 pb-1 pointer-coarse:gap-0">
              {shownQueue.map((q, i) => (
                <li
                  key={q.request_id}
                  className="flex items-start gap-2 text-ui text-body pointer-coarse:gap-5 pointer-coarse:py-2.5"
                >
                  <span className="mt-0.5 w-4 shrink-0 text-right text-caption tabular-nums text-muted">{i + 1}</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {q.from ? (
                      <details>
                        <Summary className="text-caption text-muted">
                          <span className="truncate">{queuedFrom(q.from)}</span>
                        </Summary>
                        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {peerText(q.text)}
                        </div>
                      </details>
                    ) : queueEdit?.id === q.request_id ? (
                      <QueuedEdit
                        q={q}
                        text={queueEdit.text}
                        busy={busy}
                        locked={locked}
                        onText={(text) => setQueueEdit({ id: q.request_id, text })}
                        onCancel={() => setQueueEdit(null)}
                        onSave={() =>
                          void action('queue-edit', async () => {
                            await api.editQueued(session.id, q.request_id, queueEdit.text);
                            setQueueEdit(null);
                          })
                        }
                      />
                    ) : (
                      q.text && (
                        <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                          <QueuedText text={queuedWords(q)} />
                        </span>
                      )
                    )}
                    {q.unchecked && <span className="text-caption text-warning">{UNCHECKED}</span>}
                    {q.settings && !q.from && (
                      <span className="text-caption text-muted">
                        {modelName(meta, session.provider, q.settings.model)} · {effortLabel(q.settings.effort)} effort
                        · {sizeWords(q.settings.context_size)}
                      </span>
                    )}
                    <QueuedExtras files={q.files} attachments={q.attachments} />
                  </div>
                  {!q.from &&
                    !q.request_id.startsWith('uam-') &&
                    queueEdit?.id !== q.request_id &&
                    LIVE.includes(session.state) &&
                    session.state !== 'starting' && (
                      <SendNow
                        off={sendNowOff(session, q)}
                        name={queuedLabel(q)}
                        disabled={!!busy || locked}
                        onSend={() => void action('queue', () => api.steerQueued(session.id, q.request_id))}
                      />
                    )}
                  {ownQueued(q) && queueEdit?.id !== q.request_id && (
                    <Button
                      size="icon-sm"
                      variant="subtle"
                      className="text-muted"
                      aria-label={`Edit waiting message: ${queuedLabel(q)}`}
                      disabled={!!busy || locked}
                      onClick={() => setQueueEdit({ id: q.request_id, text: queuedWords(q) })}
                    >
                      <Pencil />
                    </Button>
                  )}
                  <Button
                    size="icon-sm"
                    variant="subtle"
                    className="text-muted"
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

/**
 * The queue as one line on the composer's surface: the first waiting message and how many wait. The count opens the
 * list, where each message can be edited or cancelled. On a coarse pointer the line keeps the room its 44px buttons
 * need free of the text field under it. A note on the first message follows below the line.
 */
function QueueStrip({
  count,
  first,
  note,
  editing,
  controls,
  children,
}: Readonly<{
  count: number;
  first: string;
  note: ReactNode;
  editing: boolean;
  controls: ReactNode;
  children: ReactNode;
}>) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 px-3.5 pt-2 text-caption text-muted pointer-coarse:pb-2.5">
        <ListEnd aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-body" title={first}>
          {first}
        </span>
        {/* If another message arrives during an inline edit, keep the draft visible in the popup. */}
        <Popover.Root defaultOpen={editing}>
          <Popover.Trigger
            render={
              <Button
                size="xs"
                variant="subtle"
                className="group/queue shrink-0 font-medium text-warning tabular-nums"
              />
            }
          >
            {count} waiting
            <ChevronDown aria-hidden="true" className="size-3.5 group-aria-expanded/queue:rotate-180" />
          </Popover.Trigger>
          <Popover.Content className="w-[30rem] max-h-[min(60dvh,var(--available-height))] gap-2">
            <Popover.Title>Queued messages</Popover.Title>
            <div className="-mx-3 overflow-y-auto overscroll-contain px-3 py-1">{children}</div>
          </Popover.Content>
        </Popover.Root>
        {controls}
      </div>
      {note && <p className="px-3.5 pt-0.5 text-caption text-muted [overflow-wrap:anywhere]">{note}</p>}
    </>
  );
}
