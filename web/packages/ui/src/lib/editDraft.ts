// What the owner wrote in a form of the message field and left: the changed text of a sent message, and a question aside.
// One of each for a thread, in this tab. It is the owner's own work: Escape leaves the form, and the text can come back.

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

const asideKey = (threadId: string) => `uam:aside:${threadId}`;

/** The question aside that was written and not asked; '' for none. */
export function keptAside(threadId: string): string {
  try {
    return sessionStorage.getItem(asideKey(threadId)) ?? '';
  } catch {
    return '';
  }
}

export function keepAside(threadId: string, text: string) {
  try {
    if (text) sessionStorage.setItem(asideKey(threadId), text);
    else sessionStorage.removeItem(asideKey(threadId));
  } catch {
    // Storage off or full: the question lasts while the thread is open.
  }
}
