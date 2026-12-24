import { Key } from 'lucide-react';
import { Note } from '../common';
import { Button } from '../ui/button';

/** A token in the text that goes to the agent: what that means, and the two ways on. */
export function TokenNote({
  names,
  text,
  warning,
  send,
  busy,
  cannotSend,
  onTakeOut,
  onSend,
}: Readonly<{
  /** What was found, in words. */
  names: string;
  /** What the text is: "message", "answer". */
  text: string;
  /** What the owner should know before the text goes. */
  warning: string;
  /** The button that lets the text go with the token. */
  send: string;
  busy: boolean;
  /** The text cannot go now for another reason too. */
  cannotSend: boolean;
  onTakeOut: () => void;
  onSend: () => void;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-md bg-warning-wash px-2.5 py-2 text-warning animate-fade-in">
      <span className="flex min-w-0 flex-[1_1_16rem] gap-2">
        <Key aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        {/* Read out once, as it comes: the words stay the same while the owner types, and the buttons are beside it. */}
        <Note tone="warn" role="alert" className="min-w-0">
          <b className="font-semibold">
            {names} in your {text}.
          </b>{' '}
          {warning}
        </Note>
      </span>
      <span className="flex gap-1.5">
        <Button size="sm" variant="primary" className="pointer-coarse:min-h-11" disabled={busy} onClick={onTakeOut}>
          Take it out
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="pointer-coarse:min-h-11"
          disabled={busy || cannotSend}
          onClick={onSend}
        >
          {send}
        </Button>
      </span>
    </div>
  );
}
