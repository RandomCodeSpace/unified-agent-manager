// What Home shows before the first thread: where it can work.
import { InfoTip, Row } from '@nodaic/ui';
import { FolderOpen, SquarePen } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Project } from '../../api';
import { ProjectBadge } from '../common/status';
import { Button } from '../ui/button';

const ICON = 'size-5 text-muted';

function Place({
  mark,
  name,
  info,
  detail,
  children,
}: Readonly<{
  mark: ReactNode;
  name: string;
  /** What the place is, behind an info icon after its name. */
  info?: string;
  detail?: string;
  children: ReactNode;
}>) {
  return (
    <li className="border-t border-hairline py-0.5 first:border-t-0">
      <Row
        center
        mark={<span className="grid size-6 place-items-center">{mark}</span>}
        detail={detail}
        end={children}
        className="font-medium"
      >
        {name}
        {info && <InfoTip label={name}>{info}</InfoTip>}
      </Row>
    </li>
  );
}

export type StartProps = Readonly<{
  projects: readonly Project[];
  /** The providers are known, so a thread can start. */
  ready: boolean;
  onStart: (projectId: string) => void;
  onAddProject: () => void;
}>;

export function HomeStart({ projects, ready, onStart, onAddProject }: StartProps) {
  const own = projects.filter((p) => !p.scratch);
  const scratch = projects.find((p) => p.scratch);
  return (
    <div className="min-h-0 min-w-0 overflow-y-auto px-6 py-7 max-sm:px-4 max-sm:py-3">
      <ul className="max-w-[760px]">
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
          info={own.length ? undefined : 'An agent works in a folder on this host.'}
        >
          <Button size={own.length ? 'sm' : 'md'} variant={own.length ? 'secondary' : 'primary'} onClick={onAddProject}>
            Open a project
          </Button>
        </Place>
        {scratch && (
          <Place
            mark={<SquarePen aria-hidden="true" className={ICON} />}
            name="Work without a project"
            info="UAM makes an empty folder."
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
