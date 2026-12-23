// States that no role, aria value or word carries. There is no style sheet in this environment, so they can be read only
// from the classes: here, in one place, and a test names the state.

/** Whether the words are on the screen; the others are only for a screen reader. */
export const isShown = (el: Element) => !el.closest('.sr-only');

const RED = /^(\[&_svg\]:)?(text-error|bg-error|bg-destructive)/;
/** A destructive button in its confirm step. */
export const isRed = (el: Element) => el.className.split(/\s+/).some((c) => RED.test(c));

/** The weight of a button: the one to press, a wider grant, or any other. */
export const weightOf = (el: Element) =>
  el.className.includes('bg-accent-fill')
    ? 'primary'
    : el.className.includes('bg-warning-wash')
      ? 'warning'
      : 'neutral';
