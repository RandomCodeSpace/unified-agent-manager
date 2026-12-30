// What a turn did and used, at the top of its details.
import type { TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import {
  completedDuration,
  formatMs,
  isUamCall,
  localToolMs,
  type Entry,
  type SummaryPart,
  type TurnSummary,
} from '../../lib/transcript';
import { openCall } from '../../lib/turnState';
import { dateTime } from '../common';
import { TurnWaybill } from '../TurnWaybill';
import { UamMark } from '../ui/uam';

/** A turn's length for its end line: "12s", "4m 10s", then whole minutes from ten minutes on ("28m"). */
export function lineDuration(timing: TurnTiming | undefined): string | null {
  const full = completedDuration(timing);
  if (!full) return null;
  return /^[1-9]\d+m \d+s$/.test(full) ? full.replace(/ \d+s$/, '') : full.replace(/m 0s$/, 'm');
}

/**
 * Text uam writes for the agent ("uam budget: …") is not an error of the owner's: say what happened in plain words, or
 * nothing.
 */
function ownerReason(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  if (/^uam budget:/i.test(reason)) return 'the thread reached its budget, so uam held the call';
  return /^uam [\w-]+:/i.test(reason) ? undefined : reason;
}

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
  summary: TurnSummary;
  timing?: TurnTiming;
  at?: string;
  entries: Entry[];
  agent: boolean;
}
const splitOf = ({ timing, entries }: Facts) => (timing && completedDuration(timing) ? timeSplit(timing, entries) : '');
/** Whether `TurnFacts` has something to say. */
export const hasFacts = (told: Facts) =>
  told.summary.parts.length > 0 ||
  !!told.at ||
  !!splitOf(told) ||
  (!told.agent && !!(told.timing?.budget_wrap_at || told.timing?.output_tokens));

/**
 * The details' facts: what the turn did ("1 thought · 4 commands · 1 question answered", the failures in plain words),
 * then its time split and its waybill (tokens, model, cost, steps).
 */
export function TurnFacts(told: Readonly<Facts>) {
  const { summary, timing, at, entries, agent } = told;
  const uam = entries.some(({ item }) => item?.tool && !openCall(item.tool.status) && isUamCall(item.tool));
  const split = splitOf(told);
  const time = [split, at ? `ended ${dateTime(at)}` : ''].filter(Boolean).join(' · ');
  return (
    <>
      {summary.parts.length > 0 && (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5">
          {uam && <UamMark mono className="size-3.5" />}
          {summary.parts.map((p: SummaryPart, k) => {
            const reason = p.tone === 'error' ? ownerReason(p.reason) : undefined;
            return (
              <span key={k} className={cn(p.tone === 'error' && 'text-error')}>
                {reason ? `${p.text}: ${reason}` : p.text}
                {/* After a part, not before the next: a wrapped line starts with its words. */}
                {k < summary.parts.length - 1 && (
                  <span aria-hidden="true" className="ml-1.5 text-faint">
                    ·
                  </span>
                )}
              </span>
            );
          })}
        </p>
      )}
      {time && <p className="tabular-nums">{time[0].toUpperCase() + time.slice(1)}</p>}
      {/* The agent was told to wrap up near the budget: the reply's early stop has its reason here. */}
      {!agent && timing?.budget_wrap_at && (
        <p
          className="text-warning"
          title="UAM told the agent to wrap up near the thread's budget. Change it in Tools > Usage."
        >
          {`Budget: wrap-up at ${timing.budget_wrap_at}%`}
        </p>
      )}
      {!agent && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
    </>
  );
}
