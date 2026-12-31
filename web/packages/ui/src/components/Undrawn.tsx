// What stands in the place of a part that cannot be drawn (VisualBoundary.tsx `Contained`): one line with the way to its
// text and to a report, and for a conversation its messages as plain text.
import { Message, Notice } from '@nodaic/chat';
import { CopyButton, Prose } from '@nodaic/ui';
import { CircleX, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Item } from '../api';
import { reportOf, textIn, type Fault } from '../lib/undrawn';
import { NoticeLine } from './app/PageNotices';
import { Button } from './ui/button';

/** Text as somebody wrote it, with its marks. */
const RAW = 'whitespace-pre-wrap [overflow-wrap:anywhere]';

export const CopyReport = ({ what, fault, quiet }: Readonly<{ what: string; fault: Fault; quiet?: boolean }>) => (
  <CopyButton
    showLabel
    size="small"
    variant={quiet ? 'quiet' : 'secondary'}
    label="Copy the report"
    text={() => reportOf(what, fault)}
  />
);

export function UndrawnPart({
  what,
  fault,
  text,
  action,
  close,
}: Readonly<{
  what: string;
  fault: Fault;
  /** Read when somebody asks for it. */
  text?: () => string;
  action?: ReactNode;
  close?: { label: string; onClose: () => void };
}>) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Notice role="status" icon={<CircleX aria-hidden="true" className="text-error" />}>
        {/* On a phone the buttons go below the words. The icon stands at a line of text, and the buttons are 8 px higher. */}
        <span className="-my-1 flex flex-wrap items-center gap-x-1">
          <span className="mr-1">{what} cannot be drawn.</span>
          {action}
          {text && (
            <Button
              size="sm"
              aria-expanded={shown !== null}
              onClick={() => setShown(shown === null ? text() || 'It has no text.' : null)}
            >
              {shown === null ? 'Show its text' : 'Hide its text'}
            </Button>
          )}
          <CopyReport what={what} fault={fault} quiet />
          {close && (
            <Button size="icon" aria-label={close.label} tone="neutral" onClick={close.onClose}>
              <X />
            </Button>
          )}
        </span>
      </Notice>
      {shown !== null && <div className={RAW}>{shown}</div>}
    </div>
  );
}

/** Above the message field, while the conversation shows only its plain text. */
export const UndrawnConversation = ({ fault }: Readonly<{ fault: Fault }>) => (
  <div className="pb-1.5">
    <NoticeLine
      line={{
        tone: 'danger',
        title: 'UAM cannot draw this conversation.',
        text: 'Here is its plain text.',
        action: <CopyReport what="This conversation" fault={fault} />,
      }}
    />
  </div>
);

/** Tells `onFault` why the conversation shows only its plain text, for as long as this is here. */
export function Told({ fault, onFault }: Readonly<{ fault: Fault; onFault: (fault: Fault | null) => void }>) {
  useEffect(() => {
    onFault(fault);
    return () => onFault(null);
  }, [fault, onFault]);
  return null;
}

/** The messages without steps and pictures. */
export function PlainConversation({ items }: Readonly<{ items: readonly Item[] }>) {
  return (
    <Prose size="large" className="flex flex-col gap-4 pb-3">
      {/* The values are not trusted: one of them is why this is here. */}
      {items.map((item, at) => {
        const text = textIn(item?.text).trim();
        if (!text || (item.kind !== 'user' && item.kind !== 'assistant')) return null;
        const words = <div className={RAW}>{text}</div>;
        return item.kind === 'user' ? (
          <Message key={at} from="user" className="-my-1.5">
            {words}
          </Message>
        ) : (
          <div key={at}>{words}</div>
        );
      })}
    </Prose>
  );
}
