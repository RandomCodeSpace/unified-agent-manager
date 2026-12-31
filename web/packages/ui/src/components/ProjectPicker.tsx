import { ChoiceList, Popover, Row, RowGroup, RowList, SearchInput, type ChoiceHint } from '@nodaic/ui';
import { Check, ChevronDown, Clock, Layers, Settings } from 'lucide-react';
import { useMemo, useRef, useState, type RefObject } from 'react';
import type { Project } from '../api';
import { searchProjects } from '../lib/tasks';
import { HostMark, ProjectBadge } from './common/status';
import { Button } from './ui/button';

/** The keys of Search. */
export const KEY_HINTS: readonly ChoiceHint[] = [
  { keys: '↑ ↓', label: 'Navigate' },
  { keys: 'Enter', label: 'Select' },
  { keys: 'Esc', label: 'Close' },
];

/** The row of no filter. A Project's id is never empty. */
const ALL = 'all';
/** As wide as a project's icon, so all names start on one line. */
const ALL_MARK = (
  <span className="grid size-6 place-items-center">
    <Layers className="size-4" />
  </span>
);

/** Inside Search, selecting a project scopes the sidebar and leaves the input ready for a query. */
export function SearchProjects({
  projects,
  query,
  filter,
  onPick,
  onEdit,
  onRoutines,
}: Readonly<{
  projects: Project[];
  query: string;
  filter: string | null;
  onPick: (id: string | null) => void;
  onEdit: (project: Project) => void;
  onRoutines: (project: Project) => void;
}>) {
  const matches = searchProjects(projects, query);
  if (!matches.length && query.trim()) return null;
  return (
    <RowList label="Project filter" className="mb-1">
      <RowGroup fixed title="Projects">
        {!query.trim() && (
          <Row
            data-scope=""
            mark={ALL_MARK}
            chosen={filter ? false : 'quiet'}
            end={!filter && <Check aria-hidden="true" />}
            chosenAs="pressed"
            onClick={() => onPick(null)}
          >
            All projects
          </Row>
        )}
        {matches.map((p) => (
          <Row
            key={p.id}
            data-scope={p.id}
            mark={<ProjectBadge badge={p.badge} size="m" />}
            detail={p.scratch ? undefined : p.dir}
            chosen={p.id === filter ? 'quiet' : false}
            center
            end={p.id === filter && <Check aria-hidden="true" />}
            chosenAs="pressed"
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
              { label: `Edit ${p.name}`, icon: <Settings />, onClick: () => onEdit(p) },
            ]}
          >
            {p.name}
          </Row>
        ))}
      </RowGroup>
    </RowList>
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
