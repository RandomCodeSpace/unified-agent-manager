import { sameData } from '../lib/sameProps.ts';
import { sameList } from '../lib/transcript/turns.ts';

interface Named {
  id: string;
}
const stepsIn = (entry: Named) => (entry as { steps?: readonly Named[] }).steps;

function* deep(entries: readonly Named[]): Generator<[string, Named]> {
  for (const entry of entries) {
    yield [entry.id, entry];
    yield* deep(stepsIn(entry) ?? []);
  }
}
function kept(before: ReadonlyMap<string, Named>, now: Named): Named {
  const steps = stepsIn(now)?.map((step) => kept(before, step));
  const next = steps ? { ...now, steps } : now;
  const old = before.get(now.id);
  return old && sameData(old, next) ? old : next;
}

/**
 * The entries of `now`, where each one that says the same as in `last` is the same object, also the steps in it. With no
 * news it is the same list. So a place that draws an entry again only for a new object draws only what changed.
 */
export function keepSame<Of extends Named>(last: readonly Of[], now: readonly Of[]): readonly Of[] {
  if (!last.length) return now;
  const before = new Map(deep(last));
  const next = now.map((entry) => kept(before, entry) as Of);
  return sameList(last, next) ? last : next;
}
