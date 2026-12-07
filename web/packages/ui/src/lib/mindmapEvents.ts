/** Lightweight notification bus for the server's `mindmap` SSE event, kept separate so the main bundle never loads the Mind Map view. */

const listeners = new Set<() => void>();

export function notifyMindMap(): void {
  listeners.forEach((fn) => fn());
}

export function subscribeMindMap(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
