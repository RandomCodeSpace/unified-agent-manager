// What a turn used, at the end of its details.
import type { TurnTiming } from '../../api';
import { completedDuration, formatMs, localToolMs, type Entry } from '../../lib/transcript';
import { dateTime } from '../common';
import { TurnWaybill } from '../TurnWaybill';

/** The ended turn's time split, "model 41s · local 3s · waiting on you 5m", each part only when recorded. */
function timeSplit(timing: TurnTiming, entries: Entry[]): string {
  const paused = timing.paused_ms ?? 0;
  const local = localToolMs(entries, paused);
  return [
    timing.generation_ms ? `model ${formatMs(timing.generation_ms)}` : '',
    local > 0 ? `local ${formatMs(local)}` : '',
    paused > 0 ? `waiting on you ${formatMs(paused)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

interface Facts {
  timing?: TurnTiming;
  at?: string;
  entries: Entry[];
  agent: boolean;
}
const splitOf = ({ timing, entries }: Facts) => (timing && completedDuration(timing) ? timeSplit(timing, entries) : '');
/** Whether `TurnFacts` has something to say. */
export const hasFacts = (told: Facts) =>
  !!told.at || !!splitOf(told) || (!told.agent && !!(told.timing?.budget_wrap_at || told.timing?.output_tokens));

/** What a turn used, under its steps: its time split and its waybill (tokens, model, cost, steps). */
export function TurnFacts(told: Readonly<Facts>) {
  const { timing, at, agent } = told;
  const split = splitOf(told);
  const time = [split, at ? `ended ${dateTime(at)}` : ''].filter(Boolean).join(' · ');
  return (
    <>
      {time && <p className="tabular-nums">{time[0].toUpperCase() + time.slice(1)}</p>}
      {/* The agent was told to wrap up near the budget: the reply's early stop has its reason here. */}
      {!agent && timing?.budget_wrap_at && (
        <p
          className="text-warning"
          title="UAM told the agent to wrap up near the thread's budget. Change it in Context and usage."
        >
          {`Budget: wrap-up at ${timing.budget_wrap_at}%`}
        </p>
      )}
      {!agent && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
    </>
  );
}
