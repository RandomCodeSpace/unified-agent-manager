import type { Interaction, InteractionState, Item } from '../../api';
import { isRealUserTurn } from '../turnState.ts';
import { ASK_TOOL, CANCELLED, askedText, questionOf, type AskedQuestion } from './asked.ts';

/** Reveal roughly 100 more items, keeping the first turn whole (including steers). */
export function transcriptWindowStart(items: Item[], before = items.length): number {
  let start = Math.max(0, before - 100);
  while (start > 0 && !isRealUserTurn(items[start])) start--;
  return start;
}

/** Hidden rows keep their decisions; they must not reappear as unrelated loose requests. */
export function windowInteractions(
  items: Item[],
  interactions: Interaction[],
  start: number,
  hasEarlier = false,
  hasLater = false,
): Interaction[] {
  if (start === 0 && !hasEarlier && !hasLater) return interactions;
  if (!items[start]) return [];
  const indices = new Map(items.map((it, index) => [it.id, index]));
  return interactions.filter((ix) => {
    if (hasLater && ix.time > items.at(-1)!.time) return false;
    const index = ix.tool_call_id ? indices.get(ix.tool_call_id) : undefined;
    return index === undefined ? (!hasEarlier || !ix.tool_call_id) && ix.time >= items[start].time : index >= start;
  });
}

export const STATE_TEXT: Record<InteractionState, string> = {
  pending: 'Pending',
  answered: 'Answered',
  rejected: 'Declined',
  expired: 'Expired',
};

export const YOLO_RESOLUTION = 'allowed (yolo)';
export const ASSISTED_RESOLUTION = 'allowed (assisted review)';
/** A request Allow all held for the owner and a reviewer model then approved. */
export const REVIEWED_RESOLUTION = 'allowed (reviewed)';
/** A request that waited for the owner until they switched the Thread to Allow all. */
export const SWITCHED_RESOLUTION = 'allowed (switched to Allow all)';

/** A question's mark by its state: answered is fine, declined is a denial, the rest is gone. */
const QUESTION_TONE: Record<InteractionState, 'ok' | 'denied' | 'gone'> = {
  pending: 'gone',
  answered: 'ok',
  rejected: 'denied',
  expired: 'gone',
};

/** What a request asked for, in one line: the first line of its detail with words. */
export const askedFor = ({ detail }: Interaction): string | undefined =>
  detail
    ?.split('\n')
    .map((line) => line.trim())
    .find(Boolean);

/** The word on a tool row's approval mark and the full resolution behind it. */
export function approvalMark(ix: Interaction): { word: string; full: string; tone: 'ok' | 'denied' | 'gone' } {
  const resolution = ix.resolution ? ` · ${ix.resolution}` : '';
  const full = `${ix.title} · ${STATE_TEXT[ix.state]}${resolution}`;
  if (ix.kind === 'question')
    return {
      word:
        ix.elicitation && ix.state === 'rejected' && ix.resolution === CANCELLED
          ? CANCELLED
          : STATE_TEXT[ix.state].toLowerCase(),
      full,
      tone: QUESTION_TONE[ix.state],
    };
  if (ix.resolution === YOLO_RESOLUTION) return { word: 'auto', full, tone: 'ok' };
  if (ix.resolution === SWITCHED_RESOLUTION)
    return { word: 'allowed when you switched to Allow all', full, tone: 'ok' };
  if (ix.resolution === ASSISTED_RESOLUTION || ix.resolution === REVIEWED_RESOLUTION)
    return { word: 'reviewed', full, tone: 'ok' };
  switch (ix.state) {
    case 'answered':
      return { word: 'allowed', full, tone: 'ok' };
    case 'rejected':
      return { word: 'denied', full, tone: 'denied' };
    case 'expired':
      return { word: 'expired', full, tone: 'gone' };
    default:
      return { word: 'pending', full, tone: 'gone' };
  }
}

export interface Links {
  /** Requests by the tool item they sit on, oldest first; every request is kept. */
  linked: Map<string, Interaction[]>;
  /** Decided permissions that name no tool row; they join the rows by time. */
  loose: Interaction[];
  /** Questions that name no tool row, pending or decided; each is its own block by time. */
  questions: Interaction[];
}

/**
 * One agent's requests (`agentId` empty for the main agent), placed. A request with a
 * `tool_call_id` that names one of the agent's tool items sits on that row; a question
 * without one sits on the oldest unclaimed `ask_user` call with its text, in time order.
 * Pending permissions are placed nowhere: they stay action cards. When two requests name
 * one call, both are kept, oldest first.
 */
export function linkInteractions(items: Item[], interactions: Interaction[], agentId = ''): Links {
  // The same requests over the same tool calls give the same result object, so rows memoised
  // on their requests hold while text streams into other items.
  let sig = '';
  for (const it of items)
    if (it.kind === 'tool' && (it.agent_id ?? '') === agentId)
      sig += `${it.id}\u0000${it.tool?.name === ASK_TOOL ? askedText(it.tool) : ''}\u0001`;
  const byAgent = linkCache.get(interactions) ?? new Map<string, { sig: string; links: Links }>();
  linkCache.set(interactions, byAgent);
  const hit = byAgent.get(agentId);
  if (hit?.sig === sig) return hit.links;
  // A history page changes the calls in the window, rarely where the requests sit: the same placement keeps its object.
  const placed = placeInteractions(items, interactions, agentId);
  const links = hit && sameLinks(hit.links, placed) ? hit.links : placed;
  byAgent.set(agentId, { sig, links });
  return links;
}

const linkCache = new WeakMap<Interaction[], Map<string, { sig: string; links: Links }>>();

const sameRequests = (a: readonly Interaction[] | undefined, b: readonly Interaction[]) =>
  a?.length === b.length && a.every((x, i) => x === b[i]);
const sameLinks = (a: Links, b: Links) =>
  sameRequests(a.loose, b.loose) &&
  sameRequests(a.questions, b.questions) &&
  a.linked.size === b.linked.size &&
  [...b.linked].every(([id, list]) => sameRequests(a.linked.get(id), list));

function placeInteractions(items: Item[], interactions: Interaction[], agentId: string): Links {
  const linked = new Map<string, Interaction[]>();
  const loose: Interaction[] = [];
  const questions: Interaction[] = [];
  const tools = new Set<string>();
  const asked = new Map<string, string[]>();
  for (const it of items) {
    if (it.kind !== 'tool' || (it.agent_id ?? '') !== agentId) continue;
    tools.add(it.id);
    const text = it.tool?.name === ASK_TOOL ? askedText(it.tool) : '';
    if (text) asked.set(text, [...(asked.get(text) ?? []), it.id]);
  }
  const mine = interactions
    .filter((ix) => ix.kind !== 'plan_review' && (ix.agent_id ?? '') === agentId)
    .sort((a, b) => a.time.localeCompare(b.time));
  const claimed = new Set(mine.map((ix) => ix.tool_call_id).filter((id): id is string => !!id && tools.has(id)));
  const place = (id: string, ix: Interaction) => linked.set(id, [...(linked.get(id) ?? []), ix]);
  for (const ix of mine) {
    if (ix.tool_call_id && tools.has(ix.tool_call_id)) place(ix.tool_call_id, ix);
  }
  // Questions by text, oldest first, onto the oldest ask_user call not already named by an ID.
  const byTime = mine.filter((ix) => ix.kind === 'question' && !(ix.tool_call_id && tools.has(ix.tool_call_id)));
  for (const ix of byTime) {
    const queue = asked.get(ix.questions?.[0]?.text ?? '') ?? [];
    const id = queue.find((candidate) => !claimed.has(candidate));
    if (id) {
      claimed.add(id);
      place(id, ix);
    } else questions.push(ix);
  }
  for (const ix of mine) {
    if (ix.kind === 'question' || ix.state === 'pending' || (ix.tool_call_id && tools.has(ix.tool_call_id))) continue;
    loose.push(ix);
  }
  // A subagent's question, once settled, stays in the main conversation too: it was asked of the owner there.
  if (!agentId)
    for (const ix of interactions)
      if (ix.kind === 'question' && ix.agent_id && ix.state !== 'pending') questions.push(ix);
  questions.sort((a, b) => a.time.localeCompare(b.time));
  return { linked, loose, questions };
}

export type Entry = { item: Item; interaction?: undefined } | { interaction: Interaction; item?: undefined };

/** Items in their order, with each request placed before the first item that started after it. */
export function mergeByTime(items: Item[], interactions: Interaction[]): Entry[] {
  const queue = [...interactions].sort((a, b) => a.time.localeCompare(b.time));
  const out: Entry[] = [];
  let k = 0;
  for (const item of items) {
    while (k < queue.length && queue[k].time < item.time) out.push({ interaction: queue[k++] });
    out.push({ item });
  }
  while (k < queue.length) out.push({ interaction: queue[k++] });
  return out;
}

/** What a tool row asked: Copilot's `ask_user` call, or any call a question request names; null for every other call. */
export function askedOn(
  item: Item,
  approvals: Map<string, Interaction[]> | undefined,
  live: boolean,
): AskedQuestion | null {
  return questionOf(
    item.tool,
    approvals
      ?.get(item.id)
      ?.filter((ix) => ix.kind === 'question')
      .at(-1),
    live,
  );
}

/** The option that allows more than its request, for the rest of the Copilot session; its label names what. */
const SESSION_GRANT = 'approve_session';

/** One session grant: what it allows ("Every file write"), the request that gave it, and when. */
export interface SessionGrant {
  id: string;
  what: string;
  first: string;
  time: string;
}

/**
 * The session grants the owner gave since they last cleared them, oldest first, one per kind
 * of grant (two grants of every file write are one). What each allows comes from the option's own hint ("Allows every
 * rm command without asking until this Copilot session ends."); a grant without one says the request's title.
 */
export function sessionGrants(interactions: readonly Interaction[], clearedAt?: string): SessionGrant[] {
  const out: SessionGrant[] = [];
  for (const ix of interactions) {
    const option = ix.options?.find((o) => o.id === SESSION_GRANT);
    if (ix.kind !== 'permission' || ix.state !== 'answered' || !option || ix.resolution !== option.label) continue;
    const at = ix.decided_at ?? ix.time;
    if (clearedAt && at <= clearedAt) continue;
    const allows = /^Allows (.+) without asking until this Copilot session ends\.$/.exec(option.hint ?? '')?.[1];
    const what = allows ? allows.charAt(0).toUpperCase() + allows.slice(1) : ix.title;
    if (out.some((g) => g.what === what)) continue;
    const first =
      (ix.detail ?? '')
        .split('\n')
        .find((l) => l.trim())
        ?.trim() ?? '';
    out.push({ id: ix.id, what, first, time: at });
  }
  return out.sort((a, b) => a.time.localeCompare(b.time));
}

/** The request waits for the user: pending, and not one yolo mode is already answering. */
export const awaitsUser = (ix: Interaction) => ix.state === 'pending' && !ix.auto;

/**
 * A request the Thread shows where it is answered (its card, or the composer for one question) waits: the header's
 * state label and the live line's words leave the asking to it. A plan review is the composer's "Plan ready" instead.
 */
export const askShown = (interactions: readonly Interaction[]) =>
  interactions.some((ix) => awaitsUser(ix) && ix.kind !== 'plan_review');

/** An agent's `sql` call on its own todo list (the session's `todos` and `todo_deps` tables): the todo card reports it. */
export const todoSql = (item: Item) =>
  item.tool?.name.toLowerCase() === 'sql' &&
  /\btodo(?:s|_deps)\b/i.test(item.tool.input || item.tool.display_arg || '');

/**
 * Work between two messages: thinking, tool calls, decided requests and questions that no longer wait. Prose, the user's
 * bubbles and notices bound it. Even a routine todo update keeps its original result in Activity.
 */
export function isWork(entry: Entry): boolean {
  if (entry.interaction) return entry.interaction.state !== 'pending';
  return entry.item.kind === 'reasoning' || entry.item.kind === 'tool';
}
