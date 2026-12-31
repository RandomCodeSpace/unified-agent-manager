import type { ReactNode } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { ProjectBadge } from '../common';

/** The head of a pane without the controls of a thread: its Project, small, over its title. */
export function PaneTitle({
  leading,
  project,
  children,
}: Readonly<{ leading?: ReactNode; project: Project | undefined; children: ReactNode }>) {
  return (
    <header className="relative z-10 flex shrink-0 border-b border-hairline px-1.5 py-1.5 sm:px-2 [@media(max-height:40rem)]:py-0.5">
      <div className={cn('flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:pr-1', !leading && 'sm:pl-4')}>
        {leading}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-5 min-w-0 items-center gap-1.5 text-meta text-muted">
            {project && <ProjectBadge badge={project.badge} size="s" />}
            <span className="min-w-0 truncate">{project?.name}</span>
          </div>
          <h1 className="min-w-0 truncate text-heading text-ink max-sm:text-title">{children}</h1>
        </div>
      </div>
    </header>
  );
}
