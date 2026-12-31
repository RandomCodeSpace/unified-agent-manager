import type { Popover } from '@nodaic/ui';
import { cloneElement, useId, useState, type ComponentProps, type ReactElement } from 'react';
import { taskName } from '../../api';
import { readAhead, useLateCode } from '../../lib/useLateCode';
import { useCodeLost } from '../common/primitives';

const loadWindows = () => import('./windows');

/** The idle page has the windows already, so they open at once, and without a connection too. */
export const readWindows = () => readAhead(loadWindows);

/** The code of the windows, from the time that one is `asked` for. If it does not come, `drop` takes the wish back. */
export function useWindows(asked: boolean, drop: () => void) {
  const lost = useCodeLost();
  return useLateCode(asked && loadWindows, () => {
    drop();
    lost();
  });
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
  const windows = useWindows(asked, () => {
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
