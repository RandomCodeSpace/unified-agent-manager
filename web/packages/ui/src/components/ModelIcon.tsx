import { useId, type ReactNode } from 'react';
import { MARKS, type Brand, type Mark } from '../lib/modelMarks';
import { modelBrand } from '../lib/models';
import { useLateCode } from '../lib/useLateCode';

const loadMore = () => import('../lib/moreModelMarks');

/** The model's brand mark in its own colours; `fallback` where no brand matches its ID. */
export function ModelIcon({
  model,
  fallback = null,
  className,
}: Readonly<{ model: string; fallback?: ReactNode; className?: string }>) {
  const u = useId();
  const brand = modelBrand(model);
  const more: Partial<Record<Brand, Mark>> | undefined = useLateCode(!!brand && !MARKS[brand] && loadMore)?.MORE_MARKS;
  if (!brand) return fallback;
  // Its place is there before a rare one comes.
  const mark = MARKS[brand] ?? more?.[brand];
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill={mark?.fill} fillRule={mark?.fillRule} className={className}>
      {mark?.draw(u)}
    </svg>
  );
}
