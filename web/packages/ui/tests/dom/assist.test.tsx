import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { composer, openTask, pickInSubmenu, renderApp } from './render';

/** The suggestion's accessible description, present while the ghost shows. */
const ghost = () => document.querySelector<HTMLElement>('span[id$="ghost"][hidden]');

describe('assist', () => {
  // happy-dom has no execCommand, which takes a suggestion into the field; this one writes as a browser does: past the
  // value that React follows, so that React sees the change.
  const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
  beforeAll(() => {
    Object.assign(document, {
      execCommand: (_command: string, _ui?: boolean, words = '') => {
        const el = composer();
        value.set!.call(el, words);
        el.setSelectionRange(words.length, words.length);
        fireEvent.input(el);
        return true;
      },
    });
  });
  afterAll(() => void Reflect.deleteProperty(document, 'execCommand'));
  // First in the file: the suggestions are kept per Task for the page's life.
  test('a suggestion withheld while Background AI is paused is asked for again on the next look', async () => {
    renderApp('#task=t3');
    const real = window.fetch;
    let paused = true;
    let asked = 0;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/suggestions')) return real(input, init);
      asked++;
      if (paused)
        return new Response(JSON.stringify({ item_id: '', replies: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      return real(input, init);
    }) as typeof fetch;
    await screen.findByRole('region', { name: 'Conversation' });
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    const title = screen.getByRole('heading', { level: 1 }).textContent;
    await new Promise((r) => setTimeout(r, 200));
    expect(ghost()).toBeNull();
    expect(composer().placeholder).not.toBe('');
    // The limit is raised; another Task, then back: the service kept nothing, so the page asks again.
    paused = false;
    window.location.hash = '#task=t1';
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe(title));
    window.location.hash = '#task=t3';
    await waitFor(() => expect(ghost()).not.toBeNull());
  });

  test('after a finished turn the first suggestion is ghost text in the empty composer, described, not its value', async () => {
    await openTask('t3');
    await waitFor(() => expect(ghost()).not.toBeNull());
    const box = composer();
    expect(box.value).toBe('');
    // It stands in for the placeholder: the native one steps aside, and the ghost is read as the box's description.
    expect(box.placeholder).toBe('');
    expect(box.getAttribute('aria-describedby')).toBe(ghost()!.id);
    expect(ghost()!.textContent).toBe('Suggestion: Run the whole test suite Press the right arrow key to take it.');
    // The visible copy is hidden from screen readers and sits beside the textarea (css.test.ts: over it, out of its flow).
    const shown = screen.getByText('Run the whole test suite').closest('[aria-hidden="true"]')!;
    expect(shown.parentElement).toBe(box.parentElement);
    // Only the first of the replies shows.
    expect(screen.queryByText('Show me the diff')).toBeNull();
  });

  test('Right Arrow or End in the empty composer uses the suggestion and sends nothing; typing replaces it; clearing brings it back', async () => {
    const { user, mock } = await openTask('t3');
    await waitFor(() => expect(ghost()).not.toBeNull());
    await user.click(composer());
    await user.keyboard('{ArrowRight}');
    expect(composer().value).toBe('Run the whole test suite');
    expect(composer().selectionStart).toBe('Run the whole test suite'.length);
    expect(ghost()).toBeNull();
    // Once there is text, the arrow keys move the caret as usual.
    await user.keyboard('{ArrowLeft}{ArrowRight}');
    expect(composer().value).toBe('Run the whole test suite');
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);

    // Not `user.clear`: it does not know the words that the stub wrote.
    fireEvent.change(composer(), { target: { value: '' } });
    await waitFor(() => expect(ghost()).not.toBeNull());
    await user.keyboard('{End}');
    expect(composer().value).toBe('Run the whole test suite');

    fireEvent.change(composer(), { target: { value: '' } });
    await waitFor(() => expect(ghost()).not.toBeNull());
    await user.keyboard('Wait');
    expect(composer().value).toBe('Wait');
    expect(ghost()).toBeNull();
    expect(composer().getAttribute('aria-describedby')).toBeNull();
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
  });

  test('the visible Use button at the end of the ghost text uses the suggestion', async () => {
    const { user, mock } = await openTask('t3');
    const use = await screen.findByRole('button', { name: 'Take the suggestion' });
    // Shown on every pointer (css.test.ts), so the ghost is never only a keyboard affordance; an arrow alone, named for assistive tech.
    expect(use.textContent).toBe('');
    expect(use.querySelector('.nd-icon')).toBeTruthy();
    await user.click(use);
    expect(composer().value).toBe('Run the whole test suite');
    expect(document.activeElement).toBe(composer());
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
  });

  test('no suggestion while the Task works, waits for an answer, or is read-only', async () => {
    const { user } = await openTask('t3');
    await waitFor(() => expect(ghost()).not.toBeNull());
    // Sending starts a turn: the ghost goes with it.
    await user.click(composer());
    await user.keyboard('Go on{Enter}');
    await waitFor(() => expect(composer().value).toBe(''));
    await new Promise((r) => setTimeout(r, 100));
    expect(ghost()).toBeNull();
    expect(composer().placeholder).not.toBe('');
    for (const id of ['t1', 't2', 't12']) {
      window.location.hash = `#task=${id}`;
      await waitFor(() => expect(window.location.hash).toBe(`#task=${id}`));
      await new Promise((r) => setTimeout(r, 150));
      expect(ghost()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Take the suggestion' })).toBeNull();
    }
  });

  test('the composer has no saved prompts', async () => {
    await openTask('t3');
    expect(screen.queryByRole('button', { name: 'Saved prompts' })).toBeNull();
  });

  test('Run again opens a new task linked to the one it repeats', async () => {
    const { user } = await openTask('t3');
    await pickInSubmenu(user, 'Run again', 'With the same model');
    expect(await screen.findByText(/Runs again the last message of/)).toBeTruthy();
    await waitFor(() => expect(window.location.hash).not.toBe('#task=t3'));
  });
});
