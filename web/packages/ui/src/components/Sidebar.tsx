import { InfoTip, type RowsControl } from '@nodaic/ui';
import { FolderPlus } from 'lucide-react';
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import { type CustomModel } from '../api';
import { usePage } from '../lib/page';
import { useVisit } from '../lib/visit';
import { Skeleton } from './common/primitives';
import { SearchButton, type WorkspaceActions } from './sidebar/controls';
import { ListFoot, ListHead, Tally } from './sidebar/parts';
import { ThreadRows } from './sidebar/threadRows';
import { useThreadList } from './sidebar/useThreadList';
import { Button } from './ui/button';

/**
 * The Threads beside the main pane: the header's controls, the list with Settled under it, and the footer. The list
 * itself is Nodaic's `Rows` (sidebar/threadRows.tsx). On Home the same list has the full width (components/Home.tsx).
 */
export const Sidebar = memo(function Sidebar({
  actions,
  version,
  customModels,
}: {
  actions: WorkspaceActions;
  version?: string;
  /** Settings' custom models. */
  customModels: readonly CustomModel[];
}) {
  // False until the first snapshot: the list is a skeleton, never "No projects yet".
  const loaded = usePage((s) => s.loaded);
  const { sidebarOpen: shown, only, filter } = actions;
  // The selected Thread stays in place behind the Settings dialog.
  const current = usePage((s) => s.selectedId) ?? undefined;
  const { projects, projectOf, chosen, settled, tree, sections, scope, cards, foldCard } = useThreadList({
    filter,
    only,
    shown,
    current,
    customModels,
  });

  // A Thread that is chosen from outside opens its card once, without undoing a manual collapse while reading it.
  const parentId = [...tree.pinned, ...tree.others].find(({ children }) => children.some((c) => c.id === current))
    ?.thread.id;
  const reveal = parentId && `${scope}:${parentId}:${current}`;
  const revealed = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (reveal === revealed.current) return;
    revealed.current = reveal;
    if (parentId && cards.closed(parentId)) foldCard(parentId);
  }, [reveal, parentId, cards, foldCard]);
  // Its row comes into view when the choice changes and when the list comes back on screen.
  const visit = useVisit();
  const control = useRef<RowsControl>(null);
  useLayoutEffect(() => {
    if (!current || !shown || !loaded) return;
    // After this change of the page and before its picture.
    queueMicrotask(() => control.current?.goTo(current));
  }, [current, shown, loaded, visit]);

  // Only the page's first part of the list: a skeleton before the first snapshot, or the invitation without a Project.
  let body: ReactNode;
  if (!loaded) {
    body = <Skeleton label="Loading threads…" rows={8} size="row" className="gap-px px-2 pt-1" />;
  } else if (!projects.length) {
    body = (
      <div className="flex flex-col items-start gap-3 px-4 pt-6">
        <p className="flex items-center gap-1 text-ui text-muted">
          No projects yet.
          <InfoTip label="projects">A project is a folder on this host.</InfoTip>
        </p>
        <Button variant="secondary" size="sm" onClick={actions.onAddProject}>
          <FolderPlus />
          Add project
        </Button>
      </div>
    );
  } else {
    body = (
      <ThreadRows
        label="Unsettled threads"
        className="min-h-0 flex-1"
        sections={sections}
        projectOf={projectOf}
        customModels={customModels}
        current={current}
        control={control}
        onFold={foldCard}
        memory="threads"
        place="threads"
        empty="No active threads."
      />
    );
  }

  return (
    // Isolated, what stands above the list is drawn on the sidebar's background, with letters as sharp as the list's.
    <nav aria-label="Threads" className="isolate flex h-full min-h-0 flex-col bg-rail text-body">
      <ListHead actions={actions} search={<SearchButton actions={actions} project={chosen} />} />
      <Tally actions={actions} />
      <div className="flex min-h-0 flex-1 flex-col" aria-busy={!loaded || undefined}>
        {body}
      </div>
      <ListFoot
        actions={actions}
        settled={settled}
        projectOf={projectOf}
        chosen={chosen}
        current={current}
        version={version}
      />
    </nav>
  );
});
