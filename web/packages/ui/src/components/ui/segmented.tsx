import { Segmented as NodaicSegmented } from '@nodaic/ui';
import type { ReactNode } from 'react';
import { useMedia } from '../common/primitives';
import { PHONE } from '../../lib/phone';

export interface Segment {
  value: string;
  label: ReactNode;
  /** A segment that cannot be chosen now; its label or a line beside the control says why. */
  disabled?: boolean;
}

/** One choice from a few short words that are all visible. `wide` fills the line with equal parts, always or on a phone. */
export function Segmented({
  items,
  wide = false,
  ...props
}: Readonly<{
  value: string;
  onValueChange: (value: string) => void;
  items: readonly Segment[];
  disabled?: boolean;
  wide?: boolean | 'phone';
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}>) {
  const phone = useMedia(PHONE);
  return <NodaicSegmented options={items} wide={wide === 'phone' ? phone : wide} {...props} />;
}
