// The list of all threads beside the rail. Its button (rail.tsx) is on the first load, and this comes with the windows.
import { Popover } from '@nodaic/ui';
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  type Ref,
  type RefObject,
} from 'react';
import { openRow } from '../../lib/draftRows';
import { usePage } from '../../lib/page';
import { PaneContext } from '../../lib/shownPane';
import { groupTasks, sidebarTasks, threadActivity, threadGroups } from '../../lib/tasks';
import { TaskList, useTaskActions } from '../taskActions';
import { SearchInput } from '../ui/input';
import { NO_DOING, ThreadRows, useThreadSections } from './threadRows';

type GripProps = Readonly<{
  button: HTMLElement;
  /** The pointer is on it. Not for a list that a press opened: after Escape, the wait of the pointer opened it again. */
  over?: RefObject<boolean>;
  /** What the popover gives its button. */
  ref?: Ref<HTMLElement>;
  onClick?: () => void;
  onPointerDown?: (e: PointerEvent) => void;
  [attribute: string]: unknown;
}>;

/**
 * Stands for a button that is in the page already, so that it stays the same element, with its focus: what the popover
 * gives its button goes to that one.
 */
function Grip({ button, over, ref, onClick, onPointerDown, ...attributes }: GripProps) {
  useImperativeHandle(ref, () => button, [button]);
  useLayoutEffect(() => {
    for (const [name, value] of Object.entries(attributes))
      if (value === undefined) button.removeAttribute(name);
      else button.setAttribute(name, String(value));
  });
  useEffect(() => {
    if (onPointerDown) button.addEventListener('pointerdown', onPointerDown);
    if (onClick) button.addEventListener('click', onClick);
    return () => {
      if (onPointerDown) button.removeEventListener('pointerdown', onPointerDown);
      if (onClick) button.removeEventListener('click', onClick);
    };
  }, [button, onClick, onPointerDown]);
  // The pointer can rest on it since before this was here: the popover opens as if it came now.
  useEffect(() => {
    if (over?.current)
      button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', clientX: -1 }));
  }, [button, over]);
  return null;
}

/** Use the same rows as the sidebar. Only build the list while the popover is open. */
export function RailList({
  open,
  onOpenChange: setOpen,
  button,
  over,
}: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void; button: HTMLElement; over: RefObject<boolean> }>) {
  const { projects, sessions } = useContext(TaskList);
  const actions = useTaskActions();
  // In Routines, Usage and on the page of a project the rail marks no thread.
  const { openPage } = useContext(PaneContext);
  const marks = !openPage || openPage === 'settings';
  const selectedId = usePage((s) => (marks ? s.selectedId : null)) ?? undefined;
  const [query, setQuery] = useState('');
  const [pressed] = useState(open);
  const { projectOf, working } = useMemo(() => threadActivity(projects, sessions), [projects, sessions]);
  const doing = usePage((s) => (open ? s.doing : NO_DOING));
  const customModels = usePage((s) => s.settings.custom_models);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  // A search keeps the matching rows visible.
  const cards = useMemo(() => (query ? undefined : { closed: (id: string) => !!closed[id] }), [query, closed]);
  const tree = useMemo(() => {
    if (!open) return { pinned: [], others: [] };
    const { active, settled, archived } = groupTasks(sidebarTasks(projects, sessions, null, query));
    const running = new Set(working);
    active.sort((a, b) => Number(running.has(b)) - Number(running.has(a)));
    return threadGroups(
      [...active, ...settled, ...archived],
      query ? sessions.filter((s) => projectOf.has(s.project_id)) : undefined,
    );
  }, [open, projects, sessions, query, working, projectOf]);
  const sections = useThreadSections({
    sections: tree,
    projectOf,
    doing,
    customModels,
    current: selectedId,
    cards,
    fresh: open && !query ? true : undefined,
  });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
      openOnHover
      openDelay={180}
      closeDelay={220}
      side="right"
      title="All threads"
      className="w-88"
      trigger={<Grip button={button} over={pressed ? undefined : over} />}
    >
      <div className="flex flex-col gap-2">
        <SearchInput
          label="Filter threads"
          placeholder="Filter by thread or project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="shrink-0"
        />
        <ThreadRows
          label="All threads"
          fits
          className="-mx-2 max-h-[min(60dvh,36rem)]"
          sections={sections}
          projectOf={projectOf}
          customModels={customModels}
          current={selectedId}
          empty={query ? 'No matching threads.' : 'No threads yet.'}
          onFold={(id, next) => setClosed((old) => ({ ...old, [id]: !next }))}
          onOpen={(id) => {
            setOpen(false);
            setQuery('');
            openRow(actions, id);
          }}
        />
      </div>
    </Popover>
  );
}
