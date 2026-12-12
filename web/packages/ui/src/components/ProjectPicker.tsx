import { Autocomplete } from '@base-ui/react/autocomplete';
import { Combobox } from '@base-ui/react/combobox';
import { Check, ChevronDown, Clock, Layers, FolderPlus, Search, Settings, X } from 'lucide-react';
import { useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Project, SessionSummary } from '../api';
import { cn } from '../lib/cn';
import { filteredProject, newTaskProject, searchProjects } from '../lib/tasks';
import { HostMark, ProjectBadge, Skeleton, useApp } from './common';
import { Key } from './InlinePicker';
import { Button, buttonVariants, iconBadgeClass } from './ui/button';
import { CommandDialog } from './ui/dialog';
import { itemClass, labelClass } from './ui/menu';
import { Popover } from './ui/popover';
import { Tip } from './ui/tooltip';

/**
 * The Project lists a search box drives (T3 Code): the sidebar's filter dropdown and the
 * New task palette, on Base UI's Autocomplete and Combobox (inline). The box keeps focus; the
 * highlight is virtual (`aria-activedescendant`), arrows move it, Enter picks it, Esc closes
 * the surface and a pointer over a row takes it.
 */

const inputClass = 'h-8 min-w-0 flex-1 bg-transparent text-ui text-ink outline-none placeholder:text-muted';

/* ---------- Sidebar filter ---------- */

/**
 * The header's Project filter shows the selected project's badge or a layers glyph, plus
 * the number of configured projects. The built-in No Project workspace stays selectable.
 * It opens a searchable list with All projects first; each Project row
 * carries a gear that opens Edit project once the list has closed, so focus returns to the button,
 * and a link to the Project's page on the web when the server knows its address (`web_url`).
 */
export function ProjectFilterPicker({
  projects,
  filter,
  onFilter,
  onEdit,
  onRoutines,
  side = 'bottom',
}: Readonly<{
  projects: Project[];
  filter: string | null;
  onFilter: (id: string | null) => void;
  onEdit: (p: Project) => void;
  onRoutines?: (p: Project) => void;
  /** Where the list opens: below the sidebar header's icon, or right of the collapsed rail's. */ side?:
    | 'bottom'
    | 'right';
}>) {
  const chosen = filteredProject(projects, filter);
  const count = projects.filter((project) => !project.scratch).length;
  const description = `${count} ${count === 1 ? 'project' : 'projects'}`;
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Routines or Edit, run once the list has closed so focus lands back on the button.
  const after = useRef<(() => void) | null>(null);
  const later = (run: () => void) => {
    after.current = run;
    setOpen(false);
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(o) => {
        if (o) return;
        const run = after.current;
        after.current = null;
        run?.();
      }}
    >
      <Tip
        side={side === 'right' ? 'right' : undefined}
        label={
          chosen ? (
            <>
              Project filter<span className="block text-on-primary/70">{chosen.name}</span>
            </>
          ) : (
            'All projects'
          )
        }
      >
        <Popover.Trigger
          render={
            <Button
              size="icon"
              aria-label={chosen ? `Project filter: ${chosen.name}` : 'Project filter: all projects'}
              aria-description={description}
              className="text-muted"
            />
          }
        >
          {chosen ? <ProjectBadge badge={chosen.badge} /> : <Layers />}
          <span aria-hidden="true" className={cn(iconBadgeClass, 'bg-muted', side === 'right' && '-top-2.5')}>
            {count}
          </span>
        </Popover.Trigger>
      </Tip>
      {/* Wider than the Routines picker's list: each row also carries its Routines, web link and Edit buttons. */}
      <Popover.Content
        aria-label="Project filter"
        side={side}
        align="start"
        sideOffset={side === 'right' ? 8 : 4}
        initialFocus={input}
        className="w-88 max-w-(--available-width) gap-0 p-1"
      >
        <FilterList
          projects={projects}
          filter={chosen?.id ?? null}
          input={input}
          onPick={(id) => {
            onFilter(id);
            setOpen(false);
          }}
          onEdit={(p) => later(() => onEdit(p))}
          onRoutines={onRoutines && ((p) => later(() => onRoutines(p)))}
        />
      </Popover.Content>
    </Popover.Root>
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
        <span className="min-w-0 truncate max-[480px]:hidden">{name}</span>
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

/** A row of the list: a Project, or All projects (`id` null). */
interface FilterRow {
  id: string | null;
  label: string;
  project?: Project;
  icon?: ReactNode;
}

/** A row on screen, with what picking it and its buttons do. */
interface ShownRow extends FilterRow {
  key: string;
  current: boolean;
  pick: () => void;
  onEdit?: () => void;
  onRoutines?: () => void;
}

/**
 * The searchable Project list, headed by All projects. The sidebar filter gives each
 * Project its Routines, web link and gear buttons.
 */
function FilterList({
  projects,
  filter,
  input,
  onPick,
  onEdit,
  onRoutines,
}: Readonly<{
  projects: Project[];
  filter: string | null;
  input: RefObject<HTMLInputElement | null>;
  onPick: (id: string | null) => void;
  onEdit?: (p: Project) => void;
  onRoutines?: (p: Project) => void;
}>) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLocaleLowerCase();
  const rows = useMemo(
    (): ShownRow[] => [
      // All projects heads the list unless a search is on.
      ...(!q
        ? [
            {
              id: null,
              key: 'all',
              label: 'All projects',
              icon: <Layers />,
              current: filter === null,
              pick: () => onPick(null),
            },
          ]
        : []),
      ...searchProjects(projects, query).map((p) => ({
        id: p.id,
        key: p.id,
        label: p.name,
        project: p,
        current: p.id === filter,
        pick: () => onPick(p.id),
        onEdit: onEdit && (() => onEdit(p)),
        onRoutines: onRoutines && (() => onRoutines(p)),
      })),
    ],
    [q, query, projects, filter, onPick, onEdit, onRoutines],
  );
  const renderRow = (row: ShownRow) => {
    const p = row.project;
    return (
      // The row holds the option (the Project, named by it alone) and, beside it, its buttons. The option is reached through the search box (`aria-activedescendant`), never focused itself.
      <div
        key={row.key}
        role="none"
        className={cn(
          itemClass,
          'pr-1 has-data-highlighted:bg-fill has-data-highlighted:text-ink has-data-highlighted:[&_svg]:text-ink',
          row.current && 'text-ink',
        )}
      >
        <Autocomplete.Item
          value={row.key}
          aria-current={row.current || undefined}
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch outline-hidden"
          onClick={row.pick}
        >
          {p ? <ProjectBadge badge={p.badge} /> : row.icon}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{row.label}</span>
          </span>
          {row.current && <Check aria-hidden="true" strokeWidth={2.5} className="!size-3.5 !text-accent" />}
        </Autocomplete.Item>
        {p && row.onRoutines && (
          <Tip label="Routines">
            <Button
              size="icon-sm"
              aria-label={`Routines of ${p.name}`}
              className="text-muted"
              onClick={(e) => {
                e.stopPropagation();
                row.onRoutines!();
              }}
            >
              <Clock />
            </Button>
          </Tip>
        )}
        {p?.web_url && row.onEdit && (
          <Tip label="Open on the web">
            <a
              href={p.web_url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${p.name} on the web`}
              className={buttonVariants({ size: 'icon-sm', className: 'text-muted' })}
              onClick={(e) => e.stopPropagation()}
            >
              <HostMark href={p.web_url} />
            </a>
          </Tip>
        )}
        {p && row.onEdit && (
          <Button
            size="icon-sm"
            aria-label={`Edit ${p.name}`}
            className="text-muted"
            onClick={(e) => {
              e.stopPropagation();
              row.onEdit!();
            }}
          >
            <Settings />
          </Button>
        )}
      </div>
    );
  };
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
        {rows.map(renderRow)}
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
 * the palette has closed, and its composer keeps the focus. A search that matches nothing offers Add project.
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
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  sessions: SessionSummary[];
  selectedId: string | null;
  filter: string | null;
  onPick: (projectId: string) => void;
  onAddProject: () => void;
}>) {
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<PaletteEntry | null>(null);
  const adding = useRef(false);
  // Read by Base UI when the popup unmounts; a pick leaves focus to the draft's composer.
  const leaveFocus = useRef(false);
  const entries: PaletteEntry[] = projects.map((project) => ({ key: project.id, project }));
  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => {
        if (o) leaveFocus.current = false;
        onOpenChange(o);
      }}
      onClosed={() => {
        const entry = pending.current;
        pending.current = null;
        if (entry) onPick(entry.project.id);
        if (adding.current) onAddProject();
        adding.current = false;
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
        onPick={(entry) => {
          pending.current = entry;
          leaveFocus.current = true;
          onOpenChange(false);
        }}
        onAddProject={() => {
          adding.current = true;
          leaveFocus.current = true;
          onOpenChange(false);
        }}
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
}: Readonly<{
  entries: PaletteEntry[];
  start: string | undefined;
  input: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onPick: (entry: PaletteEntry) => void;
  onAddProject: () => void;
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
        'gap-2.5 px-2.5 py-1.5 text-left [contain-intrinsic-size:auto_42px] [content-visibility:auto]',
      )}
      onClick={() => onPick(e)}
    >
      <ProjectBadge badge={e.project.badge} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ink">{e.project.name}</span>
        <span className="truncate text-meta text-muted" title={e.project.dir}>
          {e.project.dir}
        </span>
      </span>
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
      <div className="flex items-center gap-1 px-2 py-1.5">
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
          Projects
        </p>
        <Combobox.List aria-labelledby={`${id}-label`}>{matches.map(option)}</Combobox.List>
        {matches.length === 0 && !loaded && (
          <Skeleton label="Loading projects…" rows={3} className="gap-1 px-1 pb-1" rowClassName="h-10 w-full" />
        )}
        {matches.length === 0 && loaded && (
          <div className="flex flex-col items-start gap-2 px-2 py-3">
            <p role="status" className="text-caption text-muted">
              No project matches
            </p>
            <Button variant="secondary" size="sm" onClick={onAddProject}>
              <FolderPlus />
              Add project
            </Button>
          </div>
        )}
      </div>
      {/* Keys mean nothing on a touch screen. */}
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
    </Combobox.Root>
  );
}
