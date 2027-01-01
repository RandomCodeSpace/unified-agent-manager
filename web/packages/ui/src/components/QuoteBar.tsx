import { SelectionBar, type SelectedText, type SelectionAction } from '@nodaic/chat';
import { MessageCircleQuestion, TextQuote } from 'lucide-react';
import { useMemo, type RefObject } from 'react';

/** The selection was the mark of what to take: without it the bar is gone too. */
const take = (put: (text: string) => void) => (selected: SelectedText) => {
  document.getSelection()?.removeAllRanges();
  put(selected.text.replaceAll('\u00a0', ' ').replace(/^\s*\n|\s+$/g, ''));
};

/** The small bar at text selected in the conversation: Quote it in the message box, Ask aside about it, Copy it. */
export function QuoteBar({
  view,
  onQuote,
  onAside,
}: Readonly<{
  view: RefObject<HTMLElement | null>;
  /** Absent when there is no box to put it in; without both, no bar. */
  onQuote?: (text: string) => void;
  onAside?: (text: string) => void;
}>) {
  const actions = useMemo<SelectionAction[]>(
    () => [
      ...(onQuote ? [{ label: 'Quote', icon: <TextQuote />, onSelect: take(onQuote) }] : []),
      ...(onAside ? [{ label: 'Ask aside', icon: <MessageCircleQuestion />, onSelect: take(onAside) }] : []),
    ],
    [onQuote, onAside],
  );
  return actions.length ? <SelectionBar within={view} actions={actions} copy /> : null;
}
