// What a question asked and what it got. Apart from the other rules of a turn's rows, since the app's state reads it too.
import type { Interaction, ToolCall } from '../../api';
import { keptMap } from '../kept.ts';

export function parseObject(input: string | undefined): Record<string, unknown> | null {
  if (!input?.startsWith('{')) return null;
  try {
    const v: unknown = JSON.parse(input);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A tool's input object, parsed once per tool call: streaming re-renders the turn many times a second. */
const parsed = new WeakMap<ToolCall, Record<string, unknown> | null>();
export function inputOf(tool: ToolCall): Record<string, unknown> | null {
  let v = parsed.get(tool);
  if (v === undefined) {
    v = parseObject(tool.input);
    parsed.set(tool, v);
  }
  return v;
}

/** Copilot's question tool; its input and output stand in for the interaction when history has no interactions. */
export const ASK_TOOL = 'ask_user';
/** uam's former form tool: one question with fields and actions. Removed; Threads from before keep its rows. */
export const FORM_TOOL = 'uam_form';

/** The question text an `ask_user` call asked, from its input: legacy `question`, or the form's `message`. */
export function askedText(tool: ToolCall | undefined): string {
  const obj = (tool && inputOf(tool)) ?? {};
  const text = typeof obj.question === 'string' ? obj.question : typeof obj.message === 'string' ? obj.message : '';
  return text.trim();
}

/** One field of an `ask_user` form: its name, label, whether it takes several choices, and the choices it lists (value and label). */
export interface AskField {
  name: string;
  title: string;
  multiple: boolean;
  choices: { value: string; label: string }[];
}

/**
 * The fields of an `ask_user` form call (the elicitation variant's `requestedSchema`), sorted by
 * name as UAM shows them; none for a legacy call.
 */
export function askFields(tool: ToolCall | undefined): AskField[] {
  const obj = (tool && inputOf(tool)) ?? {};
  const schema = obj.requestedSchema as { properties?: unknown } | undefined;
  const props = schema?.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return [];
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const options = (p: Record<string, unknown>): { value: string; label: string }[] => {
    const list = (Array.isArray(p.oneOf) ? p.oneOf : Array.isArray(p.anyOf) ? p.anyOf : null) as unknown[] | null;
    if (list)
      return list.flatMap((o) => {
        const v = o && typeof o === 'object' ? (o as Record<string, unknown>) : {};
        const value = text(v.const);
        return value ? [{ value, label: text(v.title) || value }] : [];
      });
    if (Array.isArray(p.enum)) {
      const names = Array.isArray(p.enumNames) ? p.enumNames : [];
      return p.enum.flatMap((v, i) => (text(v) ? [{ value: text(v), label: text(names[i]) || text(v) }] : []));
    }
    return [];
  };
  return Object.entries(props as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, raw]) => {
      const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const items = p.items && typeof p.items === 'object' ? (p.items as Record<string, unknown>) : null;
      // A yes/no field lists Yes and No, as UAM shows it.
      const choices =
        p.type === 'boolean'
          ? [
              { value: 'true', label: 'Yes' },
              { value: 'false', label: 'No' },
            ]
          : options(items ?? p);
      return { name, title: text(p.title) || text(p.description) || name, multiple: p.type === 'array', choices };
    });
}

/** The service's resolution of an elicitation dismissed without declining it. */
export const CANCELLED = 'cancelled';
/** How the adapter's resolution of a link it declined itself starts; the reason follows. */
export const DECLINED_LINK = 'declined:';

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
/** How Copilot's CLI words a call UAM's preToolUse hook refused (CLI 1.0.129). */
const REFUSED = /^Denied by preToolUse hook:\s*/;
/** How Copilot's CLI words a declined or dismissed `ask_user` form to the model (CLI 1.0.129). */
const DECLINED_FORM = 'The user is not available to respond';

/**
 * An `ask_user` form's answer in the owner's words, and the choices it picked. The CLI hands the model the value
 * alone when one field was answered, and "name=value, ..." for more (CLI 1.0.129): each value reads as its choice's
 * label, and in a form of several fields each is named by its title ("Target: Beta; Ready: Yes"). Null when the answer
 * is not that.
 */
function askFormAnswer(fields: AskField[], answer: string): { text: string; chosen: string[] } | null {
  const read = (f: AskField, raw: string) => {
    // Only a multi-select joins its values with ", "; one value may hold it.
    const labels = (f.multiple ? raw.split(', ') : [raw]).map((v) => f.choices.find((c) => c.value === v)?.label ?? v);
    return { text: labels.join(', '), chosen: labels.filter((l) => f.choices.some((c) => c.label === l)) };
  };
  if (fields.length === 1) {
    const prefix = `${fields[0].name}=`;
    return read(fields[0], answer.startsWith(prefix) ? answer.slice(prefix.length) : answer);
  }
  // Split at each known field name, in the order the fields come back.
  const names = fields.map((f) => f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const hits = [...answer.matchAll(new RegExp(`(?:^|, )(${names.join('|')})=`, 'g'))];
  if (!hits.length || hits[0].index !== 0) {
    // One field of several was answered: its value names no field, so it is the one field that lists that value.
    const listed = fields.map((f) => ({ f, ...read(f, answer) })).filter((x) => x.chosen.length);
    return listed.length === 1 ? { text: `${listed[0].f.title}: ${listed[0].text}`, chosen: listed[0].chosen } : null;
  }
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
  // So does a call that waited for the owner's browser: the card said what was missing, and asked nothing.
  if (tool && interaction?.id.startsWith('uam-browser-')) return null;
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
      const sent = sentForms.get(interaction!.id)?.answers;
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

/** MCP form answers sent from this page, by interaction ID. The service keeps only "answered" for them, so they last until a reload (the last ones sent). */
const sentForms = keptMap<{ thread: string; answers: string[][] }>(200);

/** Keeps the answers this page sent to an MCP form, so its settled card reads them. */
export function rememberFormAnswers(thread: string, ix: Interaction, answers: string[][] | undefined) {
  if (ix.elicitation?.mode === 'form' && answers) sentForms.set(ix.id, { thread, answers });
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

/** What a settled question got, in plain words: a marker ("You chose", "You wrote") and the answer, or the outcome alone. */
export function settledAnswer(asked: AskedQuestion): { marker?: string; answer: string; failed?: boolean } {
  const answer = asked.answer ?? '';
  switch (asked.outcome) {
    case 'declined':
      return { answer: asked.error ? `Declined: ${asked.error}` : 'Declined' };
    case 'cancelled':
      return { answer: asked.form ? 'Dismissed' : 'Cancelled' };
    case 'failed':
      return { answer: asked.error ? `Failed: ${asked.error}` : 'Failed', failed: true };
    case 'answered':
      break;
    default:
      return { answer: 'Not answered' };
  }
  if (asked.link) return { answer: 'Done' };
  if (!answer) return { answer: 'Answered' };
  if (asked.questions.length > 1 || asked.form) return { marker: 'You answered', answer };
  // Picked: the answer is chosen labels and nothing else; anything more was typed.
  const choices = asked.questions[0]?.choices ?? [];
  const picked =
    asked.chosen.length > 0 &&
    (asked.chosen.includes(answer) || answer.split(/;\s*|,\s*/).every((p) => choices.includes(p.trim())));
  return picked ? { marker: 'You chose', answer: asked.chosen.join(', ') } : { marker: 'You wrote', answer };
}

/** What a question asked, as one line of plain words: strong text shows as strong in the full question alone. */
export function askedLine({ questions }: AskedQuestion): { lead: string; question: string } {
  const flat = (s: string) =>
    s
      .replaceAll(/\*\*|__(?=\S)|(?<=\S)__/g, '')
      .replaceAll(/\s+/g, ' ')
      .trim();
  return {
    lead: questions.length > 1 ? `${questions.length} questions` : '',
    question: questions.map((q) => flat(q.text)).join(' · ') || 'The agent asked a question.',
  };
}
