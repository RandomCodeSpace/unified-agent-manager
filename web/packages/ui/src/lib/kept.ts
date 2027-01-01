// What a page remembers to look the same again: the place a Thread was left at, the size of an image. Each cache holds
// its newest entries only, and what belongs to a removed Thread goes with it. Nothing here is the owner's own work: a
// draft and an answer that is not sent live in lib/drafts.ts and in their forms.

const caches = new Set<Map<string, unknown>>();
const listeners = new Set<(id?: string) => void>();
/** The last Threads that were removed: one still on screen writes its place as it goes. */
const removed = new Set<string>();

/** The Thread an entry is of: the value's `thread`, else the key, or what is first in it, before a space. */
const threadOf = (key: string, value: unknown) =>
  (value as { thread?: string } | undefined)?.thread ?? key.split(' ', 1)[0];

/** A Map of the last `limit` entries that were set. One that says `keep` stays over the limit. */
export function boundedMap<T>(limit: number, keep?: (value: T) => boolean, threadCache = false): Map<string, T> {
  return new (class extends Map<string, T> {
    override set(key: string, value: T) {
      if (threadCache && removed.has(threadOf(key, value))) return this;
      this.delete(key);
      super.set(key, value);
      if (this.size <= limit) return this;
      for (const [old, held] of this) {
        if (old === key || keep?.(held)) continue;
        this.delete(old);
        break;
      }
      return this;
    }
  })();
}

/** A cache of the page. A cache of a single component uses boundedMap so the page does not keep it alive. */
export function keptMap<T>(limit: number, keep?: (value: T) => boolean): Map<string, T> {
  const map = boundedMap(limit, keep, true);
  caches.add(map);
  return map;
}

/** Calls `tell` with the Thread or the Project that was removed, and with none after a sign-out. */
export const whenForgotten = (tell: (id?: string) => void) => void listeners.add(tell);

/** A Thread or a Project was removed: every cache lets go of what it held of it. */
export function forget(id: string) {
  removed.add(id);
  if (removed.size > 100) removed.delete(removed.keys().next().value!);
  for (const map of caches) for (const [key, value] of map) if (threadOf(key, value) === id) map.delete(key);
  for (const tell of listeners) tell(id);
}

/** Signed out: nothing of any Thread stays. */
export function clearKept() {
  for (const map of caches) map.clear();
  for (const tell of listeners) tell();
}
