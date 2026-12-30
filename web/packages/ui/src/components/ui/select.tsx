import { Select as NodaicSelect } from '@nodaic/ui';
import type { Ref } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  /** A second line in the open list (where the browser draws the list in the look). */
  description?: string;
  disabled?: boolean;
  /** Retain the current label without offering it in the list. */
  hidden?: boolean;
}

/**
 * A form select, used where a labelled control belongs (the project dialogs): Nodaic's, the `select` element of the
 * browser, so a phone shows its own picker. A value that is not among the items shows as itself.
 */
export function Select({
  items,
  value,
  ...props
}: Readonly<{
  ref?: Ref<HTMLSelectElement>;
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  items: readonly SelectOption[];
  disabled?: boolean;
  className?: string;
  /** Fills its place, so that it ends where the fields beside it end. */
  wide?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string;
}>) {
  const known = items.some((item) => item.value === value);
  const all: readonly SelectOption[] = known ? items : [...items, { value, label: value, hidden: true }];
  return (
    <NodaicSelect
      {...props}
      value={value}
      options={all.map(({ description, ...item }) => ({ ...item, detail: description }))}
    />
  );
}
