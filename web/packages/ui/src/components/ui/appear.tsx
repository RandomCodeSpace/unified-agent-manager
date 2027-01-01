import { Fold } from '@nodaic/ui';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/**
 * A small control that comes and goes in a fixed slot (Stop, "Jump to bottom"), on Nodaic's `Fold`: it fades in, and
 * out again while it is inert. The wrapper takes the control's place in a row without moving its neighbours.
 */
export function Appear({
  show,
  className,
  children,
}: Readonly<{ show: boolean; className?: string; children: ReactNode }>) {
  return (
    <Fold open={show} className={cn('inline-flex', className)}>
      {children}
    </Fold>
  );
}
