import { Tooltip } from '@nodaic/ui';
import type { ComponentProps, ReactElement, ReactNode } from 'react';

export { TooltipProvider } from '@nodaic/ui';

interface TipProps extends Omit<ComponentProps<'button'>, 'children' | 'disabled'> {
  label: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  disabled?: boolean;
  openOnClick?: boolean;
}

/**
 * A hint on hover and keyboard focus; the trigger must carry its own accessible name, and while the tip is open it
 * describes the trigger. `label` may hold a second line (pass a fragment). Without a label there is no tip; the trigger
 * stays the same element then, and also while the tip is off. Other props go to the trigger, so a menu can hold both.
 */
export function Tip({
  label,
  children,
  side = 'top',
  disabled = false,
  openOnClick = false,
  ...rest
}: Readonly<TipProps>) {
  return (
    <Tooltip {...rest} text={label} side={side} openOnPress={openOnClick} disabled={disabled || !label}>
      {children}
    </Tooltip>
  );
}
