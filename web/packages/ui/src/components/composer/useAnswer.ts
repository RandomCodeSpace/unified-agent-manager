import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useApi } from '../../ApiContext';
import type { Answer, Interaction } from '../../api';
import { formAnswers } from '../../lib/answer';
import { useArrivalGuard } from '../../lib/arrivalGuard';
import { useLeave } from '../../lib/visit';
import { autopilotAction } from '../../lib/composer';
import { shapeOf } from '../../lib/requests';
import { rememberFormAnswers } from '../../lib/transcript';
import { COARSE, reportRespondError, type ComposerTask, secretOf } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { KeptDraft } from './useKeptDraft';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { AnswerPicks } from './usePicks';
import { focusField, type ComposerRequest } from './useRequest';

/** Answering the request that has the message field: whether there is an answer, sending it, declining, a permission's decision, and the value of a secret. */
export function useAnswer({
  task: { session, asking, answering },
  picks: { askedNow, staged, ownText, formPicks },
  kept,
  box: { form, text },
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
  clearBuffer: (left?: string) => void;
}) {
  const api = useApi();
  const id = asking?.interaction.id ?? null;
  // A request that arrives takes no Enter for a moment, on an empty composer too (owner, 2026-12-22): that key was for
  // something else, not for an option staged before the owner could read it.
  const arrived = useArrivalGuard(id, form);
  const asks = !!id;
  const permission = asks && !answering;
  /** A key that is still down answers nothing: it was pressed for what stood there before. */
  const guard = useCallback(
    (e: KeyboardEvent) => {
      const { target } = e;
      // Beside a permission, the text is a message: Enter in it answers nothing.
      if (permission && target instanceof HTMLTextAreaElement) return;
      if (asks && e.repeat && e.key === 'Enter' && !(target instanceof HTMLTextAreaElement && e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
      } else arrived(e);
    },
    [asks, permission, arrived],
  );
  const inFlight = useRef(false);

  // A request arriving on a desktop is an invitation to answer: its form takes focus when nothing else holds it, or when
  // it stands in the place of the empty message field that did, whose focus Nodaic gives to the whole form. Never on a
  // touch screen, where the keyboard would rise over the conversation.
  useEffect(() => {
    if (!id || window.matchMedia(COARSE).matches) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === form.current) focusField(form.current);
  }, [id, form]);

  /**
   * A command waits for a password or a token. Its value lives here, bound to that request, and never in `text`: the
   * message box is kept in the tab's storage, and its text can become a message to the agent.
   */
  const secret = secretOf(asking);
  const secretId = secret ? id! : '';
  const [typedSecret, setTypedSecret] = useState({ id: '', value: '' });
  if (typedSecret.id !== secretId) setTypedSecret({ id: secretId, value: '' });
  /** What UAM does with the value after this command; each request starts without it. */
  const [memory, setMemory] = useState({ id: '', keep: false, quiet: 0 });
  const remember = memory.id === secretId ? memory : { id: secretId, keep: false, quiet: 0 };
  /** The value that UAM remembers goes, as long as nothing else is typed. */
  const saved = !!secret?.saved && !(typedSecret.id === secretId && typedSecret.value);
  // A thread that stays ready behind another keeps no password.
  useLeave(() => typedSecret.value && setTypedSecret({ id: '', value: '' }));
  const secretValue =
    !secret || typedSecret.id !== secretId ? '' : secret.input === 'confirm' ? 'yes' : typedSecret.value;

  const hasImages = !!answerImages && attachmentIds.length > 0;
  const imagesOnly = hasImages && !ownText && !staged.length;
  const answers = answering?.kind === 'question' && !secret ? formAnswers(answering.questions, formPicks) : null;
  /** Nothing is picked or typed that would answer it. */
  const empty = !answering
    ? false
    : answering.kind === 'plan'
      ? !(ownText || (!answering.plan.truncated && answering.plan.actions?.some((a) => staged.includes(a))))
      : secret
        ? !secretValue && !saved
        : !answers && !imagesOnly;
  // A press on Answer while a field of a form is empty that must not be: each of them says so.
  const [tried, setTried] = useState<string | null>(null);

  /** The one way an answer goes: `label` names it for the button that waits, and `taken` runs once the service has it. */
  async function respond(label: string, answer: Answer, taken: (answered: Interaction) => void) {
    if (!asking) return;
    inFlight.current = true;
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      taken(await api.respond(session.id, asking.interaction.id, answer));
    } catch (e) {
      reportRespondError(e, setNotice, setError);
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  /** Sends what is picked or typed, or the value a command waits for, and nothing else. `decision`: the button of a form with its own. */
  async function send(cannotSubmit: boolean, confirmed = false, decision?: string) {
    // One answer per question: a second Enter or press before the first one's render finds the answer on its way.
    if (!answering || inFlight.current) return;
    const { interaction } = answering;
    if (cannotSubmit) {
      if (busy || !empty || answering.kind !== 'question' || shapeOf(interaction) !== 'fields') return;
      setTried(id);
      const missing = answering.questions.findIndex((q, i) => !formAnswers([q], [formPicks[i]]));
      form.current?.querySelector<HTMLElement>(`[data-field="${missing}"] :is(input, textarea, select)`)?.focus();
      return;
    }
    const given = answers ?? (imagesOnly ? [[]] : undefined);
    const answer: Answer =
      answering.kind === 'plan'
        ? {
            plan: ownText ? { feedback: ownText } : { action: answering.plan.actions?.find((a) => staged.includes(a)) },
          }
        : secret
          ? secretAnswer()
          : {
              answers: given,
              ...(interaction.options?.length && { decision: decision ?? interaction.options[0].id }),
              ...(hasImages && { attachments: attachmentIds }),
            };
    if (!answer.plan && !answer.answers && !answer.saved) return;
    // A plan approved into autopilot on an Allow all Thread lands on the riskiest pair: confirmed first, as every other way in.
    if (!confirmed && answer.plan?.action && autopilotAction(answer.plan.action) && mode === 'yolo' && !autopilot) {
      confirmRisk(() => void send(cannotSubmit, true));
      return;
    }
    giveFocusBack();
    await respond('answer', answer, taken(answer));
  }

  function secretAnswer(): Answer {
    const quiet = remember.quiet ? { quiet_minutes: remember.quiet } : {};
    if (saved) return { saved: true, ...(remember.quiet && { keep: quiet }) };
    return { answers: [[secretValue]], ...(remember.keep && { keep: quiet }) };
  }

  /** What follows an answer that the service has. `left`: a text in the field that was not sent, which stays there. */
  const taken = (answer: Answer, left?: string) => (answered: Interaction) => {
    if (!answering) return;
    const { interaction } = answering;
    if (!answer.plan && !secret) rememberFormAnswers(session.id, interaction, answer.answers);
    // If the stream settled first, the disabled composer holds either the restored draft or the submitted answer.
    const asked = askedNow();
    if (asked === interaction.id || (asked === null && !kept.hasParkedDraft)) clearBuffer(left);
    answering.onAnswered(answered);
  };

  /** A press on a choice of the one question answers with it. */
  async function choose(choice: string) {
    if (!answering || busy || inFlight.current) return;
    const answer: Answer = { answers: [[choice]], ...(hasImages && { attachments: attachmentIds }) };
    // The pressed button goes with the question; a touch screen keeps its keyboard down.
    giveFocusBack(!window.matchMedia(COARSE).matches);
    await respond(`answer ${choice}`, answer, taken(answer, text));
  }

  /**
   * A button that answers by itself: a permission's option, a choice of a request without a text, a form's own button that
   * needs no field, or no answer at all. A 409 or 410 is a note, not a failure.
   */
  async function press(key: string, answer: Answer) {
    if (!asking || busy || inFlight.current) return;
    // The pressed button goes with the request; a touch screen keeps its keyboard down.
    giveFocusBack(!window.matchMedia(COARSE).matches);
    await respond(`answer ${key}`, answer, asking.onAnswered);
  }

  return {
    /** Whether the answer of this button is on its way. */
    waitsFor: (key: string) => busy === `answer ${key}`,
    guard,
    secret,
    typedSecret: typedSecret.value,
    setSecret: (value: string) => setTypedSecret({ id: secretId, value }),
    remember,
    setRemember: (next: Partial<{ keep: boolean; quiet: number }>) => setMemory({ ...remember, ...next }),
    empty,
    /** Each empty field that must have an answer says so. */
    tried: !!id && tried === id,
    send,
    choose,
    press,
    decline: (how: 'decline' | 'cancel' = 'decline') =>
      press(how, how === 'cancel' ? { cancel: true } : { reject: true }),
  };
}

export type ComposerAnswer = ReturnType<typeof useAnswer>;
