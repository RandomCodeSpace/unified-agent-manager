import { Select as BaseSelect } from '@base-ui/react/select';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { corner } from './button';
import { itemClass, popupClass } from './floating';
import { usePopupRoot } from './popupRoot';

export interface SelectOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** Retain the current label without offering it in the menu. */
  hidden?: boolean;
}

/**
 * A form select on Base UI, used where a labelled control belongs (the project dialogs): the text input's tonal
 * well (`raised` inside the focus ring under keyboard focus), a step darker under the pointer and while its list is open.
 * `items` drives both the list and the trigger's text. Renders below the trigger, aligned to its start edge.
 */
export function Select({
  id,
  value,
  onValueChange,
  items,
  disabled,
  className,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  open,
  onOpenChange,
  renderValue,
}: Readonly<{
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  items: SelectOption[];
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  /** Opens the list from outside, for a control that points at this one; omit to let the trigger alone open it. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Draws the trigger's value; omit for the picked item's text. */
  renderValue?: (value: string) => ReactNode;
}>) {
  const root = usePopupRoot({ open }, onOpenChange);
  const plain = items.map(({ value: v, label }) => ({ value: v, label: typeof label === 'string' ? label : v }));
  return (
    <BaseSelect.Root
      value={value}
      onValueChange={(v) => onValueChange(v as string)}
      items={plain}
      disabled={disabled}
      open={open}
      {...root}
    >
      <BaseSelect.Trigger
        id={id}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        className={cn(
          'flex h-9 w-full min-w-0 items-center justify-between gap-2 bg-fill px-2.5 text-ui text-ink shadow-well select-none hover:not-data-disabled:bg-fill-strong data-popup-open:bg-fill-strong focus-visible:bg-raised focus-visible:shadow-[inset_0_0_0_1px_var(--color-hairline)] focus-visible:outline-offset-0 data-disabled:opacity-45 data-disabled:cursor-not-allowed forced-edge pointer-coarse:min-h-11',
          corner.sm,
          className,
        )}
      >
        <BaseSelect.Value className="truncate">{renderValue && ((v: string) => renderValue(v))}</BaseSelect.Value>
        <BaseSelect.Icon className="flex text-muted">
          <ChevronsUpDown className="size-4" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={4}
          align="start"
          alignItemWithTrigger={false}
          collisionPadding={8}
          className="z-60 outline-hidden select-none"
        >
          <BaseSelect.Popup
            data-popup=""
            className={cn(popupClass, 'max-h-(--available-height) min-w-(--anchor-width) overflow-hidden')}
          >
            <BaseSelect.List className="max-h-[min(320px,var(--available-height))] overflow-y-auto overflow-x-hidden">
              {items.map((it) => (
                <BaseSelect.Item
                  key={it.value}
                  value={it.value}
                  disabled={it.disabled || it.hidden}
                  hidden={it.hidden}
                  className={cn(itemClass, 'pr-3 pl-7', it.description && 'items-start', it.hidden && 'hidden')}
                >
                  <BaseSelect.ItemIndicator
                    className={cn(
                      'absolute left-2 flex text-accent [&_svg]:size-3.5 [&_svg]:text-accent',
                      it.description ? 'top-2' : 'top-1/2 -translate-y-1/2',
                    )}
                  >
                    <Check strokeWidth={2.5} />
                  </BaseSelect.ItemIndicator>
                  <span className="flex min-w-0 flex-col">
                    <BaseSelect.ItemText>{it.label}</BaseSelect.ItemText>
                    {it.description && <span className="font-sans text-caption text-muted">{it.description}</span>}
                  </span>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
