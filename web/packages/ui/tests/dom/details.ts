import { fireEvent } from '@testing-library/react';

/** Opens the details under each line of the conversation in `root`: what UAM and other agents did stands only there. */
export function openDetails(root: ParentNode = document.body) {
  for (const line of root.querySelectorAll('[data-turn-steps] > :first-child .nd-turn-line[aria-expanded="false"]'))
    fireEvent.click(line);
  // The line of a running turn stands over the message field: its steps are in `root` all the same.
  const inRoot = new Set([...root.querySelectorAll('[data-turn-steps]')].map((steps) => steps.id));
  for (const line of document.querySelectorAll('[data-steps-in]'))
    if (inRoot.has(line.getAttribute('data-steps-in')!))
      for (const button of line.querySelectorAll('[aria-expanded="false"]')) fireEvent.click(button);
}

/** The words of a step's line: what it tells, without its clock, state, result and time. */
export const titleOf = (step: Element) => step.querySelector('.nd-work-title')!.textContent;

/** The words that are on the screen: without those only for a screen reader. */
export function shownText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only, .nd-hidden, .nd-turn-press')) hidden.remove();
  return copy.textContent ?? '';
}

/** A step's button by name: `words` matches what follows its clock, so that `^` still means "starts with". */
export const stepName = (words: RegExp) => (name: string) =>
  words.test(name.replace(/^\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?\s+/, ''));

/** The buttons of a step's own line: the one that opens it and the one beside its words, not those at its end or below. */
export const ownButtons = (step: Element) => [
  ...step.querySelectorAll<HTMLElement>(':scope > button.nd-work-line, :scope > .nd-work-line button'),
];
