import { useEffect, useRef } from 'react';
import { useApi } from '../../ApiContext';
import {
  ACCOUNT_NOT_LINKED,
  SIGNED_OUT,
  describeError,
  errorCode,
  isStatus,
  type SpecKitChoice,
  type PromptMode,
} from '../../api';
import { entersRiskiest } from '../../lib/composer';
import { NO_DRAFT, draftSent, sentWith, storeDraft } from '../../lib/drafts';
import { ASIDE_COMMAND } from '../AskAside';
import { useApp } from '../common';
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
import type { TypedCommand } from './typedCommand';

/**
 * Send: the answer or the edit that has the box, an aside, a command, or the message. What may go is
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
  kept: KeptDraft;
  answer: ComposerAnswer;
  /** A Thread's first message is built with Spec Kit. */
  specKit: SpecKitChoice | null;
  editing: boolean;
  sendEdited: (cannotSubmit: boolean) => Promise<void>;
  /** Asks aside, or with no question shows what was asked. */
  onAside: (question: string) => void;
  results: CommandResults;
  request: ComposerRequest;
  refuseAtBudget: () => void;
  confirmRisk: (run: () => void) => void;
  clearBuffer: (prefill?: string) => void;
  onSent?: (mode: PromptMode) => void;
}) {
  const { task, box, attachments, settings, pickers, rules, kept, answer, editing, results, request } = parts;
  const { session, newTask, answering, live, locked } = task;
  const { text, files } = box;
  const specKit = parts.command.cmd ? null : parts.specKit;
  const { attachmentIds, extras } = attachments;
  const { selection, mode, autopilot, autopilotOffered } = settings;
  const { steerBlocked, compactOffered } = rules;
  const { cmd } = parts.command;
  const { setBusy, setError, setNotice } = request;
  const api = useApi();
  const { refreshMeta } = useApp();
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
   * `compact`: while Compact first is offered, whether the conversation is compacted before the message goes; on unless
   * the Send menu's Send without compacting sent it. `withToken`: the owner chose Send anyway in the token note, for
   * this once.
   */
  return async function send(promptMode: PromptMode, confirmed = false, compact = true, withToken = false) {
    const cannotSubmit = withToken ? rules.notReady : rules.cannotSubmit;
    if (answering) return answer.send(cannotSubmit);
    if (editing) return parts.sendEdited(cannotSubmit);
    const t = text.trim();
    if (cannotSubmit) return;
    if (!cmd && promptMode === 'send' && live) return;
    if (cmd?.name === ASIDE_COMMAND && pickers.asideOK) {
      parts.onAside(cmd.args);
      kept.asideAsked();
      pickers.reopen();
      return;
    }
    if (newTask) return sendFirst(t);
    if (
      cmd &&
      !confirmed &&
      entersRiskiest(cmd.name, cmd.args, { yolo: mode === 'yolo', autopilot, offered: autopilotOffered })
    ) {
      parts.confirmRisk(() => void send(promptMode, true, compact, withToken));
      return;
    }
    const compacts = compactOffered && compact;
    if (!cmd && promptMode === 'steer' && steerBlocked) {
      setError(steerBlocked);
      return;
    }
    const what = sentWith(files, attachmentIds, cmd ? cmd.name : selection);
    const id = box.requestFor(t, what);
    request.giveFocusBack();
    setBusy(promptMode);
    setError(null);
    setNotice(null);
    const message = kept.sending({ id, text: t, with: what });
    const ended = draftSent(box.storageKey, message);
    // At once, not after the debounce: a reload during the send keeps the ID. A draft that waits stays what is stored.
    if (!kept.parked) storeDraft(box.storageKey, message);
    try {
      const sub = cmd
        ? await api.command(session.id, cmd.name, box.linked(cmd.args), id, extras)
        : await api.prompt(session.id, box.linked(t), id, promptMode, {
            ...extras,
            settings: selection,
            ...(compacts && { compact_first: true }),
            ...(specKit && { spec_kit: specKit }),
            // Settled: the message opens the Thread again, or is refused and leaves it settled.
            ...(locked && { reopen: true }),
          });
      results.setOutcome(sub);
      // The outcome is known, and the service would repeat it for this ID: what is sent next is another request.
      const known = sub.status !== 'uncertain';
      if (known) box.setSent(undefined);
      if (sub.status === 'accepted' || sub.status === 'queued') {
        const result = sub.command_result;
        const prefill = result?.kind === 'text' ? (result.prefill_input ?? '') : '';
        parts.clearBuffer(prefill);
        if (cmd) {
          results.show(sub, cmd.name);
          pickers.reloadCommands();
        }
        settings.setPromptSettings(null);
        // Gone at once, not after the debounce: a reload right after sending must not bring the prompt back. A draft that
        // waited for a side question is not what went: it stays.
        ended(gone.current, { left: kept.parked ? kept.draftNow : { ...NO_DRAFT, text: prefill } });
        if (!cmd) parts.onSent?.(promptMode);
        return;
      }
      ended(gone.current, { why: sub.error || `it was ${sub.status}`, refused: known });
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      refused(e, id, !cmd && promptMode === 'steer');
    } finally {
      setBusy(null);
    }
  };
}
