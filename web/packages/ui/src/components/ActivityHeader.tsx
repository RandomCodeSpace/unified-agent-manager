import type { ReactNode } from 'react';

/** The project or account above the name of the page. */
export function ActivityHeader({
  leading,
  owner,
  title,
  count,
  children,
}: Readonly<{ leading?: ReactNode; owner: ReactNode; title: ReactNode; count?: number; children: ReactNode }>) {
  return (
    <header className="flex h-14 min-w-0 shrink-0 items-center gap-1.5 border-b border-hairline px-3 sm:h-15 sm:pr-3 sm:pl-6">
      {leading}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2 text-caption text-muted">{owner}</div>
        <div className="flex items-baseline gap-1 text-title">
          <h1 className="text-title text-ink">{title}</h1>
          {count !== undefined && <span className="font-normal text-muted">{count}</span>}
        </div>
      </div>
      {children}
    </header>
  );
}
