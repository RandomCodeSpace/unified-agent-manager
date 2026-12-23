// What a page remembers to look the same again: the place a Thread was left at, the size of an image. Each cache holds
// its newest entries only, and what belongs to a removed Thread goes with it. Nothing here is the owner's own work: a
// draft and an answer that is not sent live in lib/drafts.ts and in their forms.

const caches = new Set<Map<string, unknown>>();

/** A Map of the last `limit` entries that were set. An entry of a Thread has the Thread's id as its key, or first in it, before a space. */
export function keptMap<T>(limit: number): Map<string, T> {
  const map = new (class extends Map<string, T> {
    override set(key: string, value: T) {
      this.delete(key);
      super.set(key, value);
      if (this.size > limit) this.delete(this.keys().next().value!);
      return this;
    }
  })();
  caches.add(map);
  return map;
}

/** A Thread was removed: every cache lets go of what it held of it. */
export function forgetThread(id: string) {
  for (const map of caches) for (const key of map.keys()) if (key.split(' ', 1)[0] === id) map.delete(key);
}
