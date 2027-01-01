// The references that a reply cites (DESIGN.md turn outcome), as the service answered, by Thread and reply. The numbers in
// the words of the reply, its turn's line and the ledger read them here.
import type { Reference } from '../api';

interface Held {
  text: string;
  end: string;
  refs: Reference[];
  /** The row that a press on a number asked for, until the ledger showed it. */ pick?: number;
}
const LIMIT = 300;
const held = new Map<string, Held>();
const listeners = new Set<() => void>();
const keyOf = (sessionId: string, reply: string) => `${sessionId}\n${reply}`;

export const referencesOf = (sessionId: string, reply: string) => held.get(keyOf(sessionId, reply));
export function watchReferences(changed: () => void) {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}
export function putReferences(sessionId: string, reply: string, value: Held) {
  const key = keyOf(sessionId, reply);
  held.delete(key);
  held.set(key, value);
  while (held.size > LIMIT) held.delete(held.keys().next().value!);
  for (const changed of [...listeners]) changed();
}
const pickers = new Set<(sessionId: string, reply: string) => void>();
/** Tells of each press on a number: the details with the ledger can be closed or far away. */
export function onReferencePick(open: (sessionId: string, reply: string) => void) {
  pickers.add(open);
  return () => void pickers.delete(open);
}
/** Asks the ledger to show a row. Without one, it did. */
export function pickReference(sessionId: string, reply: string, pick?: number) {
  const now = referencesOf(sessionId, reply);
  if (!now) return;
  putReferences(sessionId, reply, { ...now, pick });
  if (pick !== undefined) for (const open of pickers) open(sessionId, reply);
}
