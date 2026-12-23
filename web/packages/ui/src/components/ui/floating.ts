import { cn } from '../../lib/cn';
import { corner } from './button';

/**
 * What floats (DESIGN.md, Tactile): the `float` fill. Inside it `raised` is the same colour, so a part that paints
 * the surface it sits on (a panel head, a sticky row, a clamp's fade) still matches, in Dark too.
 */
export const floatClass = 'bg-float [--color-raised:var(--color-float)]';

/**
 * Dropdown and context menus on Base UI. Level 2 "floating" surface from DESIGN.md: the `float` fill on the float
 * shadow (its 1px ring is the edge), 12px continuous corners, 4px padding; 30px rows. It scales in from 0.96 at
 * its anchor and fades over `base`, and leaves over `fast`.
 */
export const popupClass = `z-50 min-w-44 origin-(--transform-origin) ${corner.md} ${floatClass} p-1 text-ink shadow-float outline-hidden transition-[opacity,scale] duration-120 ease-app data-ending-style:duration-90 data-ending-style:ease-exit data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:scale-[0.96] data-ending-style:opacity-0 starting:scale-[0.96] starting:opacity-0`;

/** One row of any popup list (menus, selects, the composer's inline picker): 8px corners, concentric with the popup's; the keyboard or pointer highlight is the tonal `fill`, a press the `fill-strong` step. */
export const itemClass = `relative flex min-h-[30px] w-full cursor-default select-none items-center gap-2 ${corner.sm} px-2 py-1 text-ui text-body outline-none data-highlighted:bg-fill data-highlighted:text-ink data-highlighted:active:bg-fill-strong data-disabled:opacity-45 pointer-coarse:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted data-highlighted:[&_svg]:text-ink data-highlighted:forced-chosen`;

export const dangerItemClass =
  'text-error data-highlighted:bg-error-tint data-highlighted:text-error data-highlighted:active:bg-error-tint-press [&_svg]:text-error data-highlighted:[&_svg]:text-error';

export const warningItemClass =
  'text-warning data-highlighted:bg-warning-wash data-highlighted:text-warning [&_svg]:text-warning data-highlighted:[&_svg]:text-warning';

export const separatorClass = 'my-1 fade-rule';

export const labelClass = 'px-2 pt-2 pb-1 text-caption text-muted';

/**
 * A menu taller than the room beside its trigger (a phone) scrolls within that room instead of leaving the screen;
 * one wider than the screen (a long branch name) wraps its labels inside the collision padding.
 */
export const menuClass = cn(
  popupClass,
  'max-h-(--available-height) max-w-[min(var(--available-width),calc(100vw-16px))] overflow-y-auto overflow-x-hidden',
);
