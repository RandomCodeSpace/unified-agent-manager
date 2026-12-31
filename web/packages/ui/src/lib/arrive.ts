// As a thread opens, the page asks the service for what is beside its messages: its changes, its GitLab project, its
// earlier todo lists, the proof of its last turn. The answers come one after the other, and each draws the thread.

/** How long after a thread came its answers wait for each other. */
const OPENING_MS = 1000;
/** How long the first of them waits. */
const TOGETHER_MS = 100;

let opened = -OPENING_MS;
let waiting: (() => void)[] = [];

/** A thread came on the screen. */
export function threadOpened() {
  opened = performance.now();
}

/** Shows an answer (`show` sets state): with the others that come as the thread opens, in one picture, and later at once. */
export function arrive(show: () => void) {
  if (performance.now() - opened > OPENING_MS) return show();
  if (waiting.push(show) > 1) return;
  window.setTimeout(() => {
    const all = waiting;
    waiting = [];
    for (const one of all) one();
  }, TOGETHER_MS);
}
