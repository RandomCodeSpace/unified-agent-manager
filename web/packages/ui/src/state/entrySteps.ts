// The work of the agent as steps of Nodaic: its calls, its thoughts and the requests that were decided.
import type { StepEntry } from '@nodaic/chat/next';
import type { Interaction, Item } from '../api';
import { subagentName } from '../lib/subagents.ts';
import { formatMs, itemLive, waitedMs } from '../lib/transcript/activity.ts';
import { approvalMark, askedFor, askedOn } from '../lib/transcript/interactions.ts';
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
import { joined, newsMaker, type Agents, type EntrySource, type Told } from './entryNews.ts';

const FOLD_ICONS = { read: 'files', search: 'search', edit: 'edit', command: 'command' } as const;
/** Their label is a sentence or a title, not something that was done with a thing. */
const IN_WORDS: readonly StepIcon[] = ['question', 'intent', 'subagent'];
const FILE_STEPS: readonly StepIcon[] = ['read', 'image', 'edit', 'create'];

/** How long it took. Nothing while it runs, or when it was not recorded. */
const tookOf = (item: Item): number | undefined => {
  const ms = item.ended_at ? Date.parse(item.ended_at) - Date.parse(item.time) : Number.NaN;
  return ms >= 0 ? ms : undefined;
};
/** "Ran go test ./..." as what was done and with what. */
function split(label: string): Pick<StepEntry, 'action' | 'subject'> {
  const at = label.indexOf(' ');
  return at < 0 ? { action: label } : { action: label.slice(0, at), subject: label.slice(at + 1) };
}

/** Makes the steps of a turn. What each one was made of goes to `sources`. */
export function stepMaker(told: Told, sources: Map<string, EntrySource>) {
  const { icons, sessions, started } = told;
  const { stepOf, check, note, news } = newsMaker(told, sources);

  /** One call of the agent. */
  const call = (item: Item, live: boolean, approvals: Interaction[] | undefined, agents: Agents): StepEntry => {
    const agent = agents.get(agentIdOf(item.tool));
    const words = callWords(item, live, approvals, agent);
    const state = callState(item, live, words);
    const result = saidResult(words);
    const took = state === 'running' || state === 'waiting' ? undefined : tookOf(item);
    // A wait for the owner is not taken for the call's own work.
    const waited = took === undefined ? 0 : Math.min(waitedMs(approvals), took);
    const waits = waited >= 1000;
    const named: Pick<StepEntry, 'action' | 'subject'> = words.agent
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
            : joined([...result.map((r) => r.text), waits && `waited ${formatMs(waited)} for you`]),
        tone: result.some((r) => r.tone === 'error') ? 'danger' : undefined,
        took: waits ? took! - waited : took,
        since: item.time,
        opens: true,
      },
      { kind: 'call', item, live, approvals },
    );
  };
  /** A request that was decided, or a question that has its answer. */
  const decided = (id: string, interaction: Interaction, since: string, took?: number): StepEntry => {
    const { word, tone } = approvalMark(interaction);
    const detail = askedFor(interaction);
    return stepOf(id, {
      icon:
        interaction.kind === 'question'
          ? icons.question
          : icons[tone === 'ok' ? 'allowed' : tone === 'denied' ? 'denied' : 'lapsed'],
      action: interaction.title,
      subject: detail && `· ${detail}`,
      result: word,
      since,
      took,
    });
  };

  /** One line of a turn's steps, with the Thread that the call started right after it. */
  const row = (row: TimelineRow, view: TurnView, agents: Agents): StepEntry[] => {
    const { steps: ctx } = view;
    if (row.type === 'more') return [];
    if (row.type === 'gap')
      return [stepOf(row.key, { action: `${formatMs(row.ms)} ${row.you ? 'waiting on you' : 'model'}` })];
    if (row.type === 'fold') {
      const ms = row.end - row.start;
      return [
        stepOf(`fold:${row.key}`, {
          icon: icons[FOLD_ICONS[row.fold]],
          ...split(foldLabel(row.fold, row.items.length)),
          since: row.items[0].time,
          took: ms >= 0 ? ms : undefined,
          steps: row.items.map((item) => call(item, ctx.live, ctx.approvals.get(item.id), agents)),
        }),
      ];
    }
    const { item, interaction } = row.entry;
    if (interaction) return [decided(interaction.id, interaction, interaction.time)];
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
            took: streaming ? undefined : tookOf(item),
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
      settled ? decided(id, settled, since, tookOf(item)) : call(item, live, ctx.approvals.get(id), agents),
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

  /** The steps of one turn, from its first to its last. */
  const stepsOf = (view: TurnView, agents: Agents): StepEntry[] => {
    const { steps: ctx, turn, caption } = view;
    const rows = timelineRows(turn.entries, {
      live: ctx.live,
      liveSince: ctx.liveSince,
      approvals: ctx.approvals,
      skip: (item) => !!ctx.subagentOf?.(item),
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
