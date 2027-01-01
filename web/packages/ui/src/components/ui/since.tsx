// How long ago something was, in the shortest form, as the rows of the list say it: "now", "4m", "1h", "3d".
import { dateTime } from '../../lib/clock';
import { useMinuteTick } from '../common/primitives';

export function sinceText(at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!(minutes >= 1)) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export function Since({ at }: Readonly<{ at: string }>) {
  useMinuteTick();
  return (
    <time dateTime={at} title={dateTime(at)}>
      {sinceText(at)}
    </time>
  );
}
