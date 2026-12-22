/**
 * Which view a connected result opens in: decided locally from what the data
 * can show and the owner's own question, never by a model. The data says what is possible; an explicit
 * format in the question, then the agent's `uam_view.view`, then a short fixed list of timing and
 * dependency words choose among the possible views.
 */
import type { ConnectedData, ExplicitView } from './connected.ts';

export type ViewKind = 'inline' | 'timeline' | 'flow';
export const VIEW_ORDER: readonly ViewKind[] = ['inline', 'timeline', 'flow'];
export const VIEW_LABEL: Record<ViewKind, string> = {
  inline: 'Inline',
  timeline: 'Timeline',
  flow: 'Flow',
};

export interface PresentationAsk {
  /** The owner's message for this turn, when the transcript provides it. */
  question?: string;
  /** The agent's `uam_view.view`. */
  view?: ExplicitView;
}

export interface Presentation {
  /** `prose`: no connected view; the authored list stays as drawn. */
  primary: ViewKind | 'prose';
  /** The other views the data supports, for the local switch. */
  alternatives: ViewKind[];
  /** Inline draws the small route graph under its table (not when the owner asked for a table). */
  graph: boolean;
}

/** A sentence, a number or yes/no: the owner asked for prose. */
const PROSE =
  /\b(?:in (?:one|a single|a) (?:sentence|line)|one[- ]liner|just (?:the|a) (?:number|total|answer|figure)|tl;?dr|briefly|short answer|yes or no)\b/;
/** A request word before a format noun in the same clause: "show it as a timeline", "draw the flow". */
const REQUEST =
  /\b(?:as|in|into|show(?: me)?|draw|make|give(?: me)?|render|display|plot|put|use|using|want|need|prefer|see)\b/;
/** A format the clause turns down: "do not show a timeline", "a table instead of a chart". */
const NEGATION = /\b(?:no|not|don'?t|do not|never|without|instead of|rather than|skip|avoid|except)\b/;
const FORMATS: [RegExp, ExplicitView][] = [
  [/\b(?:timeline|time line|gantt)\b/, 'timeline'],
  [/\b(?:flow ?chart|flow|diagram|dependency graph|graph of (?:the )?dependencies)\b/, 'flow'],
  [/\b(?:table|tabular|spreadsheet)\b/, 'table'],
  [/\b(?:bar chart|chart|bars)\b/, 'inline'],
];
const TIMING =
  /\b(?:when|how long|time|timing|times|duration|durations|slow|slower|slowest|fast|faster|fastest|took|elapsed|started?|finish(?:ed)?)\b/;
const DEPENDS =
  /\b(?:depend\w*|prerequisites?|route|routes|path|branch\w*|block(?:s|ed|ing)?|what happens (?:if|when)|only if|unless|gated?)\b/;

/**
 * The format the question names, if any: `prose`, a view, or `table` (Inline without the graph). A format
 * counts when a request word comes before it in its clause and no negation does; the earliest one wins.
 */
export function explicitFormat(question: string | undefined): ExplicitView | 'prose' | undefined {
  if (!question) return undefined;
  const q = question.toLowerCase();
  if (PROSE.test(q)) return 'prose';
  let found: { at: number; view: ExplicitView } | undefined;
  let offset = 0;
  for (const clause of q.split(/([.;:!?\n,]|\bbut\b)/)) {
    for (const [re, view] of FORMATS) {
      const m = re.exec(clause);
      if (!m) continue;
      const before = clause.slice(Math.max(0, m.index - 48), m.index);
      if (NEGATION.test(clause.slice(0, m.index)) || !REQUEST.test(before)) continue;
      if (!found || offset + m.index < found.at) found = { at: offset + m.index, view };
    }
    offset += clause.length;
  }
  return found?.view;
}

/** What the question is about when it names no format: timing, dependencies, both or neither. */
export function questionIntent(question: string | undefined): { timing: boolean; depends: boolean } {
  const q = (question ?? '').toLowerCase();
  return { timing: TIMING.test(q), depends: DEPENDS.test(q) };
}

export function possibleViews(data: Pick<ConnectedData, 'rows' | 'measured' | 'timed' | 'graph'>): ViewKind[] {
  if (data.rows.length < 2) return [];
  return VIEW_ORDER.filter((v) => (v === 'inline' ? data.measured : v === 'timeline' ? data.timed : data.graph));
}

const asView = (v: ExplicitView | 'prose' | undefined): ViewKind | 'prose' | undefined =>
  v === 'table' ? 'inline' : v;

export function choosePresentation(
  data: Pick<ConnectedData, 'rows' | 'measured' | 'timed' | 'graph' | 'view'>,
  ask: PresentationAsk = {},
): Presentation {
  const possible = possibleViews(data);
  const asked = explicitFormat(ask.question);
  const none: Presentation = { primary: 'prose', alternatives: [], graph: false };
  if (!possible.length || asked === 'prose') return none;
  const can = (v: ViewKind | 'prose' | undefined): v is ViewKind => !!v && v !== 'prose' && possible.includes(v);
  const pipeline = data.timed && data.graph;
  const hint = ask.view ?? data.view;
  // Earlier pipeline cards stored Inline as their default. Only an explicit request
  // for a chart or table should add a third view to a timed pipeline.
  const preferred = pipeline && hint === 'inline' ? undefined : hint;
  const table = asked === 'table' || (asked === undefined && preferred === 'table');
  let primary: ViewKind | undefined = [asView(asked), asView(preferred)].find(can);
  if (!primary) {
    const { timing, depends } = questionIntent(ask.question);
    if (timing && !depends && can('timeline')) primary = 'timeline';
    else if (depends && !timing && can('flow')) primary = 'flow';
  }
  primary ??= data.timed ? 'timeline' : possible[0];
  // A timed pipeline already has exact values in Flow. Keep Inline for an explicit table or chart.
  return {
    primary,
    alternatives: possible.filter((v) => v !== primary && !(pipeline && v === 'inline')),
    graph: primary === 'inline' && data.graph && !table,
  };
}
