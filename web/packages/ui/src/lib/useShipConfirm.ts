import { useCallback, useState } from 'react';
import type { SessionSummary } from '../api';
import { rowAnchor } from '../components/ui/confirm';

/** The Thread Ship asks about and the control that asked, for the confirmation's place. */
export function useShipConfirm() {
  const [target, setTarget] = useState<{ session: SessionSummary; anchor: Element | null } | null>(null);
  const [open, setOpen] = useState(false);
  const askShip = useCallback((session: SessionSummary) => {
    setTarget({ session, anchor: rowAnchor() });
    setOpen(true);
  }, []);
  return { askShip, shipConfirm: { target, open, onOpenChange: setOpen, onClosed: () => setTarget(null) } };
}
