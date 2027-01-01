// What UAM and other agents tell in a conversation, and the prompts that began a turn, as Nodaic entries.
import type { IncomingEntry as IncomingMessage, StepEntry } from '@nodaic/chat/next';
import type { ChildThread, Interaction, Item, Subagent, TurnPeer } from '../api';
import { subagentName } from '../lib/subagents.ts';
import { endsOf, type ThreadArrival } from '../lib/transcript/arrivals.ts';
import type { AskedQuestion } from '../lib/transcript/asked.ts';
import type { Block, Parts } from '../lib/transcript/conversation.ts';
import {
  UAM_PROMPTS,
  agentArrival,
  arrivalWords,
  cacheWords,
  ciCaption,
  endsWords,
  peerArrival,
  promptWords,
  threadName,
  type Arrival,
  type ThreadLookup,
  type UamPromptTurn,
} from '../lib/transcript/news.ts';
import {
  CHECK_GATE,
  RESUME_WARNING,
  cardedNote,
  checkOf,
  isUamNotice,
  noteOf,
  noteParts,
  resumeWords,
} from '../lib/transcript/notes.ts';
import type { StepIcon } from '../lib/transcript/timeline.ts';
import { firstLine, peerText } from '../lib/transcript/tools.ts';
import type { TurnEnding } from '../lib/transcript/turns.ts';
import type { TurnView } from '../lib/transcript/views.ts';

/** An incoming message has a sender. It has no owner actions or place on the owner's rail. */
export interface IncomingEntry extends IncomingMessage {
  from: 'Thread' | 'Subagent';
  /** The sender's stable id while it can still be opened. */
  target?: string;
}

/** Thread questions, replies and steers come in a quoted envelope. Subagent conversations carry the sender separately. */
export function incomingEntry(
  item: Item,
  body: string,
  { sessions, sessionId }: { sessions: ThreadLookup; sessionId: string },
  from: TurnPeer | NonNullable<Item['subagent_message']>,
  agent?: Subagent,
): IncomingEntry {
  const { id, time, steer_status: status } = item;
  const peer = 'from' in from;
  const text = peer ? peerText(body) : body;
  const sender = peer || from.thread ? 'Thread' : 'Subagent';
  const name = peer
    ? threadName(sessions, from.from, from.from_name)
    : from.thread
      ? threadName(sessions, sessionId, 'Thread')
      : agent && subagentName(agent);
  const target = peer ? sessions(from.from)?.id : from.thread ? sessionId : agent?.id;
  return {
    kind: 'incoming',
    id,
    from: sender,
    target,
    sender: { name: name ?? sender },
    label: name && name !== sender ? `${sender} · ${name}` : sender,
    text,
    time,
    ...(status === 'not_delivered' && { state: 'failed', note: 'Not delivered' }),
    ...(status === 'accepted' && { note: 'Accepted · Delivery not confirmed' }),
  };
}

/** The pictures that a line can have. The page gives one for each. */
export type EntryIcon =
  | StepIcon
  | 'allowed'
  | 'denied'
  | 'lapsed'
  | 'message'
  | 'reply'
  | 'warning'
  | 'check'
  | 'uam'
  | 'action'
  | 'again'
  | 'budget'
  | 'ship'
  | 'spec'
  | 'request'
  | 'cache';

/** What an entry was made of: what it opens and what can be done with it are read from here. */
export type EntrySource =
  /** A message of the owner. `asideTurn`: the turn whose side questions stand at it. */
  | { kind: 'message'; item: Item; asideTurn?: string }
  | { kind: 'reply'; item: Item }
  | { kind: 'thought'; item: Item; streaming: boolean }
  | { kind: 'call'; item: Item; live: boolean; approvals?: Interaction[] }
  | { kind: 'asked'; asked: AskedQuestion; agent?: string }
  /**
   * Words that somebody wrote or that the agent got. `code`: the title of the block that shows them as they are.
   * `plain`: they are no Markdown.
   */
  | {
      kind: 'words';
      text: string;
      code?: string;
      plain?: boolean;
      thread?: string;
      agent?: string;
      url?: string;
      file?: string;
    }
  | { kind: 'thread'; thread: ChildThread }
  | { kind: 'agent'; agent: Subagent }
  /** The end of a block of turns. `said`: the turn with the last reply that stands above the line. */
  | { kind: 'turn'; block: Block; views: TurnView[]; said: TurnView; ending?: TurnEnding }
  /** One turn in the steps of its block. `head`: what the step that began it was made of. */
  | { kind: 'part'; view: TurnView; head?: EntrySource };

export type Icons = Readonly<Record<EntryIcon, NonNullable<StepEntry['icon']>>>;
export type Agents = ReadonlyMap<string, Subagent>;
/**
 * A step with the time of its work, in milliseconds since 1970: `at` when it began, `to` when it ended. After a wait for
 * the owner the work goes on at the moment of their answer. `took` has all of the work, thus also what came before that
 * wait. While the step runs, its clock counts from `since`, which leaves the wait out too.
 */
export interface TimedStep extends StepEntry {
  /** A row that only tells of a pause has none. */ at?: number;
  /** Nothing while it runs, or when no end was recorded. */ to?: number;
  /** It changed files. */ wrote?: boolean;
  steps?: readonly TimedStep[];
}
export type StepFacts = Omit<TimedStep, 'kind' | 'id' | 'since'> & { since?: string };
/** What the lines of one conversation read of it. */
export interface Told extends Pick<Parts, 'started' | 'carded'> {
  icons: Icons;
  sessions: ThreadLookup;
  /** The folder of the Thread: a file in it opens. */
  workdir: string;
  fileHref?: (path: string) => string;
}

const PROMPT_ICONS: Record<UamPromptTurn['kind'], EntryIcon> = {
  resume_answer: 'again',
  resume_permission: 'again',
  resume: 'again',
  retry: 'again',
  wrap: 'budget',
  ship: 'ship',
  constitution: 'spec',
  check: 'check',
};
export const joined = (words: readonly (string | false | undefined)[]) =>
  words.filter(Boolean).join(' · ') || undefined;

/** Makes the steps that tell something. What each one was made of goes to `sources`. */
export function newsMaker({ icons, sessions, carded, fileHref }: Told, sources: Map<string, EntrySource>) {
  const fileSubject = (path: string) => ({
    file: true,
    subjectOpens: true,
    subjectTitle: path,
    subjectHref: fileHref?.(path),
  });
  const stepOf = (id: string, step: StepFacts, of?: EntrySource): TimedStep => {
    const key = `step:${id}`;
    if (of) sources.set(key, of);
    const tone = step.tone ?? (step.state === 'failed' ? 'danger' : undefined);
    return { kind: 'step', id: key, at: step.since ? Date.parse(step.since) : undefined, ...step, tone };
  };
  /** A step that opens words, when there are some. */
  const tells = (id: string, step: StepFacts, of: Omit<Extract<EntrySource, { kind: 'words' }>, 'kind'>): TimedStep =>
    stepOf(id, { ...step, opens: !!of.text || undefined }, { kind: 'words', ...of });

  /** The id of a thread that can be opened: a deleted one cannot. */
  const listed = (id?: string) => (id && sessions(id) ? id : undefined);
  /** Something that came from another agent. */
  const arrived = (
    id: string,
    icon: EntryIcon,
    arrival: Arrival,
    { since, ...way }: { since?: string; thread?: string; agent?: string },
  ): TimedStep => {
    const { name, text = '', failed, note } = arrival;
    const said = arrivalWords(arrival);
    const says: StepFacts = failed
      ? { action: name || said, result: name ? said : undefined, state: 'failed', tone: 'danger' }
      : {
          ...(name ? { action: name, subject: said } : { action: said }),
          result: note?.text,
          tone: note?.failed ? 'danger' : undefined,
        };
    return tells(id, { icon: icons[icon], since, ...says }, { text, ...way });
  };
  const thread = (id: string, arrival: ThreadArrival, since?: string) =>
    arrived(
      id,
      'message',
      { ...arrival, name: threadName(sessions, arrival.id, arrival.name) },
      { since, thread: listed(arrival.id) },
    );

  /** The result of a check that UAM ran: its command, how it ended, and its output. */
  const check = (id: string, text: string, since?: string): TimedStep => {
    const { command, passed, result, more, output } = checkOf(text);
    return tells(
      id,
      {
        icon: icons.check,
        action: 'UAM ran',
        subject: joined([command, more]),
        state: passed ? undefined : 'failed',
        result,
        tone: passed ? 'success' : 'danger',
        since,
      },
      { text: output, code: 'output' },
    );
  };

  /** One note of UAM. */
  const note = (id: string, part: string, since?: string): TimedStep => {
    const told = noteOf(part);
    if (told.kind === 'arrival') return thread(id, told.arrival, since);
    if (told.kind === 'check') return check(id, told.text, since);
    const icon = icons.uam;
    if (told.kind === 'memory') return tells(id, { icon, action: told.words, since }, { text: told.text });
    if (told.kind === 'markdown') {
      const first = firstLine(told.text);
      return tells(id, { icon, action: first, since }, { text: first === told.text ? '' : told.text });
    }
    const words = told.words.map((w) => (typeof w === 'string' ? w : 'file' in w ? w.file : w.name));
    const about = told.words.find((w) => typeof w === 'object' && 'thread' in w);
    const peer = listed(typeof about === 'object' && 'thread' in about ? about.thread : undefined);
    const at = told.words.findIndex((w) => typeof w === 'object' && 'file' in w);
    if (at < 0) return tells(id, { icon, action: words.join(''), since }, { text: '', thread: peer });
    const file = words[at];
    return tells(
      id,
      {
        icon,
        action: words.slice(0, at).join('').trim(),
        subject: file,
        ...fileSubject(file),
        result: words
          .slice(at + 1)
          .join('')
          .trim(),
        since,
      },
      { text: '', file, thread: peer },
    );
  };

  /** News of UAM and of other agents, as steps at their own time. */
  const news = (item: Item, { turn: { began }, steps: { peers } }: TurnView, agents: Agents): TimedStep[] => {
    const { id, time: since, text = '' } = item;
    if (began?.id === id) {
      if ('uam' in began) {
        const last = began.uam.at(-1)!;
        const again = began.uam.length > 1 ? began.uam : [];
        return [
          tells(
            id,
            {
              icon: icons[PROMPT_ICONS[last.kind]],
              action: promptWords(began.uam),
              since,
              steps: again.length
                ? again.map((t) =>
                    stepOf(`again:${t.id}`, { action: `Restarted. ${UAM_PROMPTS[t.kind].row}`, since: t.at }),
                  )
                : undefined,
            },
            { text: last.text ?? '', code: 'text for the agent' },
          ),
        ];
      }
      if ('ci' in began) {
        const { ci } = began;
        return [
          tells(
            id,
            { icon: icons.request, action: ciCaption(ci), state: ci.comments ? undefined : 'failed', since },
            { text, code: ci.comments ? 'comments' : ci.why ? 'message' : 'log', url: ci.url },
          ),
        ];
      }
      if ('woke' in began) return began.lines.map((arrival, i) => thread(`${id}:${i}`, arrival, since));
    }
    const peer = peers?.get(id);
    if (peer)
      return [
        arrived(id, peer.reply ? 'reply' : 'message', peerArrival(peer, item, sessions), {
          since,
          thread: listed(peer.from),
        }),
      ];
    if (item.subagent_end) {
      const end = (one: Item) =>
        arrived(one.id, 'subagent', agentArrival(one, agents.get(one.subagent_end!.id)), {
          since: one.time,
          agent: one.subagent_end!.id,
        });
      const all = endsOf(item);
      if (all.length === 1) return [end(item)];
      const { words, failed } = endsWords(all, [...agents.values()]);
      const several: StepFacts = { icon: icons.subagent, action: words, since: all.at(-1)!.time, steps: all.map(end) };
      return [stepOf(`ends:${id}`, failed ? { ...several, state: 'failed', result: '' } : several)];
    }
    if (item.kept_cache) return [stepOf(id, { icon: icons.cache, action: cacheWords(endsOf(item)), since })];
    if (CHECK_GATE.test(text)) return [check(id, text, since)];
    if (RESUME_WARNING.test(text))
      return [tells(id, { icon: icons.warning, action: resumeWords(text), since }, { text })];
    if (isUamNotice(item))
      return noteParts(text)
        .filter((part) => !cardedNote(part, carded))
        .map((part, i) => note(i ? `${id}:${i}` : id, part, since));
    const first = firstLine(text);
    return [tells(id, { icon: icons.warning, action: first, since }, { text: first === text ? '' : text })];
  };

  return { fileSubject, stepOf, check, note, news };
}
