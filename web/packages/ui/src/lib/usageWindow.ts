// The window Usage: open or not. Its button, `/usage` and the window itself read it.
import { useSyncExternalStore } from 'react';

let now = false;
const readers = new Set<() => void>();
const put = (next: boolean) => {
  now = next;
  readers.forEach((read) => read());
};
const subscribe = (read: () => void) => {
  readers.add(read);
  return () => void readers.delete(read);
};

export const openUsage = () => put(true);
export const closeUsage = () => put(false);
export const useUsageOpen = () => useSyncExternalStore(subscribe, () => now);
