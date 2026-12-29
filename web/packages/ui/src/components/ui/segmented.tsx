import { Segmented as NodaicSegmented } from '@nodaic/ui';
import type { ReactNode } from 'react';

export interface Segment {
  value: string;
  label: ReactNode;
  /** A segment that cannot be chosen now; its label or a line beside the control says why. */
  disabled?: boolean;
}

/** One choice from a few short words that are all visible. `wide` fills the line with equal parts. */
export function Segmented({
  items,
  ...props
}: Readonly<{
  value: string;
  onValueChange: (value: string) => void;
  items: readonly Segment[];
  disabled?: boolean;
  wide?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}>) {
  return <NodaicSegmented options={items} {...props} />;
}
