import { fireEvent } from '@testing-library/react';

/** Opens the details under each line of the conversation in `root`: what UAM and other agents did stands only there. */
export function openDetails(root: ParentNode = document.body) {
  for (const line of root.querySelectorAll('[data-turn-steps] > :first-child .nd-turn-line[aria-expanded="false"]'))
    fireEvent.click(line);
  // A running turn has its line and its steps over the message field.
  if (root.querySelector('[data-docked]') && !document.querySelector('[data-live-steps]'))
    fireEvent.click(document.querySelector('form .nd-live-line[aria-expanded="false"]')!);
}

/** The words of a step's line: what it tells, without its clock, state, result and time. */
export const titleOf = (step: Element) => step.querySelector('.nd-work-title')!.textContent;

/** The step whose line tells these words: what was done and with what. */
export const stepCalled = (words: string, root: ParentNode = document.body) =>
  [...root.querySelectorAll<HTMLElement>('li.nd-work')].find((step) => titleOf(step).trim() === words) ?? null;

/** The words at the head of the steps: how many they are and how many of them failed. */
export const countsOf = (root: ParentNode = document.body) => root.querySelector('.nd-lane-text')!.textContent;

/** The words that are on the screen: without those only for a screen reader. */
export function shownText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only, .nd-hidden, .nd-turn-press')) hidden.remove();
  return copy.textContent ?? '';
}

/**
 * A step's button by name: `words` matches what follows its clock, so that `^` still means "starts with". This DOM reads
 * a space where a path can go to the next line; a browser does not.
 */
export const stepName = (words: RegExp) => (name: string) =>
  words.test(name.replace(/^\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?\s+/, '').replaceAll('/ ', '/'));

/** The buttons of a step's own line: the one that opens it and the one beside its words, not those at its end or below. */
export const ownButtons = (step: Element) => [
  ...step.querySelectorAll<HTMLElement>(':scope > button.nd-work-line, :scope > .nd-work-line button'),
];
