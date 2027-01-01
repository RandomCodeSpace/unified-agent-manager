import { useMemo } from 'react';
import { flushSync } from 'react-dom';
import { findTokens, takeOut, tokenNames } from '../../lib/tokens';
import type { ComposerTask } from './shared';
import type { MessageBoxState } from './useMessageBox';
import type { AnswerPicks } from './usePicks';

/** The tokens in `text`, by name; '' for none. */
export function useTokenNames(text: string): string {
  return useMemo(() => tokenNames(findTokens(text)), [text]);
}

/**
 * Takes the tokens out of a text box as if the owner typed their names, so that the box's own undo gives them back.
 * `put` sets the text where the browser refuses that. The caret stays at its place in the words, and the focus goes to
 * the box.
 */
export function takeOutOf(box: HTMLTextAreaElement, put: (text: string, caret: number) => void) {
  box.focus();
  const old = box.value;
  const tokens = findTokens(old);
  if (!tokens.length) return;
  const next = takeOut(old, box.selectionStart);
  // One edit, from the first token to the end of the last one, is one step of the undo.
  const [start, end] = [tokens[0].start, tokens.at(-1)!.end];
  const between = next.text.slice(start, next.text.length - (old.length - end));
  box.setSelectionRange(start, end);
  // Drawn at once: a new text puts the caret at its end.
  if (!document.execCommand?.('insertText', false, between)) flushSync(() => put(next.text, next.caret));
  box.setSelectionRange(next.caret, next.caret);
}

/** The tokens in what Send would send from the composer: the text in the box, or each typed answer of a form. */
export function useComposerTokens({
  task: { answering, shut },
  box,
  picks,
  updateText,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  picks: AnswerPicks;
  updateText: (text: string, caret: number) => void;
}) {
  const typed = answering?.kind === 'question' ? picks.formPicks.map((p) => p.typed) : [box.text];
  // The value of a secret is never here (useAnswer).
  const names = useTokenNames(shut ? '' : typed.join('\n'));
  return {
    names,
    takeOut: () => {
      // The fields of a form keep their text in the picks. The focus goes to the first one that changes.
      const fields = box.form.current?.querySelectorAll<HTMLInputElement>('[data-request] :is(input, textarea)') ?? [];
      const field = [...fields].find((one) => findTokens(one.value).length);
      picks.retype((text) => takeOut(text, 0).text);
      if (field) field.focus();
      else if (box.textarea.current) takeOutOf(box.textarea.current, updateText);
    },
  };
}
