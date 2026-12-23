import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { cn } from '../../lib/cn';

const TRACK =
  'group/switch relative inline-flex h-5 w-[34px] shrink-0 items-center rounded-full bg-track p-0.5 shadow-well data-checked:bg-accent-fill data-disabled:opacity-45 forced-edge forced-colors:data-checked:bg-[Highlight] forced-colors:data-checked:data-disabled:bg-[GrayText]';
const THUMB =
  'size-4 origin-left rounded-full bg-switch-thumb shadow-thumb data-checked:bg-on-accent-fill transition-[translate,scale] duration-(--spring-fast) ease-spring group-active/switch:not-data-disabled:scale-x-125 data-checked:origin-right data-checked:translate-x-3.5 forced-colors:bg-[ButtonText] forced-colors:data-disabled:bg-[GrayText] forced-colors:data-checked:bg-[HighlightText]';

/** The switch as a picture, for a row that is the control itself (a menu's `SwitchItem`). */
export function SwitchFace({ checked }: Readonly<{ checked: boolean }>) {
  return (
    <span aria-hidden="true" data-checked={checked ? '' : undefined} className={TRACK}>
      <span data-checked={checked ? '' : undefined} className={THUMB} />
    </span>
  );
}

/**
 * A 34×20 on/off switch on Base UI (DESIGN.md `switch`, Tactile): a capsule `track` (an inner shadow,
 * `accent-fill` when on, switched at once) under a round 16px thumb that slides on its transform (the spring;
 * still under Motion: Match system) and stretches a quarter towards the other side while it is pressed, so the
 * press reads before the state changes. The thumb's position carries the state, not the colour alone. On a
 * coarse pointer an invisible 44px hit area surrounds it, so the control itself never grows.
 */
export function Switch({
  checked,
  onCheckedChange,
  disabled,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: Readonly<{
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  'aria-label': string;
  'aria-describedby'?: string;
}>) {
  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      className={cn(
        TRACK,
        'data-disabled:cursor-not-allowed',
        "after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] pointer-coarse:after:-inset-x-[5px] pointer-coarse:after:-inset-y-3",
        className,
      )}
    >
      <BaseSwitch.Thumb className={THUMB} />
    </BaseSwitch.Root>
  );
}
