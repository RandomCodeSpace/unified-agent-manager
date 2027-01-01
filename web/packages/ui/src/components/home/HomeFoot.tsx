// The band below the results of a search: what it looked at, or why it could not.
import type { ReactNode } from 'react';

export const HomeFoot = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div className="flex min-h-20 min-w-0 flex-col border-t border-hairline px-4">
    <p className="flex min-h-10 items-center px-2 text-caption text-muted">{children}</p>
  </div>
);
