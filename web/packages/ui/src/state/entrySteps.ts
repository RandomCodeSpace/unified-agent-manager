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
  foldNames,
  saidResult,
  timelineRows,
  type StepIcon,
  type StepWords,
  type TimelineRow,
} from '../lib/transcript/timeline.ts';
import { firstLine } from '../lib/transcript/tools.ts';
import { isUamCall } from '../lib/transcript/uamCalls.ts';
import { namedFile } from '../lib/fileReferences.ts';
import { firstRun, waitedWords, workFrom, workOf, type Work } from '../lib/transcript/work.ts';
import type { TurnView } from '../lib/transcript/views.ts';
import {
  joined,
  newsMaker,
  type Agents,
  type EntrySource,
  type StepFacts,
  type TimedStep,
  type Told,
} from './entryNews.ts';

const FOLD_ICONS = { read: 'files', search: 'search', edit: 'edit', command: 'command' } as const;
/** Their label is a sentence or a title, not something that was done with a thing. */
const IN_WORDS: readonly StepIcon[] = ['question', 'intent', 'subagent'];
/** What they were done with is a command, a pattern, a path or an address. */
const WITH_CODE: readonly StepIcon[] = ['command', 'search', 'find', 'fetch', 'read', 'image', 'edit', 'create'];
const WRITES: readonly StepIcon[] = ['edit', 'create'];

/** "Ran go test ./..." as what was done and with what. */
function split(label: string): { action: string; subject?: string } {
  const at = label.indexOf(' ');
  return at < 0 ? { action: label } : { action: label.slice(0, at), subject: label.slice(at + 1).replace(/^· /, '') };
}

/** What a call did, and with what. `file`: the one file that it names, which opens. */
function wordsOf(
  words: StepWords,
  file: string | undefined,
  fileSubject: ReturnType<typeof newsMaker>['fileSubject'],
): Omit<StepFacts, 'since'> {
  const { icon, label, agent, uam, intent } = words;
  if (intent) return { action: label, quiet: true };
  if (agent) return { action: label, subject: subagentName(agent), subjectOpens: true };
  const base = file?.split('/').pop();
  const opened = file && base && (label.endsWith(` ${base}`) || label.endsWith(`/${base}`)) && fileSubject(file);
  if (uam) return { action: uam.word, subject: uam.arg || undefined, ...opened };
  if (IN_WORDS.includes(icon)) return { action: label };
  const { action, subject } = split(label);
  if (!subject || opened) return { action, subject, ...opened };
  // A pattern without its quotation marks: as code it needs none. "The web for “x”" are words.
  const pattern = /^“(.*)”$/s.exec(subject)?.[1];
  if (icon === 'search') return pattern ? { action, subject: pattern, code: true } : { action, subject };
  return { action, subject, code: WITH_CODE.includes(icon) || undefined };
}

/** The newest line that a command wrote. The words say what is an error, not only a color. */
function lastOutput({ tool }: Item) {
  const line = tool?.tail?.at(-1);
  return line && (line.err ? `stderr ${line.text}` : line.text);
}

/** Makes the steps of a turn. What each one was made of goes to `sources`. */
export function stepMaker(told: Told, sources: Map<string, EntrySource>) {
  const { icons, sessions, started, workdir } = told;
  const { fileSubject, stepOf, check, note, news } = newsMaker(told, sources);

  /** One call of the agent. */
  const call = (item: Item, live: boolean, approvals: Interaction[] | undefined, agents: Agents): TimedStep => {
    const agent = agents.get(agentIdOf(item.tool));
    const words = callWords(item, live, approvals, agent);
    const state = live && approvals?.some(awaitsUser) ? 'waiting' : callState(item, live, words);
    const result = saidResult(words);
    const { work, waited } = workOf(item, approvals);
    return stepOf(
      item.id,
      {
        icon: icons[isUamCall(item.tool) ? 'action' : words.uam ? 'uam' : words.icon],
        ...wordsOf(words, namedFile(item, workdir), fileSubject),
        wrote: WRITES.includes(words.icon) || undefined,
        state: state === 'lost' ? 'stopped' : state === 'done' ? undefined : state,
        result:
          state === 'lost' && !result.length
            ? 'No result'
            : joined([...result.map((r) => r.text), work.to !== undefined && waitedWords(waited)]),
        tone: result.some((r) => r.tone === 'error') ? 'danger' : undefined,
        below: state === 'running' ? (lastOutput(item) ?? item.tool?.progress) : undefined,
        since: state === 'running' && waited ? new Date(Date.parse(item.time) + waited).toISOString() : item.time,
        ...work,
        opens: true,
      },
      { kind: 'call', item, live, approvals },
    );
  };
  /** A request that was decided, or a question that has its answer. */
  const decided = (interaction: Interaction, item?: Item): TimedStep => {
    const { word, full, tone } = approvalMark(interaction);
    const detail = askedFor(interaction);
    const { time, decided_at = time } = interaction;
    const { work, waited } = item ? workOf(item, [interaction]) : { work: { at: Date.parse(decided_at) }, waited: 0 };
    return stepOf(
      item?.id ?? interaction.id,
      {
        icon:
          interaction.kind === 'question'
            ? icons.question
            : icons[tone === 'ok' ? 'allowed' : tone === 'denied' ? 'denied' : 'lapsed'],
        action: interaction.title,
        subject: detail || undefined,
        result: joined([word, waitedWords(waited)]),
        since: item?.time ?? time,
        ...work,
        opens: true,
      },
      // What was chosen, whole: the line has only its outcome.
      { kind: 'words', text: full, plain: true },
    );
  };
  const agentStep = (item: Item, agent: Subagent): TimedStep => {
    const { status, since, work, error } = firstRun(item, agent);
    return stepOf(
      item.id,
      {
        icon: icons.subagent,
        action: 'Started',
        subject: subagentName(agent),
        subjectOpens: true,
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
      subjectOpens: undefined,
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
    if (row.type === 'agents') return [agentsStep(row.agents.map(({ item, agent }) => agentStep(item, agent)))];
    // The bars show the time of the model as the place between them.
    if (row.type === 'gap')
      return row.you ? [stepOf(row.key, { action: `${formatMs(row.ms)} waiting on you`, quiet: true })] : [];
    if (row.type === 'fold') {
      const work: Work = Number.isNaN(row.end) ? {} : { to: row.end, took: row.end - row.start };
      return [
        stepOf(`fold:${row.key}`, {
          icon: icons[FOLD_ICONS[row.fold]],
          action: foldLabel(row.fold, row.items.length),
          subject: foldNames(row.fold, row.items) || undefined,
          wrote: row.fold === 'edit' || undefined,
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
          { icon: icons.intent, action: firstLine(item.text), quiet: true, since, opens: true },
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
            subject: first || undefined,
            quiet: true,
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
      notes: ctx.notes,
      agent: ctx.agent,
    });
    const said = caption && turn.lastReply;
    return [
      ...rows.flatMap((one) => row(one, view, agents)),
      ...(said
        ? [stepOf(said.id, { icon: icons.intent, action: said.text ?? '', quiet: true, since: said.time })]
        : []),
    ];
  };

  return { call, check, note, stepsOf };
}
