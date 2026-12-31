// The question or plan that the composer shows and answers, and what an answer leads to: "Since you left" goes and the
// way to the next thread that waits shows.

import { useCallback, useMemo, useState } from 'react';
import type { Interaction, SessionDetail } from '../../api';
import { autopilotAction } from '../../lib/composer';
import { awaitsUser } from '../../lib/transcript';
import { useLeave } from '../../lib/visit';
import type { Answering } from '../Composer';

export function useAnswering({
  session,
  autopilotOffered,
  clearSince,
  onInteractionUpdate,
}: {
  session: SessionDetail;
  /** While the Autopilot setting is off a plan offers no autopilot action (the service refuses one); a recommended one then recommends nothing. */
  autopilotOffered: boolean;
  clearSince: () => void;
  onInteractionUpdate: (sessionId: string, i: Interaction) => void;
}) {
  // A pending question is the composer's extension (DESIGN.md Composer, answer mode), never a card: the
  // composer shows it, one tab per question when it has several, holds the text and files, and answers or
  // declines it. A form with actions of its own is always its card.
  const question = session.capabilities.questions
    ? session.interactions.find(
        (i) => awaitsUser(i) && i.kind === 'question' && !!i.questions?.length && !i.options?.length,
      )
    : undefined;
  const plan = session.capabilities.plan
    ? session.interactions.find((i) => awaitsUser(i) && i.kind === 'plan_review' && i.plan)
    : undefined;
  // The owner's last reply from here, until they work on in this Thread: then the way to the next one that waits shows.
  const [replied, setReplied] = useState(false);
  const workOn = useCallback(() => setReplied(false), []);
  useLeave(() => replied && workOn());
  // Answering from the composer starts a new turn: "Since you left" is about the visit before it.
  const onAnswered = useCallback(
    (i: Interaction) => {
      clearSince();
      setReplied(true);
      onInteractionUpdate(session.id, i);
    },
    [onInteractionUpdate, session.id, clearSince],
  );
  // So does deciding a card in the conversation (a permission, a form).
  const onCardDecided = useCallback(
    (id: string, i: Interaction) => {
      clearSince();
      setReplied(true);
      onInteractionUpdate(id, i);
    },
    [onInteractionUpdate, clearSince],
  );
  const answering = useMemo<Answering | null>(
    () =>
      plan
        ? {
            kind: 'plan',
            interaction: plan,
            plan: autopilotOffered
              ? plan.plan!
              : { ...plan.plan!, actions: plan.plan!.actions?.filter((a) => !autopilotAction(a)) },
            onAnswered,
          }
        : question
          ? { kind: 'question', interaction: question, questions: question.questions!, onAnswered }
          : null,
    [question, plan, onAnswered, autopilotOffered],
  );
  return { question, answering, replied, workOn, onCardDecided };
}
