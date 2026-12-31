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
