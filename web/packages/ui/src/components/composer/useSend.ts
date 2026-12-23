import { useEffect, useRef } from 'react';
import { useApi } from '../../ApiContext';
import {
  ACCOUNT_NOT_LINKED,
  SIGNED_OUT,
  describeError,
  errorCode,
  isStatus,
  newRequestId,
  type PromptMode,
} from '../../api';
import { entersRiskiest } from '../../lib/composer';
import { NO_DRAFT, draftSent } from '../../lib/drafts';
import { issueTurn, stepTurn } from '../../lib/spec';
import { ASIDE_COMMAND } from '../AskAside';
import { useApp } from '../common';
import type { ComposerAsides } from './AsideCard';
import { BUDGET_REACHED, type ComposerTask } from './shared';
import type { ComposerAnswer } from './useAnswer';
import type { CommandResults } from './useCommandResults';
import type { ComposerAttachments } from './useComposerAttachments';
import type { ComposerPickers } from './useComposerPickers';
import type { KeptDraft } from './useKeptDraft';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { ComposerRequest } from './useRequest';
import { useSendFirst } from './useSendFirst';
import type { SendRules } from './useSendRules';
import type { SpecTurn } from './useSpecTurn';
import type { TypedCommand } from './typedCommand';

/**
 * Send: the answer or the edit that has the box, an aside, a command, a spec step, or the message. What may go is
 * decided before (useSendRules); here it goes, and a refusal says what is left here and why.
 */
export function useSend(parts: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  settings: NextSettings;
  pickers: ComposerPickers;
  command: TypedCommand;
  rules: SendRules;
  spec: SpecTurn;
  kept: KeptDraft;
  answer: ComposerAnswer;
  editing: boolean;
  sendEdited: (cannotSubmit: boolean) => Promise<void>;
  asides: ComposerAsides;
  results: CommandResults;
  request: ComposerRequest;
  refuseAtBudget: () => void;
  confirmRisk: (run: () => void) => void;
  clearBuffer: (prefill?: string) => void;
  onSent?: (mode: PromptMode) => void;
}) {
  const { task, box, attachments, settings, pickers, rules, spec, kept, answer, editing, results, request } = parts;
  const { session, newTask, answering, live, locked } = task;
  const { text, files } = box;
  const { attachmentIds, extras } = attachments;
  const { selection, mode, autopilot, autopilotOffered } = settings;
  const { cannotSubmit, stepBlocked, steerBlocked, compactOffered } = rules;
  const { cmd } = parts.command;
  const { firstStep, firstIssue } = spec;
  const { setBusy, setError, setNotice } = request;
  const api = useApi();
  const { refreshMeta } = useApp();
  /** The last request that did not go through: the same message with the same settings repeats it under its ID. */
  const pending = useRef<{ key: string; id: string } | null>(null);
  /** This composer has left the screen: an answer to its send finds what was typed on the Task since (lib/drafts). */
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const sendFirst = useSendFirst({ ...parts, gone });

  /** Why the message did not go; it is still here. */
  function refused(e: unknown, id: string, steered: boolean) {
    if (steered && isStatus(e, 409) && e.message.includes('cannot steer a running turn')) {
      rules.setSteerUnavailable('This agent cannot take a message during a turn');
      setError(
        'This agent cannot take a message during a turn. Your message is still here; Enter sends it after this turn.',
      );
      return;
    }
    if (isStatus(e, 409) && e.message.includes('stopped this thread before the message was sent')) {
      setNotice('You stopped this thread before the message was sent. Your message is still here.');
      return;
    }
    if (errorCode(e) === BUDGET_REACHED) {
      parts.refuseAtBudget();
      return;
    }
    if (errorCode(e) === SIGNED_OUT || errorCode(e) === ACCOUNT_NOT_LINKED) {
      // The plain reason; the banner above the pane, or the block over the app, says it too.
      setError(`${describeError(e)} Your message is still here.`);
      refreshMeta();
      return;
    }
    const expired = attachments.expireRestored(e);
    if (expired) {
      setError(expired);
      return;
    }
    // A reason that ends its own sentence, as the service's do, gets no second period.
    const reason = describeError(e);
    setError(
      `${reason}${/[.!?]$/.test(reason) ? '' : '.'} Nothing will be retried automatically. Repeating this action with unchanged message and settings uses the same request (${id.slice(0, 8)}).`,
    );
  }

  /**
   * `step`: a spec step's Run, whose turn is the step command and the typed text, never a command of the CLI's; it
   * never answers a question or sends an edit. `compact`: while Compact first is offered, whether the conversation is
   * compacted before the message goes; on unless the Send menu's Send without compacting sent it. True once the message went.
   */
  return async function send(promptMode: PromptMode, confirmed = false, runStep?: string, compact = true) {
    // With an issue on the first step, a plain Send runs that step too: the typed text is the notes.
    const step = runStep ?? (firstIssue && firstStep && !cmd && !answering && !editing ? firstStep.command : undefined);
    if (step !== undefined && (answering || editing)) return false;
    if (answering) return answer.send(cannotSubmit);
    if (editing) return parts.sendEdited(cannotSubmit);
    const t =
      step === undefined
        ? text.trim()
        : firstIssue && step === firstStep?.command
          ? issueTurn(step, firstIssue, text)
          : stepTurn(step, text);
    const asCommand = step === undefined ? cmd : null;
    if (step === undefined ? cannotSubmit : stepBlocked) return;
    if (!asCommand && promptMode === 'send' && live) return;
    if (asCommand?.name === ASIDE_COMMAND && pickers.asideOK) {
      parts.asides.ask(asCommand.args);
      kept.asideAsked();
      pickers.reopen();
      return;
    }
    if (newTask) return sendFirst(t, step !== undefined);
    if (
      asCommand &&
      !confirmed &&
      entersRiskiest(asCommand.name, asCommand.args, { yolo: mode === 'yolo', autopilot, offered: autopilotOffered })
    ) {
      parts.confirmRisk(() => void send(promptMode, true));
      return;
    }
    const compacts = compactOffered && compact;
    if (!asCommand && promptMode === 'steer' && steerBlocked) {
      setError(steerBlocked);
      return;
    }
    const key = JSON.stringify([
      t,
      files,
      attachmentIds,
      asCommand?.name ?? '',
      asCommand ? null : selection,
      compacts,
    ]);
    if (pending.current?.key !== key) pending.current = { key, id: newRequestId() };
    const id = pending.current.id;
    request.giveFocusBack();
    setBusy(promptMode);
    setError(null);
    setNotice(null);
    const ended = draftSent(box.storageKey, kept.sending());
    try {
      const sub = asCommand
        ? await api.command(session.id, asCommand.name, asCommand.args, id, extras)
        : await api.prompt(session.id, t, id, promptMode, {
            ...extras,
            settings: selection,
            ...(compacts && { compact_first: true }),
            ...(step !== undefined && { spec_step: true }),
            // Settled: the message opens the Thread again, or is refused and leaves it settled.
            ...(locked && { reopen: true }),
          });
      results.setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'queued') {
        pending.current = null;
        const result = sub.command_result;
        const prefill = result?.kind === 'text' ? (result.prefill_input ?? '') : '';
        parts.clearBuffer(prefill);
        if (asCommand) {
          results.show(sub, asCommand.name);
          pickers.reloadCommands();
        }
        settings.setPromptSettings(null);
        // Gone at once, not after the debounce: a reload right after sending must not bring the prompt back. A draft that
        // waited for a side question is not what went: it stays.
        ended(gone.current, { left: kept.parked ? kept.draftNow : { ...NO_DRAFT, text: prefill } });
        if (!asCommand) parts.onSent?.(promptMode);
        const sentIssue = asCommand ? null : spec.turnIssue(t);
        if (sentIssue) void spec.spec?.recordIssue(session.id, sentIssue);
        return true;
      }
      ended(gone.current, { why: sub.error || `it was ${sub.status}` });
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      refused(e, id, !asCommand && promptMode === 'steer');
    } finally {
      setBusy(null);
    }
  };
}
