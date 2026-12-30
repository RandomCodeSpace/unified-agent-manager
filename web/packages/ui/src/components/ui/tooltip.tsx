import { Tooltip } from '@nodaic/ui';
import { Info } from 'lucide-react';
import { useId, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Button } from './button';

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

/** Optional explanation beside a label. The persistent description keeps a field's aria-describedby valid. */
export function HelpTip({ label, children, id }: Readonly<{ label: string; children: ReactNode; id?: string }>) {
  const generatedId = useId();
  const descriptionId = id ?? generatedId;
  return (
    <>
      <Tip label={children} openOnClick>
        <Button size="icon-sm" aria-label={`About ${label}`} aria-describedby={descriptionId} tone="neutral">
          <Info aria-hidden="true" />
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">
        {children}
      </span>
    </>
  );
}
