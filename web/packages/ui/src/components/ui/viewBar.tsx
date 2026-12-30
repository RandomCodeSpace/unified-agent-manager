import { EdgeBar, type EdgeBarProps } from '@nodaic/ui';
import type { ReactNode } from 'react';

/** The head of a view (Settings, Routines), over the box `of` that scrolls below it. */
export function ViewBar({ of, children }: Readonly<{ of: EdgeBarProps['of']; children: ReactNode }>) {
  return (
    <EdgeBar side="top" of={of}>
      <header className="flex h-header min-w-0 flex-1 items-center gap-1.5">{children}</header>
    </EdgeBar>
  );
}
