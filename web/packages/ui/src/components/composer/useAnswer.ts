import { useEffect, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { formAnswers } from '../../lib/answer';
import { useArrivalGuard } from '../../lib/arrivalGuard';
import { useLeave } from '../../lib/visit';
import { autopilotAction } from '../../lib/composer';
import { rememberFormAnswers } from '../../lib/transcript';
import { COARSE, reportRespondError, type ComposerTask, secretOf } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { KeptDraft } from './useKeptDraft';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { AnswerPicks } from './usePicks';
import type { ComposerRequest } from './useRequest';

/** Answering the question or plan that waits: whether there is an answer, sending it, declining, and the value of a secret. */
export function useAnswer({
  task: { session, answering },
  picks: { answeringId, askedNow, staged, ownText, formPicks, stay },
  kept,
  box: { textarea },
  attachments: { answerImages, attachmentIds },
  settings: { mode, autopilot },
  request: { busy, setBusy, setError, setNotice, giveFocusBack },
  confirmRisk,
  clearBuffer,
}: {
  task: ComposerTask;
  picks: AnswerPicks;
  kept: KeptDraft;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  settings: NextSettings;
  request: ComposerRequest;
  confirmRisk: (run: () => void) => void;
  clearBuffer: () => void;
}) {
  const api = useApi();
  // A request that arrives takes no Enter for a moment, on an empty composer too (owner, 2026-12-22): that key was for
  // something else, not for an option staged before the owner could read it.
  const guard = useArrivalGuard(answeringId);
  const inFlight = useRef(false);

  // A question arriving on a desktop is an invitation to answer: the composer takes focus when nothing
  // else holds it. Never on a touch screen, where the keyboard would rise over the conversation.
  useEffect(() => {
    if (!answeringId || window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    if (!active || active === document.body) textarea.current?.focus();
  }, [answeringId, textarea]);

  /**
   * A command waits for a password or a token. Its value lives here, bound to that request, and never in `text`: the
   * message box is kept in the tab's storage, and its text can become a message to the agent.
   */
  const secret = secretOf(answering);
  const secretId = secret ? answering!.interaction.id : '';
  const [typedSecret, setTypedSecret] = useState({ id: '', value: '' });
  if (typedSecret.id !== secretId) setTypedSecret({ id: secretId, value: '' });
  // A thread that stays ready behind another keeps no password.
  useLeave(() => typedSecret.value && setTypedSecret({ id: '', value: '' }));
  const secretValue =
    !secret || typedSecret.id !== secretId ? '' : secret.input === 'confirm' ? 'yes' : typedSecret.value;

  /** Nothing is picked or typed that would answer it. */
  const empty = !answering
    ? false
    : answering.kind === 'plan'
      ? !(ownText || (!answering.plan.truncated && answering.plan.actions?.some((a) => staged.includes(a))))
      : secret
        ? !secretValue
        : !formAnswers(answering.questions, formPicks) && !(answerImages && attachmentIds.length);

  /** Answer mode's send: `choice` when a button stands for it, else the staged options or the typed text, or the value a command waits for, and nothing else. */
  async function send(cannotSubmit: boolean, confirmed = false, choice?: string) {
    // One answer per question: a second Enter or press before the first one's render finds the answer on its way.
    if (!answering || cannotSubmit || inFlight.current) return;
    stay();
    const answer =
      answering.kind === 'plan'
        ? {
            plan: ownText ? { feedback: ownText } : { action: answering.plan.actions?.find((a) => staged.includes(a)) },
          }
        : secret
          ? { answers: [[secretValue]] }
          : {
              answers: choice
                ? [[choice]]
                : (formAnswers(answering.questions, formPicks) ??
                  (answerImages && attachmentIds.length ? [[]] : undefined)),
              ...(answerImages && attachmentIds.length ? { attachments: attachmentIds } : {}),
            };
    if (!answer.plan && !answer.answers) return;
    // A plan approved into autopilot on an Allow all Thread lands on the riskiest pair: confirmed first, as every other way in.
    if (
      !confirmed &&
      answer.plan &&
      'action' in answer.plan &&
      autopilotAction(answer.plan.action) &&
      mode === 'yolo' &&
      !autopilot
    ) {
      confirmRisk(() => void send(cannotSubmit, true));
      return;
    }
    giveFocusBack();
    inFlight.current = true;
    setBusy('answer');
    setError(null);
    setNotice(null);
    try {
      const answered = await api.respond(session.id, answering.interaction.id, answer);
      if (!answer.plan && !secret) rememberFormAnswers(session.id, answering.interaction, answer.answers);
      // If the stream settled first, the disabled composer holds either the restored draft or the submitted answer.
      const asked = askedNow();
      if (asked === answering.interaction.id || (asked === null && !kept.hasParkedDraft)) clearBuffer();
      answering.onAnswered(answered);
    } catch (e) {
      reportRespondError(e, setNotice, setError);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  /** Declines the question (or cancels a form) from the action row; the card's rules (a 409 or 410 is a note, not a failure). */
  async function decline(how: 'decline' | 'cancel' = 'decline') {
    if (!answering || answering.kind !== 'question' || busy || inFlight.current) return;
    stay();
    inFlight.current = true;
    // The pressed button goes with the question; a touch screen keeps its keyboard down.
    giveFocusBack(!window.matchMedia(COARSE).matches);
    setBusy(how);
    setError(null);
    setNotice(null);
    try {
      answering.onAnswered(
        await api.respond(session.id, answering.interaction.id, how === 'cancel' ? { cancel: true } : { reject: true }),
      );
    } catch (e) {
      reportRespondError(e, setNotice, setError);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return {
    guard,
    secret,
    typedSecret: typedSecret.value,
    setSecret: (value: string) => setTypedSecret({ id: secretId, value }),
    empty,
    send,
    decline,
  };
}

export type ComposerAnswer = ReturnType<typeof useAnswer>;
