import { useCallback, useState } from 'react';
import { rowAnchor } from '../components/ui/confirm';

/** The Thread Ship asks about and the control that asked, for the confirmation's place. */
export function useShipConfirm() {
  const [target, setTarget] = useState<{ id: string; anchor: Element | null } | null>(null);
  const [open, setOpen] = useState(false);
  const askShip = useCallback((id: string) => {
    setTarget({ id, anchor: rowAnchor() });
    setOpen(true);
  }, []);
  return { askShip, shipConfirm: { target, open, onOpenChange: setOpen, onClosed: () => setTarget(null) } };
}
