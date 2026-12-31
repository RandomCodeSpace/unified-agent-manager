// The requests that wait for the owner, one of which has the message field, and what an answer leads to: "Since you left"
// goes and the way to the next thread that waits shows.

import { useCallback, useMemo, useState } from 'react';
import type { Interaction, SessionDetail } from '../../api';
import { autopilotAction } from '../../lib/composer';
import { sameData } from '../../lib/sameProps';
import { awaitsUser } from '../../lib/transcript';
import { useLeave } from '../../lib/visit';
import type { Asking, Requests } from '../Composer';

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
  // The owner's last reply from here, until they work on in this Thread: then the way to the next one that waits shows.
  const [replied, setReplied] = useState(false);
  const workOn = useCallback(() => setReplied(false), []);
  useLeave(() => replied && workOn());
  // An answer starts a new turn: "Since you left" is about the visit before it.
  const onAnswered = useCallback(
    (i: Interaction) => {
      clearSince();
      setReplied(true);
      onInteractionUpdate(session.id, i);
    },
    [onInteractionUpdate, session.id, clearSince],
  );
  const { permissions, questions, plan: plans } = session.capabilities;
  // The same list while each request in it is the same one, so a frame that changes something else draws no form again.
  const next = session.interactions.filter((i) => awaitsUser(i) && (i.kind !== 'plan_review' || (plans && i.plan)));
  const [waiting, setWaiting] = useState(next);
  if (!sameData(waiting, next)) setWaiting(next);
  const list = useMemo(
    () =>
      waiting.map((interaction): Asking => {
        if (interaction.kind === 'permission')
          return { kind: 'permission', interaction, permitted: !!permissions, onAnswered };
        if (interaction.kind === 'question')
          return {
            kind: 'question',
            interaction,
            questions: interaction.questions ?? [],
            permitted: !!questions,
            onAnswered,
          };
        const plan = interaction.plan!;
        return {
          kind: 'plan',
          interaction,
          plan: autopilotOffered ? plan : { ...plan, actions: plan.actions?.filter((a) => !autopilotAction(a)) },
          permitted: true,
          onAnswered,
        };
      }),
    [waiting, permissions, questions, autopilotOffered, onAnswered],
  );
  // One request is open until it is answered or the owner opens another one: a new one never takes its place.
  const [shown, setShown] = useState<string | null>(null);
  const open = list.find((one) => one.interaction.id === shown) ?? list.at(0) ?? null;
  if (shown !== (open?.interaction.id ?? null)) setShown(open?.interaction.id ?? null);
  const requests = useMemo<Requests>(() => ({ list, open, show: setShown }), [list, open]);
  return { requests, replied, workOn };
}
