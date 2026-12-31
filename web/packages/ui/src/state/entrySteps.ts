// The work of the agent as steps of Nodaic: its calls, its thoughts and the requests that were decided.
import type { Interaction, Item, Subagent } from '../api';
import { subagentName } from '../lib/subagents.ts';
import { formatMs, itemLive } from '../lib/transcript/activity.ts';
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
import { firstRun, waitedWords, workFrom, workOf, type Work } from '../lib/transcript/work.ts';
import type { TurnView } from '../lib/transcript/views.ts';
import { joined, newsMaker, type Agents, type EntrySource, type TimedStep, type Told } from './entryNews.ts';

const FOLD_ICONS = { read: 'files', search: 'search', edit: 'edit', command: 'command' } as const;
/** Their label is a sentence or a title, not something that was done with a thing. */
const IN_WORDS: readonly StepIcon[] = ['question', 'intent', 'subagent'];
const FILE_STEPS: readonly StepIcon[] = ['read', 'image', 'edit', 'create'];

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
  const agentStep = (item: Item, agent: Subagent): TimedStep => {
    const { status, since, work, error } = firstRun(item, agent);
    return stepOf(
      item.id,
      {
        icon: icons.subagent,
        action: 'Started',
        subject: subagentName(agent),
        state: status === 'running' || status === 'failed' ? status : status === 'cancelled' ? 'stopped' : undefined,
        result: error,
        tone: error ? 'danger' : undefined,
        since,
        ...work,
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
    if (row.type === 'agents') return [agentsStep(row.agents.map(({ item, agent }) => agentStep(item, agent)))];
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
      subagentOf: ctx.subagentOf,
      all: true,
      notes: ctx.notes,
      agent: ctx.agent,
    });
    const said = caption && turn.lastReply;
    return [
      ...rows.flatMap((one) => row(one, view, agents)),
      ...(said ? [stepOf(said.id, { icon: icons.intent, action: said.text ?? '', since: said.time })] : []),
    ];
  };

  return { call, check, note, stepsOf };
}
