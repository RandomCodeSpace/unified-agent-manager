// What a person sees when something is wrong: `?mock&disk=low` (or `full`, `settings`), `&badname` (a thread whose name
// is no text), `&breakit=reply` (or `conversation`, `thread`, `field`: a value that this part cannot draw, in the
// long thread of `&perf`, else in t1), and `&signin` (the sign in; the token is "right").
import type { DiskLow } from '../api';
import type { MockTask } from './data';

const GB = 1024 ** 3;

/** A value of the wrong form, as a fault of the service would send it. */
const wrong = <T>() => ({}) as T;

const BREAKS: Record<string, (task: MockTask) => void> = {
  reply: ({ items }) => {
    const reply = items.filter((item) => item.kind === 'assistant').at(-1);
    if (reply) reply.text = wrong();
  },
  conversation: (task) => {
    task.steered_peers = [null as never];
  },
  thread: (task) => {
    task.turn_timings = [null as never];
  },
  field: (task) => {
    task.queue = [wrong()];
    task.queued = 1;
  },
};

export function messagesMock(query: URLSearchParams, tasks: () => MockTask[]) {
  if (query.has('badname')) {
    const thread = tasks().find((t) => t.id === 't4');
    if (thread) thread.name = wrong();
  }
  const broken = query.get('breakit');
  if (broken) {
    const all = tasks();
    const thread = all.find((t) => t.id === 't-perf') ?? all.find((t) => t.id === 't1');
    if (thread) Object.entries(BREAKS).find(([name]) => name === broken)?.[1](thread);
  }
  const disk = query.get('disk');
  const full = disk === 'full';
  const diskLow: DiskLow | undefined =
    disk === null
      ? undefined
      : {
          of: disk === 'settings' ? 'settings' : 'worktrees',
          state: full ? 'broken' : 'look',
          free_bytes: full ? 90 * 1024 ** 2 : 1.9 * GB,
        };
  return { diskLow, signedOut: query.has('signin') };
}
