// Spec Kit and OpenSpec in a Thread: the words for a tool's steps, and which row the composer shows for a SpecState.
// Everything here reads the state the service found on disk; nothing calls a model.
import type { SpecFeature, SpecProblem, SpecSetup, SpecState, SpecTool, SpecToolStatus } from '../api';

export const SPEC_TOOL_LABEL: Record<SpecTool, string> = { speckit: 'Spec Kit', openspec: 'OpenSpec' };

/** The step a Thread that accepted the offer runs first, while the tool has no feature or change for it yet. */
export const FIRST_STEP: Record<SpecTool, string> = { speckit: 'specify', openspec: 'propose' };

const OPENSPEC_WORDS: Record<string, string> = { ff: 'Fast-forward', 'sync-specs': 'Sync specs', onboard: 'Onboard' };

/** A step's name from its skill's suffix: `clarify` is "Clarify", OpenSpec's `apply-change` is "Apply". */
export function stepWord(tool: SpecTool, step: string): string {
  let s = step;
  if (tool === 'openspec') {
    s = s.replace(/-change$/, '');
    if (Object.hasOwn(OPENSPEC_WORDS, s)) return OPENSPEC_WORDS[s];
  }
  const words = s.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const SKILL = /^(speckit|openspec)-([a-z][a-z0-9-]*)$/;
const COMMAND = /^\/(speckit|openspec)-([a-z][a-z0-9-]*)(?=\s|$)\s*/;

/** "Spec Kit · Clarify" for a spec tool's skill name (`speckit-clarify`); '' for any other skill. */
export function specSkillWords(name: string): string {
  const m = SKILL.exec(name.trim());
  if (!m) return '';
  const tool = m[1] as SpecTool;
  return `${SPEC_TOOL_LABEL[tool]} · ${stepWord(tool, m[2])}`;
}

/** A message that starts with a spec tool's skill command: the tool, the step's words and the text after it; null for any other. */
export function specCommand(text: string): { tool: SpecTool; step: string; command: string; rest: string } | null {
  const m = COMMAND.exec(text);
  if (!m) return null;
  const tool = m[1] as SpecTool;
  return { tool, step: stepWord(tool, m[2]), command: `/${m[1]}-${m[2]}`, rest: text.slice(m[0].length) };
}

export type SpecCommand = NonNullable<ReturnType<typeof specCommand>>;

/** The turn a step's Run sends: the command, then whatever the owner typed. */
export function stepTurn(command: string, typed: string): string {
  const t = typed.trim();
  return t ? `${command} ${t}` : command;
}

/** A draft's own answer to the offer, before the Thread exists. */
export type DraftChoice = 'accept' | 'decline' | undefined;

/** What the composer's top row shows. */
export type SpecRow =
  | { kind: 'offer'; tool: SpecToolStatus }
  | { kind: 'warning'; tool: SpecToolStatus; problem: Exclude<SpecProblem, ''> }
  | { kind: 'setup-failed'; tool: SpecTool; reason: string }
  | { kind: 'setup'; tools: SpecToolStatus[] }
  | { kind: 'setting-up'; tool: SpecTool; command: string }
  | { kind: 'start'; tool: SpecTool; step: string; command: string }
  | { kind: 'step'; tool: SpecTool; feature: SpecFeature }
  | { kind: 'done'; tool: SpecTool; feature: SpecFeature };

/**
 * The row for `state`, or null for none: the service has no spec routes, the switch is off, or the Thread said Not now.
 * `draft` is set for a new Thread before its first message, with its local answer; `setup` is a setup in flight or
 * the reason the last one failed.
 */
export function specRow(
  state: SpecState | null,
  { draft, choice, setup }: { draft?: boolean; choice?: DraftChoice; setup?: { tool: SpecTool; error?: string } },
): SpecRow | null {
  if (!state?.enabled) return null;
  const tools = state.tools ?? [];
  if (setup) {
    const t = tools.find((x) => x.tool === setup.tool);
    if (setup.error) return { kind: 'setup-failed', tool: setup.tool, reason: setup.error };
    return { kind: 'setting-up', tool: setup.tool, command: commandName(t?.setup) };
  }
  const mode = draft
    ? choice === 'accept'
      ? 'accepted'
      : choice === 'decline'
        ? 'declined'
        : 'offered'
    : state.thread?.mode;
  if (mode === 'declined') return null;
  const tool = state.tool ? tools.find((t) => t.tool === state.tool && t.configured) : undefined;
  if (tool) {
    if (tool.problem) return { kind: 'warning', tool, problem: tool.problem };
    if (!mode || mode === 'offered') return { kind: 'offer', tool };
    if (mode !== 'accepted') return null;
    const feature = state.feature;
    if (!feature) {
      const step = FIRST_STEP[tool.tool];
      return { kind: 'start', tool: tool.tool, step, command: `/${tool.tool}-${step}` };
    }
    return feature.complete ? { kind: 'done', tool: tool.tool, feature } : { kind: 'step', tool: tool.tool, feature };
  }
  // No tool configured: offer to set one up, on a Thread that has not answered.
  const offered = tools.filter((t) => t.can_setup && !t.configured && t.setup);
  if (!offered.length || state.setup_dismissed || (mode && mode !== 'offered')) return null;
  // Spec Kit first for a Project with no code yet, OpenSpec first otherwise.
  const fresh = offered.some((t) => t.setup?.kind === 'new');
  const order = (t: SpecToolStatus) => (t.tool === 'speckit') === fresh;
  return { kind: 'setup', tools: [...offered].sort((a, b) => Number(order(b)) - Number(order(a))) };
}

/** The CLI and its subcommand ("specify init"), for the setting-up row. */
function commandName(setup?: SpecSetup): string {
  return setup?.command.split(/\s+/).slice(0, 2).join(' ') ?? '';
}

/** The current step and its place: "Clarify", 3 of 8. */
export function currentStep(feature: SpecFeature): { label: string; index: number; count: number } {
  const index = feature.steps.findIndex((s) => s.id === feature.current);
  return {
    label: feature.steps[index]?.label ?? stepWordGuess(feature.current),
    index: Math.max(0, index),
    count: feature.steps.length,
  };
}

const stepWordGuess = (step: string) => step.charAt(0).toUpperCase() + step.slice(1);

/** The step's tasks, when they are what it works through (Implement, Apply). */
export function stepTasks(feature: SpecFeature): { done: number; total: number } | null {
  const t = feature.tasks;
  if (!t?.total) return null;
  return feature.current === 'implement' || feature.current === 'apply' || feature.complete ? t : null;
}

/** A blocker in words: "2 clarifications open". */
export function blockerWords({ kind, count }: { kind: string; count: number }): string {
  if (kind === 'clarifications') return `${count} ${count === 1 ? 'clarification' : 'clarifications'} open`;
  if (kind === 'findings') return `${count} high ${count === 1 ? 'finding' : 'findings'}`;
  return `${count} ${kind.replaceAll('_', ' ')}`;
}

/** The composer's placeholder while a step waits for the owner's words; '' leaves the usual one. */
export function specPlaceholder(row: SpecRow | null, draft: boolean): string {
  if (!row) return '';
  const thing = (tool: SpecTool) => (tool === 'speckit' ? 'feature' : 'change');
  if (row.kind === 'setting-up') return `Describe the ${thing(row.tool)}…`;
  if (row.kind === 'start') return draft ? `Describe the ${thing(row.tool)}…` : startWords(row.tool, row.step);
  if (row.kind === 'step' && !row.feature.running && row.feature.next?.step === FIRST_STEP[row.tool])
    return startWords(row.tool, row.feature.next.step);
  return '';
}

const startWords = (tool: SpecTool, step: string) =>
  `Describe the ${tool === 'speckit' ? 'feature' : 'change'}, then Run ${stepWord(tool, step)}…`;

/** The short words the header's button shows: "Clarify · 3/8". */
export function headerWords(feature: SpecFeature): string {
  if (feature.complete) return 'Done';
  const tasks = stepTasks(feature);
  const { label, index, count } = currentStep(feature);
  return tasks ? `${label} · ${tasks.done}/${tasks.total}` : `${label} · ${index + 1}/${count}`;
}
