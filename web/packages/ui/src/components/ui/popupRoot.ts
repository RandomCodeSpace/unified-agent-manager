import { useRef, useState } from 'react';
import { useBackCloses } from '../../lib/sheetHistory';

interface Popup {
  open?: boolean;
  defaultOpen?: boolean;
}

/**
 * What the roots of menus, lists and popovers share: on a phone Back closes the open one before it leaves the view.
 * Spread the result on the Base UI root.
 */
export function usePopupRoot<Details extends { isCanceled: boolean }>(
  { open, defaultOpen = false }: Popup,
  onOpenChange?: (open: boolean, details: Details) => void,
) {
  const [own, setOwn] = useState(defaultOpen);
  const actionsRef = useRef<{ unmount: () => void; close: () => void } | null>(null);
  useBackCloses(open ?? own, () => actionsRef.current?.close());
  return {
    actionsRef,
    onOpenChange: (next: boolean, details: Details) => {
      onOpenChange?.(next, details);
      // An owner that refuses the change leaves the popup as it was.
      if (!details.isCanceled) setOwn(next);
    },
  };
}
