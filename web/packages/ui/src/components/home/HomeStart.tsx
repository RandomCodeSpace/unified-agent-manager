// What Home shows in place of the list: that it loads, where the first thread can work, or that a search found nothing.
import { Row, Skeleton } from '@nodaic/ui';
import { FolderOpen, SquarePen } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { ProjectBadge } from '../common/status';
import { Button } from '../ui/button';

const ICON = 'size-5 text-muted';

function Place({
  mark,
  name,
  detail,
  children,
}: Readonly<{ mark: ReactNode; name: string; detail?: string; children: ReactNode }>) {
  return (
    <li className="border-t border-hairline py-0.5">
      <Row
        center
        mark={<span className="grid size-6 place-items-center">{mark}</span>}
        detail={detail}
        end={children}
        className="font-medium"
      >
        {name}
      </Row>
    </li>
  );
}

type StartProps = Readonly<{
  projects: readonly Project[];
  /** The providers are known, so a thread can start. */
  ready: boolean;
  onStart: (projectId: string) => void;
  onAddProject: () => void;
}>;

/** `side`: the look of the part that the list has beside a thread too; none on a narrow page, which has only one part. */
export function NoList({
  side,
  loads,
  searched,
  ...start
}: StartProps & Readonly<{ side: string | undefined; loads: boolean; searched: string | undefined }>) {
  const starts = !loads && searched === undefined;
  return (
    <>
      {(side || loads) && (
        <div className={cn('min-h-0 min-w-0 px-2 pt-1', side)}>
          {loads && <Skeleton lines={14} size="row" />}
          {starts && <p className="px-2.5 pt-0.5 text-ui text-muted">Your threads stand here.</p>}
        </div>
      )}
      {starts && <HomeStart {...start} />}
      {searched && <p className="px-6 py-7 text-ui text-muted max-sm:px-4.5 max-sm:py-3">{searched}</p>}
      {loads && side && <div />}
    </>
  );
}

function HomeStart({ projects, ready, onStart, onAddProject }: StartProps) {
  const own = projects.filter((p) => !p.scratch);
  const scratch = projects.find((p) => p.scratch);
  return (
    <div className="min-h-0 min-w-0 overflow-y-auto px-6 py-7 max-sm:px-4 max-sm:py-3">
      <p className="text-ui text-muted">
        {own.length ? 'An agent works in the project that you choose.' : 'An agent works in a folder on this host.'}
      </p>
      <ul className="mt-4 max-w-[760px]">
        {own.map((p) => (
          <Place key={p.id} mark={<ProjectBadge badge={p.badge} size="m" />} name={p.name} detail={p.dir}>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`New thread in ${p.name}`}
              disabled={!ready}
              onClick={() => onStart(p.id)}
            >
              New thread
            </Button>
          </Place>
        ))}
        <Place
          mark={<FolderOpen aria-hidden="true" className={ICON} />}
          name={own.length ? 'Another folder' : 'Work in a project'}
          detail={own.length ? 'Choose a folder on this host.' : 'Choose its folder on this host.'}
        >
          <Button size={own.length ? 'sm' : 'md'} variant={own.length ? 'secondary' : 'primary'} onClick={onAddProject}>
            Open a project
          </Button>
        </Place>
        {scratch && (
          <Place
            mark={<SquarePen aria-hidden="true" className={ICON} />}
            name="Work without a project"
            detail="UAM makes an empty folder for the thread."
          >
            <Button
              size={own.length ? 'sm' : 'md'}
              variant="secondary"
              disabled={!ready}
              onClick={() => onStart(scratch.id)}
            >
              Start
            </Button>
          </Place>
        )}
      </ul>
    </div>
  );
}
