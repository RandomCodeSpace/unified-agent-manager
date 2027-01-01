import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** A step in the conversation, or in the list over the message field. */
const STEP = '.nd-talk-step, li.nd-work';
/** The button that opens what the entry `of` holds; the one with the dots opens its menu. */
export const openerOf = (of: Element) =>
  of.querySelector<HTMLElement>(
    ':scope > button[aria-expanded]:not(.nd-talk-more), .nd-talk-asked > button[aria-expanded]',
  )!;
const openEach = (root: ParentNode, entries: string) => {
  const shut = [...root.querySelectorAll(entries)].filter(
    (one) => openerOf(one)?.getAttribute('aria-expanded') === 'false',
  );
  for (const one of shut) fireEvent.click(openerOf(one));
  return shut.length > 0;
};

/** Opens the steps under each line of the conversation in `root`: what UAM and other agents did stands only there. */
export function openDetails(root: ParentNode = document.body) {
  openEach(root, '.nd-talk-turn');
  // The steps of a running turn open over the message field.
  const live = screen.queryByRole('button', { name: /Show the steps$/ });
  if (live?.getAttribute('aria-expanded') === 'false') fireEvent.click(live);
  // A line that stands for several turns has a step for each.
  openEach(root, '[data-id^="part:"]:not(.nd-talk-detail)');
}
/** Opens the details, and all that each step holds. */
export function openAll(root: ParentNode = document.body) {
  openDetails(root);
  while (openEach(root, STEP));
}

/** The line of the turn that `el` is in: how it ended and how long it took. It opens the steps. */
export const lineOf = (el: Element) => el.closest('.nd-talk-message')!.querySelector<HTMLElement>('.nd-talk-turn');

/** The first line of a turn in the conversation. */
export const firstLine = () => document.querySelector<HTMLElement>('.nd-talk-turn')!;

/** The words of a step's line: what it tells, without its clock, state, result and time. */
export function titleOf(step: Element) {
  const title = step.querySelector('.nd-work-title');
  if (title) return title.textContent;
  const words = step.querySelector('.nd-talk-title')!.cloneNode(true) as Element;
  for (const hidden of words.querySelectorAll('.nd-hidden')) hidden.remove();
  const beside = step.querySelector(':scope > :is(.nd-talk-path, .nd-talk-target)');
  return [words.textContent, beside?.textContent].filter(Boolean).join(' ');
}

/** All steps on the screen, in their order. */
export const stepsIn = (root: ParentNode = document.body) => [...root.querySelectorAll<HTMLElement>(STEP)];
/** The step whose line tells these words: what was done and with what. */
export const stepCalled = (words: string, root?: ParentNode) =>
  stepsIn(root).find((step) => titleOf(step).trim() === words) ?? null;
/** What an open entry or step holds. */
export const contentOf = (of: Element) =>
  of.querySelector<HTMLElement>('.nd-work-detail') ??
  [...document.querySelectorAll<HTMLElement>('.nd-talk-detail')].find(
    (one) => one.dataset.id === (of as HTMLElement).dataset.id,
  ) ??
  null;

/** The words at the head of the steps: how many they are and how many of them failed. */
export const countsOf = (root: ParentNode = document.body) => root.querySelector('.nd-lane-text')!.textContent;

/** The words that are on the screen: without those only for a screen reader. */
export function shownText(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only, .nd-hidden')) hidden.remove();
  return copy.textContent ?? '';
}

/** Opens the menu of an entry or a step: all that the owner can do with it */
export async function actionsOf(of: Element) {
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  const area = of.matches('[data-nd-area]') ? of : of.querySelector('[data-nd-area]')!;
  fireEvent.contextMenu(area);
  return within(await screen.findByRole('menu'));
}
/** The names of its actions. The menu is shut again. */
export async function actionNames(of: Element) {
  const names = (await actionsOf(of)).getAllByRole('menuitem').map((item) => item.textContent);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  return names;
}

/** What came of a step, at the end of its line. */
export const resultOf = (step: Element) => {
  const result = step.querySelector('.nd-talk-result');
  return result ? shownText(result) : undefined;
};

/** All that the conversation says, in its order: the messages, the words of the agent, the lines and the ends of the turns. */
export const talked = (root: ParentNode = document.body) =>
  [...root.querySelectorAll<HTMLElement>('.nd-talk-card, .nd-talk-words, .nd-talk-news, .nd-talk-turn')].map((one) =>
    one.classList.contains('nd-talk-turn') ? endWords(one) : one.textContent.trim(),
  );
/** What the line of a turn says: how it ended and how long it took, then its other parts. */
export const endWords = (line: Element) =>
  [...line.querySelectorAll('.nd-talk-open, .nd-talk-part')].map(shownText).join(' · ');

/** The steps under the one that stands for the turn `key`, in the open line of several turns. */
export function turnPart(key: string) {
  const step = document.querySelector<HTMLElement>(`.nd-talk-step[data-id="part:${key}"]`)!;
  const steps: HTMLElement[] = [];
  const words = [titleOf(step), resultOf(step)];
  for (let next = step.nextElementSibling; next; next = next.nextElementSibling) {
    if ((next as HTMLElement).dataset.id?.startsWith('part:') && next.matches(STEP)) break;
    if (next.matches(STEP)) steps.push(next as HTMLElement);
    words.push(next.textContent);
  }
  return { step, steps, text: words.filter(Boolean).join(' | ') };
}
/** The key of the turn that a step is in. */
export function turnOf(step: Element) {
  let at: Element | null = step;
  while (at && !(at as HTMLElement).dataset.id?.startsWith('part:')) at = at.previousElementSibling;
  return (at as HTMLElement | null)?.dataset.id?.slice('part:'.length);
}

/** Where a jump landed: the owner's message at or above what it lit up. */
export const landedAt = () => {
  const lit = document.querySelector('.nd-talk-list [data-nd-flash]');
  const messages = [...document.querySelectorAll<HTMLElement>('.nd-talk-user')];
  return lit
    ? messages.findLast(
        (one) => one.contains(lit) || one.compareDocumentPosition(lit) & Node.DOCUMENT_POSITION_FOLLOWING,
      )?.dataset.id
    : undefined;
};
