// A request of the agent in its form on the message field (components/composer/AskForm.tsx), in the real app.
import { waitFor, within } from '@testing-library/react';
import { expect, vi } from 'vitest';
import type { Interaction } from '../../src/api';
import { COMPOSER_FORM } from '../../src/components/composer/shared';
import * as data from '../../src/mock/data';
import { weightOf } from './look';
import { renderApp } from './render';

type MockThread = ReturnType<typeof data.seed>['tasks'][number];

/** The message field with the form of the request in it. */
export const askForm = () => document.getElementById(COMPOSER_FORM)!;
export const ask = () => within(askForm());

/** The Thread t18 as it is while these requests wait, or whatever else `change` makes of it. The next page shows it. */
function seedAsk(requests: Interaction | Interaction[], change?: (thread: MockThread) => void) {
  const state = data.seed();
  const thread = state.tasks.find((t) => t.id === 't18')!;
  thread.interactions = [requests].flat();
  change?.(thread);
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

/** Opens that Thread, with a press on its page as fast as a person is. */
export async function openAsk(requests: Interaction | Interaction[], change?: (thread: MockThread) => void) {
  seedAsk(requests, change);
  const rendered = renderApp('#task=t18');
  await waitFor(() => expect(askForm()?.querySelector('[data-request]')).toBeTruthy());
  return { ...rendered, sent: () => rendered.mock.received.map((r) => r.body) };
}

/** The words of a button as a screen reader has them. */
const wordsOf = (button: Element) => {
  const copy = button.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return button.getAttribute('aria-label') ?? copy.textContent;
};
/** The buttons that answer, in their order, and how much each one asks for a press. */
export const answers = () =>
  [...askForm().querySelectorAll('.nd-composer-answers button')].map((b) => ({
    name: wordsOf(b),
    weight: weightOf(b),
  }));
/** What a button says beyond its words, the scope of a wider yes: a text of its own, or the name of its place in the foot. */
export function describedBy(button: Element) {
  // The group of the whole request has all buttons, so it says nothing about one of them.
  const group = button.closest('[role="group"]');
  const own = group && !within(group).queryByRole('button', { name: 'Deny' }) ? group : null;
  const id = button.getAttribute('aria-describedby') ?? own?.getAttribute('aria-labelledby');
  return document.getElementById(id ?? '')?.textContent;
}
