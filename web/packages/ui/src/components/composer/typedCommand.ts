import type { Command } from '../../api';
import { DRAFT_COMMANDS, commandReason, parseCommand } from '../../lib/composer';
import type { ComposerTask } from './shared';

/** The command the text starts with, and why it cannot run now. */
export function typedCommand(
  { newTask, answering, live }: ComposerTask,
  text: string,
  commands: Command[] | null,
  editing: boolean,
) {
  /** The Task's command, with its arguments. */
  const cmd = commands && !answering && !editing ? parseCommand(text, commands) : null;
  const descriptor = commands?.find((c) => c.name === cmd?.name);
  // A draft has no command list: `/plan` starts the Thread in Plan, another known name waits for the Thread.
  const draftCmd = newTask && !answering ? parseCommand(text, DRAFT_COMMANDS) : null;
  return {
    cmd,
    draftCmd,
    blocked:
      commandReason(descriptor, live) ||
      (descriptor?.input_required && !cmd?.args
        ? `/${descriptor.name} needs ${descriptor.input_hint || 'an argument'}.`
        : '') ||
      (draftCmd && draftCmd.name !== 'plan'
        ? `/${draftCmd.name} runs once the thread has started. Send a message first.`
        : '') ||
      (draftCmd && !draftCmd.args ? '/plan needs a task as the first message.' : ''),
  };
}

export type TypedCommand = ReturnType<typeof typedCommand>;
