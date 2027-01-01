import { Covered } from '@nodaic/ui';
import { createContext, useContext, type ReactNode } from 'react';

/** True while another view covers the part around, or has its place. */
export const CoveredContext = createContext(false);

/**
 * A part of the page that another view can cover (`value`). What is open over it closes then, and so does what waits there
 * for its code (components/ui/late.tsx). `hidden`: the view has its place, and is not only over it for a short time.
 */
export function Cover({
  value,
  hidden = value,
  children,
}: Readonly<{ value: boolean; hidden?: boolean; children: ReactNode }>) {
  const around = useContext(CoveredContext);
  return (
    <CoveredContext value={around || value}>
      <Covered value={hidden}>{children}</Covered>
    </CoveredContext>
  );
}
