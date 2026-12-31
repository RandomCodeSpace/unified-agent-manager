import { Notice, Step } from '@nodaic/chat';
import { IconButton, useText } from '@nodaic/ui';
import { Brain, Pencil } from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import type { Item } from '../../api';
import { cn } from '../../lib/cn';
import { parseCardPress } from '../../lib/cardPress';
import { useItemText } from '../../lib/growing';
import { duration, endsOf, rerunShown } from '../../lib/transcript';
import { ItemAttachments } from '../Attachments';
import { CardPressChip } from '../CardPressChip';
import { Markdown, PlainText, clockTime } from '../common';
import { BodyNotice, HELD_PREVIEW, useItemBody, useWholeText, type WholeText } from '../Details';
import { InterruptedCard } from '../Handoff';
import { PlanNotice } from '../Plan';
import { ReferenceProse } from '../ReferenceCite';
import { SpecKitNote } from '../SpecKit';
import { splitSpecKit } from '../../lib/specKit';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { SubagentEnds } from './arrivals';
import { KeptCacheCaption } from './captions';
import { CHECK_GATE, CheckGateNote, RESUME_WARNING, ResumeWarning, UamNotes, isUamNotice } from './notes';
import { CodeText } from './question';
import { Copyable, type BranchReply } from './shared';
import { ToolRow } from './toolStep';

/** The user's turn: a bubble with the text as typed, then its uploads. The item carries no list of its `@path` references, so those stay plain text. */
export const UserBubble = memo(function UserBubble({
  item,
  sessionId,
  className,
  asideTurn,
  onEdit,
  editBlocked = '',
}: {
  item: Item;
  sessionId?: string;
  className?: string;
  /** Set while the message's turn has no reply foot: its asides chip goes in this one. */ asideTurn?: string;
  /** Set on a message of the owner's that started a turn: its Edit. */ onEdit?: BranchReply;
  editBlocked?: string;
}) {
  // The CLI's autopilot nudge shows no text of its own: a note (as uam now records it), not an empty message of the owner.
  if (item.delivery === 'autopilot' && !item.text && !item.clipped && !item.attachments?.length)
    return noticeRow({ item, text: 'Autopilot continued.', className });
  // An interrupted card's Run again: the card again, marked as run, in place of the request it sent.
  const rerun = item.clipped ? null : rerunShown(item.text ?? '');
  if (rerun !== null)
    return (
      <InterruptedCard
        data-history-anchor={item.id}
        ranAgain={clockTime(item.time)}
        call={{ text: rerun, waiting: false }}
        className={className}
      />
    );
  // The owner's own words that started a turn: not an old card's button press, and an ID the rewind can name.
  const editable = !!onEdit && item.id.length <= 256 && !parseCardPress(item.text ?? '');
  const edit = editable ? <EditMessage id={item.id} blocked={editBlocked} onEdit={onEdit} /> : undefined;
  return item.clipped ? (
    <ClippedMessage item={item} sessionId={sessionId} className={className} asideTurn={asideTurn} edit={edit} />
  ) : (
    userBubble({ item, text: item.text ?? '', sessionId, className, asideTurn, edit })
  );
});

/** Edit on the owner's own message, in its foot beside copy. It never leaves: when the message cannot be edited now it is dimmed and its tooltip says why (a tap shows it too). */
function EditMessage({ id, blocked, onEdit }: Readonly<{ id: string; blocked: string; onEdit: BranchReply }>) {
  return (
    <Tip label={blocked} disabled={!blocked} openOnClick={!!blocked}>
      <IconButton
        size="tiny"
        tone="neutral"
        label="Edit message"
        disabled={!!blocked}
        reason={blocked}
        onClick={(e) => onEdit(id, e.currentTarget)}
      >
        <Pencil />
      </IconButton>
    </Tip>
  );
}

/** A message row's parts: `text` is the item's, or a clipped item's shown part, with `whole` for its note and copy. Plain functions, so a row costs no extra component. */
interface MessageParts {
  item: Item;
  text: string;
  sessionId?: string;
  streaming?: boolean;
  className?: string;
  whole?: WholeText;
  /** A process note: an ended turn's earlier reply of prose alone. */ note?: boolean;
  asideTurn?: string;
  /** The owner's Edit, in the message's foot. */ edit?: ReactNode;
  /** A receipt whose summary is the reply above it (an older uam sends both): no fold repeats it. */ replied?: boolean;
}

const ACCEPTED_STEER = 'Accepted: sent to the agent, delivery not confirmed yet';

function userBubble({ item, text, sessionId, className, whole, asideTurn, edit }: MessageParts) {
  const attachments = item.attachments ?? [];
  const chips = attachments.length > 0 && !!sessionId;
  // An old card's button press copies as the text that the model got, and shows as what was pressed.
  const press = parseCardPress(text);
  const spec = splitSpecKit(text);
  const shown = spec ? spec.own : text;
  // The provider accepted a steer, or did not take it: a delivered one is a normal message.
  const steer = {
    accepted: { state: 'sending', stateLabel: ACCEPTED_STEER, title: ACCEPTED_STEER },
    not_delivered: { state: 'failed', stateLabel: 'Not delivered' },
  } as const;
  return (
    <Copyable
      own={{
        // The rail finds it by its id; a subagent's view can stand over the conversation with the same items.
        id: item.agent_id ? undefined : `item-${item.id}`,
        'data-history-anchor': item.id,
        author: item.delivery === 'autopilot' ? 'Autopilot' : undefined,
        ...steer[item.steer_status as keyof typeof steer],
      }}
      text={text}
      read={whole?.status === 'whole' ? undefined : whole?.read}
      label="Copy message"
      at={item.time}
      className={className}
      asideTurn={asideTurn}
      action={edit}
    >
      {press ? (
        <CardPressChip press={press} />
      ) : text || whole ? (
        <>
          {shown &&
            (whole?.status === 'whole' ? (
              plainText(shown)
            ) : (
              <Markdown size="reading" text={shown} breaks tally={false} rich={false} uam />
            ))}
          {spec && <SpecKitNote {...spec} />}
          {whole && <WholeNote whole={whole} />}
        </>
      ) : (
        // A message of only file references, which the item does not list: say so rather than draw an empty bubble.
        !chips && 'No text'
      )}
      {/* After the words, as the owner wrote them: the text says what the files are for. */}
      {chips && (
        <div className="flex flex-col items-start gap-2 pt-2">
          <ItemAttachments sessionId={sessionId} attachments={attachments} />
        </div>
      )}
    </Copyable>
  );
}

/** The agent's words. While they grow, only this part draws again. */
function Reply({ item, ...parts }: Readonly<Omit<MessageParts, 'text' | 'whole'>>) {
  const { text } = useText(useItemText(item));
  return assistantMessage({ item, text, ...parts });
}

function assistantMessage({ item, text, sessionId, streaming = false, className, whole, note }: MessageParts) {
  // A reply has no foot: the turn's end line copies the reply that ends the turn, and any reply copies from its right-click menu.
  return (
    <Copyable
      text={text}
      read={whole?.status === 'whole' ? undefined : whole?.read}
      label="Copy message"
      foot={false}
      className={className}
    >
      <div data-history-anchor={item.id} data-reply-text="" data-note={note ? '' : undefined} className="min-w-0">
        {/* A reply that ends its turn: each number it cites opens the turn's references (`sessionId` is given only then). */}
        <ReferenceProse sessionId={sessionId} reply={item}>
          {whole?.status === 'whole' ? (
            plainText(text)
          ) : (
            <Markdown size="reading" quiet={note} text={text} streaming={streaming} uam />
          )}
        </ReferenceProse>
        {whole && <WholeNote whole={whole} />}
      </div>
    </Copyable>
  );
}

/** The summary a completion receipt of older uam also wrote into its line, as a code span (completion.go's fence never occurs inside it). */
const LINE_SUMMARY = / · Summary: (`+) [\s\S]*? \1(?= · |$)/;
/** An accepted completion receipt's line names who decided: the agent said it is done, so Autopilot stopped. */
const ACCEPTED = /^Completion accepted\b/;
const ACCEPTED_WORDS = 'Autopilot stopped: the agent said it is done';

function noticeRow({ item, text, className, whole, replied }: MessageParts) {
  // A completion receipt's summary is the agent's Markdown, whole: folded under the line, not in it.
  const summary = replied ? undefined : item.completion?.summary;
  const kept = item.completion?.summary ? text.replace(LINE_SUMMARY, '') : text;
  const line = item.completion?.decision === 'accepted' ? kept.replace(ACCEPTED, ACCEPTED_WORDS) : kept;
  if (!summary)
    return (
      <Notice className={className}>
        {whole?.status === 'whole' ? plainText(line) : <Markdown quiet text={line} uam />}
        {whole && <WholeNote whole={whole} />}
      </Notice>
    );
  return (
    <div className={cn('flex flex-col', className)}>
      {/* The line is a button, so it has no links and no other button. The summary is parsed and mounted only while open:
          it may be long, and most stay shut. */}
      <Notice detail={() => <Markdown text={summary} uam />}>
        <CodeText text={line} />
      </Notice>
      {whole && <WholeNote whole={whole} />}
    </div>
  );
}

/** A clipped message's whole text, plain: as Markdown, megabytes of it would hold the page for seconds. Its file references still link. */
const plainText = (text: string) => <PlainText text={text} />;

/** A message the service holds shortened (`clipped`, a text over its memory bound): the part held, then the way to the whole text, read only on request. */
function ClippedMessage(props: Readonly<Omit<MessageParts, 'text' | 'whole'>>) {
  const whole = useWholeText(props.item);
  const parts = { ...props, text: whole.text, whole };
  if (props.item.kind === 'user') return userBubble(parts);
  if (props.item.kind === 'notice') return noticeRow(parts);
  return assistantMessage(parts);
}

function WholeNote({ whole }: Readonly<{ whole: WholeText }>) {
  if (whole.status === 'whole') return null;
  if (whole.status === 'loading')
    return (
      <p role="status" className="text-caption text-muted">
        Loading the full message…
      </p>
    );
  if (whole.status === 'error')
    return (
      <p role="alert" className="text-caption text-error">
        {whole.error}{' '}
        <Button variant="link" onClick={whole.show}>
          Retry
        </Button>
      </p>
    );
  return (
    <p className="text-caption text-muted">
      Shortened here to save memory.{' '}
      <Button variant="link" onClick={whole.show}>
        Show full message
      </Button>
    </p>
  );
}

/** One non-user item. Everything from the provider is markdown, rendered without raw HTML, also while it streams. */
export const Turn = memo(function Turn({
  item,
  sessionId,
  planVersion,
  planAvailable,
  streaming,
  endedAt,
  className,
  note,
  ends = false,
  replied,
}: {
  /** A receipt whose summary is the reply above it. */ replied?: boolean;
  /** Drawn as a process note (DESIGN.md process notes). */ note?: boolean;
  /** The reply ends its turn: its cited references open the turn's ledger. */ ends?: boolean;
  item: Item;
  sessionId?: string;
  planVersion?: number;
  planAvailable?: boolean;
  streaming: boolean;
  endedAt?: string;
  className?: string;
}) {
  if (item.subagent_end) return <SubagentEnds items={endsOf(item)} row={{ className }} />;
  if (item.kept_cache) return <KeptCacheCaption notes={endsOf(item)} row={{ className }} />;
  switch (item.kind) {
    case 'user':
      return <UserBubble item={item} sessionId={sessionId} className={className} />;
    case 'assistant':
    case 'notice':
      if (item.kind === 'notice' && item.plan)
        return (
          <PlanNotice
            item={item}
            sessionId={sessionId}
            planVersion={planVersion}
            draftAvailable={planAvailable}
            className={className}
          />
        );
      // A reply streaming past what a held one shows is shown as one: parsing all of it again per delta freezes the page.
      if (item.clipped || (streaming && (item.text?.length ?? 0) > HELD_PREVIEW))
        return (
          <ClippedMessage
            item={item}
            sessionId={ends ? sessionId : undefined}
            streaming={streaming}
            className={className}
            note={note}
            replied={replied}
          />
        );
      if (isUamNotice(item)) return <UamNotes text={item.text ?? ''} row={{ className }} />;
      if (item.kind === 'notice' && CHECK_GATE.test(item.text ?? ''))
        return <CheckGateNote text={item.text ?? ''} row={{ className }} />;
      if (item.kind === 'notice' && RESUME_WARNING.test(item.text ?? ''))
        return <ResumeWarning text={item.text ?? ''} row={{ className }} />;
      return item.kind === 'assistant' ? (
        <Reply
          item={item}
          sessionId={ends ? sessionId : undefined}
          streaming={streaming}
          className={className}
          note={note}
        />
      ) : (
        noticeRow({ item, text: item.text ?? '', className, replied })
      );
    case 'reasoning':
      return <Thinking item={item} streaming={streaming} endedAt={endedAt} className={className} />;
    case 'tool':
      return <ToolRow item={item} live={false} sessionId={sessionId} />;
    default:
      return null;
  }
});

const THINKING_KEY = 'uam.thinking:';

/**
 * Whether a thought is open, and its toggle: the choice is remembered per item in session storage, so it lasts
 * through a reload and a Thread switch in this tab. The Thinking row and the Steps list's Thought row share it.
 */
export function useThinkingOpen(item: Pick<Item, 'id' | 'agent_id'>): readonly [boolean, () => void] {
  const key = THINKING_KEY + (item.agent_id ? `${item.agent_id}:` : '') + item.id;
  const [expanded, setExpanded] = useState(() => {
    try {
      return sessionStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    try {
      sessionStorage.setItem(key, next ? '1' : '0');
    } catch {
      // Storage off or full: the choice lasts until the row unmounts.
    }
  };
  return [expanded, toggle] as const;
}

/** The line's words: "Thinking…" while it streams, the time it took once known, else just that it thought. */
function thinkingLabel(streaming: boolean, took: string | null | undefined): string {
  if (streaming) return 'Thinking…';
  return took ? `Thought for ${took}` : 'Thought';
}

/** The words of an open thought. `own`: its body came apart from the item, so the page's texts do not have it. */
export function ThoughtText({ item, own, streaming }: Readonly<{ item: Item; own: boolean; streaming: boolean }>) {
  const growing = useItemText(item);
  const { text } = useText(own ? (item.text ?? '') : growing);
  return (
    <Copyable text={text} label="Copy thinking">
      <Markdown text={text} quiet streaming={streaming} uam />
    </Copyable>
  );
}

/**
 * A reasoning item in the conversation: one line, "Thinking…" while it streams and "Thought for 12s" once the next item's
 * timestamp is known, which opens the text. Nothing of the text shows while it is closed, so streaming never resizes the
 * line. The choice is remembered per item for the browser session.
 */
export function Thinking({
  item,
  streaming,
  endedAt,
  className,
}: Readonly<{ item: Item; streaming: boolean; endedAt?: string; className?: string }>) {
  const [open, toggle] = useThinkingOpen(item);
  const { item: full, body, attach, retry } = useItemBody(item, open);
  return (
    <Step
      ref={attach}
      className={className}
      state={streaming ? 'running' : 'done'}
      icon={<Brain aria-hidden="true" />}
      title={thinkingLabel(streaming, endedAt ? duration(item.time, endedAt) : null)}
      open={open}
      onOpenChange={toggle}
      detail={() => (
        <>
          <BodyNotice body={body} retry={retry} />
          {full && <ThoughtText item={full} own={!!body} streaming={streaming} />}
        </>
      )}
    />
  );
}
