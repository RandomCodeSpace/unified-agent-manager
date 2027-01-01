import { Card, ConfirmDialog, Disclosure, Popover } from '@nodaic/ui';
import { ChevronDown, ListEnd, Pencil, X } from 'lucide-react';
import { memo, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { LIVE, modelName, type Meta, type QueuedPrompt, type SessionDetail } from '../../api';
import { isConstitution, splitSpecKit } from '../../lib/specKit';
import { effortLabel } from '../../lib/composer';
import { usePage } from '../../lib/page';
import { readTags, writeTags } from '../../lib/threadTags';
import { sameData } from '../../lib/sameProps';
import { waitingWhy } from '../../lib/tasks';
import { peerText } from '../../lib/transcript';
import { QueuedExtras } from '../Attachments';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { Collapse, usePresence } from '../ui/collapse';
import { useConfirm } from '../ui/confirm';
import { Textarea } from '../ui/textarea';
import { Tip } from '../ui/tooltip';
import { ownQueued, queuedFrom, queuedLabel, queuedWords, sizeWords } from './shared';
import { TokenNote } from './TokenNote';
import { QueuedText } from './QueuedText';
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
        data-draft={text === readTags(queuedWords(q)).text ? undefined : ''}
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
    { kind: 'one'; id: string; text: string; label: string } | { kind: 'all'; messages: QueuedPrompt[] }
  >();
  /** The queue that was another one at the press than in the question: nothing was cleared, and its line says so. */
  const [changed, setChanged] = useState<QueuedPrompt[] | null>(null);
  function confirmDiscard() {
    const d = discard.target;
    if (!d) return;
    discard.close();
    if (d.kind === 'all' && !sameData(d.messages, queue)) return setChanged(queue);
    void action('queue', () =>
      d.kind === 'one' ? api.cancelQueued(session.id, d.id) : api.queueAction(session.id, 'clear'),
    );
  }
  // The queue strip opens and closes through the shared height collapse: it stays mounted through its
  // exit, showing the last queue, and a strip present when the composer mounts (a Task switch) does not grow in.
  const queueStrip = usePresence(queue.length > 0);
  const [shownQueue, setShownQueue] = useState(queue);
  if (queue.length > 0 && queue !== shownQueue) setShownQueue(queue);
  const hasPeer = shownQueue.some((q) => q.from);
  const sessions = usePage((s) => (hasPeer ? s.sessions : undefined));
  const lookup = (id: string) => sessions?.find((s) => s.id === id);
  // The pause does not hold a message that waits to start before the rest of its queue.
  const waiting = session.waiting?.retry ? undefined : session.waiting;
  const paused = !!session.queue_paused && !waiting;
  // One waiting message's text, edited in its row; it ends when the message leaves the queue.
  const [queueEdit, setQueueEdit] = useState<{ id: string; text: string } | null>(null);
  if (queueEdit && !queue.some((q) => q.request_id === queueEdit.id)) setQueueEdit(null);
  /** The confirmation for a discard: the one prompt, or the whole queue. */
  function describeDiscard(): string {
    if (discard.target?.kind !== 'all') return 'Cancel this waiting message?';
    return discard.target.messages.length === 1
      ? 'Clear the waiting message?'
      : `Clear ${discard.target.messages.length} waiting messages?`;
  }
  /** What cancelling loses: the text, or for a prompt of only attachments or files, just its sending. */
  function describeDiscardLoss(): string {
    if (discard.target?.kind === 'all') return 'Their text is not kept; nothing else changes.';
    return discard.target?.text
      ? 'Its text is not kept; nothing else changes.'
      : 'It will not be sent; nothing else changes.';
  }

  /** The question before a discard. For one message it is a part of the list, so the list stays open under it. */
  const question = (discard.target || discard.props.open) && (
    <ConfirmDialog
      {...discard.props}
      title={describeDiscard()}
      description={describeDiscardLoss()}
      confirmLabel={discard.target?.kind === 'all' ? 'Clear all' : 'Cancel message'}
      variant="danger"
      cancelLabel="Keep"
      onConfirm={confirmDiscard}
    >
      {discard.target?.kind === 'one' && (
        <Card>
          <p className="line-clamp-3" title={discard.target.label}>
            {discard.target.label}
          </p>
        </Card>
      )}
    </ConfirmDialog>
  );

  return (
    <>
      {!subagent && queueStrip.mounted && (
        <Collapse open={queue.length > 0} onClosed={queueStrip.onClosed}>
          <QueueStrip
            count={shownQueue.length}
            first={shownQueue[0] ? queuedLabel(shownQueue[0], lookup) : ''}
            note={
              changed && sameData(changed, shownQueue) ? (
                <span role="alert" className="text-warning">
                  The queue changed, so nothing was cleared. Look again.
                </span>
              ) : shownQueue.some((q) => q.unchecked) ? (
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

                    onClick={() => openAccount(session.provider || 'copilot')}
                  >
                    Sign in
                  </Button>
                )}
                {waiting && waiting.reason !== 'account' && (
                  <Button
                    size="sm"
                    variant="secondary"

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

                    disabled={!!busy || locked}
                    onClick={() => void action('queue', () => api.queueAction(session.id, 'resume'))}
                  >
                    Resume
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="subtle"

                  disabled={!!busy || locked}
                  onClick={() => {
                    setChanged(null);
                    discard.ask({ kind: 'all', messages: shownQueue });
                  }}
                >
                  Clear
                </Button>
              </>
            }
          >
            <ol aria-label="Queued messages" className="@container/queue flex flex-col gap-3 pb-1 pointer-coarse:gap-0">
              {shownQueue.map((q, i) => (
                <li
                  key={q.request_id}
                  className="grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-2 text-ui text-body @max-[26rem]/queue:grid-cols-[1rem_minmax(0,1fr)] pointer-coarse:py-2.5"
                >
                  <span className="mt-0.5 w-4 shrink-0 text-right text-caption tabular-nums text-muted">{i + 1}</span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {q.from ? (
                      <Disclosure
                        summary={<span className="text-caption text-muted">{queuedFrom(q.from, lookup)}</span>}
                      >
                        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {peerText(q.text)}
                        </div>
                      </Disclosure>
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
                            const tags = new Map(readTags(queuedWords(q)).tags);
                            await api.editQueued(session.id, q.request_id, writeTags(queueEdit.text, tags));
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
                  <div className="flex items-center gap-2 @max-[26rem]/queue:col-start-2 @max-[26rem]/queue:justify-end pointer-coarse:gap-5">
                    {!q.from &&
                      !q.request_id.startsWith('uam-') &&
                      queueEdit?.id !== q.request_id &&
                      LIVE.includes(session.state) &&
                      session.state !== 'starting' && (
                        <SendNow
                          off={sendNowOff(session, q)}
                          name={queuedLabel(q, lookup)}
                          disabled={!!busy || locked}
                          onSend={() => void action('queue', () => api.steerQueued(session.id, q.request_id))}
                        />
                      )}
                    {ownQueued(q) && queueEdit?.id !== q.request_id && (
                      <Button
                        size="icon-sm"
                        variant="subtle"
                        tone="neutral"
                        aria-label={`Edit waiting message: ${queuedLabel(q, lookup)}`}
                        disabled={!!busy || locked || !!queueEdit}
                        onClick={() => setQueueEdit({ id: q.request_id, text: readTags(queuedWords(q)).text })}
                      >
                        <Pencil />
                      </Button>
                    )}
                    <Button
                      size="icon-sm"
                      variant="subtle"
                      tone="neutral"
                      aria-label={`Cancel waiting message: ${queuedLabel(q, lookup)}`}
                      disabled={!!busy || locked}
                      onClick={() =>
                        discard.ask({ kind: 'one', id: q.request_id, text: q.text, label: queuedLabel(q, lookup) })
                      }
                    >
                      <X />
                    </Button>
                  </div>
                </li>
              ))}
            </ol>
            {discard.target?.kind === 'one' && question}
          </QueueStrip>
        </Collapse>
      )}
      {discard.target?.kind !== 'one' && question}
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
  // If another message arrives during an inline edit, keep the draft visible in the popup.
  return (
    <>
      <div className="flex min-w-0 items-center gap-2 text-caption text-muted pointer-coarse:min-h-11">
        <ListEnd aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-body" title={first}>
          {first}
        </span>
        <Popover
          defaultOpen={editing}
          side="top"
          align="end"
          className="w-[30rem] max-w-[30rem]"
          title="Queued messages"
          trigger={
            <Button size="xs" variant="subtle" className="group/queue shrink-0 tabular-nums" tone="warning">
              {count} waiting
              <ChevronDown aria-hidden="true" className="size-3.5 group-aria-expanded/queue:rotate-180" />
            </Button>
          }
        >
          {children}
        </Popover>
        {controls}
      </div>
      {note && <p className="pt-0.5 text-caption text-muted [overflow-wrap:anywhere]">{note}</p>}
    </>
  );
}
