// How long something still holds, as the times of since.tsx. Not in the first load: only a few places need it.
import { dateTime } from '../../lib/clock';
import { useMinuteTick } from '../common/primitives';

/** How long something still holds, as the other times: "40m", "21h". */
function leftText(until: string, now = Date.now()): string {
  const minutes = Math.max(1, Math.ceil((Date.parse(until) - now) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.round(minutes / 60)}h`;
}

/** "21h left", which follows the clock. */
export function Left({ until }: Readonly<{ until: string }>) {
  useMinuteTick();
  return (
    <time dateTime={until} title={dateTime(until)}>
      {leftText(until)} left
    </time>
  );
}
