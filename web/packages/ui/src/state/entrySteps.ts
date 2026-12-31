// The work of the agent as steps of Nodaic: its calls, its thoughts and the requests that were decided.
import type { Interaction, Item, Subagent } from '../api';
import { subagentName } from '../lib/subagents.ts';
import { formatMs, itemLive, spansMs, spansWithin, waitSpans } from '../lib/transcript/activity.ts';
import { approvalMark, askedFor, askedOn, awaitsUser } from '../lib/transcript/interactions.ts';
import { threadName } from '../lib/transcript/news.ts';
import {
  agentIdOf,
  callState,
  callWords,
  foldLabel,
  saidResult,
  timelineRows,
  type StepIcon,
  type TimelineRow,
} from '../lib/transcript/timeline.ts';
import { firstLine } from '../lib/transcript/tools.ts';
import type { TurnView } from '../lib/transcript/views.ts';
import { joined, newsMaker, type Agents, type EntrySource, type TimedStep, type Told } from './entryNews.ts';

const FOLD_ICONS = { read: 'files', search: 'search', edit: 'edit', command: 'command' } as const;
/** Their label is a sentence or a title, not something that was done with a thing. */
const IN_WORDS: readonly StepIcon[] = ['question', 'intent', 'subagent'];
const FILE_STEPS: readonly StepIcon[] = ['read', 'image', 'edit', 'create'];

type Work = Pick<TimedStep, 'at' | 'to' | 'took'>;
/** The time of work that nothing stopped. */
function workFrom(at: number, end: string | undefined): Work {
  const to = end ? Date.parse(end) : Number.NaN;
  return to >= at ? { at, to, took: to - at } : { at };
}
/** The time of a call or of a question, and how long it waited for the owner in it. */
function workOf(item: Item, approvals: Interaction[] | undefined): { work: Work; waited: number } {
  const work = workFrom(Date.parse(item.time), item.ended_at);
  const waits = spansWithin(waitSpans(approvals), work.at!, work.to ?? Number.POSITIVE_INFINITY);
  if (!waits.length) return { work, waited: 0 };
  const waited = spansMs(waits);
  return { work: { ...work, at: waits.at(-1)![1], took: work.took && work.took - waited }, waited };
}
const waitedWords = (ms: number) => ms >= 1000 && `waited ${formatMs(ms)} for you`;
/** "Ran go test ./..." as what was done and with what. */
function split(label: string): Pick<TimedStep, 'action' | 'subject'> {
  const at = label.indexOf(' ');
  return at < 0 ? { action: label } : { action: label.slice(0, at), subject: label.slice(at + 1) };
}

/** Makes the steps of a turn. What each one was made of goes to `sources`. */
export function stepMaker(told: Told, sources: Map<string, EntrySource>) {
  const { icons, sessions, started } = told;
  const { stepOf, check, note, news } = newsMaker(told, sources);

  /** One call of the agent. */
  const call = (item: Item, live: boolean, approvals: Interaction[] | undefined, agents: Agents): TimedStep => {
    const agent = agents.get(agentIdOf(item.tool));
    const words = callWords(item, live, approvals, agent);
    const state = live && approvals?.some(awaitsUser) ? 'waiting' : callState(item, live, words);
    const result = saidResult(words);
    const { work, waited } = workOf(item, approvals);
    const named: Pick<TimedStep, 'action' | 'subject'> = words.agent
      ? { action: `${words.label} ·`, subject: subagentName(words.agent) }
      : words.uam
        ? { action: words.uam.word, subject: words.uam.arg ? `· ${words.uam.arg}` : undefined }
        : IN_WORDS.includes(words.icon)
          ? { action: words.label }
          : split(words.label);
    return stepOf(
      item.id,
      {
        icon: words.uam ? icons.uam : icons[words.icon],
        ...named,
        file: (FILE_STEPS.includes(words.icon) && !!named.subject) || undefined,
        state: state === 'lost' ? 'stopped' : state === 'done' ? undefined : state,
        result:
          state === 'lost' && !result.length
            ? 'No result'
            : joined([...result.map((r) => r.text), work.to !== undefined && waitedWords(waited)]),
        tone: result.some((r) => r.tone === 'error') ? 'danger' : undefined,
        since: state === 'running' && waited ? new Date(Date.parse(item.time) + waited).toISOString() : item.time,
        ...work,
        opens: true,
      },
      { kind: 'call', item, live, approvals },
    );
  };
  /** A request that was decided, or a question that has its answer. */
  const decided = (interaction: Interaction, item?: Item): TimedStep => {
    const { word, tone } = approvalMark(interaction);
    const detail = askedFor(interaction);
    const { time, decided_at = time } = interaction;
    const { work, waited } = item ? workOf(item, [interaction]) : { work: { at: Date.parse(decided_at) }, waited: 0 };
    return stepOf(item?.id ?? interaction.id, {
      icon:
        interaction.kind === 'question'
          ? icons.question
          : icons[tone === 'ok' ? 'allowed' : tone === 'denied' ? 'denied' : 'lapsed'],
      action: interaction.title,
      subject: detail && `· ${detail}`,
      result: joined([word, waitedWords(waited)]),
      since: item?.time ?? time,
      ...work,
    });
  };
  /**
   * What the start of a subagent began: its first run, also when it goes on after the call. Runs that came later, when it
   * was used again, are not of this step.
   */
  const agentStep = (item: Item, agent: Subagent): TimedStep => {
    const [run = agent, ...later] = agent.runs ?? [];
    const { status, started_at: since = agent.started_at ?? item.time } = run;
    const error = later.length ? undefined : agent.error;
    return stepOf(
      item.id,
      {
        icon: icons.subagent,
        action: 'Started',
        subject: subagentName(agent),
        state: status === 'running' || status === 'failed' ? status : status === 'cancelled' ? 'stopped' : undefined,
        result: status === 'failed' ? firstLine(error) || 'failed' : undefined,
        tone: status === 'failed' ? 'danger' : undefined,
        since,
        ...workFrom(Date.parse(since), status === 'running' ? undefined : run.ended_at),
        opens: true,
      },
      { kind: 'agent', agent },
    );
  };
  /** Subagents that started one after the other are one step, which opens to each of them. */
  const agentsStep = (steps: TimedStep[]): TimedStep => {
    const [first, ...more] = steps;
    if (!more.length) return first;
    const at = Math.min(...steps.map((step) => step.at!));
    const to = Math.max(...steps.map((step) => step.to ?? Number.NaN));
    const failed = steps.filter((step) => step.state === 'failed').length;
    return {
      ...first,
      id: `agents:${first.id}`,
      action: `Started ${steps.length} agents`,
      subject: steps.map((step) => step.subject).join(', '),
      state: steps.some((step) => step.state === 'running')
        ? 'running'
        : steps.every((step) => step.state === first.state)
          ? first.state
          : undefined,
      result: failed ? `${failed} failed` : undefined,
      tone: failed ? 'danger' : undefined,
      ...(Number.isNaN(to) ? { at, to: undefined, took: undefined } : { at, to, took: to - at }),
      opens: undefined,
      steps,
    };
  };

  /** One line of a turn's steps, with the Thread that the call started right after it. */
  const row = (row: TimelineRow, view: TurnView, agents: Agents): TimedStep[] => {
    const { steps: ctx } = view;
    if (row.type === 'more') return [];
    if (row.type === 'gap')
      return [stepOf(row.key, { action: `${formatMs(row.ms)} ${row.you ? 'waiting on you' : 'model'}` })];
    if (row.type === 'fold') {
      const work: Work = Number.isNaN(row.end) ? {} : { to: row.end, took: row.end - row.start };
      return [
        stepOf(`fold:${row.key}`, {
          icon: icons[FOLD_ICONS[row.fold]],
          ...split(foldLabel(row.fold, row.items.length)),
          since: row.items[0].time,
          ...work,
          steps: row.items.map((item) => call(item, ctx.live, ctx.approvals.get(item.id), agents)),
        }),
      ];
    }
    const { item, interaction } = row.entry;
    if (interaction) return [decided(interaction)];
    const { id, time: since } = item;
    if (item.kind === 'user' || item.kind === 'notice') return news(item, view, agents);
    if (item.kind === 'assistant')
      return [
        stepOf(
          id,
          { icon: icons.intent, action: firstLine(item.text), since, opens: true },
          { kind: 'words', text: item.text ?? '' },
        ),
      ];
    if (item.kind === 'reasoning') {
      const streaming = id === ctx.streamingId;
      const first = firstLine(item.text);
      return [
        stepOf(
          id,
          {
            icon: icons.thought,
            action: streaming ? 'Thinking…' : 'Thought',
            subject: first ? `· ${first}` : undefined,
            state: streaming ? 'running' : undefined,
            since,
            ...workFrom(Date.parse(since), streaming ? undefined : item.ended_at),
            opens: true,
          },
          { kind: 'thought', item, streaming },
        ),
      ];
    }
    const live = itemLive(item, ctx);
    const asked = askedOn(item, ctx.approvals, live);
    const settled =
      asked && asked.outcome !== 'pending' ? ctx.approvals.get(id)?.find((ix) => ix.kind === 'question') : undefined;
    const child = started.get(id);
    return [
      settled ? decided(settled, item) : call(item, live, ctx.approvals.get(id), agents),
      ...(child
        ? [
            stepOf(
              `thread:${child.id}`,
              { icon: icons.message, action: threadName(sessions, child.id, child.name), opens: true },
              { kind: 'thread', thread: child },
            ),
          ]
        : []),
    ];
  };

  /**
   * The steps of one turn, from its first to its last. They are the same for a turn that runs, for one that is over and
   * for the work of a subagent.
   */
  const stepsOf = (view: TurnView, agents: Agents): TimedStep[] => {
    const { steps: ctx, turn, caption } = view;
    const rows = timelineRows(turn.entries, {
      live: ctx.live,
      liveSince: ctx.liveSince,
      approvals: ctx.approvals,
      all: true,
      notes: ctx.notes,
      agent: ctx.agent,
    });
    const said = caption && turn.lastReply;
    const steps: TimedStep[] = [];
    let started: TimedStep[] = [];
    const close = () => {
      if (started.length) steps.push(agentsStep(started));
      started = [];
    };
    for (const one of rows) {
      const item = one.type === 'entry' ? one.entry.item : undefined;
      const agent = item && ctx.subagentOf?.(item);
      if (agent) started.push(agentStep(item, agent));
      else {
        close();
        steps.push(...row(one, view, agents));
      }
    }
    close();
    return [
      ...steps,
      ...(said ? [stepOf(said.id, { icon: icons.intent, action: said.text ?? '', since: said.time })] : []),
    ];
  };

  return { call, check, note, stepsOf };
}
