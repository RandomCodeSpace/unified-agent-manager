/** The switch's capsule and thumb, for the control (switch.tsx) and its picture. */
export const TRACK =
  'group/switch relative inline-flex h-5 w-[34px] shrink-0 items-center rounded-full bg-track p-0.5 shadow-well data-checked:bg-accent-fill data-disabled:opacity-45 forced-edge forced-colors:data-checked:bg-[Highlight] forced-colors:data-checked:data-disabled:bg-[GrayText]';
export const THUMB =
  'size-4 origin-left rounded-full bg-switch-thumb shadow-thumb data-checked:bg-on-accent-fill transition-[translate,scale] duration-(--spring-fast) ease-spring group-active/switch:not-data-disabled:scale-x-125 data-checked:origin-right data-checked:translate-x-3.5 forced-colors:bg-[ButtonText] forced-colors:data-disabled:bg-[GrayText] forced-colors:data-checked:bg-[HighlightText]';

/** The switch as a picture, for a row that is the control itself (a menu's `SwitchItem`). */
export function SwitchFace({ checked }: Readonly<{ checked: boolean }>) {
  return (
    <span aria-hidden="true" data-checked={checked ? '' : undefined} className={TRACK}>
      <span data-checked={checked ? '' : undefined} className={THUMB} />
    </span>
  );
}
