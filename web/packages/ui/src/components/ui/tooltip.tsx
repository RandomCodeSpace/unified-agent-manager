import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { Info } from 'lucide-react';
import { cloneElement, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button, corner } from './button';

export const TooltipProvider = BaseTooltip.Provider;

/**
 * A hint on hover and keyboard focus; the trigger must carry its own accessible name, and while the tip is open
 * it describes the trigger (`aria-describedby`), so text the name lacks reaches a screen reader too. `label` may
 * hold a second, muted line (pass a fragment). Opens after 400ms, 0 when another tip is up. It never takes the
 * pointer: a tip shown on focus may cover a field, and a press there reaches the field. An `ink` tile in Light and
 * the `float` surface in Dark (never a white tile on black), on the float shadow; it scales in from 0.96 over
 * `base` and fades out over `fast`. In Dark `on-primary` is `ink` inside it, so a caller's muted second line
 * (`text-on-primary/70`) follows the tile.
 */
export function Tip({ label, children, side = 'top', disabled = false, openOnClick = false }: Readonly<{ label: ReactNode; children: ReactElement; side?: 'top' | 'bottom' | 'left' | 'right'; disabled?: boolean; openOnClick?: boolean }>) {
  const shown = useRef(false);
  const openAtPress = useRef(false);
  const [open, setOpen] = useState(false);
  const popupId = useId();
  if (!label) {
    if (open) setOpen(false); // a label that comes back must not reopen a tip nobody points at
    return children;
  }
  const child = children as ReactElement<{ 'aria-label'?: string; 'aria-describedby'?: string }>;
  const own = child.props;
  // A trigger's own description wins; a tip that only repeats the name adds none.
  const describedBy = own['aria-describedby'] ?? (open && label !== own['aria-label'] ? popupId : undefined);
  return (
    <BaseTooltip.Root
      disabled={disabled}
      // Always controlled: Base UI keeps the mode it started in, and `openOnClick` may change (a dimmed control).
      open={open}
      onOpenChange={(open) => {
        shown.current = open;
        setOpen(open);
      }}
    >
      <BaseTooltip.Trigger
        // Set on the child: its props win Base UI's merge, an explicit undefined included.
        render={cloneElement(child, { 'aria-describedby': describedBy })}
        closeOnClick={!openOnClick}
        onPointerDown={openOnClick ? () => { openAtPress.current = shown.current; } : undefined}
        onClick={openOnClick ? (event) => {
          // Focus may open the tip between pointerdown and click. A first tap must still open it.
          const next = !(event.detail === 0 ? shown.current : openAtPress.current);
          shown.current = next;
          setOpen(next);
        } : undefined}
      />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} collisionPadding={8} className="pointer-events-none z-60">
          <BaseTooltip.Popup
            id={popupId}
            role="tooltip"
            data-popup="tooltip"
            className={cn('max-w-64 origin-(--transform-origin) bg-ink px-2 py-1 text-caption text-on-primary shadow-float transition-[opacity,scale] duration-160 data-ending-style:duration-100 data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:opacity-0 data-instant:transition-none in-data-[theme=dark]:bg-float in-data-[theme=dark]:[--color-on-primary:var(--color-ink)]', corner.sm)}
          >
            {label}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

/** Optional explanation beside a label. The persistent description keeps a field's aria-describedby valid. */
export function HelpTip({ label, children, id }: Readonly<{ label: string; children: ReactNode; id?: string }>) {
  const generatedId = useId();
  const descriptionId = id ?? generatedId;
  return (
    <>
      <Tip label={children} openOnClick>
        <Button size="icon-sm" aria-label={`About ${label}`} aria-describedby={descriptionId} className="text-muted">
          <Info aria-hidden="true" />
        </Button>
      </Tip>
      <span id={descriptionId} className="sr-only">{children}</span>
    </>
  );
}
