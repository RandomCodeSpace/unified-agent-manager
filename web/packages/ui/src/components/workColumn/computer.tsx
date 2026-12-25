// The section of the owner's computer: its name and how many commands this thread ran there.
import type { ThreadComputer } from '../../api';
import { Head, SECTION } from './parts';

export function ComputerSection({ computer: { name, commands } }: Readonly<{ computer: ThreadComputer }>) {
  return (
    <section data-work-section="computer" aria-label="Your computer" className={SECTION}>
      <Head label="Your computer" />
      <p className="flex min-w-0 items-center gap-2 py-1 text-ui text-body">
        {/* Quiet: UAM looks at the computer only when a command runs, so it does not know whether it is there now. */}
        <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-faint" />
        <span className="min-w-0 truncate" title={name}>
          {name}
        </span>
      </p>
      <p className="pl-5.5 text-caption text-muted">
        {commands} {commands === 1 ? 'command' : 'commands'} in this thread
      </p>
    </section>
  );
}
