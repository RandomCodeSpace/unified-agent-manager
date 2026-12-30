import { Fold } from '@nodaic/ui';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** How long an exit takes (DESIGN.md `slow`, 160ms), plus a half-frame margin so the last step has painted. */
export const EXIT_MS = 175;

/**
 * Keeps something mounted through its exit: `mounted` holds from the first `open` until the
 * animated component reports `onClosed` after `open` turned false. Under reduced motion the
 * components still report, on a timer, so nothing lingers.
 */
export function usePresence(open: boolean): { mounted: boolean; onClosed: () => void } {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return { mounted: mounted || open, onClosed: () => setMounted(false) };
}

/**
 * One reveal for every disclosure (DESIGN.md: shelves, tool details, cards), on Nodaic's `Fold`: the layout changes in
 * one step and only the opacity moves. Closed content stays mounted, hidden and inert; `onClosed` fires once it has
 * faded away, so the owner can unmount. Content that is open from the start shows at once; `appear` fades it in.
 */
export function Collapse({
  open,
  appear = false,
  onClosed,
  className,
  inner,
  children,
}: Readonly<{
  open: boolean;
  appear?: boolean;
  onClosed?: () => void;
  className?: string;
  inner?: string;
  children: ReactNode;
}>) {
  // `Fold` fades in whatever it shows. Until it has closed once, what was open without `appear` is not faded.
  const [still, setStill] = useState(open && !appear);
  const [shut, setShut] = useState(!open);
  if (open && shut) setShut(false);
  const closed = shut ? 'closed' : 'closing';
  return (
    <Fold
      open={open}
      keepContent
      className={cn(still && 'animate-none', className)}
      aria-hidden={!open}
      data-state={open ? 'open' : closed}
      onClosed={() => {
        setStill(false);
        setShut(true);
        onClosed?.();
      }}
    >
      {inner ? <div className={inner}>{children}</div> : children}
    </Fold>
  );
}
