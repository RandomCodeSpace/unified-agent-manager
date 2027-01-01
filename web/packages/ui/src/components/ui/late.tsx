import type { Popover } from '@nodaic/ui';
import { cloneElement, useContext, useId, useState, type ComponentProps, type ReactElement } from 'react';
import { taskName } from '../../api';
import { CoveredContext } from '../../lib/covered';
import { usePage } from '../../lib/page';
import { PaneContext } from '../../lib/shownPane';
import { readAhead, useLateCode } from '../../lib/useLateCode';
import { useDropWaiting } from '../../lib/useThreadViews';
import { useCodeLost } from '../common/primitives';

export const loadWindows = () => import('./windows');

/** The idle page has the windows already, so they open at once, and without a connection too. */
export const readWindows = () => readAhead(loadWindows);

/**
 * The code of the windows, from the time that one is `asked` for. `waits`: a press wants one on the screen. `drop` takes the
 * wish back: when the code does not come, and before it is here at Esc, at a move to another view, and when one covers it.
 */
export function useWindows(asked: boolean, waits: boolean, drop: () => void) {
  const lost = useCodeLost();
  const windows = useLateCode(asked && loadWindows, () => {
    drop();
    lost();
  });
  const { openPage, newTask } = useContext(PaneContext);
  const covered = useContext(CoveredContext);
  const selectedId = usePage((s) => s.selectedId);
  const place = `${selectedId ?? newTask?.place} ${openPage} ${covered}`;
  useDropWaiting({ waits, here: !!windows, place, drop });
  return windows;
}

type ThreadTip = (typeof import('./windows'))['threadTip'];
const never = () => {};

/** What the tip of a thread's row says (sidebar/tip.tsx). Before its code is here, only the name. */
export function ThreadTip({ of }: Readonly<{ of: Parameters<ThreadTip> }>) {
  const windows = useLateCode(loadWindows, never);
  return windows ? windows.threadTip(...of) : taskName(of[0]);
}

type ButtonPopoverProps = Omit<ComponentProps<typeof Popover>, 'anchor' | 'open' | 'onOpenChange' | 'trigger'> &
  Readonly<{ button: ReactElement; open: boolean; onOpenChange: (open: boolean) => void }>;

/** A button and the popover beside it. The button is there at once and stays the same element when the code comes. */
export function ButtonPopover({ button, open, onOpenChange, ...popover }: ButtonPopoverProps) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // It stays after the first opening, so that it can close with its movement.
  const [asked, setAsked] = useState(false);
  if (open && !asked) setAsked(true);
  const windows = useWindows(asked, open, () => {
    setAsked(false);
    onOpenChange(false);
  });
  const opener = {
    ref: setAnchor,
    'aria-haspopup': 'dialog',
    'aria-expanded': open,
    'aria-controls': open && windows ? id : undefined,
    onClick: () => onOpenChange(!open),
  };
  const props = { ...popover, id, anchor, open, onOpenChange } as ComponentProps<typeof Popover>;
  return (
    <>
      {cloneElement(button, opener)}
      {windows && <windows.Popover {...props} />}
    </>
  );
}
