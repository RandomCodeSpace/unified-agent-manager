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
import type { Item, SessionSummary, Subagent, TurnPeer, TurnReceipts, TurnTiming } from '../api';
import type { Fault } from '../lib/undrawn.ts';
import { formatSize, kindOf } from '../lib/attachments.ts';
import { parseCardPress } from '../lib/cardPress.ts';
import type { GitLabOrigin } from '../lib/gitlabRefs.ts';
import { HELD_PREVIEW, heldText } from '../lib/heldText.ts';
import { plural } from '../lib/plural.ts';
import { downloadUrl } from '../lib/preview.ts';
import { sameData, sameFacts } from '../lib/sameProps.ts';
import { splitSpecKit } from '../lib/specKit.ts';
import { subagentName } from '../lib/subagents.ts';
import { itemLive, workedMs } from '../lib/transcript/activity.ts';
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
import { beganWords, threadName, threadNews, threadWords } from '../lib/transcript/news.ts';
import { CHECK_GATE, cardedNote, isUamNotice, noteParts, noticeLine } from '../lib/transcript/notes.ts';
import { agentIdOf } from '../lib/transcript/timeline.ts';
import { callProduct, firstLine, rerunShown } from '../lib/transcript/tools.ts';
import { EARLY_TONE, earlyEnd, inLine, type TurnEnding } from '../lib/transcript/turns.ts';
import { blockFolds, blockViews, filesOf, hasHead, type Shared, type TurnView } from '../lib/transcript/views.ts';
import { incomingEntry, joined } from './entryNews.ts';
import type { Agents, EntrySource, Icons, IncomingEntry, TimedStep, Told } from './entryNews.ts';
import { stepMaker } from './entrySteps.ts';
import { entryMemory } from './entryMemory.ts';
import { stepTimes, type StepTurn, type TimedSteps } from './stepScale.ts';

/** What only this app can draw: a rare form of the owner's message, a plan, and what a call made for the person. */
export interface AppEntry extends OwnEntry {
  what: 'message' | 'plan' | 'chart' | 'artifact' | 'images';
  item: Item;
}
/** A part that failed to draw keeps its text and a report of the error. */
export interface UndrawnEntry extends OwnEntry {
  what: 'undrawn';
  fault: Fault;
  text: () => string;
}
/** Words of the agent. */
export interface ReplyEntry extends AnswerEntry {
  /** The subagents of its turn: their names in it open them. */
  agents?: readonly Pick<Subagent, 'id' | 'name'>[];
}
export type ConversationEntry =
  | Exclude<Entry, OwnEntry | AnswerEntry | { kind: 'incoming' }>
  | ReplyEntry
  | AppEntry
  | IncomingEntry
  | UndrawnEntry;

/** What the owner's press for the whole text of a shortened message gave. While the text is on its way, nothing. */
export interface Whole {
  text?: string;
  error?: string;
}

/** What the entries are made of, besides the items. */
export interface EntryFacts extends Omit<Conversation, 'items'> {
  sessionId: string;
  icons: Icons;
  /** Whether a turn tells of the files that its calls named. */
  changedLine: boolean;
  onOpenChanges?: Shared['onOpenChanges'];
  /** The Threads that the list has: a line names one as the list does. */
  sessions: readonly SessionSummary[];
  /** The text of an item that still grows, as a source (`GrowingTexts`). */
  textOf?: (item: Item) => AnswerEntry['text'];
  drawn?: (text: string) => string;
  /** The Thread's project, when it is a signed-in GitLab one. */
  origin?: GitLabOrigin;
  /** The claims of a reply that the record judged, by its id. */
  claims?: ReadonlyMap<string, TurnReceipts>;
  /** The replies that cite items which the record knows. */
  cited?: ReadonlySet<string>;
  /** How many side questions a turn has, by its key. */
  asides?: ReadonlyMap<string, number>;
  /** The whole texts of shortened messages that the owner asked for, by id. */
  whole?: ReadonlyMap<string, Whole>;
  /** The address of a file of a message. */
  fileUrl?: (attachmentId: string) => string;
  fileHref?: Told['fileHref'];
}

/** What all parts of one conversation read of its facts. It is the same object while they say the same. */
export type Common = Told &
  Pick<EntryFacts, 'textOf' | 'whole' | 'fileUrl' | 'agentId' | 'sessionId'> & {
    drawn?: (text: string, item: Item) => string;
  };

/** The turn that runs. It has no line in the conversation: the message field says what it does now and has its steps. */
export interface Running {
  /** The name of its line when it is over. `source` has the turn by it. */ id: string;
  /** Its steps at this moment, which has its place on their scale. They are made only while they are open. */
  steps: (now: number) => TimedSteps;
}

const ACCEPTED_STEER = 'Accepted: sent to the agent, delivery not confirmed yet';
const SHORTENED = 'Shortened here to save memory.';
/** The service holds the text shortened, or does so when the growing reply ends. */
const isHeld = ({ clipped, partial, kind, text }: Item) =>
  clipped || (partial && kind === 'assistant' && (text?.length ?? 0) > HELD_PREVIEW);
/** Words that show as they are, where Nodaic reads Markdown. */
const written = (words: string) => words.replace(/[\\`*_[\]<>&~$|!#]/g, '\\$&');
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
  /** The text that shows of an item, which the service can hold shortened. */
  const shown = (item: Item) => whole?.get(item.id)?.text ?? (isHeld(item) ? heldText(item.text) : (item.text ?? ''));
  /** How the whole text of a shortened item comes; nothing when all of it shows. */
  const wholeOf = (item: Item) => {
    if (!isHeld(item)) return undefined;
    const asked = whole?.get(item.id);
    if (asked?.text !== undefined) return undefined;
    if (asked?.error) return { says: asked.error, fix: { value: SHOW_WHOLE, label: 'Retry' } };
    if (asked) return { says: 'Loading the full message…' };
    return { fix: { value: SHOW_WHOLE, label: 'Show full message' } };
  };

  /** A message of the owner. */
  const message = (item: Item, asideTurn?: string, asides = 0) => {
    const { id } = item;
    if (bareContinuation(item)) return void line(id, { text: 'Autopilot continued.' });
    const text = shown(item);
    if (typeof text !== 'string') throw new TypeError('Expected the text of a message');
    const rest = wholeOf(item);
    source(id, { kind: 'message', item, asideTurn });
    if (!item.clipped && (rerunShown(text) !== null || parseCardPress(text))) return void app(item, 'message', 90);
    const spec = splitSpecKit(text);
    const files = (item.attachments ?? []).map((file, i) => {
      const size = file.size === undefined ? undefined : formatSize(file.size);
      // An older message has files that UAM keeps no copy of.
      if (!file.id) return { id: `gone:${i}`, name: file.name, detail: 'no copy stored', opens: false };
      const url = common.fileUrl?.(file.id);
      if (!url || kindOf(file.mime) !== 'image') return { id: file.id, name: file.name, detail: size, href: url };
      return { id: file.id, name: file.name, detail: size, picture: url, original: url, download: downloadUrl(url) };
    });
    const own = spec ? spec.own : text;
    const steer: Pick<UserEntry, 'state' | 'note'> =
      item.steer_status === 'accepted'
        ? { state: 'sending', note: ACCEPTED_STEER }
        : item.steer_status === 'not_delivered'
          ? { state: 'failed', note: 'Not delivered' }
          : { note: item.delivery === 'autopilot' ? 'Autopilot' : undefined };
    if (own || !spec)
      entries.push({
        kind: 'user',
        id,
        // A message of only file references, which the item does not list, says so.
        text: own || (item.attachments?.length || item.clipped ? '' : 'No text'),
        time: item.time,
        files: files.length ? files : undefined,
        ...steer,
        ...(rest?.says ? { note: rest.says } : {}),
        fix: rest?.says
          ? rest.fix
          : asides
            ? { value: SHOW_ASIDES, label: plural(asides, 'side question') }
            : undefined,
        shortened: (rest && !rest.says) || undefined,
      });
    item.attachments?.forEach((file) => {
      if (file.not_native)
        line(`${id}:${file.id ?? file.name}`, {
          text: `This model can’t take ${written(file.name)} as a PDF. The agent got the file to read with the tools on this machine instead, which can miss scanned pages, images and layout, or fail without a PDF text tool.`,
          icon: icons.warning,
          tone: 'warning',
        });
    });
    if (!spec) return;
    source(`spec:${id}`, { kind: 'words', text: spec.added });
    line(`spec:${id}`, {
      text: `Spec Kit: ${spec.choice === 'all' ? 'all steps' : 'stop after the tasks'}`,
      icon: icons.spec,
      opens: true,
    });
  };

  const incoming = (item: Item, from: TurnPeer | NonNullable<Item['subagent_message']>, agent?: Subagent) => {
    const entry = incomingEntry(item, shown(item), common, from, agent);
    const { id, text } = entry;
    entries.push(entry);
    source(id, { kind: 'words', text });
    const rest = wholeOf(item);
    if (rest) line(`whole:${id}`, { text: rest.says ?? SHORTENED, fix: rest.fix });
  };

  /** Words of the agent. */
  const reply = (item: Item, spawned: readonly Subagent[]) => {
    const { id } = item;
    source(id, { kind: 'reply', item });
    const text = shown(item);
    entries.push({
      kind: 'answer',
      id,
      text: (item.partial && !isHeld(item) && common.textOf?.(item)) || (common.drawn?.(text, item) ?? text),
      agents: spawned.length ? spawned.map(({ id, name }) => ({ id, name })) : undefined,
    });
    const rest = wholeOf(item);
    if (rest) line(`whole:${id}`, { text: rest.says ?? SHORTENED, fix: rest.fix });
  };

  const question = (id: string, asked: AskedQuestion, agent?: Subagent | string) => {
    const { lead, question: words } = askedLine(asked);
    const asker = typeof agent === 'string' ? 'A subagent' : agent && subagentName(agent);
    const result = settledAnswer(asked);
    source(`asked:${id}`, { kind: 'asked', asked, agent: typeof agent === 'object' ? agent.id : undefined });
    const entry: AskedEntry = {
      kind: 'asked',
      id: `asked:${id}`,
      question: joined([lead, asker ? `${asker} asked ${words}` : words])!,
      answer: result.answer,
      tone: result.failed || asked.outcome === 'declined' ? 'danger' : undefined,
      opens: true,
    };
    entries.push(entry);
  };

  /** What of a turn stands in the conversation. */
  const standing = (view: TurnView, isLast: boolean, agents: Agents) => {
    const { turn, steps: ctx, caption, retried } = view;
    for (const entry of view.stands) {
      // A request that waits is the card over the message field.
      if (entry.interaction?.state === 'pending') continue;
      if (entry.interaction) {
        const { id, agent_id: asker } = entry.interaction;
        question(id, questionOf(undefined, entry.interaction, ctx.live)!, asker && (agents.get(asker) ?? asker));
        continue;
      }
      const { item } = entry;
      if (caption && item === turn.lastReply) continue;
      const peer = item.kind === 'user' && ctx.peers?.get(item.id);
      if (peer) incoming(item, peer);
      else if (item.subagent_message) incoming(item, item.subagent_message, agents.get(item.subagent_message.id));
      else if (item.kind === 'user') message(item);
      else if (item.kind === 'assistant') reply(item, turn.spawned);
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
        text: written([step.action, joined([step.subject, step.result])].filter(Boolean).join(' ')),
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
    const words = shown(item);
    // The summary of a completion is under its line, unless the reply above says the same.
    const replied = around.some((e) => e.item?.id === `completion-reply:${id}`);
    const summary = replied ? undefined : completion?.summary;
    const rest = wholeOf(item);
    const said = noticeLine(item, words);
    const more = summary ?? (said.trim().includes('\n') ? said : undefined);
    if (more) source(id, { kind: 'words', text: more });
    line(id, {
      text: more ? written(firstLine(said)) : said.trim(),
      opens: !!more || undefined,
    });
    if (rest) line(`whole:${id}`, { text: rest.says ?? SHORTENED, fix: rest.fix });
  };

  return { entries, sources, source, message, incoming, standing, stepsOf, line };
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
function causeOf(early: TurnEnding | undefined): Omit<LineEntry, 'id' | 'kind'> | undefined {
  if (!early?.sentence || inLine(early)) return undefined;
  const { retry, sentence, word } = early;
  const tone = EARLY_TONE[word];
  if (!retry) return { text: written(`${word}: ${sentence}`), tone, alert: word === 'Failed' };
  return { text: `${written(sentence)} Retrying in {time} (${retry.attempt} of ${retry.of}).`, tone, until: retry.at };
}

/** The files that the line of a block tells of. */
export const blockFiles = (
  { turns, away }: Pick<Block, 'turns' | 'away'>,
  views: readonly TurnView[],
): ReturnType<typeof filesOf> => {
  if (turns.length + away.length > 1) return filesOf([...views], away);
  const { edits, turn } = views.at(-1)!;
  return { edits, changed: turn.record?.own ?? turn.end?.timing ?? null };
};
/** The turn whose side questions stand in its details: at the message of the owner they stand while no reply ended it. */
export const asideTurnOf = ({ turn }: TurnView) => turn.end?.turn ?? (turn.began && turn.key);

/** What the record of a turn has of its changes: nothing when it changed no files. */
export const changesOf = (timing: TurnTiming | null | undefined) => {
  const changes = timing?.changes;
  return changes?.status === 'available' && !changes.files && !changes.omitted ? undefined : changes;
};

/** What the end of a turn says of its files. */
function filesPart(edits: TurnView['edits'], changed: TurnTiming | null): TurnPart[] {
  const changes = changesOf(changed);
  const own = changes?.status === 'available' ? changes : undefined;
  const files = own ? (own.files ?? 0) : (edits?.count ?? edits?.files.length);
  if (files === undefined) return [];
  return [
    {
      id: SHOW_FILES,
      text: `${files} ${files === 1 ? 'file' : 'files'}`,
      // Nothing added says nothing.
      added: (own ?? edits?.counts)?.additions || undefined,
      removed: (own ?? edits?.counts)?.deletions || undefined,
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
    ...(cause ? [{ kind: 'line' as const, id: `cause:${key}`, ...cause }] : []),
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
    details,
    asides,
    peers,
  }: {
    agents: Agents;
    /** How many claims of each turn the record contradicts. */ claims: readonly number[];
    /** The details say something of its replies: a claim without a record, or the items that they cite. */ details: boolean;
    asides: readonly number[];
    peers: ReadonlyMap<string, TurnPeer>;
  },
) {
  const make = maker(common);
  const { entries, sources, source, stepsOf } = make;
  const { sessions, agentId } = common;
  const { turns, away, runs, timing, ending, subagentsEnded } = block;
  const view = views.at(-1)!;
  views.forEach((one) => make.standing(one, one === view, agents));
  const several = turns.length + away.length > 1;
  const partOf = (one: TurnView, i: number): StepTurn => {
    const { turn, edits, early, working, noReply } = one;
    const { began } = turn;
    const id = `part:${turn.key}`;
    const { steps, ...own } = turnOf(one);
    // The step that says why the turn began is its head: nothing says it a second time.
    const reason = `step:${began?.id}`;
    const reasons = began ? steps.filter((step) => step.id === reason || step.id.startsWith(`${reason}:`)) : [];
    const head = reasons.length === 1 ? reasons[0] : undefined;
    source(id, { kind: 'part', view: one, head: head && sources.get(head.id) });
    const [files] = filesPart(edits, turn.record?.own ?? null);
    const failed = early?.word === 'Failed' || claims[i] > 0;
    const part: TimedStep = {
      kind: 'step',
      id,
      icon: head?.icon ?? common.icons.message,
      action: head?.action ?? (began ? beganWords(began, sessions) : turn.key === 'start' ? 'Earlier' : 'Your message'),
      subject: head?.subject,
      since: turn.timing?.started_at ?? turn.entries[0]?.item?.time,
      took: working ? undefined : workedMs(turn.timing),
      state: working ? 'running' : early && early.word !== 'Failed' ? 'stopped' : early ? 'failed' : head?.state,
      result: joined([
        head?.result,
        early?.word,
        claims[i] > 0 && `${plural(claims[i], 'claim')} contradicted`,
        files &&
          [files.text, files.added && `+${files.added}`, files.removed && `−${files.removed}`]
            .filter(Boolean)
            .join(' '),
        noReply && !early && 'No reply',
      ]),
      tone: failed ? 'danger' : head?.tone,
      opens: true,
    };
    return { ...own, part, steps: steps.flatMap((step) => (step === head ? (step.steps ?? []) : [step])) };
  };
  const turnOf = (one: TurnView): StepTurn => ({
    steps: stepsOf(one, agents),
    timing: one.turn.timing,
    requests: [...one.steps.approvals.values()].flat(),
  });
  const steps = () => (several ? views.map(partOf) : [turnOf(view)]);
  const id = `turn:${block.id}`;
  if (runs) {
    source(id, { kind: 'turn', block, views, said: view, ending });
    let made: readonly StepTurn[] | undefined;
    return { ...make, running: { id, steps: (now: number) => stepTimes((made ??= steps()), now) } };
  }
  if (!several && !hasHead(block, view)) return make;
  // The line's copy and menu are for the last reply that stands above it.
  const said = (several && views.filter((v) => v.turn.end && !v.exchange).at(-1)) || view;
  const { edits, changed } = blockFiles(block, views);
  const { early } = view;
  const threads = agentId ? [] : threadNews(turns, away, peers);
  const answered = views.every(
    (v) => v.exchange && v.stands.every(({ item }) => item?.kind === 'user' && peers.has(item.id)),
  );
  const [other, ...more] = threads;
  const counted = other && more.length > 0 && `${threads.length} threads`;
  const asked = answered && other && (counted || threadName(sessions, other.id, other.name));
  const noReply = several ? view.noReply && views.every((v) => !v.turn.lastReply && !v.turn.final) : view.noReply;
  const parts: TurnPart[] = [
    ...claimsPart(claims.reduce((n, one) => n + one, 0)),
    ...words('silent', noReply && !early && 'No reply'),
    ...words('subagents', subagentsEnded),
    ...words('news', !asked && other && (counted || threadWords(other, sessions))),
    ...filesPart(edits, changed),
  ];
  const cause = causeOf(early);
  if (cause) make.line(`cause:${block.id}`, cause);
  const { turn } = view;
  const opens =
    away.length > 0 ||
    view.hasSteps ||
    turn.spawned.length > 0 ||
    !!timing?.output_tokens ||
    !!timing?.budget_wrap_at ||
    !!timing?.todo?.total ||
    claims.some(Boolean) ||
    details ||
    !!asides.at(-1) ||
    !!view.gitlab?.length ||
    !!ending?.detail;
  const took = workedMs(timing);
  const state = earlyState(early);
  if (!opens && !several && !state.state && !asked && !parts.length && took === undefined && !turn.end) return make;
  source(id, { kind: 'turn', block, views, said, ending });
  const listed = several || opens ? stepTimes(steps()) : undefined;
  entries.push({
    kind: 'turn',
    id,
    text: asked ? `Answered ${asked}` : undefined,
    ...state,
    took,
    parts: parts.length ? parts : undefined,
    time: view.turn.timing?.ended_at ?? view.turn.end?.at,
    opens: opens || undefined,
    ...(listed?.steps.length ? listed : undefined),
  });
  return make;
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
      add(item?.subagent_message?.id);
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
  const remember = entryMemory();
  const commonOf = steady<Omit<Common, 'sessions' | 'whole'>>(sameFacts);
  const timingsOf = steady<EntryFacts['turnTimings']>(sameData);
  /** What folds in a block, as it was when the reader left the end of the conversation (`Block.hold`). */
  let folded = new Map<string, ReadonlyMap<string, boolean>>();
  return (items, facts) => {
    const { sessionId, agentId, changedLine, onOpenChanges, claims = NONE, asides = NONE, cited } = facts;
    const { parts, ...read } = partsOf({ ...facts, turnTimings: timingsOf(facts.turnTimings), items });
    const common = commonOf({
      sessionId,
      icons: facts.icons,
      textOf: facts.textOf,
      drawn: facts.drawn,
      fileUrl: facts.fileUrl,
      fileHref: facts.fileHref,
      workdir: facts.workdir,
      started: read.started,
      carded: read.carded,
      agentId,
    });
    const agents = new Map(facts.subagents.map((agent) => [agent.id, agent]));
    const shared: Shared = {
      carded: read.carded,
      subagentOf: read.subagentOf,
      approvals: read.approvals,
      scratch: read.scratch,
      agentId,
      sessionId,
      peers: agentId ? undefined : read.peers,
      changedLine,
      onOpenChanges,
    };
    const holds: typeof folded = new Map();
    const { part, finish } = remember(common, facts);
    for (const one of parts) {
      if (one.kind === 'message') {
        const n = (one.asideTurn && asides.get(one.asideTurn)) || 0;
        const sender = one.item.subagent_message;
        const agent = sender ? agents.get(sender.id) : undefined;
        part(one, [common, one.item, one.asideTurn, n, facts.whole?.get(one.item.id), agent], (given) => {
          const make = maker(given);
          if (sender) make.incoming(one.item, sender, agent);
          else make.message(one.item, one.asideTurn, n);
          return make;
        });
      } else if (one.kind === 'empty') {
        if (one.runs) continue;
        part(one, [one.timing, one.empty, one.ending], () => ({
          entries: emptyEntry(one),
          sources: new Map(
            one.ending?.detail ? [[`turn:${one.key}`, { kind: 'words', text: one.ending.detail, plain: true }]] : [],
          ),
        }));
      } else {
        const { block } = one;
        const folds = blockFolds(block, shared);
        const was = folded.get(block.id);
        const holding = new Map([...folds.names].map(([name, is]) => [name, block.hold ? (was?.get(name) ?? is) : is]));
        holds.set(block.id, holding);
        const views = blockViews(block, shared, folds, holding, facts.origin);
        const named = namedAgents(block.turns, agents);
        // The owner can have asked for one long text. Only its own block needs it.
        const whole = facts.whole;
        const shown = whole?.size
          ? block.turns.flatMap((turn) =>
              turn.entries.flatMap(({ item }) => (item && whole.has(item.id) ? [item.id, whole.get(item.id)] : [])),
            )
          : [];
        const judged = views.map(({ turn }) => (turn.end && claims.get(turn.lastReply?.id ?? '')) || undefined);
        const wrong = judged.map((one) => one?.contradicted.length ?? 0);
        const details =
          judged.some((one) => one?.unrecorded.length) ||
          views.some(({ turn }) => !!turn.end && !!cited?.has(turn.lastReply?.id ?? ''));
        const aside = views.map((view) => asides.get(asideTurnOf(view) ?? '') ?? 0);
        part(
          one,
          [
            common,
            block.timing,
            block.runs,
            block.runs ? facts.sessions : undefined,
            block.subagentsEnded,
            block.ending,
            block.away.length,
            ...block.away,
            ...views,
            ...named.values(),
            ...shown,
            ...wrong,
            details,
            ...aside,
          ],
          (given) =>
            blockEntries(block, views, given, {
              agents: named,
              claims: wrong,
              details,
              asides: aside,
              peers: read.peers,
            }),
        );
      }
    }
    folded = holds;
    return finish();
  };
}
