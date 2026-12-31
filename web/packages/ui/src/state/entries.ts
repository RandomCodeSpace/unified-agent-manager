// The conversation as the entries that Nodaic draws (`@nodaic/chat/next`): data only, without React. What stands in a
// conversation, what folds and what a line says comes from lib/transcript; here it only gets the form of an entry.
import type {
  AnswerEntry,
  AskedEntry,
  Entry,
  LineEntry,
  OwnEntry,
  TurnEntry,
  TurnPart,
  UserEntry,
} from '@nodaic/chat/next';
import type { Item, SessionSummary, Subagent, TurnPeer, TurnReceipts } from '../api';
import { formatSize, kindOf } from '../lib/attachments.ts';
import { parseCardPress } from '../lib/cardPress.ts';
import { clockTime } from '../lib/clock.ts';
import type { GitLabOrigin } from '../lib/gitlabRefs.ts';
import { plural } from '../lib/plural.ts';
import { sameData, sameFacts } from '../lib/sameProps.ts';
import { splitSpecKit } from '../lib/specKit.ts';
import { subagentName } from '../lib/subagents.ts';
import { itemLive, promoted, workedMs } from '../lib/transcript/activity.ts';
import { endsOf } from '../lib/transcript/arrivals.ts';
import { ASK_TOOL, askedLine, questionOf, settledAnswer, type AskedQuestion } from '../lib/transcript/asked.ts';
import {
  bareContinuation,
  conversationParts,
  type Block,
  type Conversation,
  type Part,
} from '../lib/transcript/conversation.ts';
import { askedOn } from '../lib/transcript/interactions.ts';
import { beganWords, threadName, threadNews, threadWords, type NamedThread } from '../lib/transcript/news.ts';
import { CHECK_GATE, cardedNote, isUamNotice, noteParts, noticeLine } from '../lib/transcript/notes.ts';
import { agentIdOf } from '../lib/transcript/timeline.ts';
import { callProduct, firstLine, rerunShown } from '../lib/transcript/tools.ts';
import { EARLY_TONE, earlyEnd, inLine, sameList, type ReplyActions, type TurnEnding } from '../lib/transcript/turns.ts';
import {
  blockFolds,
  blockViews,
  filesOf,
  hasHead,
  ownsProduct,
  type Shared,
  type TurnView,
} from '../lib/transcript/views.ts';
import { joined, type Agents, type EntrySource, type Icons, type TimedStep, type Told } from './entryNews.ts';
import { stepMaker } from './entrySteps.ts';

/** What only this app can draw: a rare form of the owner's message, a plan, and what a call made for the person. */
export interface AppEntry extends OwnEntry {
  what: 'message' | 'plan' | 'chart' | 'artifact' | 'images';
  item: Item;
}
export type ConversationEntry = Exclude<Entry, OwnEntry> | AppEntry;

/** What the entries are made of, besides the items. */
export interface EntryFacts extends Omit<Conversation, 'items'> {
  sessionId: string;
  icons: Icons;
  replyActions: ReplyActions;
  /** Whether a turn tells of the files that its calls named. */
  changedLine: boolean;
  onOpenChanges?: Shared['onOpenChanges'];
  /** The Threads that the list has: a line names one as the list does. */
  sessions: readonly SessionSummary[];
  /** The text of an item that still grows, as a source (`GrowingTexts`). */
  textOf?: (item: Item) => AnswerEntry['text'];
  /** The Thread's project, when it is a signed-in GitLab one. */
  origin?: GitLabOrigin;
  /** The claims of a reply that the record judged, by its id. */
  claims?: ReadonlyMap<string, TurnReceipts>;
  /** How many side questions a turn has, by its key. */
  asides?: ReadonlyMap<string, number>;
  /** The whole text of the shortened messages that the owner asked for, by id. */
  whole?: ReadonlyMap<string, string>;
  /** The address of a file of a message. */
  fileUrl?: (attachmentId: string) => string;
}

/** What all parts of one conversation read of its facts. It is the same object while they say the same. */
type Common = Told & Pick<EntryFacts, 'textOf' | 'whole' | 'fileUrl' | 'agentId'>;

/** The turn that runs. It has no line in the conversation: the message field says what it does now and has its steps. */
export interface Running {
  /** The name of its line when it is over. `source` has the turn by it. */ id: string;
  /** Its steps. They are made when somebody asks for them, thus only while they are open. */
  steps: () => readonly TimedStep[];
}

/** The entries of one part of the conversation, and what they were made of. */
interface Made {
  told: readonly unknown[];
  entries: ConversationEntry[];
  sources: Map<string, EntrySource>;
  running?: Running;
}

const ACCEPTED_STEER = 'Accepted: sent to the agent, delivery not confirmed yet';
const SHORTENED = 'Shortened here to save memory.';
/** The value of the press that asks for the whole text of a shortened reply. */
export const SHOW_WHOLE = 'whole';
/** The value of the press on the side questions of a message. */
export const SHOW_ASIDES = 'asides';
/** The part of a turn's line that opens its changed files. */
export const SHOW_FILES = 'files';

/** Makes the entries of one part. */
function maker(common: Common) {
  const { icons, whole } = common;
  const entries: ConversationEntry[] = [];
  const sources = new Map<string, EntrySource>();
  const source = (id: string, of: EntrySource) => void sources.set(id, of);
  const { call, check, note, stepsOf } = stepMaker(common, sources);

  const line = (id: string, words: Omit<LineEntry, 'kind' | 'id'>) => entries.push({ kind: 'line', id, ...words });
  const app = (item: Item, what: AppEntry['what'], height: number) =>
    entries.push({ kind: 'own', id: item.id, what, item, height });

  /** A message of the owner. */
  const message = (item: Item, asideTurn?: string, asides = 0) => {
    const { id } = item;
    if (bareContinuation(item)) return void line(id, { text: 'Autopilot continued.' });
    const text = whole?.get(id) ?? item.text ?? '';
    source(id, { kind: 'message', item, asideTurn });
    if (!item.clipped && (rerunShown(text) !== null || parseCardPress(text))) return void app(item, 'message', 90);
    const spec = splitSpecKit(text);
    const files = (item.attachments ?? []).map((file, i) => ({
      id: file.id ?? `${file.name}-${i}`,
      name: file.name,
      detail: file.size === undefined ? undefined : formatSize(file.size),
      picture: file.id && kindOf(file.mime) === 'image' ? common.fileUrl?.(file.id) : undefined,
    }));
    const shown = spec ? spec.own : text;
    const steer: Pick<UserEntry, 'state' | 'note'> =
      item.steer_status === 'accepted'
        ? { state: 'sending', note: ACCEPTED_STEER }
        : item.steer_status === 'not_delivered'
          ? { state: 'failed', note: 'Not delivered' }
          : { note: item.delivery === 'autopilot' ? 'Autopilot' : undefined };
    if (shown || !spec)
      entries.push({
        kind: 'user',
        id,
        // A message of only file references, which the item does not list, says so.
        text: shown || (files.length || item.clipped ? '' : 'No text'),
        time: item.time,
        files: files.length ? files : undefined,
        ...steer,
        fix: asides ? { value: SHOW_ASIDES, label: plural(asides, 'side question') } : undefined,
        shortened: (item.clipped && !whole?.has(id)) || undefined,
      });
    if (!spec) return;
    source(`spec:${id}`, { kind: 'words', text: spec.added });
    line(`spec:${id}`, {
      text: `Spec Kit: ${spec.choice === 'all' ? 'all steps' : 'stop after the tasks'}`,
      icon: icons.spec,
      opens: true,
    });
  };

  /** Words of the agent. */
  const reply = (item: Item) => {
    const { id } = item;
    source(id, { kind: 'reply', item });
    const text = whole?.get(id) ?? (item.partial && common.textOf?.(item)) ?? item.text ?? '';
    entries.push({ kind: 'answer', id, text: text || (item.text ?? '') });
    if (item.clipped && !whole?.has(id))
      line(`whole:${id}`, { text: SHORTENED, fix: { value: SHOW_WHOLE, label: 'Show full message' } });
  };

  const question = (id: string, asked: AskedQuestion, agent?: Subagent | string) => {
    const { lead, question: words } = askedLine(asked);
    const asker = typeof agent === 'string' ? 'A subagent' : agent && subagentName(agent);
    source(`asked:${id}`, { kind: 'asked', asked });
    const entry: AskedEntry = {
      kind: 'asked',
      id: `asked:${id}`,
      question: joined([lead, asker ? `${asker} asked ${words}` : words])!,
      answer: settledAnswer(asked).answer,
      opens: true,
    };
    entries.push(entry);
  };

  /** What of a turn stands in the conversation. */
  const standing = (view: TurnView, isLast: boolean, agents: Agents) => {
    const { turn, steps: ctx, caption, retried } = view;
    for (const entry of turn.entries) {
      // A request that waits is the card over the message field.
      if (entry.interaction?.state === 'pending' || !promoted(entry, ctx, ownsProduct)) continue;
      if (entry.interaction) {
        const { id, agent_id: asker } = entry.interaction;
        question(id, questionOf(undefined, entry.interaction, ctx.live)!, asker && (agents.get(asker) ?? asker));
        continue;
      }
      const { item } = entry;
      if (caption && item === turn.lastReply) continue;
      if (item.kind === 'user') message(item);
      else if (item.kind === 'assistant') reply(item);
      else if (item.kind === 'notice') notice(item, turn.entries);
      else {
        const live = itemLive(item, ctx);
        const asked = askedOn(item, ctx.approvals, live);
        const settled = asked && asked.outcome !== 'pending' ? asked : undefined;
        const product = callProduct(item);
        // A question that was answered with pictures alone keeps its line above them.
        if (settled && (!product || item.tool?.name === ASK_TOOL)) question(item.id, settled);
        if (product) app(item, product, product === 'images' ? 200 : 320);
        else if (!settled) entries.push(call(item, live, ctx.approvals.get(item.id), agents));
      }
    }
    // The end of the block tells of the last turn.
    const early = !isLast && !retried ? earlyEnd(turn.timing)?.word : undefined;
    if (early) line(`early:${turn.key}`, { text: early, tone: EARLY_TONE[early] });
  };

  /** What UAM or the provider says to the owner. */
  const notice = (item: Item, around: TurnView['turn']['entries']) => {
    const { id, text = '', completion } = item;
    if (item.plan) return void app(item, 'plan', 60);
    const says = (step: TimedStep) => {
      const of = sources.get(step.id);
      sources.delete(step.id);
      if (of) source(step.id.slice('step:'.length), of);
      line(step.id.slice('step:'.length), {
        text: [step.action, joined([step.subject, step.result])].filter(Boolean).join(' '),
        icon: step.icon,
        tone: step.tone,
        opens: step.opens,
      });
    };
    if (isUamNotice(item))
      return noteParts(text)
        .filter((part) => !cardedNote(part, common.carded))
        .forEach((part, i) => says(note(i ? `${id}:${i}` : id, part)));
    if (CHECK_GATE.test(text)) return says(check(id, text));
    const words = whole?.get(id) ?? text;
    // The summary of a completion is under its line, unless the reply above says the same.
    const replied = around.some((e) => e.item?.id === `completion-reply:${id}`);
    const summary = replied ? undefined : completion?.summary;
    const said = noticeLine(item, words);
    const first = firstLine(said);
    const more = summary ?? (said.trim().includes('\n') ? said : undefined);
    if (more) source(id, { kind: 'words', text: more });
    line(id, {
      text: first,
      opens: !!more || undefined,
      fix: item.clipped && !whole?.has(id) ? { value: SHOW_WHOLE, label: 'Show full message' } : undefined,
    });
  };

  return { entries, sources, source, message, standing, stepsOf, line };
}

/** How the line of a turn says an early end. */
function earlyState(early: TurnEnding | undefined): Pick<TurnEntry, 'state' | 'stateLabel' | 'tone'> {
  if (!early) return {};
  if (early.sentence)
    return inLine(early) ? { state: 'failed', stateLabel: `Failed: ${early.sentence}`, tone: 'danger' } : {};
  if (early.word === 'Failed') return { state: 'failed' };
  return { state: 'stopped', stateLabel: early.word, tone: EARLY_TONE[early.word] };
}
/** The cause of an early end, when it has a line of its own. */
function causeOf(early: TurnEnding | undefined): string | undefined {
  if (!early?.sentence || inLine(early)) return undefined;
  const { retry, sentence, word } = early;
  if (!retry) return `${word}: ${sentence}`;
  return `${sentence} Retrying at ${clockTime(retry.at)} (${retry.attempt} of ${retry.of}).`;
}

/** What the end of a turn says of its files. */
function filesPart(edits: TurnView['edits'], changed: TurnView['turn']['timing'] | null): TurnPart[] {
  const changes = changed?.changes;
  const empty = changes?.status === 'available' && !changes.files && !changes.omitted;
  const own = changes?.status === 'available' && !empty ? changes : undefined;
  const files = own ? (own.files ?? 0) : (edits?.count ?? edits?.files.length);
  if (files === undefined) return [];
  return [
    {
      id: SHOW_FILES,
      text: `${files} ${files === 1 ? 'file' : 'files'}`,
      added: own ? (own.additions ?? 0) : edits?.counts?.additions,
      removed: own ? (own.deletions ?? 0) : edits?.counts?.deletions,
      opens: !!own || !!edits?.onOpen || undefined,
    },
  ];
}

const claimsPart = (n: number): TurnPart[] =>
  n ? [{ id: 'claims', text: `${plural(n, 'claim')} contradicted`, tone: 'danger' }] : [];
const words = (id: string, text: string | false | undefined): TurnPart[] => (text ? [{ id, text }] : []);

/** The end of a turn that has nothing in it. */
function emptyEntry({ key, timing, empty, ending }: Extract<Part, { kind: 'empty' }>): ConversationEntry[] {
  const early = earlyEnd(timing, ending);
  const took = workedMs(timing);
  if (took === undefined && !early && !empty) return [];
  const cause = causeOf(early);
  const id = `turn:${key}`;
  return [
    ...(cause ? [{ kind: 'line' as const, id: `cause:${key}`, text: cause, tone: EARLY_TONE[early!.word] }] : []),
    ...(took !== undefined || !cause || ending?.detail
      ? [
          {
            kind: 'turn' as const,
            id,
            took,
            ...earlyState(early),
            parts: words('silent', empty && !early && 'No reply'),
            opens: !!ending?.detail || undefined,
          },
        ]
      : []),
  ];
}

/** The entries of a block: what of its turns stands in the conversation, then its one line with the steps. */
function blockEntries(
  block: Block,
  views: TurnView[],
  common: Common,
  {
    agents,
    claims,
    unproven,
    asides,
    peers,
  }: {
    agents: Agents;
    /** How many claims of each turn the record contradicts. */ claims: readonly number[];
    /** A claim has nothing in the record: the details say which. */ unproven: boolean;
    asides: readonly number[];
    peers: ReadonlyMap<string, TurnPeer>;
  },
) {
  const make = maker(common);
  const { entries, source, stepsOf } = make;
  const { sessions, agentId } = common;
  const { turns, away, runs, timing, ending, subagentsEnded } = block;
  const view = views.at(-1)!;
  views.forEach((one) => make.standing(one, one === view, agents));
  const several = turns.length + away.length > 1;
  const partOf = (one: TurnView, i: number): TimedStep => {
    const { turn, edits, early, working, noReply } = one;
    const id = `part:${turn.key}`;
    source(id, { kind: 'part', view: one });
    const reason = turn.began ? beganWords(turn.began, sessions) : turn.key === 'start' ? 'Earlier' : 'Your message';
    const [files] = filesPart(edits, turn.record?.own ?? null);
    const since = turn.timing?.started_at ?? turn.entries[0]?.item?.time;
    return {
      kind: 'step',
      id,
      icon: common.icons.message,
      action: reason,
      clock: true,
      since,
      at: since ? Date.parse(since) : undefined,
      to: !working && turn.timing?.ended_at ? Date.parse(turn.timing.ended_at) : undefined,
      took: working ? undefined : workedMs(turn.timing),
      state: early && early.word !== 'Failed' ? 'stopped' : early && 'failed',
      result: joined([
        early?.word,
        claims[i] > 0 && `${plural(claims[i], 'claim')} contradicted`,
        files && `${files.text}${files.added === undefined ? '' : ` +${files.added} −${files.removed ?? 0}`}`,
        noReply && !early && 'No reply',
      ]),
      tone: early?.word === 'Failed' || claims[i] > 0 ? 'danger' : undefined,
      opens: true,
      steps: stepsOf(one, agents),
    };
  };
  const steps = () => (several ? views.map(partOf) : stepsOf(view, agents));
  const id = `turn:${block.id}`;
  if (runs) {
    source(id, { kind: 'turn', block, views, said: view, ending });
    return { ...make, running: { id, steps } };
  }
  if (!several && !hasHead(block, view)) return make;
  // The line's copy and menu are for the last reply that stands above it.
  const said = (several && views.filter((v) => v.turn.end && !v.exchange).at(-1)) || view;
  const { edits, changed } = several
    ? filesOf(views, away)
    : { edits: view.edits, changed: view.turn.record?.own ?? view.turn.end?.timing };
  const { early } = view;
  const threads = agentId ? [] : threadNews(turns, away, peers);
  const answered = views.every((v) => v.exchange && !v.stands);
  const [other, ...more] = threads;
  const counted = other && more.length > 0 && `${threads.length} threads`;
  const asked = answered && other && (counted || threadName(sessions, other.id, other.name));
  const noReply = several ? view.noReply && views.every((v) => !v.turn.lastReply && !v.turn.final) : view.noReply;
  const parts: TurnPart[] = [
    ...claimsPart(claims.reduce((n, one) => n + one, 0)),
    ...words('silent', noReply && !early && 'No reply'),
    ...words('subagents', subagentsEnded),
    ...words('news', !asked && other && (counted || threadWords(other, sessions))),
    ...filesPart(edits, changed ?? null),
  ];
  const cause = causeOf(early);
  if (cause) make.line(`cause:${block.id}`, { text: cause, tone: EARLY_TONE[early!.word] });
  const { summary, turn } = view;
  const opens =
    away.length > 0 ||
    summary.count > 0 ||
    turn.spawned.length > 0 ||
    !!timing?.output_tokens ||
    !!timing?.budget_wrap_at ||
    !!timing?.todo?.total ||
    claims.some(Boolean) ||
    unproven ||
    !!asides.at(-1) ||
    !!view.gitlab?.length ||
    !!ending?.detail;
  const took = workedMs(timing);
  if (!opens && !several && !early && !asked && !parts.length && took === undefined && !turn.end) return make;
  source(id, { kind: 'turn', block, views, said, ending });
  const listed = several || opens ? steps() : [];
  entries.push({
    kind: 'turn',
    id,
    text: asked ? `Answered ${asked}` : undefined,
    ...earlyState(early),
    took,
    parts: parts.length ? parts : undefined,
    time: view.turn.timing?.ended_at ?? view.turn.end?.at,
    opens: opens || undefined,
    steps: listed.length ? listed : undefined,
  });
  return make;
}

/** `now`, or what the last list has under its name while it says the same: an entry is a new object only when it changed. */
function kept<Of extends ConversationEntry>(before: ReadonlyMap<string, ConversationEntry>, now: Of): Of {
  if ('steps' in now && now.steps) now = { ...now, steps: now.steps.map((step) => kept(before, step)) };
  const old = before.get(now.id);
  return old && sameData(old, now) ? (old as Of) : now;
}
function* deep(entries: readonly ConversationEntry[]): Generator<[string, ConversationEntry]> {
  for (const entry of entries) {
    yield [entry.id, entry];
    if ('steps' in entry && entry.steps) yield* deep(entry.steps);
  }
}

/** The last value again, while a new one says the same. */
function steady<T>(same: (a: T, b: T) => boolean): (value: T) => T {
  let held: T | undefined;
  return (value) => (held !== undefined && same(held, value) ? held : (held = value));
}
/** The subagents that lines of a block name. */
function namedAgents(turns: Block['turns'], agents: Agents): Map<string, Subagent> {
  const named = new Map<string, Subagent>();
  if (!agents.size) return named;
  const add = (id: string | undefined) => {
    const agent = id && agents.get(id);
    if (agent) named.set(agent.id, agent);
  };
  for (const { entries } of turns)
    for (const { item, interaction } of entries) {
      add(interaction?.agent_id);
      add(agentIdOf(item?.tool));
      if (item?.subagent_end) for (const one of endsOf(item)) add(one.subagent_end?.id);
    }
  return named;
}
const NONE: ReadonlyMap<string, never> = new Map<string, never>();

/** The entries of a conversation, and what each one was made of, by its name. */
export interface Entries {
  entries: ConversationEntry[];
  running?: Running;
  source: (id: string) => EntrySource | undefined;
}

/**
 * The entries of one conversation. Made one time for each conversation, because it keeps what it made: a part whose items
 * and facts are the same is not read again, and an entry that says the same is the same object.
 */
export function conversationEntries(): (items: Item[], facts: EntryFacts) => Entries {
  const partsOf = conversationParts();
  const commonOf = steady<Common>(sameFacts);
  const namesOf = steady<readonly NamedThread[]>(sameData);
  /** What folds in a block, as it was when the reader left the end of the conversation (`Block.hold`). */
  let folded = new Map<string, ReadonlyMap<string, boolean>>();
  let made = new Map<string, Made>();
  let last: Entries = { entries: [], source: () => undefined };
  /** The steps of the running turn as they were last asked for. */
  let ran: readonly TimedStep[] = [];

  return (items, facts) => {
    const { sessionId, agentId, replyActions, changedLine, onOpenChanges, claims = NONE, asides = NONE } = facts;
    const { parts, ...read } = partsOf({ ...facts, items });
    const common = commonOf({
      icons: facts.icons,
      textOf: facts.textOf,
      whole: facts.whole,
      fileUrl: facts.fileUrl,
      started: read.started,
      carded: read.carded,
      sessions: namesOf(facts.sessions.map(({ id, name, title }) => ({ id, name, title }))),
      agentId,
    });
    const agents = new Map(facts.subagents.map((agent) => [agent.id, agent]));
    const shared: Shared = {
      ...read,
      agentId,
      sessionId,
      peers: agentId ? undefined : read.peers,
      replyActions,
      changedLine,
      onOpenChanges,
    };
    const next = new Map<string, Made>();
    const holds: typeof folded = new Map();
    /** What a part made of the same facts, or `make` now. */
    const part = (name: string, told: readonly unknown[], make: () => Omit<Made, 'told'>) => {
      const held = made.get(name);
      if (held && sameList(held.told, told)) return void next.set(name, held);
      const { entries, sources, running } = make();
      let steps: readonly TimedStep[] | undefined;
      const stepsNow = () => {
        if (!steps) {
          const before = new Map(deep(ran));
          steps = ran = running!.steps().map((step) => kept(before, step));
        }
        return steps;
      };
      const before = held && new Map(deep(held.entries));
      next.set(name, {
        told,
        sources,
        entries: before ? entries.map((entry) => kept(before, entry)) : entries,
        running: running && { id: running.id, steps: stepsNow },
      });
    };
    for (const one of parts) {
      if (one.kind === 'message') {
        const n = (one.asideTurn && asides.get(one.asideTurn)) || 0;
        part(`message:${one.item.id}`, [common, one.item, one.asideTurn, n], () => {
          const make = maker(common);
          make.message(one.item, one.asideTurn, n);
          return make;
        });
      } else if (one.kind === 'empty') {
        if (one.runs) continue;
        part(`empty:${one.key}`, [one.timing, one.empty, one.ending], () => ({
          entries: emptyEntry(one),
          sources: new Map(one.ending?.detail ? [[`turn:${one.key}`, { kind: 'words', text: one.ending.detail }]] : []),
        }));
      } else {
        const { block } = one;
        const folds = blockFolds(block, shared);
        const was = folded.get(block.id);
        const holding = new Map([...folds.names].map(([name, is]) => [name, block.hold ? (was?.get(name) ?? is) : is]));
        holds.set(block.id, holding);
        const views = blockViews(block, shared, folds, holding, facts.origin);
        const named = namedAgents(block.turns, agents);
        const judged = views.map(({ turn }) => (turn.end && claims.get(turn.lastReply?.id ?? '')) || undefined);
        const wrong = judged.map((one) => one?.contradicted.length ?? 0);
        const unproven = judged.some((one) => one?.unrecorded.length);
        const aside = views.map(({ turn }) => (turn.end && asides.get(turn.end.turn)) || 0);
        part(
          `block:${block.id}`,
          [
            common,
            block.timing,
            block.runs,
            block.subagentsEnded,
            block.ending,
            block.away.length,
            ...block.away,
            ...views,
            ...named.values(),
            ...wrong,
            unproven,
            ...aside,
          ],
          () =>
            blockEntries(block, views, common, {
              agents: named,
              claims: wrong,
              unproven,
              asides: aside,
              peers: read.peers,
            }),
        );
      }
    }
    const same = sameList([...made.values()], [...next.values()]);
    made = next;
    folded = holds;
    if (same) return last;
    const all = [...next.values()];
    return (last = {
      entries: all.flatMap((one) => one.entries),
      running: all.find((one) => one.running)?.running,
      source: (id) => all.find((one) => one.sources.has(id))?.sources.get(id),
    });
  };
}
