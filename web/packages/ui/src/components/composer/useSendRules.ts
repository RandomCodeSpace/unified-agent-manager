import { useState } from 'react';
import { enterActions } from '../../lib/composer';
import { ASIDE_COMMAND } from '../AskAside';
import { useSettings } from '../common';
import { usePassed } from './CompactFirst';
import { AFTER_SETUP, type ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { ComposerPickers } from './useComposerPickers';
import type { MessageBoxState } from './useMessageBox';
import type { TypedCommand } from './typedCommand';
import type { Editing } from '../../lib/ownQuestion';
import type { RewindRead } from './useRewind';

/** What Send does now, and why it cannot: nothing is sent here (useSend), only decided. */
export function useSendRules({
  task: { session, newTask, answering, live, locked, shut, waiting },
  box: { text, files },
  attachments,
  pickers,
  command,
  editing: edited,
  rewind,
  busy,
  selectionChanged,
  answerEmpty,
  atBudget,
  asidePending,
  tokens,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  pickers: ComposerPickers;
  command: TypedCommand;
  editing: Editing | null;
  /** What the edit takes away: it is read before the edit can go. */
  rewind: RewindRead;
  busy: string | null;
  selectionChanged: boolean;
  /** Nothing is picked or typed that would answer the request that waits. */
  answerEmpty: boolean;
  atBudget: boolean;
  asidePending: boolean;
  /** The tokens in what Send would send, by name; '' for none. */
  tokens: string;
}) {
  const appSettings = useSettings();
  const [steerUnavailable, setSteerUnavailable] = useState('');
  const cacheExpired = usePassed(session.compact_first_at);
  const editing = !!edited;
  const issues = newTask?.issues ?? 0;
  const { cmd } = command;

  /** Why nothing can be sent now; empty when it can. */
  function describeBlocked(): string {
    if (waiting) return 'Wait for the thread to load';
    // Its commands, `/btw` with them, are the open conversation's; only a message reopens it.
    if (locked && pickers.pendingCommand) return 'Reopen the thread first to run a command';
    // An aside is a model call too; a bare `/btw` only shows the kept ones.
    if (atBudget && !answering && (!cmd || (cmd.name === ASIDE_COMMAND && !!cmd.args))) return 'The budget is reached';
    if (attachments.uploading) return 'Wait for the upload to finish';
    if (attachments.refused) return 'Remove the attachment that was refused';
    if (attachments.modelRefusal) return attachments.modelRefusal;
    if (pickers.pendingCommand) return 'Wait for the command list to load';
    if (pickers.shapedCommand && pickers.commandsError && cmd?.name !== ASIDE_COMMAND)
      return 'Commands could not be loaded. Retry the command list.';
    if (cmd?.name === ASIDE_COMMAND && cmd.args && asidePending) return 'Wait for the aside answer first';
    return command.blocked;
  }
  const blocked = describeBlocked();
  const settingsSteerReason =
    live && selectionChanged
      ? 'Model, effort and context changes apply to the next turn; Send now keeps the current turn’s settings.'
      : '';
  // A new worktree's setup runs: there is no turn to join, and what is sent waits behind the first message.
  const settingUp = !!session.setup_started_at;
  const steerBlocked = steerUnavailable || settingsSteerReason || (settingUp ? AFTER_SETUP : '');
  // A message needs text, a file reference or a finished upload; blank text alongside them goes as none.
  const empty = answering
    ? answerEmpty
    : !issues && !text.trim() && !files.length && !attachments.uploads.some((u) => u.status === 'done');
  /** Nothing can go, also not with the token note's Send anyway. */
  const notReady =
    !!busy ||
    shut ||
    (session.state === 'starting' && !settingUp) ||
    empty ||
    !!blocked ||
    (editing && !rewind.preview);
  const cannotSubmit = notReady || !!tokens;
  // Enter does the setting's action, Ctrl/Cmd+Enter the other (issue #183); when a steer is impossible both queue.
  const { enter, modified } = enterActions(live, appSettings.send_default, !!steerBlocked);
  const primary: 'steer' | 'queue' = enter === 'steer' ? 'steer' : 'queue';
  return {
    blocked,
    steerUnavailable,
    setSteerUnavailable,
    settingsSteerReason,
    settingUp,
    steerBlocked,
    empty,
    tokens,
    notReady,
    cannotSubmit,
    // Offered once the prompt cache has expired, for a plain message to a quiet Thread (the service leaves the time out otherwise).
    compactOffered:
      cacheExpired && !session.compacting && !live && !newTask && !answering && !cmd && !editing && !locked,
    enter,
    modified,
    // While a turn runs a message has one Send for Enter's action, named and drawn for it, and a menu beside it with the other.
    twoChoices: live && !settingUp && !cmd && !answering && !locked && !newTask,
    primary,
    other: primary === 'steer' ? ('queue' as const) : ('steer' as const),
    // Send looks disabled but stays hoverable and focusable (`aria-disabled`), so its tooltip can say why.
    sendOff: cannotSubmit || (!answering && !cmd && enter === 'steer' && !!settingsSteerReason),
  };
}

export type SendRules = ReturnType<typeof useSendRules>;
