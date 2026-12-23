import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { useApi } from '../../ApiContext';
import { LIVE, describeError } from '../../api';
import { TaskList } from '../taskActions';
import { COARSE, type ComposerTask } from './shared';
import type { ComposerRequest } from './useRequest';
import { useStableHandlers } from './stable';

/** Stop: whether something runs that it can stop (the turn, background work, Threads this one started), and the press. */
export function useStop({
  task: { session, subagent, live },
  request: { busy, action, setError },
  textarea,
}: {
  task: ComposerTask;
  request: ComposerRequest;
  textarea: RefObject<HTMLTextAreaElement | null>;
}) {
  const api = useApi();
  const { sessions } = useContext(TaskList);
  const childrenRunning = sessions.some(
    (s) =>
      s.spawned_by === session.id &&
      (LIVE.includes(s.state) ||
        s.subagents_running > 0 ||
        (s.background_tasks_running ?? 0) > 0 ||
        s.execution?.mode === 'autopilot'),
  );
  const backgroundRunning =
    session.subagents_running > 0 || (session.background_tasks_running ?? 0) > 0 || childrenRunning;
  // A message waiting for its compaction (Compact first) can be stopped: it stays in the queue, paused.
  const compactingFirst = !!session.queue?.[0]?.compact_first && !session.queue_paused;
  // A message on its way, whose turn has not started: the agent may still start for it.
  const running = live || !!session.sending;
  // The request that sent it can wait for that start, so it does not hold Stop.
  const sends = busy === 'send' || busy === 'queue' || busy === 'steer';
  // A stop the service took holds "Stopping…" until the turn ends: the provider may take seconds to wind down.
  const [stopping, setStopping] = useState(false);
  if (stopping && !running) setStopping(false);

  // When Stop leaves with the turn it ended, focus nothing else took since goes back to the text box.
  // Never on a touch screen, where the keyboard would rise over the conversation.
  const refocus = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  // The text box is disabled while the cancel request runs, so the mark waits for both the turn's end and the request.
  // Stop can stay for background work (Stop thread); focus leaves it so a second press does not stop that too.
  useEffect(() => {
    if (!refocus.current || live || busy) return;
    refocus.current = false;
    const active = document.activeElement;
    if (
      window.matchMedia(COARSE).matches ||
      (active && active !== document.body && active !== button.current && !active.closest('[inert]'))
    )
      return;
    textarea.current?.focus();
  }, [live, busy, textarea]);

  const { stop } = useStableHandlers({
    stop: () => {
      if (sends) {
        if (stopping) return;
        setStopping(true);
        // The message comes back to the text box when its request is refused (useSend).
        void api.cancel(session.id).catch((err: unknown) => {
          setStopping(false);
          setError(describeError(err));
        });
        return;
      }
      void action('stop', async () => {
        // Marked at the press: the turn's end can arrive before the cancel request answers.
        refocus.current = true;
        try {
          // The reply is not applied: the live stream carries every change the stop made. A reply read before a later
          // frame, such as a background subagent's end, which leaves updated_at alone, would bring back its old state.
          await api.cancel(session.id);
        } catch (err) {
          refocus.current = false;
          throw err;
        }
        setStopping(true);
      });
    },
  });

  return {
    shown:
      !subagent &&
      (running || backgroundRunning || compactingFirst || session.execution?.objective?.status === 'active'),
    /** Only background work is left to stop: the turn itself is over. */
    backgroundOnly: !running && backgroundRunning,
    stopping,
    /** Another request of the composer runs, or a Stop beside the one that sends. */
    waits: !!busy && (!sends || stopping),
    button,
    stop,
  };
}

export type ComposerStop = ReturnType<typeof useStop>;
