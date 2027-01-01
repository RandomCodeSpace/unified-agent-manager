import { ChoiceList, Popover, Row, RowList, SearchInput } from '@nodaic/ui';
import { Check, CheckCheck, ChevronDown, Clock, Layers, Settings } from 'lucide-react';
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
  /**
   * On a narrow page the names need the place at the end, so the numbers stand below them, and the menu has what stands
   * elsewhere on a wide one: how many threads `ended` that Mark as read takes, and all routines.
   */
  narrow?: { ended: number; markRead: () => void; onAllRoutines: () => void };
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
  const list = (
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
  if (!narrow) return list;
  return (
    <>
      {list}
      <RowList label="More">
        {narrow.ended > 0 && (
          <Row mark={<CheckCheck />} onClick={narrow.markRead}>
            Mark {narrow.ended} as read
          </Row>
        )}
        <Row mark={<Clock />} onClick={narrow.onAllRoutines}>
          Routines
        </Row>
      </RowList>
    </>
  );
}

/** The header of Routines filters the list. The same picker assigns a project to a new routine. */
export function RoutinesProjectPicker({
  projects,
  value,
  onPick,
  counts,
}: Readonly<{
  projects: Project[];
  value: string | null;
  onPick: (id: string | null) => void;
  counts?: Map<string, number>;
}>) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const project = projects.find((p) => p.id === value);
  const name = project?.name ?? (counts ? 'All projects' : 'Choose a project');
  const search = projects.length >= 10;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      aria-label={counts ? 'Project filter' : 'Project'}
      initialFocus={search ? input : undefined}
      className="w-64"
      trigger={
        <Button size="xs" aria-label={`Project: ${name}`} className="-ml-1.5 max-w-full" tone="neutral">
          {project ? <ProjectBadge badge={project.badge} /> : <Layers />}
          <span className="min-w-0 truncate">{name}</span>
          <ChevronDown />
        </Button>
      }
    >
      <FilterList
        projects={projects}
        filter={value}
        input={search ? input : undefined}
        counts={counts}
        onPick={(id) => {
          onPick(id);
          setOpen(false);
        }}
      />
    </Popover>
  );
}

function FilterList({
  projects,
  filter,
  input,
  counts,
  onPick,
}: Readonly<{
  projects: Project[];
  filter: string | null;
  input?: RefObject<HTMLInputElement | null>;
  counts?: Map<string, number>;
  onPick: (id: string | null) => void;
}>) {
  const [query, setQuery] = useState('');
  const options = useMemo(
    () => [
      ...(!counts || query.trim()
        ? []
        : [{ value: ALL, label: 'All projects', mark: ALL_MARK, end: counts.get(ALL) ?? 0 }]),
      ...searchProjects(projects, query).map((p) => ({
        value: p.id,
        label: p.name,
        mark: <ProjectBadge badge={p.badge} />,
        end: counts && (counts.get(p.id) ?? 'none'),
      })),
    ],
    [projects, query, counts],
  );
  const take = (id: string) => onPick(id === ALL ? null : id);
  return input ? (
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
        onTake={take}
        empty="No project matches"
      />
    </>
  ) : (
    <RowList label="Projects">
      {options.map((o) => (
        <Row
          key={o.value}
          mark={o.mark}
          end={o.end}
          chosen={o.value === (filter ?? ALL) ? 'quiet' : false}
          chosenAs="pressed"
          onClick={() => take(o.value)}
        >
          {o.label}
        </Row>
      ))}
    </RowList>
  );
}
