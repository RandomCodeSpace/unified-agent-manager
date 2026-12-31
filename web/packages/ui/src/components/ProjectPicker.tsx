import { ChoiceList, Popover, Row, RowList, SearchInput } from '@nodaic/ui';
import { Check, ChevronDown, Clock, Layers, Settings } from 'lucide-react';
import { useMemo, useRef, useState, type RefObject } from 'react';
import type { Project } from '../api';
import { searchProjects } from '../lib/tasks';
import { HostMark, ProjectBadge } from './common/status';
import { Button } from './ui/button';

/** The row of no filter. A Project's id is never empty. */
const ALL = 'all';
/** As wide as a project's icon, so all names start on one line. */
const ALL_MARK = (
  <span className="grid size-6 place-items-center">
    <Layers className="size-4" />
  </span>
);

/** The projects of the list of threads, with how many threads need the owner in each. */
export function ProjectList({
  projects,
  chosen,
  need,
  onPick,
  onEdit,
  onRoutines,
  narrow,
}: Readonly<{
  projects: Project[];
  /** The one that the list is filtered to. */
  chosen: string | null;
  /** How many threads of a project need the owner; of all of them for null. */
  need: (id: string | null) => number;
  onPick: (id: string | null) => void;
  onEdit: (project: Project) => void;
  onRoutines: (project: Project) => void;
  /** The names need the place at the end: the numbers stand below them. */
  narrow: boolean;
}>) {
  const number = (id: string | null) => {
    const n = need(id);
    return n > 0 && <span className="text-attention tabular-nums">{n === 1 ? '1 needs you' : `${n} need you`}</span>;
  };
  const end = (id: string | null) => {
    return (
      <span className="flex items-center gap-1.5">
        {!(narrow && id) && number(id)}
        {chosen === id && <Check aria-hidden="true" className="size-4" />}
      </span>
    );
  };
  return (
    <RowList label="Projects">
      <Row mark={ALL_MARK} chosen={!chosen && 'quiet'} chosenAs="pressed" end={end(null)} onClick={() => onPick(null)}>
        All projects
      </Row>
      {projects.map((p) => (
        <Row
          key={p.id}
          mark={<ProjectBadge badge={p.badge} size="m" />}
          detail={(narrow && number(p.id)) || (p.scratch ? undefined : p.dir)}
          chosen={p.id === chosen && 'quiet'}
          chosenAs="pressed"
          end={end(p.id)}
          onClick={() => onPick(p.id)}
          actionsShow="always"
          actions={[
            { label: `Routines of ${p.name}`, icon: <Clock />, onClick: () => onRoutines(p) },
            ...(p.web_url
              ? [
                  {
                    label: `Open ${p.name} on the web`,
                    icon: <HostMark href={p.web_url} branchLink={p.branch_link} />,
                    href: p.web_url,
                    target: '_blank' as const,
                  },
                ]
              : []),
            { label: `Settings of ${p.name}`, icon: <Settings />, onClick: () => onEdit(p) },
          ]}
        >
          {p.name}
        </Row>
      ))}
    </RowList>
  );
}

/** The Routines header's Project filter: the filter's list, opening below, with All projects first (`value` null). */
export function RoutinesProjectPicker({
  projects,
  value,
  onPick,
}: Readonly<{ projects: Project[]; value: string | null; onPick: (id: string | null) => void }>) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const project = projects.find((p) => p.id === value);
  const name = project?.name ?? 'All projects';
  return (
    // Limit the space for a long project name before it pushes the toolbar actions off the phone.
    <div className="flex min-w-0 max-w-64 max-sm:-mx-1 sm:ml-1">
      <Popover
        open={open}
        onOpenChange={setOpen}
        aria-label="Project filter"
        initialFocus={input}
        className="w-72"
        trigger={
          <Button size="md" aria-label={`Project: ${name}`} className="shrink-0">
            {project ? (
              <ProjectBadge badge={project.badge} className="max-[24rem]:hidden" />
            ) : (
              <Layers className="text-muted max-[24rem]:hidden" />
            )}
            <span className="min-w-0 truncate">{name}</span>
            <ChevronDown className="text-muted" />
          </Button>
        }
      >
        <FilterList
          projects={projects}
          filter={project?.id ?? null}
          input={input}
          onPick={(id) => {
            onPick(id);
            setOpen(false);
          }}
        />
      </Popover>
    </div>
  );
}

function FilterList({
  projects,
  filter,
  input,
  onPick,
}: Readonly<{
  projects: Project[];
  filter: string | null;
  input: RefObject<HTMLInputElement | null>;
  onPick: (id: string | null) => void;
}>) {
  const [query, setQuery] = useState('');
  const options = useMemo(
    () => [
      ...(query.trim() ? [] : [{ value: ALL, label: 'All projects', mark: ALL_MARK }]),
      ...searchProjects(projects, query).map((p) => ({
        value: p.id,
        label: p.name,
        mark: <ProjectBadge badge={p.badge} />,
      })),
    ],
    [projects, query],
  );
  return (
    <>
      <SearchInput
        ref={input}
        label="Search projects"
        placeholder="Search projects…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <ChoiceList
        label="Projects"
        className="max-h-[min(60dvh,360px)]"
        field={input}
        options={options}
        start={filter ?? ALL}
        current={filter ?? ALL}
        onTake={(id) => onPick(id === ALL ? null : id)}
        empty="No project matches"
      />
    </>
  );
}
