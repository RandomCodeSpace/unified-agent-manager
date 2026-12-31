import { EarlierSteps, Step, StepList, StepPause } from '@nodaic/chat';
import { Duration, Text, useText } from '@nodaic/ui';
import {
  Brain,
  FilePen,
  Files,
  MessageCircleQuestion,
  Search,
  ShieldQuestionMark,
  Signpost,
  Terminal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useContext, useMemo, type ReactNode } from 'react';
import type { Interaction, Item, TurnTiming } from '../../api';
import { useItemText } from '../../lib/growing';
import { plural } from '../../lib/plural';
import { subagentName } from '../../lib/subagents';
import {
  approvalMark,
  askedOn,
  cappedRows,
  firstLine,
  firstRun,
  foldLabel,
  foldNames,
  formatMs,
  itemLive,
  shortMs,
  stepFailed,
  timelineRows,
  waitedWords,
  workFrom,
  workOf,
  type Entry,
  type StepWords,
  type TimelineRow,
} from '../../lib/transcript';
import type { StepContext } from '../../lib/transcript/turns';
import { BodyNotice, useDisclosure, useItemBody } from '../Details';
import { askedFor } from '../../lib/transcript/interactions';
import { leftOut, longestWait, stepScale, waitsFrom } from '../../state/stepScale';
import { clockTime, useSecond } from '../common';
import { APPROVAL_ICONS } from '../interactions/parts';
import { SubagentTag } from '../Subagents';
import { ChildCard } from './childThread';
import { ThoughtText, Turn, useThinkingOpen } from './messages';
import { NewsStep } from './news';
import { StepBars, StepTime, useStepPlace, type RowProps } from './row';
import { StartedThreads, contained } from './shared';
import { ToolRow } from './toolStep';

const FOLD_ICONS: Record<NonNullable<StepWords['fold']>, LucideIcon> = {
  read: Files,
  search: Search,
  edit: FilePen,
  command: Terminal,
};

/** A run of same-kind calls as one step, "Read 3 files post.html, base.html", from its first call's start to its last one's end; it opens onto the calls. */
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
  const placeOf = useStepPlace();
  const [{ time }] = row.items;
  // The end of all is not known when one of them has none.
  const known = !Number.isNaN(row.end);
  return (
    <Step
      data-history-items={JSON.stringify(row.items.map((item) => item.id))}
      {...placeOf(
        time,
        { at: row.start, to: known ? row.end : undefined },
        row.fold === 'edit' ? 'success' : undefined,
      )}
      icon={<Icon aria-hidden="true" />}
      subject={foldLabel(row.fold, row.items.length)}
      title={foldNames(row.fold, row.items)}
      time={<StepTime start={time} ms={known ? row.end - row.start : undefined} />}
      open={open}
      onOpenChange={setOpen}
      steps={() =>
        row.items.map((item) => (
          <ToolRow
            key={item.id}
            item={item}
            live={live}
            sessionId={sessionId}
            approvals={approvals.get(item.id)}
            placed
          />
        ))
      }
    />
  );
}

type Started = Extract<TimelineRow, { type: 'agents' }>['agents'][number];
const AGENT_STATES = { running: 'running', failed: 'failed' } as const;

/** The start of one subagent, as long as its first run: its name opens its view. */
function StepAgent({ item, agent }: Readonly<Started>) {
  const placeOf = useStepPlace();
  const { status, since, work, error } = firstRun(item, agent);
  const state = AGENT_STATES[status as keyof typeof AGENT_STATES] ?? 'done';
  return (
    <Step
      id={`item-${item.id}`}
      {...placeOf(since, { ...work, state })}
      icon={<Users aria-hidden="true" />}
      state={state}
      subject="Started"
      title={null}
      control={<SubagentTag id={agent.id} name={subagentName(agent)} />}
      result={error ?? (status === 'cancelled' && 'stopped')}
      tone={error ? 'danger' : undefined}
      time={<StepTime start={since} ms={work.took} since={state === 'running' ? since : undefined} />}
    />
  );
}

/** Subagents that started one after the other, as one step that opens onto each of them. */
function StepAgents({ agents, id }: Readonly<{ agents: Started[]; id: string }>) {
  const [open, setOpen] = useDisclosure(id);
  const placeOf = useStepPlace();
  const runs = agents.map(({ item, agent }) => firstRun(item, agent));
  const at = Math.min(...runs.map(({ work }) => work.at!));
  const ends = runs.map(({ work }) => work.to ?? Number.NaN);
  const to = Math.max(...ends);
  const failed = runs.filter(({ error }) => error).length;
  const running = runs.some(({ status }) => status === 'running');
  const state = running ? 'running' : failed === runs.length ? 'failed' : 'done';
  const since = new Date(at).toISOString();
  const took = running || Number.isNaN(to) ? undefined : to - at;
  return (
    <Step
      data-history-items={JSON.stringify(agents.map(({ item }) => item.id))}
      {...placeOf(since, { at, to: took === undefined ? undefined : to, state })}
      icon={<Users aria-hidden="true" />}
      state={state}
      subject={`Started ${plural(agents.length, 'agent')}`}
      title={agents.map(({ agent }) => subagentName(agent)).join(', ')}
      result={failed > 0 && `${failed} failed`}
      tone={failed ? 'danger' : undefined}
      time={<StepTime start={since} ms={took} since={running ? since : undefined} />}
      open={open}
      onOpenChange={setOpen}
      steps={() => agents.map((one) => <StepAgent key={one.item.id} {...one} />)}
    />
  );
}

/** A thought as a step, "Thought its first line", with its time; it opens onto its text with Copy thinking. */
function StepThought({ item, streaming }: Readonly<{ item: Item; streaming: boolean }>) {
  // Remembered in this tab the way the Thinking row is: open stays open across a reload and a Thread switch.
  const [open, toggle] = useThinkingOpen(item);
  const { item: full, body, attach, retry } = useItemBody(item, open);
  const { text } = useText(useItemText(item));
  const first = firstLine(text);
  const placeOf = useStepPlace();
  const work = workFrom(Date.parse(item.time), streaming ? undefined : item.ended_at);
  const state = streaming ? 'running' : 'done';
  return (
    <Step
      ref={attach}
      {...placeOf(item.time, { ...work, state })}
      state={state}
      icon={<Brain aria-hidden="true" />}
      subject={streaming && 'Thinking'}
      title={<Text as="span" tone="neutral">{`${streaming ? '' : 'Thought '}${first}`}</Text>}
      time={<StepTime start={item.time} ms={work.took} since={streaming ? item.time : undefined} />}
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
  item,
  below,
}: Readonly<{
  interaction: Interaction;
  /** The call that asked. */
  item?: Item;
  below?: ReactNode;
}>) {
  const placeOf = useStepPlace();
  const { word, full, tone } = approvalMark(interaction);
  const Icon =
    interaction.kind === 'question' ? MessageCircleQuestion : tone === 'ok' ? ShieldQuestionMark : APPROVAL_ICONS[tone];
  const { time, decided_at = time } = interaction;
  const { work, waited } = item
    ? workOf(item, [interaction])
    : { work: { at: Date.parse(decided_at), to: undefined, took: undefined }, waited: 0 };
  const start = item?.time ?? time;
  return (
    <Step
      {...placeOf(start, work)}
      icon={<Icon aria-hidden="true" />}
      stateLabel={full}
      subject={interaction.title}
      title={askedFor(interaction) || null}
      result={<span title={full}>{[word, waitedWords(waited)].filter(Boolean).join(', ')}</span>}
      time={<StepTime start={start} ms={work.took} />}
      below={below}
    />
  );
}

/** The step of a question that has its answer: the Thread that its call started has its card under it. */
function StepAnswered({ interaction, item }: Readonly<{ interaction: Interaction; item: Item }>) {
  const started = useContext(StartedThreads).get(item.id);
  return <StepDecided interaction={interaction} item={item} below={started && <ChildCard thread={started} />} />;
}

/** An own remark of the agent between two steps. */
function StepWords({ item, sessionId }: Readonly<{ item: Item; sessionId?: string }>) {
  const placeOf = useStepPlace();
  return (
    <Step
      {...placeOf(item.time)}
      icon={<Signpost aria-hidden="true" />}
      title={contained(item, <Turn item={item} sessionId={sessionId} streaming={false} note />)}
      wrap
    />
  );
}

interface TimelineProps {
  id: string;
  entries: Entry[];
  ctx: StepContext;
  agentId?: string;
  timing?: TurnTiming;
  /** What stands here before the first step. */
  empty?: ReactNode;
  /** The first step tells why the turn began and is its head: what stands at its end and under it. */
  head?: Pick<RowProps, 'time' | 'actions' | 'below'>;
}

/** One line of the steps. */
function stepRow(row: TimelineRow, { ctx, agentId, head }: TimelineProps, showAll: () => void): ReactNode {
  switch (row.type) {
    case 'gap':
      return <StepPause key={row.key}>{formatMs(row.ms)} waiting on you</StepPause>;
    case 'more':
      return <EarlierSteps key={row.key} data-steps-more="" count={row.hidden} onShow={showAll} />;
    case 'agents':
      return row.agents.length === 1 ? (
        <StepAgent key={row.key} {...row.agents[0]} />
      ) : (
        <StepAgents key={row.key} id={`${agentId ?? ''}:${row.key}`} agents={row.agents} />
      );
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
  if (item.kind === 'assistant') return <StepWords key={row.key} item={item} sessionId={ctx.sessionId} />;
  if (item.kind === 'reasoning')
    return <StepThought key={row.key} item={item} streaming={item.id === ctx.streamingId} />;
  // A settled question stands in the answer as its card; the step marks its place.
  const live = itemLive(item, ctx);
  const asked = askedOn(item, ctx.approvals, live);
  const question =
    asked && asked.outcome !== 'pending' ? ctx.approvals.get(item.id)?.find((ix) => ix.kind === 'question') : undefined;
  if (question) return <StepAnswered key={row.key} interaction={question} item={item} />;
  return (
    <ToolRow
      key={row.key}
      item={item}
      live={live}
      sessionId={ctx.sessionId}
      approvals={ctx.approvals.get(item.id)}
      placed
    />
  );
}

/**
 * A turn's steps, in order (DESIGN.md steps): one list, the same in the main thread and in a subagent's work. Each
 * thought, call and decided request is a line with a bar that shows when it worked; runs of one kind fold; over 20 steps
 * the first, "N earlier steps" and the last 12, every step one press away. The head counts the steps and has the ends of
 * the time.
 */
export function Timeline(props: Readonly<TimelineProps>) {
  const { id, entries, ctx, agentId, timing, empty, head } = props;
  const [all, setAll] = useDisclosure(`steps:${id}`);
  const rows = useMemo(
    () =>
      timelineRows(entries, {
        live: ctx.live,
        liveSince: ctx.liveSince,
        approvals: ctx.approvals,
        subagentOf: ctx.subagentOf,
        all: true,
        notes: ctx.notes,
        agent: ctx.agent,
      })
        // The bars show the time of the model as the place between them.
        .filter((row) => row.type !== 'gap' || row.you),
    [entries, ctx],
  );
  const steps = rows.filter((row) => row.type !== 'gap' && row.type !== 'more');
  const now = useSecond(ctx.live);
  const start = Math.min(...steps.map((row) => row.start), Date.parse(timing?.started_at ?? '') || Infinity);
  const lastEnd = Math.max(...steps.map((row) => (Number.isNaN(row.end) ? row.start : row.end)));
  const end = Math.max(ctx.live ? now : Date.parse(timing?.ended_at ?? '') || lastEnd, start);
  const waits = useMemo(() => waitsFrom(start, [...ctx.approvals.values()].flat()), [start, ctx.approvals]);
  const most = longestWait(start, end, waits);
  const scale = useMemo(() => stepScale(start, waits, most), [start, waits, most]);
  // While only the time goes on, they are the same elements, and no row is drawn.
  const lines = useMemo(
    () =>
      (all ? rows : cappedRows(rows)).map((row) =>
        stepRow(row, { id, entries, ctx, agentId, head }, () => setAll(true)),
      ),
    [rows, all, id, entries, ctx, agentId, head, setAll],
  );
  if (!steps.length) return empty;
  const failed = steps.filter((row) => stepFailed(row, ctx)).length;
  const left = leftOut(scale.outBefore(end));
  const started = new Date(start).toISOString();
  return (
    <StepBars value={scale.barOf}>
      <StepList
        id={id}
        label="Steps"
        scale={{ length: scale.place(end) }}
        head={{
          text: (
            <>
              <b>{plural(steps.length, 'step')}</b>
              {failed > 0 && (
                <>
                  , <Text as="span" tone="danger">{`${failed} failed`}</Text>
                </>
              )}
              {left && <Text as="span" size="s" tone="neutral">{`, ${left}`}</Text>}
            </>
          ),
          from: clockTime(started),
          to: ctx.live ? 'now' : clockTime(new Date(end).toISOString()),
          total: ctx.live ? <Duration short since={started} /> : shortMs(end - start),
        }}
      >
        {lines}
      </StepList>
    </StepBars>
  );
}
