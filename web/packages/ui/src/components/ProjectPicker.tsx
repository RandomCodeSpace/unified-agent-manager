import {
  ChoiceList,
  Kbd,
  Popover,
  Row,
  RowGroup,
  RowList,
  SearchDialog,
  SearchInput,
  type ChoiceHint,
} from '@nodaic/ui';
import { Check, ChevronDown, Clock, Layers, FolderPlus, Settings } from 'lucide-react';
import { useMemo, useRef, useState, type RefObject } from 'react';
import type { Project, SessionSummary } from '../api';
import { newTaskProject, searchProjects } from '../lib/tasks';
import { HostMark, ProjectBadge } from './common/status';
import { useApp } from './common/primitives';
import { Button } from './ui/button';

/** The keys of Search and New thread. */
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

/* ---------- New task palette ---------- */

const DIGIT = /^Digit([1-9])$/;

/**
 * New task: a command palette listing every Project with its directory; the filtered
 * Project (else the most recently active one) starts highlighted. Enter, a click or Alt+1…9
 * (each Project's place in the full list, kept while searching) pick one; the draft opens once
 * the palette has closed, and its composer keeps the focus. Search only filters the Project list.
 */
export function NewTaskPalette({
  open,
  onOpenChange,
  projects,
  sessions,
  selectedId,
  filter,
  onPick,
  onAddProject,
  onNewRoutine,
  onAllRoutines,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  sessions: SessionSummary[];
  selectedId: string | null;
  filter: string | null;
  onPick: (projectId: string) => void;
  onAddProject: () => void;
  onNewRoutine: () => void;
  onAllRoutines: () => void;
}>) {
  const { loaded } = useApp();
  const [query, setQuery] = useState('');
  const pending = useRef<(() => void) | null>(null);
  // A draft and the Add project dialog take the focus themselves. Other actions need it back on the opener.
  const [takesFocus, setTakesFocus] = useState(false);
  const choose = (action: () => void, ownFocus = false) => {
    pending.current = action;
    setTakesFocus(ownFocus);
    onOpenChange(false);
  };
  const matches = useMemo(() => searchProjects(projects, query), [projects, query]);
  const options = useMemo(
    () =>
      matches.map((project) => {
        const place = projects.indexOf(project) + 1;
        return {
          value: project.id,
          label: project.name,
          // UAM's own folder of No Project stays unnamed.
          detail: project.scratch ? undefined : <span title={project.dir}>{project.dir}</span>,
          mark: <ProjectBadge badge={project.badge} size="m" />,
          end:
            place < 10 ? (
              <span className="contents pointer-coarse:hidden">
                <Kbd quiet>Alt+{place}</Kbd>
              </span>
            ) : undefined,
        };
      }),
    [matches, projects],
  );
  const pick = (id: string) => choose(() => onPick(id), true);
  return (
    <SearchDialog
      open={open}
      onOpenChange={onOpenChange}
      finalFocus={takesFocus ? false : undefined}
      onClosed={() => {
        setQuery('');
        setTakesFocus(false);
        const action = pending.current;
        pending.current = null;
        action?.();
      }}
      label="New thread"
      fieldLabel="Search projects"
      placeholder="Search projects…"
      query={query}
      onQueryChange={setQuery}
      onKeyDown={(e) => {
        const digit = e.altKey && !e.ctrlKey && !e.metaKey ? DIGIT.exec(e.code)?.[1] : undefined;
        // A Project's number is its place in the full list; it picks the Project while the search shows it.
        const hit = digit && matches.find((m) => m === projects[Number(digit) - 1]);
        if (!hit) return;
        e.preventDefault();
        pick(hit.id);
      }}
      title="New thread in"
      options={options}
      detailPlace="below"
      // The start row has the highlight at the start and with an empty search.
      start={query.trim() ? undefined : newTaskProject(projects, sessions, filter, selectedId)?.id}
      onTake={pick}
      loading={!loaded}
      empty={projects.length ? 'No project matches' : 'No projects yet'}
      hints={KEY_HINTS}
      foot={
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" onClick={() => choose(onAddProject, true)}>
            <FolderPlus className="max-sm:hidden" />
            Add project
          </Button>
          <div className="flex flex-1 items-center gap-1">
            {projects.length > 0 && (
              <Button size="sm" onClick={() => choose(onNewRoutine)}>
                <Clock className="max-sm:hidden" />
                New routine
              </Button>
            )}
            <Button size="sm" className="ml-auto" tone="neutral" onClick={() => choose(onAllRoutines)}>
              All routines
              <ChevronDown className="-rotate-90 max-sm:hidden" />
            </Button>
          </div>
        </div>
      }
    />
  );
}
