// As a thread opens, the page asks the service for what is beside its messages: its changes, its GitLab project, its
// earlier todo lists, the proof of its last turn. The answers come one after the other, and each draws the thread.

/** How long after a thread came its answers wait for each other. */
const OPENING_MS = 1000;
/** How long the first of them waits. */
const TOGETHER_MS = 100;

let opened = -OPENING_MS;
let waiting: (() => void)[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

/** A thread came on the screen. */
export function threadOpened() {
  opened = performance.now();
}

function showAll() {
  clearTimeout(timer);
  const all = waiting;
  waiting = [];
  for (const show of all) show();
}

/**
 * Shows an answer (`show` sets state): with the others that come as the thread opens, in one picture, and later at once.
 * They show in the order in which they came. A newer request can start while one waits, so `show` looks whether its own
 * is still the newest.
 */
export function arrive(show: () => void) {
  waiting.push(show);
  if (performance.now() - opened > OPENING_MS) showAll();
  else if (waiting.length === 1) timer = setTimeout(showAll, TOGETHER_MS);
}
