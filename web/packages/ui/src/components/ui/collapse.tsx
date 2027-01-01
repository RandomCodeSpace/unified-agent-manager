import { Fold } from '@nodaic/ui';
import { useState, type ReactNode } from 'react';

/** Keeps something mounted from the first `open` until it has closed (`onClosed`), so that its state lasts while it is open. */
export function usePresence(open: boolean): { mounted: boolean; onClosed: () => void } {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return { mounted: mounted || open, onClosed: () => setMounted(false) };
}

/**
 * One reveal for every disclosure (DESIGN.md: shelves, tool details, cards), on Nodaic's `Fold`: it opens and closes in
 * one step. Closed content stays mounted, hidden and inert; `onClosed` says that the owner can unmount it.
 */
export function Collapse({
  open,
  onClosed,
  className,
  inner,
  children,
}: Readonly<{
  open: boolean;
  onClosed?: () => void;
  className?: string;
  inner?: string;
  children: ReactNode;
}>) {
  return (
    <Fold
      open={open}
      keepContent
      className={className}
      aria-hidden={!open}
      data-state={open ? 'open' : 'closed'}
      onClosed={onClosed}
    >
      {inner ? <div className={inner}>{children}</div> : children}
    </Fold>
  );
}
