import { Breadcrumbs } from '@nodaic/ui';
import type { ReactNode } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { PHONE } from '../../lib/phone';
import { ProjectBadge, useMedia } from '../common';

/** The head of a pane without the controls of a thread: its Project and its title, as the head of a thread. */
export function PaneTitle({
  leading,
  project,
  children,
}: Readonly<{ leading?: ReactNode; project: Project | undefined; children: ReactNode }>) {
  const phone = useMedia(PHONE);
  return (
    <header className="relative z-10 flex shrink-0 border-b border-hairline px-1.5 py-1 sm:px-2 [@media(max-height:40rem)]:py-0.5">
      <div className={cn('flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:pr-1', !leading && 'sm:pl-4')}>
        {leading}
        <Breadcrumbs
          oneLine
          className="flex-1"
          items={[
            ...(project
              ? [{ id: 'project', label: project.name, icon: <ProjectBadge badge={project.badge} />, iconOnly: phone }]
              : []),
            { id: 'title', label: <h1 className="min-w-0 truncate text-title text-ink">{children}</h1> },
          ]}
        />
      </div>
    </header>
  );
}
