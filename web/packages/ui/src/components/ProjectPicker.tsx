import { Autocomplete } from '@base-ui/react/autocomplete';
import { Combobox } from '@base-ui/react/combobox';
import { Check, ChevronDown, Clock, Layers, FolderPlus, Search, Settings, X } from 'lucide-react';
import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import type { Project, SessionSummary } from '../api';
import { cn } from '../lib/cn';
import { newTaskProject, searchProjects } from '../lib/tasks';
import { HostMark, ProjectBadge } from './common/status';
import { Skeleton, useApp } from './common/primitives';
import { Key } from './InlinePicker';
import { Button, buttonVariants } from './ui/button';
import { CommandDialog } from './ui/dialog';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';
import { itemClass, labelClass } from './ui/floating';

const inputClass =
  'h-8 min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-muted forced-edge pointer-coarse:h-11';

/**
 * A Project as Search and New thread list it, in one 44px row: badge, name, and its folder on a muted second line.
 * No Project's folder is UAM's own and stays unnamed.
 * `pathId`: the folder is the row's description, so its name stays the Project's (Search's buttons).
 */
function ProjectRowText({ project, pathId }: Readonly<{ project: Project; pathId?: string }>) {
  return (
    <>
      <ProjectBadge badge={project.badge} />
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate text-ink">{project.name}</span>
        {!project.scratch && (
          <span
            id={pathId}
            aria-hidden={pathId ? true : undefined}
            className="truncate text-meta text-muted"
            title={project.dir}
          >
            {project.dir}
          </span>
        )}
      </span>
    </>
  );
}

/** The key hints under Search and New thread. Keys mean nothing on a touch screen. */
export function KeyHints() {
  return (
    <>
      <div className="fade-rule mx-3 pointer-coarse:hidden" aria-hidden="true" />
      <footer className="pointer-coarse:hidden flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-caption text-muted">
        <span className="flex items-center gap-1">
          <Key>↑</Key>
          <Key>↓</Key> Navigate
        </span>
        <span className="flex items-center gap-1">
          <Key>Enter</Key> Select
        </span>
        <span className="flex items-center gap-1">
          <Key>Esc</Key> Close
        </span>
      </footer>
    </>
  );
}

/** A Project row's icon buttons: on touch each is a full 44px wide, so its neighbour does not take its presses. */
const ROW_ICON = 'text-muted pointer-coarse:w-11';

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
  const id = useId();
  const matches = searchProjects(projects, query);
  if (!matches.length && query.trim()) return null;
  return (
    <section aria-label="Projects" className="mb-1">
      <h2 className={labelClass}>Projects</h2>
      {!query.trim() && (
        <Button
          size="sm"
          data-scope=""
          aria-pressed={!filter}
          className="h-9 w-full justify-start gap-2 px-2 text-body pointer-coarse:h-11"
          onClick={() => onPick(null)}
        >
          <Layers />
          All projects{!filter && <Check className="ml-auto" />}
        </Button>
      )}
      {matches.map((p) => (
        <div
          key={p.id}
          className={cn(
            'flex items-center gap-0.5 rounded-sm pr-1 hover:bg-fill-hover',
            p.id === filter && 'bg-tint-selected',
          )}
        >
          <Button
            size="sm"
            data-scope={p.id}
            aria-pressed={p.id === filter}
            aria-describedby={p.scratch ? undefined : `${id}-${p.id}`}
            onClick={() => onPick(p.id)}
            className="h-11 min-w-0 flex-1 justify-start gap-2.5 px-2.5 text-body"
          >
            <ProjectRowText project={p} pathId={`${id}-${p.id}`} />
            {p.id === filter && <Check />}
          </Button>
          <Tip label="Routines">
            <Button size="icon" aria-label={`Routines of ${p.name}`} className={ROW_ICON} onClick={() => onRoutines(p)}>
              <Clock />
            </Button>
          </Tip>
          {p.web_url && (
            <Tip label="Open on the web">
              <a
                href={p.web_url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${p.name} on the web`}
                className={buttonVariants({ size: 'icon', className: ROW_ICON })}
              >
                <HostMark href={p.web_url} branchLink={p.branch_link} />
              </a>
            </Tip>
          )}
          <Tip label="Edit project">
            <Button size="icon" aria-label={`Edit ${p.name}`} className={ROW_ICON} onClick={() => onEdit(p)}>
              <Settings />
            </Button>
          </Tip>
        </div>
      ))}
    </section>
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
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={<Button size="md" aria-label={`Project: ${name}`} className="min-w-0 max-w-64 shrink px-2 sm:ml-1" />}
      >
        {project ? <ProjectBadge badge={project.badge} /> : <Layers className="text-muted" />}
        <span className="min-w-0 truncate">{name}</span>
        <ChevronDown className="text-muted" />
      </Popover.Trigger>
      <Popover.Content
        aria-label="Project filter"
        side="bottom"
        align="start"
        sideOffset={4}
        initialFocus={input}
        className="w-72 max-w-(--available-width) gap-0 p-1"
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
      </Popover.Content>
    </Popover.Root>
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
  const rows = query.trim() ? searchProjects(projects, query) : [null, ...projects];
  return (
    // Inline: the popover around it is the surface, so Esc bubbles to it. A row press would fill the box with its value; the list closes instead.
    <Autocomplete.Root
      inline
      open
      mode="none"
      autoHighlight="always"
      keepHighlight
      loopFocus={false}
      value={query}
      onValueChange={(v, d) => d.reason !== 'item-press' && setQuery(v)}
    >
      <div className="flex items-center gap-1.5 px-2 pb-1 text-muted">
        <Search aria-hidden="true" className="size-3.5 shrink-0" />
        <Autocomplete.Input
          ref={input}
          type="search"
          aria-label="Search projects"
          placeholder="Search projects…"
          className={inputClass}
        />
      </div>
      <Autocomplete.List
        aria-label="Projects"
        className="max-h-[min(60dvh,360px)] overflow-y-auto overflow-x-hidden overscroll-contain pt-1"
      >
        {rows.map((project) => {
          const id = project?.id ?? null;
          return (
            <Autocomplete.Item
              key={id ?? 'all'}
              value={id ?? 'all'}
              aria-current={filter === id || undefined}
              className={cn(
                itemClass,
                'gap-2 data-highlighted:bg-fill data-highlighted:text-ink',
                filter === id && 'text-ink',
              )}
              onClick={() => onPick(id)}
            >
              {project ? <ProjectBadge badge={project.badge} /> : <Layers />}
              <span className="min-w-0 flex-1 truncate">{project?.name ?? 'All projects'}</span>
              {filter === id && <Check aria-hidden="true" strokeWidth={2.5} className="!size-3.5 !text-accent" />}
            </Autocomplete.Item>
          );
        })}
        {rows.length === 0 && (
          <p role="status" className="px-2 py-2 text-caption text-muted">
            No project matches
          </p>
        )}
      </Autocomplete.List>
    </Autocomplete.Root>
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
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<(() => void) | null>(null);
  // A draft and the Add project dialog move focus themselves. Other actions need the opener to restore focus on close.
  const leaveFocus = useRef(false);
  const choose = (action: () => void, ownFocus = false) => {
    pending.current = action;
    leaveFocus.current = ownFocus;
    onOpenChange(false);
  };
  const entries: PaletteEntry[] = projects.map((project) => ({ key: project.id, project }));
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => {
        if (o) leaveFocus.current = false;
        onOpenChange(o);
      }}
      onClosed={() => {
        const action = pending.current;
        pending.current = null;
        action?.();
      }}
      initialFocus={input}
      finalFocus={() => !leaveFocus.current}
      label="New thread"
    >
      <PaletteBody
        entries={entries}
        start={newTaskProject(projects, sessions, filter, selectedId)?.id}
        input={input}
        onClose={() => onOpenChange(false)}
        onPick={(entry) => choose(() => onPick(entry.project.id), true)}
        onAddProject={() => choose(onAddProject, true)}
        onNewRoutine={() => choose(onNewRoutine)}
        onAllRoutines={() => choose(onAllRoutines)}
      />
    </CommandDialog>
  );
}

interface PaletteEntry {
  key: string;
  project: Project;
}

function PaletteBody({
  entries,
  start,
  input,
  onClose,
  onPick,
  onAddProject,
  onNewRoutine,
  onAllRoutines,
}: Readonly<{
  entries: PaletteEntry[];
  start: string | undefined;
  input: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onPick: (entry: PaletteEntry) => void;
  onAddProject: () => void;
  onNewRoutine: () => void;
  onAllRoutines: () => void;
}>) {
  const id = useId();
  const { loaded } = useApp();
  const [query, setQuery] = useState('');
  const matches = useMemo(
    () =>
      searchProjects(
        entries.map((e) => e.project),
        query,
      ).map((project) => entries.find((e) => e.project === project)!),
    [entries, query],
  );
  // Rows off screen skip style, layout and paint (content-visibility): with 300 Projects the palette opens about 10 frames sooner at 4x CPU throttle.
  const option = (e: PaletteEntry) => (
    <Combobox.Item
      key={e.key}
      value={e.key}
      className={cn(
        itemClass,
        'h-11 gap-2.5 px-2.5 text-left [contain-intrinsic-size:auto_44px] [content-visibility:auto]',
      )}
      onClick={() => onPick(e)}
    >
      <ProjectRowText project={e.project} />
      {entries.indexOf(e) < 9 && (
        <span className="contents pointer-coarse:hidden">
          <Key>Alt+{entries.indexOf(e) + 1}</Key>
        </span>
      )}
    </Combobox.Item>
  );
  return (
    // Inline in the dialog, which owns Esc. The start row is the selection, so it holds the highlight on open and when the search is cleared.
    <Combobox.Root
      inline
      open
      autoHighlight
      loopFocus={false}
      value={start ?? entries[0]?.key ?? null}
      inputValue={query}
      onInputValueChange={(v, d) => d.reason !== 'item-press' && setQuery(v)}
    >
      <div className="flex items-center gap-1 px-2 py-1.5 pointer-coarse:gap-2 pointer-coarse:py-0">
        <Button size="icon" aria-label="Close" className="text-muted" onClick={onClose}>
          <X />
        </Button>
        <Combobox.Input
          ref={input}
          aria-label="Search projects"
          placeholder="Search projects…"
          className={inputClass}
          onKeyDown={(e) => {
            const digit = e.altKey && !e.ctrlKey && !e.metaKey ? DIGIT.exec(e.code)?.[1] : undefined;
            // A Project's number is its place in the full list; it picks the Project while the search shows it.
            const hit = digit && matches.find((m) => m === entries[Number(digit) - 1]);
            if (hit) {
              e.preventDefault();
              onPick(hit);
            }
          }}
        />
      </div>
      <div className="max-h-[min(60dvh,420px)] overflow-y-auto overflow-x-hidden overscroll-contain p-1">
        <p id={`${id}-label`} className={labelClass}>
          New thread in
        </p>
        <Combobox.List aria-labelledby={`${id}-label`}>{matches.map(option)}</Combobox.List>
        {matches.length === 0 && !loaded && (
          <Skeleton label="Loading projects…" rows={3} className="gap-1 px-1 pb-1" rowClassName="h-10 w-full" />
        )}
        {matches.length === 0 && loaded && (
          <p role="status" className="px-2 py-3 text-caption text-muted">
            {entries.length ? 'No project matches' : 'No projects yet'}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-hairline p-2">
        <Button size="sm" onClick={onAddProject}>
          <FolderPlus />
          Add project
        </Button>
        {entries.length > 0 && (
          <Button size="sm" onClick={onNewRoutine}>
            <Clock />
            New routine
          </Button>
        )}
        <Button size="sm" className="ml-auto text-muted" onClick={onAllRoutines}>
          All routines
          <ChevronDown className="-rotate-90" />
        </Button>
      </div>
      <KeyHints />
    </Combobox.Root>
  );
}
