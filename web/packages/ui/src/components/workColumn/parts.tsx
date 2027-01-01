// What the sections of the work column share: their classes, their head, their folds and the way to a row.
import { Row, InfoTip } from '@nodaic/ui';
import { useCallback, useId, useState, type ReactNode } from 'react';
import { useDisclosure } from '../Details';

export const SECTION = 'flex min-w-0 flex-col pb-4';
/** A row reaches past the section's text on both sides, so its words stand under the head's. */
export const ROW = '-mx-2.5';
export const RIGHT = 'shrink-0 font-normal tabular-nums';
export const GLYPH = 'size-3.5 shrink-0';

/** A section's head: its name in ink, its count quiet at the right; a button when it opens something. */
export function Head({
  label,
  info,
  right,
  onOpen,
  title,
  action,
}: Readonly<{
  label: string;
  /** What the section is for, behind an info icon after its name. Only without `onOpen`. */
  info?: ReactNode;
  right?: ReactNode;
  onOpen?: (e: HTMLElement) => void;
  title?: string;
  /** What the head button opens, read after its words. */
  action?: string;
}>) {
  const press = onOpen && {
    'data-work-head': '',
    title,
    onClick: (e: { currentTarget: HTMLElement }) => onOpen(e.currentTarget),
  };
  return (
    <h3 className="mb-0.5">
      <Row
        size="small"
        look="strong"
        className={ROW}
        end={
          (right !== undefined || action) && (
            <>
              {right !== undefined && <span className={RIGHT}>{right}</span>}
              {action && <span className="sr-only">. {action}</span>}
            </>
          )
        }
        {...press}
      >
        {label} {info && <InfoTip label={label}>{info}</InfoTip>}
      </Row>
    </h3>
  );
}

/** A fold: its chevron, or its mark with the chevron at the end, its words, and what it holds under it while `open`. */
export function Fold({
  label,
  mark,
  right,
  children,
  name,
  open,
  onOpen,
}: Readonly<{
  label: string;
  mark?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  /** The button's name, when its words alone do not say what it unfolds. */
  name?: string;
  open: boolean;
  onOpen: (open: boolean) => void;
}>) {
  const id = useId();
  return (
    <>
      <Row
        size="small"
        look="quiet"
        mark={mark}
        foldPlace={mark ? 'end' : 'start'}
        expanded={open}
        onExpandedChange={onOpen}
        aria-controls={open ? id : undefined}
        aria-label={name}
        className={ROW}
        end={right !== undefined && <span className={RIGHT}>{right}</span>}
      >
        {label}
      </Row>
      {open && (
        <div id={id} className="flex flex-col">
          {children}
        </div>
      )}
    </>
  );
}

/** A fold closed at first, kept for the page while the column closes and opens again. */
export function KeptFold({
  storageKey,
  ...fold
}: Readonly<{ label: string; mark?: ReactNode; children: ReactNode; storageKey: string }>) {
  const [open, setOpen] = useDisclosure(`work:${storageKey}`);
  return <Fold {...fold} open={open} onOpen={setOpen} />;
}

/** The row of a list that is open in its place, one at a time, and what a row says as it opens or closes. */
export function useOpened(first?: string) {
  const [opened, setOpened] = useState(first ?? null);
  const onOpen = useCallback(
    (id: string, open: boolean) => setOpened((was) => (open ? id : was === id ? null : was)),
    [],
  );
  return [opened, onOpen] as const;
}

/** The open row that a fold does not take away as it ends: it had not ended as it opened, or the page opened at it. */
export function useStays(opened: string | null, ended: boolean) {
  const [at, setAt] = useState({ opened, stays: true });
  if (at.opened !== opened) setAt({ opened, stays: !ended });
  return at.opened === opened && at.stays ? opened : null;
}

/** What a row holds while it is open. Over the page, a press in it keeps Work: what leads away says so itself. */
export const RowContent = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div data-row-content="" className="flex flex-col gap-2">
    {children}
  </div>
);

/** Brings a row or a section into view and moves the focus to its first control. */
export function showRow(el?: HTMLElement | null) {
  el?.scrollIntoView?.({ block: 'nearest' });
  el?.querySelector<HTMLElement>('button, a')?.focus({ preventScroll: true });
}
