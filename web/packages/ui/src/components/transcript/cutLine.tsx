import type { ConversationEntry, Entries } from '../../state/entries';
import { placeOfReply } from '../../state/entryPlaces';

/** When a different thread woke the agent, the turn starts at its first reply instead of a message of the owner. */
export function withCut(all: Entries, id: string, newest: boolean): readonly ConversationEntry[] {
  const { entries } = all;
  const at = entries.findIndex((one) => one.id === id);
  const reply = at < 0 ? placeOfReply(all, id) : undefined;
  const before =
    at >= 0
      ? at
      : entries.findIndex(
          (one) => one.id === reply || (one.kind === 'turn' && one.steps?.some((step) => step.id === reply)),
        );
  if (before < 0) return entries;
  const last = newest && !entries.slice(before + 1).some((one) => one.kind === 'user');
  return entries.toSpliced(before, 0, {
    kind: 'line',
    id: 'cut:here',
    border: true,
    tone: 'danger',
    text: last ? 'This message and its answer go away' : 'This message and all after it go away',
  });
}
