import type { Interaction, InteractionState, Item, ToolCall } from '../../api';
import { isRealUserTurn } from '../turnState.ts';
import { ASK_TOOL, FORM_TOOL, askFields, askedText, inputOf, type AskField } from './tools.ts';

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

/** The service's resolution of an elicitation dismissed without declining it. */
const CANCELLED = 'cancelled';
/** How the adapter's resolution of a link it declined itself starts; the reason follows. */
const DECLINED_LINK = 'declined:';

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

export interface AskedQuestion {
  questions: { text: string; header?: string; choices: string[] }[];
  /** The chosen choice or the typed text, once answered; several answers joined. */
  answer?: string;
  /** Choices the answer named, so they can be marked. */
  chosen: string[];
  /** `none`: the call ended without an answer (a restart, a stopped turn); `cancelled`: an elicitation dismissed without declining it. */
  outcome: 'pending' | 'answered' | 'declined' | 'cancelled' | 'failed' | 'none';
  /** An elicitation link the user opened and confirmed: there is no answer text. */
  link?: boolean;
  /** What the tool reported when it failed, or why uam declined a link. */
  error?: string;
  /** A `uam_form` call: one question (the form's title) whose answer is the action and the field values. */
  form?: boolean;
}

/** The answer in Copilot's `ask_user` output: "User selected: <choice>", "User responded: <text>". */
const ANSWER = /^User\s+(?:selected|responded|answered)\s*:\s*/i;
/** What Copilot's CLI records for a question the user declined (CLI 1.0.88): a completed call with this output. */
export const DECLINED_OUTPUT = 'The user was unable to respond due to an error';
/** What UAM's adapter tells the CLI when the user declines; a failed call may carry it. */
const DECLINED_ERROR = 'the user declined to answer';
/** The answer UAM's adapter gives the model for a declined question (the adapter's `declinedAnswer`), so it does not ask again. */
export const DECLINED_ANSWER =
  'The owner declined this question. Do not ask it again; continue without it or stop and say what you need.';
/** How UAM's own answer to a question that did not say why it asks starts (the adapter's `bareQuestionNote`): the owner never saw that question. */
export const SENT_BACK = 'uam, not the owner: the owner has not seen this question';
/** How Copilot's CLI words a call UAM's preToolUse hook refused (CLI 1.0.127). */
const REFUSED = /^Denied by preToolUse hook:\s*/;
/** How Copilot's CLI words a declined or dismissed `ask_user` form to the model (CLI 1.0.127). */
const DECLINED_FORM = 'The user is not available to respond';

/**
 * An `ask_user` form's answer in the owner's words, and the choices it picked. The CLI hands the
 * model "name=value, ..." (CLI 1.0.127): each value reads as its choice's label, and with several
 * fields each is named by its title ("Target: Beta; Ready: Yes"). Null when the answer is not that.
 */
function askFormAnswer(fields: AskField[], answer: string): { text: string; chosen: string[] } | null {
  const read = (f: AskField, raw: string) => {
    // Only a multi-select joins its values with ", "; one value may hold it.
    const labels = (f.multiple ? raw.split(', ') : [raw]).map((v) => f.choices.find((c) => c.value === v)?.label ?? v);
    return { text: labels.join(', '), chosen: labels.filter((l) => f.choices.some((c) => c.label === l)) };
  };
  if (fields.length === 1) {
    const prefix = `${fields[0].name}=`;
    return answer.startsWith(prefix) ? read(fields[0], answer.slice(prefix.length)) : null;
  }
  // Split at each known field name, in the order the fields come back.
  const names = fields.map((f) => f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const hits = [...answer.matchAll(new RegExp(`(?:^|, )(${names.join('|')})=`, 'g'))];
  if (!hits.length || hits[0].index !== 0) return null;
  const parts = hits.map((m, i) => {
    const f = fields.find((x) => x.name === m[1])!;
    const raw = answer.slice(m.index! + m[0].length, i + 1 < hits.length ? hits[i + 1].index : undefined);
    return { f, ...read(f, raw) };
  });
  return { text: parts.map((p) => `${p.f.title}: ${p.text}`).join('; '), chosen: parts.flatMap((p) => p.chosen) };
}

/** Copilot's own ask_user form with one field (no source): its message (the reason) and its question read as one text. */
function askUserText(detail: string | undefined, text: string): string {
  return detail?.trim() ? `${detail.trim()} ${text}` : text;
}

/** Legacy answered resolution, "Answered: a, b; c". */
const RESOLVED = /^Answered:\s*/;

/**
 * What a question asked and what it got. The interaction (any provider) gives the
 * questions and choices, its state the outcome, and its resolution the answer; the tool
 * item (Copilot's `ask_user`) gives the same from its input and output, so a question
 * reads the same after a reload or a restart, when history carries no interactions. A
 * call still open when the turn is not live got no answer. Null when neither is a question.
 */
export function questionOf(
  tool: ToolCall | undefined,
  interaction: Interaction | undefined,
  live: boolean,
): AskedQuestion | null {
  const isAsk = tool?.name === ASK_TOOL;
  const isForm = tool?.name === FORM_TOOL;
  if (!isAsk && !isForm && interaction?.kind !== 'question') return null;
  // A command that waited for a secret stays a command, with its output.
  if (tool && interaction?.secret) return null;
  // A form refused before it was shown is an ordinary failed call.
  if (isForm && !interaction && tool.status === 'failed') return null;
  const q: AskedQuestion = { questions: [], chosen: [], outcome: 'pending' };
  if (tool?.question_outcome && !tool.input && !interaction)
    return {
      ...q,
      outcome: tool.question_outcome === 'pending' && !live ? 'none' : tool.question_outcome,
      ...(isForm ? { form: true } : {}),
    };
  if (isForm) {
    const title = inputOf(tool)?.title;
    q.form = true;
    q.questions = [
      {
        text: interaction?.title || (typeof title === 'string' ? title : '') || 'The agent showed a form.',
        choices: [],
      },
    ];
    const got = tool.status === 'completed' ? formAnswer(tool) : null;
    if (got) return got.dismissed ? { ...q, outcome: 'cancelled' } : answered(q, got.text);
  } else if (!tool && interaction?.elicitation?.source === FORM_TOOL) {
    // uam's form without its call, as a subagent's reads in the main conversation: its resolution holds the answers.
    q.form = true;
    q.questions = [{ text: interaction.title || 'The agent showed a form.', choices: [] }];
  } else if (interaction?.questions?.length) {
    const askUser =
      interaction.elicitation?.mode === 'form' && !interaction.elicitation.source && interaction.questions.length === 1;
    q.questions = interaction.questions.map((x) => ({
      text: askUser ? askUserText(interaction.detail, x.text) : x.text,
      header: x.header || undefined,
      choices: x.choices ?? [],
    }));
  } else if (interaction?.elicitation?.mode === 'url') {
    // A link asks nothing in words: its title names where it came from.
    q.questions = [{ text: interaction.title, choices: [] }];
  } else if (isAsk && askFields(tool).length) {
    // ask_user's form: one field reads as the question it asks; several as their own questions.
    const fields = askFields(tool);
    const labels = (f: AskField) => f.choices.map((c) => c.label);
    q.questions =
      fields.length === 1
        ? [{ text: askUserText(askedText(tool), fields[0].title), choices: labels(fields[0]) }]
        : fields.map((f) => ({ text: f.title, choices: labels(f) }));
  } else if (isAsk) {
    const obj = inputOf(tool) ?? {};
    const choices = Array.isArray(obj.choices)
      ? obj.choices.filter((c): c is string => typeof c === 'string' && !!c.trim())
      : [];
    q.questions = [{ text: askedText(tool), choices }];
  }
  const out = tool?.output?.trim() ?? '';
  const state = interaction?.state;
  // The tool's own result first: it is the provider's record of what the model got.
  if (isAsk && tool.status === 'failed') {
    // UAM sent it back before it was shown (a form's question goes back as a refused call).
    if (!interaction && out.replace(REFUSED, '').startsWith(SENT_BACK)) return null;
    q.outcome = out === DECLINED_ERROR || state === 'rejected' ? 'declined' : 'failed';
    if (q.outcome === 'failed' && out) q.error = out;
    return q;
  }
  if (isAsk && tool.status === 'completed') {
    const answer = out.replace(ANSWER, '').trim();
    // UAM sent it back for a reason before it was shown: an ordinary call, not a question the owner answered.
    if (!interaction && answer.startsWith(SENT_BACK)) return null;
    if (
      state === 'rejected' ||
      answer === DECLINED_OUTPUT ||
      answer === DECLINED_ANSWER ||
      answer.startsWith(DECLINED_FORM)
    ) {
      q.outcome = 'declined';
      return q;
    }
    const form = askFields(tool);
    const got = form.length ? askFormAnswer(form, answer) : null;
    return got ? answered(q, got.text, got.chosen) : answered(q, answer);
  }
  switch (state) {
    case 'answered': {
      if (interaction!.elicitation?.mode === 'url') return { ...answered(q, ''), link: true };
      // A bare "answered" is the service's state word, not the answer: the text is not recorded here.
      const text = (interaction!.resolution ?? '').replace(RESOLVED, '').trim();
      if (text && !/^answered$/i.test(text)) return answered(q, text);
      const sent = sentForms.get(interaction!.id);
      return answered(q, sent ? sentWords(q, sent) : '');
    }
    case 'rejected':
      q.outcome = interaction!.elicitation && interaction!.resolution === CANCELLED ? 'cancelled' : 'declined';
      // A link uam could not show was declined for a reason it recorded.
      if (interaction!.elicitation?.mode === 'url' && interaction!.resolution?.startsWith(DECLINED_LINK))
        q.error = interaction!.resolution.slice(DECLINED_LINK.length).trim();
      return q;
    case 'expired':
      q.outcome = 'none';
      return q;
    case 'pending':
      return q;
  }
  // No interaction and the call is still open: waiting only while the turn runs.
  q.outcome = live ? 'pending' : 'none';
  return q;
}

/** MCP form answers sent from this page, by interaction ID. The service keeps only "answered" for them, so they last until a reload. */
const sentForms = new Map<string, string[][]>();

/** Keeps the answers this page sent to an MCP form, so its settled card reads them. */
export function rememberFormAnswers(ix: Interaction, answers: string[][] | undefined) {
  if (ix.elicitation?.mode === 'form' && answers) sentForms.set(ix.id, answers);
}

/** A sent form in words: one field's value, or each field's label and value. */
function sentWords(q: AskedQuestion, sent: string[][]): string {
  const value = (i: number) => (sent[i] ?? []).filter(Boolean).join(', ');
  if (q.questions.length === 1) return value(0);
  return q.questions.map((x, i) => `${x.header || x.text}: ${value(i) || '—'}`).join(' · ');
}

/** A finished `uam_form` call's JSON result in words, labels from its input: the action's, then each field's value in order. Null when the output is not one. */
function formAnswer(tool: ToolCall): { dismissed: boolean; text: string } | null {
  let out: unknown;
  try {
    out = JSON.parse(tool.output ?? '');
  } catch {
    return null;
  }
  const r = (out && typeof out === 'object' ? out : {}) as { status?: unknown; action?: unknown; values?: unknown };
  if (r.status === 'dismissed') return { dismissed: true, text: '' };
  if (r.status !== 'submitted' || typeof r.action !== 'string') return null;
  const input = inputOf(tool) ?? {};
  const named = (list: unknown) =>
    (Array.isArray(list) ? list : []).filter(
      (x): x is { name: unknown; label?: unknown } => !!x && typeof x === 'object',
    );
  const label = (x: { name: unknown; label?: unknown } | undefined, fallback: string) =>
    typeof x?.label === 'string' && x.label ? x.label : fallback;
  const values = (r.values && typeof r.values === 'object' ? r.values : {}) as Record<string, unknown>;
  const word = (v: unknown) =>
    v === null || v === undefined || (Array.isArray(v) && !v.length)
      ? '—'
      : Array.isArray(v)
        ? v.join(', ')
        : v === true
          ? 'yes'
          : v === false
            ? 'no'
            : String(v);
  const fields = named(input.fields).filter((f) => typeof f.name === 'string' && Object.hasOwn(values, f.name));
  const action = label(
    named(input.actions).find((a) => a.name === r.action),
    r.action,
  );
  return {
    dismissed: false,
    text: [action, ...fields.map((f) => `${label(f, f.name as string)}: ${word(values[f.name as string])}`)].join(
      ' · ',
    ),
  };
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

function answered(q: AskedQuestion, answer: string, chosen?: string[]): AskedQuestion {
  q.outcome = 'answered';
  q.answer = answer;
  if (chosen) {
    q.chosen = chosen;
    return q;
  }
  const parts = new Set(answer.split(/;\s*|,\s*/).map((s) => s.trim()));
  const all = q.questions.flatMap((x) => x.choices);
  q.chosen = all.filter((c) => c === answer || parts.has(c));
  return q;
}

/** The resolution a permission gets when the owner chose its "Allow for this session" option (the option's label). */
const SESSION_GRANT = 'Allow for this session';

/** One "Allow for this session" grant: what it allows ("Every file write"), the request that gave it, and when. */
export interface SessionGrant {
  id: string;
  what: string;
  first: string;
  time: string;
}

/**
 * The grants the owner gave with "Allow for this session" since they last cleared them, oldest first, one per kind
 * of grant (two grants of every file write are one). What each allows comes from the option's own hint ("Allows every
 * rm command without asking until this Copilot session ends."); a grant without one says the request's title.
 */
export function sessionGrants(interactions: readonly Interaction[], clearedAt?: string): SessionGrant[] {
  const out: SessionGrant[] = [];
  for (const ix of interactions) {
    if (ix.kind !== 'permission' || ix.state !== 'answered' || ix.resolution !== SESSION_GRANT) continue;
    const at = ix.decided_at ?? ix.time;
    if (clearedAt && at <= clearedAt) continue;
    const hint = ix.options?.find((o) => o.label === SESSION_GRANT)?.hint ?? '';
    const allows = /^Allows (.+?) without asking/.exec(hint)?.[1];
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
