import { useContext, useState } from 'react';
import { LIVE, type SessionSummary } from '../../api';
import { DRAFT_COMMANDS, commandReason, enterActions, parseCommand } from '../../lib/composer';
import { awaitsUser } from '../../lib/transcript';
import { ASIDE_COMMAND } from '../AskAside';
import { useApp } from '../common';
import { TaskList } from '../taskActions';
import { usePassed } from './CompactFirst';
import { AFTER_SETUP, CARD_FIRST, type ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { ComposerPickers } from './useComposerPickers';
import type { ComposerEdit } from './useEdit';
import type { MessageBoxState } from './useMessageBox';

/** Whether a Thread works now: its turn, a subagent or background task, or its open conversation's active objective. */
function working(
  s: Pick<SessionSummary, 'state' | 'open' | 'subagents_running' | 'background_tasks_running' | 'execution'>,
): boolean {
  return (
    LIVE.includes(s.state) ||
    s.subagents_running > 0 ||
    (s.background_tasks_running ?? 0) > 0 ||
    (s.open && !!s.execution?.known && s.execution.objective?.status === 'active')
  );
}

/** What Send does now, and why it cannot: nothing is sent here (useSend), only decided. */
export function useSendRules({
  task: { session, newTask, answering, live, locked, waiting },
  box: { text, files },
  attachments,
  pickers,
  edit,
  busy,
  selectionChanged,
  answerEmpty,
  atBudget,
  asidePending,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  pickers: ComposerPickers;
  edit: ComposerEdit;
  busy: string | null;
  selectionChanged: boolean;
  /** Nothing is picked or typed that would answer the request that waits. */
  answerEmpty: boolean;
  atBudget: boolean;
  asidePending: boolean;
}) {
  const { settings: appSettings } = useApp();
  const { sessions } = useContext(TaskList);
  const [steerUnavailable, setSteerUnavailable] = useState('');
  const cacheExpired = usePassed(session.compact_first_at);
  const editing = !!edit.editing;
  const issues = newTask?.issues ?? 0;

  /** The Task's command that the text starts with, with its arguments. */
  const cmd = pickers.commands && !answering && !editing ? parseCommand(text, pickers.commands) : null;
  const descriptor = pickers.commands?.find((c) => c.name === cmd?.name);
  // A draft has no command list: `/plan` starts the Thread in Plan, another known name waits for the Thread.
  const draftCmd = newTask && !answering ? parseCommand(text, DRAFT_COMMANDS) : null;
  const commandBlocked =
    commandReason(descriptor, live) ||
    (descriptor?.input_required && !cmd?.args
      ? `/${descriptor.name} needs ${descriptor.input_hint || 'an argument'}.`
      : '') ||
    (draftCmd && draftCmd.name !== 'plan'
      ? `/${draftCmd.name} runs once the Thread has started. Send a message first.`
      : '') ||
    (draftCmd && !draftCmd.args ? '/plan needs a task as the first message.' : '');
  // A form with its own actions is answered in its card: the one way to answer it, so no message competes.
  const cardWaits =
    !answering &&
    !newTask &&
    !!session.capabilities.questions &&
    session.interactions.some((i) => awaitsUser(i) && i.kind === 'question' && !!i.options?.length);
  /** Why nothing can be sent now; empty when it can. */
  function describeBlocked(): string {
    if (waiting) return 'Wait for the thread to load';
    if (cardWaits && !cmd) return CARD_FIRST;
    // An aside is a model call too; a bare `/btw` only shows the kept ones.
    if (atBudget && !answering && (!cmd || (cmd.name === ASIDE_COMMAND && !!cmd.args))) return 'The budget is reached';
    if (attachments.uploading) return 'Wait for the upload to finish';
    if (attachments.refused) return 'Remove the attachment that was refused';
    if (attachments.modelRefusal) return attachments.modelRefusal;
    if (pickers.pendingCommand) return 'Wait for the command list to load';
    if (pickers.shapedCommand && pickers.commandsError && cmd?.name !== ASIDE_COMMAND)
      return 'Commands could not be loaded. Retry the command list.';
    if (cmd?.name === ASIDE_COMMAND && cmd.args && asidePending) return 'Wait for the aside answer first';
    return commandBlocked;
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
  const cannotSubmit =
    !!busy ||
    locked ||
    (session.state === 'starting' && !settingUp) ||
    empty ||
    !!blocked ||
    (editing && !edit.preview);
  // A spec step's Run needs no typed text: its command alone is a turn. It waits for the turn, an upload, the budget and a card.
  // The Thread still works after its turn while a subagent, a background task, a compaction, a queue that is not paused,
  // an open conversation's active objective or a working child Thread is left.
  const stepBlocked =
    !!busy ||
    waiting ||
    locked ||
    working(session) ||
    !!session.compacting ||
    (!!session.queue?.length && !session.queue_paused) ||
    sessions.some((s) => s.spawned_by === session.id && working(s)) ||
    session.state === 'starting' ||
    attachments.uploading ||
    !!attachments.refused ||
    !!attachments.modelRefusal ||
    cardWaits ||
    atBudget;
  // Enter does the setting's action, Ctrl/Cmd+Enter the other (issue #183); when a steer is impossible both queue.
  const { enter, modified } = enterActions(live, appSettings.send_default, !!steerBlocked);
  const primary: 'steer' | 'queue' = enter === 'steer' ? 'steer' : 'queue';
  return {
    cmd,
    draftCmd,
    commandBlocked,
    cardWaits,
    blocked,
    steerUnavailable,
    setSteerUnavailable,
    settingsSteerReason,
    settingUp,
    steerBlocked,
    empty,
    cannotSubmit,
    stepBlocked,
    // Offered once the prompt cache has expired, for a plain message to a quiet Thread (the service leaves the time out otherwise).
    compactOffered:
      cacheExpired && !session.compacting && !live && !newTask && !answering && !cmd && !editing && !locked,
    enter,
    modified,
    // While a turn runs a message has one Send for Enter's action, named and drawn for it, and a menu beside it with the other.
    twoChoices: live && !settingUp && !cmd && !answering && !locked && !newTask && !cardWaits,
    primary,
    other: primary === 'steer' ? ('queue' as const) : ('steer' as const),
    // Send looks disabled but stays hoverable and focusable (`aria-disabled`), so its tooltip can say why.
    sendOff: cannotSubmit || (!answering && !cmd && enter === 'steer' && !!settingsSteerReason),
  };
}

export type SendRules = ReturnType<typeof useSendRules>;
