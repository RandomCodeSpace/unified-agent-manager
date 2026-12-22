import { ChevronRight, FastForward, Pencil, Sparkles } from 'lucide-react';
import { memo, useContext, useState, type ReactNode } from 'react';
import type { Item, TurnPeer, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import type { Stamp } from '../../lib/receipts';
import { issueStart, specCommand, splitAgentLines, stepWord } from '../../lib/spec';
import { parseActionLine } from '../../lib/surface';
import { duration, peerText, rerunShown } from '../../lib/transcript';
import { ItemAttachments } from '../Attachments';
import { Markdown, PlainText, Summary, clockTime } from '../common';
import { BodyNotice, HELD_PREVIEW, useItemBody, useWholeText, type WholeText } from '../Details';
import { PlanNotice } from '../Plan';
import { Receipts } from '../Receipts';
import { ReferenceProse } from '../ReferenceCite';
import { IssueStartMessage, SpecAgentLines, SpecMessageBadge } from '../spec/SpecRow';
import { SurfaceActionChip } from '../SurfaceActionChip';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { Tip } from '../ui/tooltip';
import { CHECK_GATE, CheckGateNote, RESUME_WARNING, ResumeWarning, UAM_NOTES, UamNotes } from './childThread';
import { Copyable, SignOffSlotRef, type BranchReply } from './shared';
import { ToolRow } from './tools';
import { uamText } from '../ui/uam';

/** The user's turn: a bubble with the text as typed, then its uploads. The item carries no list of its `@path` references, so those stay plain text. */
export const UserBubble = memo(function UserBubble({
  item,
  sessionId,
  className,
  asideTurn,
  peer,
  onEdit,
  editBlocked = '',
  specAuto,
}: {
  item: Item;
  sessionId?: string;
  className?: string;
  /** Set while the message's turn has no reply foot: its asides chip goes in this one. */ asideTurn?: string;
  /** Set when another Thread's message, or the reply to this Thread's, started the turn. */ peer?: TurnPeer;
  /** Set on a message of the owner's that started a turn: its Edit. */ onEdit?: BranchReply;
  editBlocked?: string;
  /** Set when UAM sent this spec step by itself: the line under it says why. */ specAuto?: TurnTiming['spec_auto'];
}) {
  // The CLI's autopilot nudge shows no text of its own: a note (as uam now records it), not an empty message of the owner.
  if (item.delivery === 'autopilot' && !item.text && !item.clipped && !item.attachments?.length)
    return noticeRow({ item, text: 'Autopilot continued.', className });
  if (peer) return <PeerActivity peer={peer} item={item} className={className} asideTurn={asideTurn} />;
  // An interrupted card's Run again: the card again, marked as run, in place of the request it sent.
  const rerun = item.clipped ? null : rerunShown(item.text ?? '');
  if (rerun !== null) return <RanAgain id={item.id} at={item.time} call={rerun} className={className} />;
  // The owner's own words that started a turn: not a card's Button press, and an ID the rewind can name.
  const edit =
    onEdit && item.id.length <= 256 && !parseActionLine(item.text ?? '') ? (
      <EditMessage id={item.id} blocked={editBlocked} onEdit={onEdit} />
    ) : undefined;
  return item.clipped ? (
    <ClippedMessage item={item} sessionId={sessionId} className={className} asideTurn={asideTurn} edit={edit} />
  ) : (
    userBubble({ item, text: item.text ?? '', sessionId, className, asideTurn, edit, specAuto })
  );
});

/** The line under a step UAM sent by itself (mock D): when it was sent, in Allow all, or the Decision model's reason. */
function SpecAutoLine({ auto, text }: Readonly<{ auto: NonNullable<TurnTiming['spec_auto']>; text: string }>) {
  const tool = specCommand(text)?.tool;
  const after = tool ? stepWord(tool, auto.after) : auto.after;
  return (
    <p
      data-spec-sent=""
      className="flex max-w-[min(88%,720px)] items-start justify-end gap-1.5 text-right text-caption text-muted"
    >
      {auto.mode === 'yolo' ? (
        <FastForward aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-activity" />
      ) : (
        <Sparkles aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-activity" />
      )}
      <span>
        {uamText(
          auto.ask
            ? `Sent by UAM · ${auto.reason ?? `${after} left tasks open`}`
            : auto.mode === 'yolo'
              ? `Sent by UAM when ${after} ended · Allow all`
              : `Sent by UAM · Decision model: ${(auto.reason || 'nothing was left for you').replace(/\.$/, '')}.`,
        )}
      </span>
    </p>
  );
}

/** A Run again request the owner sent from an interrupted card, shown as that card with when it ran again. */
function RanAgain({ id, at, call, className }: Readonly<{ id: string; at: string; call: string; className?: string }>) {
  return (
    <section
      aria-label="Interrupted, ran again"
      data-history-anchor={id}
      className={cn(
        'flex w-fit min-w-0 max-w-full flex-col gap-2 rounded-md bg-tint-well px-4 py-3 shadow-raised',
        className,
      )}
    >
      <h3 className="text-eyebrow uppercase text-muted">
        Interrupted · <span className="text-accent">Ran again {clockTime(at)}</span>
      </h3>
      <code className="block truncate rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink" title={call}>
        {call}
      </code>
    </section>
  );
}

/** Edit on the owner's own message, in its foot beside copy. It never leaves: when the message cannot be edited now it is dimmed and its tooltip says why (a tap shows it too). */
function EditMessage({ id, blocked, onEdit }: Readonly<{ id: string; blocked: string; onEdit: BranchReply }>) {
  const label = blocked ? `Edit message. ${blocked}` : 'Edit message';
  return (
    <Tip label={blocked} disabled={!blocked} openOnClick={!!blocked}>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={label}
        aria-disabled={blocked ? true : undefined}
        className="text-faint transition-colors duration-100 not-aria-disabled:hover:text-ink focus-visible:text-ink @xl:w-14 @xl:gap-1 @xl:text-stamp"
        onClick={(e) => {
          if (!blocked) onEdit(id, e.currentTarget);
        }}
      >
        <Pencil />
        <span aria-hidden="true" className="hidden @xl:inline">
          Edit
        </span>
      </Button>
    </Tip>
  );
}

/** Thread coordination is activity. Keep the sender accessible even while the message is folded. */
function PeerActivity({
  peer,
  item,
  className,
  asideTurn,
}: Readonly<{ peer: TurnPeer; item: Item; className?: string; asideTurn?: string }>) {
  const actions = useTaskActions();
  const [open, setOpen] = useState(false);
  const name = peer.from_name || 'another thread';
  const label = peer.reply ? 'Reply from' : 'Message from';
  const text = peerText(item.text ?? '');
  return (
    <div data-history-anchor={item.id} className={cn('min-w-0 text-caption text-muted', className)}>
      <div className="flex min-h-8 min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${label} ${name}`}
          className="inline-flex shrink-0 items-center gap-1 hover:text-ink pointer-coarse:min-h-11"
          onClick={() => setOpen(!open)}
        >
          <ChevronRight aria-hidden="true" className={cn('size-3.5', open && 'rotate-90')} />
          {label}
        </button>
        <button
          type="button"
          className="min-w-0 truncate text-accent underline decoration-hairline-strong underline-offset-2 hover:text-ink"
          onClick={() => actions.select(peer.from)}
        >
          {name}
        </button>
        {peer.from_project && !peer.reply && <span className="truncate">· {peer.from_project}</span>}
        {item.steer_status === 'not_delivered' && <span className="shrink-0 text-error">Not delivered</span>}
        {item.steer_status === 'accepted' && <span className="shrink-0">Accepted</span>}
        <time dateTime={item.time} className="shrink-0 text-stamp tabular-nums">
          {clockTime(item.time)}
        </time>
      </div>
      {open && (
        <Copyable text={text} label="Copy message" asideTurn={asideTurn} className="ml-4 mb-4">
          <Markdown
            text={text}
            className="border-l border-hairline-strong pl-3 text-ui text-body"
            breaks
            tally={false}
            rich={false}
            uam
          />
        </Copyable>
      )}
    </div>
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
  /** The reply's claims against its turn's record, when it ends the turn. */ stamps?: Stamp[];
  /** Takes the slot for the turn's sign-off, when the reply ends the turn. */ signOff?: (
    slot: HTMLElement | null,
  ) => void;
  asideTurn?: string;
  /** The owner's Edit, in the message's foot. */ edit?: ReactNode;
  /** A receipt whose summary is the reply above it (an older uam sends both): no fold repeats it. */ replied?: boolean;
  specAuto?: TurnTiming['spec_auto'];
}

function userBubble({ item, text, sessionId, className, whole, asideTurn, edit, specAuto }: MessageParts) {
  const attachments = item.attachments ?? [];
  const chips = attachments.length > 0 && !!sessionId;
  const accepted = item.steer_status === 'accepted';
  const width = 'min-w-0 max-w-[min(88%,720px)] max-sm:max-w-[88%] @xl:max-w-[min(88%,84ch)]';
  // A card's Button press is stored and copied as the line the model reads, and shown as a chip.
  const action = parseActionLine(text);
  // A spec step's command shows as its badge, the owner's words after it, also in a shortened message; Copy and the
  // hover keep the command.
  const spec = specCommand(text);
  // The agent lines UAM added to a step (Send steps to agents) show under it with an agent glyph.
  const agentParts = spec ? splitAgentLines(spec.rest) : null;
  const bubble = action ? (
    <SurfaceActionChip action={action} sessionId={sessionId} />
  ) : (
    // A steer the provider accepted but has not recorded yet reads bold italic; delivered, it settles to normal text.
    <div
      className={cn(
        'flex min-w-0 max-w-full flex-col gap-2 rounded-lg bg-bubble px-3.5 py-1.5 text-chat text-ink',
        accepted && 'font-semibold italic',
      )}
      title={accepted ? 'Accepted: sent to the agent, delivery not confirmed yet' : undefined}
    >
      <span className="sr-only">{accepted ? 'You (accepted, not delivered yet): ' : 'You: '}</span>
      {item.delivery === 'autopilot' && <span className="block text-caption text-accent">Autopilot</span>}
      {item.steer_status === 'not_delivered' && <span className="block text-caption text-error">Not delivered</span>}
      {spec && agentParts && issueStart(agentParts.rest) ? (
        <div className="min-w-0">
          <IssueStartMessage spec={{ ...spec, rest: agentParts.rest }} />
          {!!agentParts.lines.length && <SpecAgentLines lines={agentParts.lines} />}
        </div>
      ) : spec ? (
        <div className="min-w-0">
          <SpecMessageBadge spec={spec} />
          {agentParts?.rest.trim() &&
            (whole?.status === 'whole' ? (
              plainText(agentParts.rest)
            ) : (
              <Markdown
                text={agentParts.rest}
                className="md-own inline [&>p:first-child]:inline"
                breaks
                tally={false}
                rich={false}
                uam
              />
            ))}
          {!!agentParts?.lines.length && <SpecAgentLines lines={agentParts.lines} />}
        </div>
      ) : (
        text &&
        (whole?.status === 'whole' ? (
          plainText(text)
        ) : (
          <Markdown text={text} className="md-own" breaks tally={false} rich={false} uam />
        ))
      )}
      {whole && <WholeNote whole={whole} />}
      {chips && <ItemAttachments sessionId={sessionId} attachments={attachments} />}
      {/* Nothing to show (a message of only file references, which the item does not list): say so rather than draw an empty bubble. */}
      {!text && !whole && !chips && <span className="text-caption text-muted">No text</span>}
    </div>
  );
  return (
    <div
      data-history-anchor={item.id}
      className={cn('flex justify-end', specAuto && 'flex-col items-end gap-1', className)}
    >
      {/* A message without text has nothing to copy: its chips alone, with the foot only for the owner's Edit. */}
      {text || edit ? (
        <Copyable
          text={text}
          read={whole?.status === 'whole' ? undefined : whole?.read}
          label="Copy message"
          side="left"
          at={item.time}
          className={width}
          asideTurn={asideTurn}
          action={edit}
        >
          {bubble}
        </Copyable>
      ) : (
        <div className={width}>{bubble}</div>
      )}
      {specAuto && <SpecAutoLine auto={specAuto} text={text} />}
    </div>
  );
}

function assistantMessage({
  item,
  text,
  sessionId,
  streaming = false,
  className,
  whole,
  stamps,
  note,
  signOff,
}: MessageParts) {
  // A reply has no foot: the turn's sign-off copies the reply that ends the turn, and any reply copies from its right-click menu.
  // On desktop the sign-off takes its own quiet row beneath the reply; on narrow screens it follows the last paragraph's words.
  const sign = signOff && <span ref={signOff} className="md-sign sm:[&:not(:empty)]:mt-2 sm:[&:not(:empty)]:block" />;
  const inline = sign && !whole;
  const after = inline ? <> {sign}</> : undefined;
  return (
    <Copyable
      text={text}
      read={whole?.status === 'whole' ? undefined : whole?.read}
      label="Copy message"
      foot={false}
      className={className}
    >
      <div
        data-history-anchor={item.id}
        data-note={note ? '' : undefined}
        className={
          note
            ? 'min-w-0 text-ui text-muted [&_:not(a)>code]:text-body [&_p:not(:last-child)]:mb-1'
            : 'min-w-0 text-chat text-body'
        }
      >
        {/* A reply that ends its turn: each number it cites opens the turn's references (`sessionId` is given only then). */}
        <ReferenceProse sessionId={sessionId} reply={item}>
          {whole?.status === 'whole' ? (
            plainText(text)
          ) : (
            <Markdown
              text={text}
              streaming={streaming}
              after={after}
              uam
              className="sm:[&>p:not(.md-head,.md-progress):has(+.md-sign:not(:empty))]:block"
            />
          )}
        </ReferenceProse>
        {whole && <WholeNote whole={whole} />}
        {stamps && <Receipts stamps={stamps} />}
        {!inline && sign}
      </div>
    </Copyable>
  );
}

/** The summary a completion receipt of older uam also wrote into its line, as a code span (completion.go's fence never occurs inside it). */
const LINE_SUMMARY = / · Summary: (`+) [\s\S]*? \1(?= · |$)/;
/** An accepted completion receipt's line names who decided: the agent said it is done, so Autopilot stopped. */
const ACCEPTED = /^Completion accepted\b/;
const ACCEPTED_WORDS = 'Autopilot stopped: the agent said it is done';

/** A receipt's summary, folded. Its Markdown is parsed and mounted only while open: it may be long, and most stay shut. */
function SummaryFold({ summary }: Readonly<{ summary: string }>) {
  const [open, setOpen] = useState(false);
  return (
    <details className="text-caption text-muted" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <Summary>Summary</Summary>
      {open && <Markdown text={summary} className="mt-1 text-chat text-body" uam />}
    </details>
  );
}

function noticeRow({ item, text, className, whole, replied }: MessageParts) {
  // A completion receipt's summary is the agent's Markdown, whole: folded under the line, not in it.
  const summary = replied ? undefined : item.completion?.summary;
  const kept = item.completion?.summary ? text.replace(LINE_SUMMARY, '') : text;
  const line = item.completion?.decision === 'accepted' ? kept.replace(ACCEPTED, ACCEPTED_WORDS) : kept;
  const row = (
    <div
      className={cn(
        'flex min-h-8 items-center gap-2 text-caption text-muted',
        whole && 'flex-wrap',
        !summary && className,
      )}
    >
      {whole?.status === 'whole' ? plainText(line) : <Markdown text={line} className="[&_p]:m-0" uam />}
      {whole && <WholeNote whole={whole} />}
    </div>
  );
  if (!summary) return row;
  return (
    <div className={className}>
      {row}
      <SummaryFold summary={summary} />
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
        <button type="button" onClick={whole.show} className="rounded-xs underline">
          Retry
        </button>
      </p>
    );
  return (
    <p className="text-caption text-muted">
      Shortened here to save memory.{' '}
      <Button variant="link" onClick={whole.show} className="h-auto">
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
  stamps,
  note,
  ends = false,
  replied,
}: {
  /** A receipt whose summary is the reply above it. */ replied?: boolean;
  /** Drawn as a process note (DESIGN.md process notes). */ note?: boolean;
  /** The reply ends its turn: it holds the turn's sign-off after its last words. */ ends?: boolean;
  item: Item;
  sessionId?: string;
  planVersion?: number;
  planAvailable?: boolean;
  streaming: boolean;
  endedAt?: string;
  /** The reply's receipts, when it ends its turn. */ stamps?: Stamp[];
  className?: string;
}) {
  const signOff = useContext(SignOffSlotRef);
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
            stamps={stamps}
            note={note}
            signOff={ends ? signOff : undefined}
            replied={replied}
          />
        );
      if (item.kind === 'notice' && UAM_NOTES.test(item.text ?? ''))
        return <UamNotes text={item.text ?? ''} className={className} />;
      if (item.kind === 'notice' && CHECK_GATE.test(item.text ?? ''))
        return <CheckGateNote text={item.text ?? ''} className={className} />;
      if (item.kind === 'notice' && RESUME_WARNING.test(item.text ?? ''))
        return <ResumeWarning text={item.text ?? ''} className={className} />;
      return item.kind === 'assistant'
        ? assistantMessage({
            item,
            text: item.text ?? '',
            sessionId: ends ? sessionId : undefined,
            streaming,
            className,
            stamps,
            note,
            signOff: ends ? signOff : undefined,
          })
        : noticeRow({ item, text: item.text ?? '', className, replied });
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

/** The row's word: "Thinking…" while it streams, the time it took once known, else just that it thought. */
function thinkingLabel(streaming: boolean, took: string | null | undefined): string {
  if (streaming) return 'Thinking…';
  return took ? `Thought for ${took}` : 'Thought';
}

/**
 * A reasoning item: one 24px row, a quiet ring and "Thinking…" while it streams and "Thought for
 * 12s" once the next item's timestamp is known, which opens the text (`muted`, behind a
 * hairline rule) on click with a height collapse. Nothing of the text shows while it is
 * closed, so streaming never resizes the row. The choice is remembered per item for the
 * browser session.
 */
export function Thinking({
  item,
  streaming,
  endedAt,
  className,
}: Readonly<{ item: Item; streaming: boolean; endedAt?: string; className?: string }>) {
  const [expanded, toggle] = useThinkingOpen(item);
  const { item: fullItem, body, attach, retry } = useItemBody(item, expanded);
  const text = fullItem?.text ?? '';
  const took = !streaming && endedAt ? duration(item.time, endedAt) : null;
  return (
    <div ref={attach} className={cn('flex flex-col text-ui text-muted', className)}>
      <button
        type="button"
        aria-expanded={expanded}
        className="flex h-6 w-fit items-center gap-1.5 rounded-sm pr-1 text-left transition-colors duration-100 hover:text-body pointer-coarse:min-h-11"
        onClick={toggle}
      >
        {streaming ? (
          <span aria-hidden="true" className="mx-0.75 size-1.5 shrink-0 rounded-full bg-activity" />
        ) : (
          <ChevronRight
            aria-hidden="true"
            className={cn(
              'size-3 shrink-0 text-faint transition-transform duration-120 ease-app',
              expanded && 'rotate-z-90',
            )}
          />
        )}
        <span className="tabular-nums">{thinkingLabel(streaming, took)}</span>
      </button>
      <Collapse open={expanded}>
        {/* A closed thought is not read, so it has no body on its way to tell of. */}
        {expanded && <BodyNotice body={body} retry={retry} />}
        {fullItem && (
          <Copyable
            text={text}
            label="Copy thinking"
            className="mt-1 pl-3 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:fade-rule-y before:content-['']"
          >
            <Markdown text={text} className="md-quiet" streaming={streaming} uam />
          </Copyable>
        )}
      </Collapse>
    </div>
  );
}
