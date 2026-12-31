import { EarlierSteps, Step, StepList, StepPause } from '@nodaic/chat';
import { useText } from '@nodaic/ui';
import {
  Brain,
  FilePen,
  Files,
  MessageCircleQuestion,
  Search,
  ShieldQuestionMark,
  Signpost,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import type { Interaction, Item } from '../../api';
import { useItemText } from '../../lib/growing';
import {
  approvalMark,
  askedOn,
  firstLine,
  foldLabel,
  formatMs,
  itemTook,
  itemLive,
  timelineRows,
  type Entry,
  type StepWords,
  type TimelineRow,
} from '../../lib/transcript';
import type { StepContext } from '../../lib/transcript/turns';
import { BodyNotice, useDisclosure, useItemBody } from '../Details';
import { askedFor } from '../../lib/transcript/interactions';
import { APPROVAL_ICONS } from '../interactions/parts';
import { ChildCard } from './childThread';
import { ThoughtText, Turn, useThinkingOpen } from './messages';
import { NewsStep } from './news';
import { CLOCKS, StepClock, type RowProps } from './row';
import { StartedThreads, contained } from './shared';
import { ToolRow } from './toolStep';

const FOLD_ICONS: Record<NonNullable<StepWords['fold']>, LucideIcon> = {
  read: Files,
  search: Search,
  edit: FilePen,
  command: Terminal,
};

/** A run of same-kind calls as one step, "Read 3 files", from its first call's start to its last one's end; it opens onto the calls, without a clock. */
function StepFold({
  row,
  live,
  sessionId,
  approvals,
  agentId,
}: Readonly<{
  row: Extract<TimelineRow, { type: 'fold' }>;
  live: boolean;
  sessionId?: string;
  approvals: Map<string, Interaction[]>;
  agentId?: string;
}>) {
  const [open, setOpen] = useDisclosure(`fold:${agentId ?? ''}:${row.key}`);
  const Icon = FOLD_ICONS[row.fold];
  return (
    <Step
      data-history-items={JSON.stringify(row.items.map((item) => item.id))}
      clock={<StepClock at={row.items[0].time} />}
      icon={<Icon aria-hidden="true" />}
      title={foldLabel(row.fold, row.items.length)}
      time={formatMs(row.end - row.start)}
      open={open}
      onOpenChange={setOpen}
      steps={() =>
        row.items.map((item) => (
          <ToolRow key={item.id} item={item} live={live} sessionId={sessionId} approvals={approvals.get(item.id)} />
        ))
      }
    />
  );
}

/** A thought as a step, "Thought · its first line", its duration; it opens onto its text with Copy thinking. */
function StepThought({ item, streaming }: Readonly<{ item: Item; streaming: boolean }>) {
  // Remembered in this tab the way the Thinking row is: open stays open across a reload and a Thread switch.
  const [open, toggle] = useThinkingOpen(item);
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const { text } = useText(useItemText(item));
  const first = firstLine(text);
  return (
    <Step
      ref={attach}
      clock={<StepClock at={item.time} />}
      state={streaming ? 'running' : 'done'}
      icon={<Brain aria-hidden="true" />}
      title={
        <>
          {streaming ? 'Thinking…' : 'Thought'}
          {first && <span className="text-muted"> · {first}</span>}
        </>
      }
      time={!streaming && itemTook(item)}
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

/** A decided request or settled question as a step: its title, its first line and the outcome word, the full resolution in its tooltip. */
function StepDecided({
  interaction,
  at = interaction.time,
  time,
  below,
}: Readonly<{ interaction: Interaction; at?: string; time?: ReactNode; below?: ReactNode }>) {
  const { word, full, tone } = approvalMark(interaction);
  const Icon =
    interaction.kind === 'question' ? MessageCircleQuestion : tone === 'ok' ? ShieldQuestionMark : APPROVAL_ICONS[tone];
  const detail = askedFor(interaction);
  return (
    <Step
      clock={<StepClock at={at} />}
      icon={<Icon aria-hidden="true" />}
      stateLabel={full}
      title={
        <>
          {interaction.title}
          {detail && <span className="text-muted"> · {detail}</span>}
        </>
      }
      result={<span title={full}>{word}</span>}
      time={time}
      below={below}
    />
  );
}

/** The step of a question that has its answer: the Thread that its call started has its card under it. */
function StepAnswered({ interaction, item }: Readonly<{ interaction: Interaction; item: Item }>) {
  const started = useContext(StartedThreads).get(item.id);
  return (
    <StepDecided
      interaction={interaction}
      at={item.time}
      time={itemTook(item)}
      below={started && <ChildCard thread={started} />}
    />
  );
}

/**
 * A turn's steps, in order (DESIGN.md steps): one list with a clock, the same in the main thread and in a subagent's
 * work. Each thought, call and decided request is a line; runs of one kind fold; the time between steps over 30s is a
 * line; over 20 steps the first, "N earlier steps" and the last 12, every step one press away.
 */
export function Timeline({
  id,
  entries,
  ctx,
  agentId,
  head,
}: Readonly<{
  id: string;
  entries: Entry[];
  ctx: StepContext;
  agentId?: string;
  /** The first step tells why the turn began and is its head: what stands at its end and under it. */
  head?: Pick<RowProps, 'time' | 'actions' | 'below'>;
}>) {
  const [all, setAll] = useDisclosure(`steps:${id}`);
  const rows = timelineRows(entries, {
    live: ctx.live,
    liveSince: ctx.liveSince,
    approvals: ctx.approvals,
    skip: (item) => !!ctx.subagentOf?.(item),
    all,
    notes: ctx.notes,
    agent: ctx.agent,
  });
  return (
    <StepList joined id={id} label="Steps" clocks={CLOCKS}>
      {rows.map((row) => {
        switch (row.type) {
          case 'gap':
            return (
              <StepPause key={row.key}>
                {formatMs(row.ms)} {row.you ? 'waiting on you' : 'model'}
              </StepPause>
            );
          case 'more':
            return <EarlierSteps key={row.key} data-steps-more="" count={row.hidden} onShow={() => setAll(true)} />;
          case 'fold':
            return (
              <StepFold
                key={row.key}
                row={row}
                live={ctx.live}
                sessionId={ctx.sessionId}
                approvals={ctx.approvals}
                agentId={agentId}
              />
            );
        }
        const { entry } = row;
        if (entry.interaction) return <StepDecided key={row.key} interaction={entry.interaction} />;
        const item = entry.item;
        if (item.kind === 'user' || item.kind === 'notice')
          return (
            <NewsStep
              key={row.key}
              item={item}
              peers={ctx.peers}
              began={ctx.began}
              {...(item.id === ctx.began?.id && head)}
            />
          );
        if (item.kind === 'assistant')
          return (
            <Step
              key={row.key}
              clock={<StepClock at={item.time} />}
              icon={<Signpost aria-hidden="true" />}
              title={contained(item, <Turn item={item} sessionId={ctx.sessionId} streaming={false} note />)}
              wrap
            />
          );
        if (item.kind === 'reasoning')
          return <StepThought key={row.key} item={item} streaming={item.id === ctx.streamingId} />;
        // A settled question stands in the answer as its card; the step marks its place.
        const live = itemLive(item, ctx);
        const asked = askedOn(item, ctx.approvals, live);
        const question =
          asked && asked.outcome !== 'pending'
            ? ctx.approvals.get(item.id)?.find((ix) => ix.kind === 'question')
            : undefined;
        if (question) return <StepAnswered key={row.key} interaction={question} item={item} />;
        return (
          <ToolRow
            key={row.key}
            item={item}
            live={live}
            sessionId={ctx.sessionId}
            approvals={ctx.approvals.get(item.id)}
            clock
          />
        );
      })}
    </StepList>
  );
}
