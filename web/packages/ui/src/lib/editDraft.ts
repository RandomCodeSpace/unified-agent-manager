// The changed text of a sent message that was opened for an edit and left again, one for each thread, in this tab. It is
// the owner's own work: Escape leaves the edit, and opening it again brings the text back.

const key = (threadId: string) => `uam:edit:${threadId}`;

export function keptEdit(threadId: string, itemId: string): string | undefined {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(key(threadId)) ?? 'null');
    const { item, text } = (kept ?? {}) as { item?: unknown; text?: unknown };
    return item === itemId && typeof text === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}

/** `text` is null when the edit has no changes, or was sent. */
export function keepEdit(threadId: string, itemId: string, text: string | null) {
  try {
    if (text !== null) sessionStorage.setItem(key(threadId), JSON.stringify({ item: itemId, text }));
    else if (keptEdit(threadId, itemId) !== undefined) sessionStorage.removeItem(key(threadId));
  } catch {
    // Storage off or full: the edit lasts while it is open.
  }
}
