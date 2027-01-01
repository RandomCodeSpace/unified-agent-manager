import type { CommandResult } from '../api';
import type { RiskReason } from './shellRisk';
import type { BackgroundCommand } from './subagents';

/** What a command printed, read in Terminal: an agent's shell, a check of the last turn, or a `/command` of Copilot (`/context`, `/env`, `/skills`…). */
export interface CommandOutput {
  /** The submission's request ID: a new run replaces the shown output and starts at its top. */
  id: string;
  name: string;
  /** A shell command's output names the command instead of `/name`. */
  title?: string;
  /** What the command is for, in the agent's words. */
  description?: string;
  text: string;
  markdown: boolean;
  /** A background shell: its output is read from the service, in chunks, and `text` stays empty. */
  shell?: { sessionId: string; taskId: string };
  /** What the text can do, with its lines: it is then a command to read, and nothing that one printed. */
  reasons?: RiskReason[];
}

export const outputHeading = (output: CommandOutput): string => output.title ?? `/${output.name}`;

/** The output of an agent's background command. */
export const shellOutput = (sessionId: string, c: BackgroundCommand): CommandOutput => ({
  id: `shell:${c.id}`,
  name: 'shell',
  title: c.command,
  description: c.description,
  text: '',
  markdown: false,
  shell: { sessionId, taskId: c.id },
});

/** What names an output in Terminal. Two shells can run the same command. */
export const outputKey = (output: CommandOutput) => (output.shell ? output.id : `output:${outputHeading(output)}`);

/** Output for Terminal, not the composer: Markdown, or text (a confirmation's too) longer than one short line. */
export function isPanelOutput(
  result: CommandResult | null | undefined,
): result is Extract<CommandResult, { kind: 'text' | 'completed' }> {
  if (result?.kind !== 'text' && result?.kind !== 'completed') return false;
  const text = result.text ?? '';
  return (result.kind === 'text' && !!result.markdown) || text.includes('\n') || text.length > 160;
}

/** A command result that `isPanelOutput` sent to Terminal. */
export function panelOutput(
  id: string,
  name: string,
  result: Extract<CommandResult, { kind: 'text' | 'completed' }>,
): CommandOutput {
  return { id, name, text: result.text ?? '', markdown: result.kind === 'text' && !!result.markdown };
}
