import { List, ListItem } from '@nodaic/ui';
import { Clock } from 'lucide-react';
import type { ScheduleSnapshot } from '../api';
import { runTime } from '../lib/routines';
import { plural } from '../lib/plural';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';
import { Head, SECTION } from './workColumn/parts';

type Entry = ScheduleSnapshot['entries'][number];

function interval(ms: number) {
  for (const [unit, n] of [
    ['day', 86400000],
    ['hour', 3600000],
    ['minute', 60000],
    ['second', 1000],
  ] as const)
    if (ms % n === 0) return plural(ms / n, unit);
  return `${ms} ms`;
}

/** Only translate rules whose meaning is clear. Keep the exact rule on the row. */
function cadence(entry: Entry): string {
  if (entry.self_paced) return 'When the agent decides';
  if (entry.cron) {
    const match = /^([0-5]?\d) ([01]?\d|2[0-3]) \* \* (1-5|\*)$/.exec(entry.cron);
    if (match && entry.recurring) {
      const date = new Date(2000, 0, 1, Number(match[2]), Number(match[1]));
      const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      return `${match[3] === '1-5' ? 'Weekdays' : 'Every day'} at ${time}`;
    }
    return `Cron ${entry.cron}`;
  }
  if (entry.interval_ms) return `${entry.recurring ? 'Every' : 'Once, after'} ${interval(entry.interval_ms)}`;
  return entry.recurring ? 'Recurring' : 'Once';
}

/** The next run in the schedule's own timezone, which it names; in local time without a known one. */
function nextRun(entry: Entry, at: string): string {
  if (entry.timezone) {
    try {
      return `${new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: entry.timezone })} · ${entry.timezone}`;
    } catch {
      // A zone this browser does not know: local time, not labelled with it.
    }
  }
  return runTime(at);
}

export function scheduleCount(snapshot: ScheduleSnapshot | null | undefined, open: boolean) {
  if (!open || !snapshot?.supported || (!snapshot.known && !snapshot.truncated) || !snapshot.entries.length) return;
  return String(snapshot.entries.length) + (snapshot.known ? '' : '+');
}

/** The provider runs these only while the conversation is open. No prompts, reads or timers. */
export function Schedules({
  snapshot,
  open,
}: Readonly<{ snapshot: ScheduleSnapshot | null | undefined; open: boolean }>) {
  const count = scheduleCount(snapshot, open);
  if (!snapshot || !count) return null;
  const { entries, known } = snapshot;
  return (
    <section
      data-work-section="schedules"
      data-work-reader=""
      aria-label={`Scheduled in this thread: ${count}`}
      className={SECTION}
    >
      <Head label="Scheduled" right={count} />
      <List compact>
        {entries.map((entry) => {
          const rule = entry.cron ? `Cron ${entry.cron}` : entry.interval_ms ? `${entry.interval_ms} ms` : '';
          const words = cadence(entry);
          return (
            <ListItem
              key={entry.id}
              mark={<Clock className="size-4" />}
              title={
                rule && rule !== words ? (
                  <Tip label={rule} openOnClick>
                    <Button variant="link" quiet>
                      {words}
                    </Button>
                  </Tip>
                ) : (
                  words
                )
              }
            >
              {entry.next_run_at
                ? `Next run ${nextRun(entry, entry.next_run_at)}`
                : `Next run not set${entry.timezone ? ` · ${entry.timezone}` : ''}`}
            </ListItem>
          );
        })}
      </List>
      <p className="text-caption text-muted">
        The provider runs these while this conversation is open.
        {!known && ` Showing the first ${entries.length}. This list is incomplete.`}
      </p>
    </section>
  );
}
