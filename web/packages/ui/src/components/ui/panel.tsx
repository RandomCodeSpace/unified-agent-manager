import { Heading, InfoTip } from '@nodaic/ui';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** One section of a panel's body: an eyebrow label behind an optional glyph, a muted line beside it, an action at its end. */
export function PanelSection({
  label,
  info,
  icon,
  meta,
  action,
  className,
  children,
}: Readonly<{
  label: string;
  /** What the section is for, behind an info icon after its label. */
  info?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}>) {
  return (
    <section aria-label={label} className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className={cn('flex h-6 min-w-0 items-center gap-2', action && 'pointer-coarse:h-11')}>
        {icon}
        <Heading level={3} size="caption" className="shrink-0">
          {label}
        </Heading>
        {info && <InfoTip label={label}>{info}</InfoTip>}
        {meta && <span className="min-w-0 truncate text-caption text-muted">{meta}</span>}
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}
