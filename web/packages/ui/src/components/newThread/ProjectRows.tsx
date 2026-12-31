import { Heading, Kbd, Row, RowList, SearchInput } from '@nodaic/ui';
import { Check, FolderPlus, PencilLine } from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useId, useMemo, useState, useSyncExternalStore } from 'react';
import type { Project } from '../../api';
import { knownDrafts, watchDrafts } from '../../lib/drafts';
import { keysTaken } from '../../lib/overlays';
import { byLastUse, searchProjects } from '../../lib/tasks';
import { ProjectBadge } from '../common';
import { TaskList } from '../taskActions';

/** Up to so many projects all show; of more, the ones that were used last do. */
const ALL_UP_TO = 10;
const FEW = 8;
const DIGIT = /^Digit([1-9])$/;

/** The projects under the field of a new thread: a press, or Alt+1 to Alt+9, changes the project, and the text stays. */
export function ProjectRows({
  projects,
  chosen,
  onPick,
  onAdd,
  folders,
}: Readonly<{
  projects: readonly Project[];
  chosen: string;
  onPick: (id: string) => void;
  onAdd: () => void;
  /** Says each folder beside the name, where there is room. */
  folders: boolean;
}>) {
  const title = useId();
  const { sessions } = useContext(TaskList);
  const drafts = useSyncExternalStore(watchDrafts, knownDrafts);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const many = projects.length > ALL_UP_TO;
  // The order of the moment that the page opened: no row moves while a thread works.
  const [order] = useState(() => new Map(byLastUse(projects, sessions).map((p, i) => [p.id, i])));
  const sorted = useMemo(
    () => (many ? [...projects].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)) : projects),
    [projects, many, order],
  );
  const found = query.trim() ? searchProjects([...sorted], query) : sorted;
  const shown = many && !all && !query.trim() ? found.slice(0, FEW) : found;
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const digit = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey ? DIGIT.exec(e.code)?.[1] : undefined;
    const hit = digit && sorted[Number(digit) - 1];
    if (!hit || e.defaultPrevented || keysTaken()) return;
    e.preventDefault();
    onPick(hit.id);
  });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey(e);
    document.addEventListener('keydown', listen);
    return () => document.removeEventListener('keydown', listen);
  }, []);
  return (
    <section aria-labelledby={title} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-8 items-center gap-3">
        <Heading level={2} size="s" id={title}>
          Project
        </Heading>
        {many && (
          <SearchInput
            label="Find a project"
            placeholder="Find a project"
            className="w-60 min-w-0"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>
      <RowList label="Projects">
        {shown.map((p) => {
          const place = sorted.indexOf(p) + 1;
          const on = p.id === chosen;
          const waits = !on && drafts.hasNew(p.id);
          return (
            <Row
              key={p.id}
              data-project={p.id}
              mark={<ProjectBadge badge={p.badge} />}
              detail={folders && !p.scratch ? <span title={p.dir}>{p.dir}</span> : undefined}
              detailPlace="beside"
              chosen={on}
              chosenAs="pressed"
              onClick={() => onPick(p.id)}
              end={
                <>
                  {waits && (
                    <span className="flex items-center gap-1">
                      <PencilLine aria-hidden="true" className="size-3.5" />
                      Draft
                    </span>
                  )}
                  {on && <Check aria-hidden="true" className="size-4 text-accent" />}
                  {place < 10 && (
                    <span className="contents pointer-coarse:hidden">
                      <Kbd quiet>Alt+{place}</Kbd>
                    </span>
                  )}
                </>
              }
            >
              {p.name}
            </Row>
          );
        })}
        {shown.length < found.length && (
          <Row look="quiet" onClick={() => setAll(true)}>
            {found.length - shown.length} more
          </Row>
        )}
        {!found.length && <Row look="quiet">No project matches</Row>}
        <Row mark={<FolderPlus aria-hidden="true" />} onClick={onAdd}>
          Add a project…
        </Row>
      </RowList>
    </section>
  );
}
