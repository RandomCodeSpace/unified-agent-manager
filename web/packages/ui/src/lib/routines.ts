// Routine wording (docs/guide/agents-and-automation.md, Routines). Pure, so the unit tests run in node.

import { formatted } from './clock.ts';
import type { Routine, RoutineOutcome, RoutineRun, RoutineSchedule, SessionState, ThreadPlace } from '../api';

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export type ScheduleKind = RoutineSchedule['kind'];

export const SCHEDULE_KINDS: { value: ScheduleKind; label: string }[] = [
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday (Monday to Friday)' },
  { value: 'hours', label: 'Every few hours' },
  { value: 'weekly', label: 'Once a week' },
  { value: 'once', label: 'Once, on a date' },
];

/** The repository events a routine can fire on (Settings → Features). */
export const EVENT_KINDS: { value: ScheduleKind; label: string }[] = [
  { value: 'issue_label', label: 'When an issue gets a label' },
  { value: 'request_opened', label: 'When a pull request or merge request opens' },
  { value: 'pipeline_failed', label: 'When a pipeline fails on the default branch' },
];

/** Whether a schedule kind fires on a repository event, not the clock. */
export function isEvent(kind: ScheduleKind): boolean {
  return EVENT_KINDS.some((k) => k.value === kind);
}

/** A schedule's "HH:MM" as this browser's locale writes a time, like the form's time field: "09:00", or "09:00 AM". */
export function clockText(time: string, locale?: string): string {
  const [h, m] = time.split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return time;
  return formatted(new Date(2000, 0, 1, h, m), 'routine-clock', { hour: '2-digit', minute: '2-digit' }, locale);
}

/** A "YYYY-MM-DD" date as this browser's locale writes it, with the year only when it is not this one: "24 Dec". */
function dateText(date: string, locale?: string, now = new Date()): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    ...(y === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** The schedule in words: "Every weekday at 09:00", "Every 6 hours", "Every Monday at 08:30" (the time in the browser's locale). */
export function describeSchedule(s: RoutineSchedule, locale?: string): string {
  switch (s.kind) {
    case 'daily':
      return `Every day at ${clockText(s.time, locale)}`;
    case 'weekdays':
      return `Every weekday at ${clockText(s.time, locale)}`;
    case 'weekly':
      return `Every ${WEEKDAYS[s.weekday] ?? 'week'} at ${clockText(s.time, locale)}`;
    case 'hours':
      return s.hours === 1 ? 'Every hour' : `Every ${s.hours} hours`;
    case 'once':
      return `Once on ${dateText(s.date, locale)} at ${clockText(s.time, locale)}`;
    case 'issue_label':
      return `When an issue gets the label ${s.label}`;
    case 'request_opened':
      return 'When a pull request or merge request opens';
    case 'pipeline_failed':
      return 'When a pipeline fails on the default branch';
  }
}

/** A schedule for the form's choice of kind, keeping the time, day, hours and date already entered. */
export function scheduleOf(
  kind: ScheduleKind,
  time: string,
  weekday: number,
  hours: number,
  label = '',
  date = '',
): RoutineSchedule {
  if (kind === 'issue_label') return { kind, label: label.trim() };
  if (kind === 'request_opened' || kind === 'pipeline_failed') return { kind };
  if (kind === 'hours') return { kind, hours };
  if (kind === 'weekly') return { kind, time, weekday };
  if (kind === 'once') return { kind, date, time };
  return { kind, time };
}

/**
 * When a routine that is made at `now` runs first; null when its time is over. Its day and clock are the server's,
 * which is `offset` minutes ahead of UTC.
 */
export function firstRun(s: RoutineSchedule, offset: number, now: number): Date | null {
  if (s.kind === 'hours') return new Date(now - (now % 60_000) + s.hours * 3_600_000);
  if (!('time' in s)) return null;
  // The clock of the server, in the UTC fields of a date.
  const clock = new Date(s.kind === 'once' ? `${s.date}T${s.time}Z` : now + offset * 60_000);
  const at = () => clock.getTime() - offset * 60_000;
  if (s.kind === 'once') return at() > now ? new Date(at()) : null;
  const [hour, minute] = s.time.split(':').map(Number);
  clock.setUTCHours(hour, minute, 0, 0);
  const off = (day: number) =>
    (s.kind === 'weekdays' && (day === 0 || day === 6)) || (s.kind === 'weekly' && day !== s.weekday);
  while (at() <= now || off(clock.getUTCDay())) clock.setUTCDate(clock.getUTCDate() + 1);
  return new Date(at());
}

/** A run's permission mode, as the form offers it. Autopilot is a choice of its own beside it. */
export type RoutineMode = Routine['mode'];

/** The modes the form offers, Allow all first (a new routine's), each with a line on how a run then goes. */
export const ROUTINE_MODES: { value: RoutineMode; label: string; hint: string }[] = [
  { value: 'yolo', label: 'Allow all', hint: 'Approves eligible permission requests automatically.' },
  {
    value: 'safe',
    label: 'Safe',
    hint: 'Each permission request waits for you, and the run shows as Needs permission until you answer.',
  },
];

/** How long a run works, by the form's Autopilot choice. */
export const AUTOPILOT_ON =
  'The run keeps working, turn after turn, until the thread is done or the time limit stops it.';
/** For the mark beside the switch, on or off. */
export const AUTOPILOT_HINT =
  'With it, the run keeps working, turn after turn. Without it, the run is one turn and ends when the agent first stops.';

/** A routine's mode in words, as its row shows it. */
export function routineModeLabel(r: Pick<Routine, 'mode' | 'autopilot'>): string {
  if (r.mode === 'safe') return r.autopilot ? 'Safe with autopilot' : 'Safe';
  return r.autopilot ? 'Allow all with autopilot' : 'Allow all';
}

/** How a run ended, in a word or two; a running run whose Task waits for the owner needs you. */
export function outcomeLabel(run: Pick<RoutineRun, 'outcome'>, taskState?: SessionState): string {
  if (run.outcome === 'running' && taskState === 'awaiting_permission') return 'Needs permission';
  if (run.outcome === 'running' && taskState === 'awaiting_answer') return 'Needs answer';
  const labels: Record<RoutineOutcome, string> = {
    running: 'Running',
    finished: 'Finished',
    failed: 'Failed',
    cancelled: 'Cancelled',
    time_limit: 'Stopped at the time limit',
    skipped: 'Skipped',
  };
  return labels[run.outcome] ?? run.outcome;
}

/** Where a routine's runs work, in the words of its form's choice: "Project folder", "New worktree", "New worktree from main"; in No Project (`scratch`), a new folder for each run. */
export function placeLabel(place?: ThreadPlace, scratch?: boolean): string {
  if (scratch) return 'New folder for each run';
  if (place?.mode !== 'worktree') return 'Project folder';
  return place.base ? `New worktree from ${place.base}` : 'New worktree';
}

export type OutcomeTone = 'accent' | 'attention' | 'error' | 'warning' | 'muted' | 'ink';

export function outcomeTone(run: Pick<RoutineRun, 'outcome'>, taskState?: SessionState): OutcomeTone {
  if (run.outcome === 'running')
    return taskState === 'awaiting_permission' || taskState === 'awaiting_answer' ? 'attention' : 'accent';
  if (run.outcome === 'failed') return 'error';
  if (run.outcome === 'time_limit') return 'warning';
  if (run.outcome === 'finished') return 'ink';
  return 'muted';
}

export const TRIGGER_LABEL: Record<RoutineRun['trigger'], string> = {
  schedule: 'On schedule',
  missed: 'Missed while UAM was stopped',
  manual: 'Run now',
  event: 'Event',
};

/** How a one-time routine that is done went at its time: "Ran 24 Dec, 02:00", or "Missed" or "Skipped"; undefined until then. */
export function doneText(r: Pick<Routine, 'done_run' | 'runs'>, locale?: string): string | undefined {
  const run = doneRun(r);
  if (!run) return undefined;
  const at = formatted(
    run.at,
    'routine-done',
    {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    },
    locale,
  );
  if (run.outcome !== 'skipped') return `Ran ${at}`;
  return `${run.trigger === 'missed' ? 'Missed' : 'Skipped'} ${at}`;
}

/** The run that used up a one-time routine. */
export function doneRun(r: Pick<Routine, 'done_run' | 'runs'>): RoutineRun | undefined {
  return r.done_run ? r.runs.find((run) => run.id === r.done_run) : undefined;
}

/** A run's moment: "Thu 1 Oct, 09:00" in this browser's locale and zone. */
export function runTime(iso: string, locale?: string): string {
  return formatted(
    iso,
    'routine-run',
    {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    },
    locale,
  );
}

/** A moment of the coming week, which its day names: "Thu 09:00" in this browser's locale and zone. */
export function weekTime(iso: string, locale?: string): string {
  return formatted(iso, 'routine-week', { weekday: 'short', hour: '2-digit', minute: '2-digit' }, locale);
}

/** A coming moment: by its day alone within the week, else with its date. */
export function comingTime(iso: string, now = Date.now()): string {
  return new Date(iso).getTime() - now < 6 * 86_400_000 ? weekTime(iso) : runTime(iso);
}

/** How far ahead a time is: "in 5 min", "in 3 h", "in 2 days"; "now" once due. */
export function untilText(iso: string, now = Date.now()): string {
  const m = Math.round((new Date(iso).getTime() - now) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}
