// The list of threads, as the sidebar, the rail and Search show it: `threadItem` makes the rows, and here is what a
// person can do with one. A press, the menu, the tip and a new name read the thread only when somebody asks.

import { Rows, type RowItem, type RowSection, type RowsControl, type RowsProps } from '@nodaic/ui';
import { Pin, Sparkles, X } from 'lucide-react';
import { useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { type CustomModel, type Doing, type Project, type SessionSummary } from '../../api';
import { useHeldOrder, useListUse } from '../../lib/listUse';
import { projectOfDraft } from '../../lib/drafts';
import { useDrafts } from '../../lib/useDrafts';
import { openRow, placeOfRow } from '../../lib/draftRows';
import { useStore } from '../../lib/page';
import { plural } from '../../lib/plural';
import { useRowList, useShowPinned } from '../../lib/rowLists';
import { PaneContext } from '../../lib/shownPane';
import { childParts, isWorkingThread, needsYouNow, type threadGroups, type ThreadGroup } from '../../lib/tasks';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { menuData, pressOf } from '../ui/actions';
import { ThreadTip } from '../ui/late';
import { GroupMark } from './group';
import { draftItem, isLost, rowMaker, type WideList } from './items';

/** For a list that is not on screen: what the threads do now draws nothing there. */
export const NO_DOING: Readonly<Record<string, Doing>> = {};

export interface ThreadRowsData {
  sections: ReturnType<typeof threadGroups>;
  projectOf: ReadonlyMap<string, Project>;
  doing: Readonly<Record<string, Doing>>;
  customModels?: readonly CustomModel[];
  /** The thread that is open: its message field shows what is typed. */
  current?: string;
  /** A heading above the threads that are not pinned. */
  title?: string;
  /** What each row says beside or below its name, on a page that is the list itself. */
  wide?: WideList;
  /** Only what can settle, each with the reason. */
  settles?: boolean;
  /** Results of a search stay open. */
  cards?: { closed: (id: string) => boolean };
  /** The drafts of new threads stand above the threads: those of one project, or of all. */
  fresh?: string | true;
}

/** A section heading is separate from the thread rows. Every member keeps its own actions and status. */
export function groupSections(
  { pinned, others }: { pinned: readonly ThreadGroup[]; others: readonly ThreadGroup[] },
  item: (s: SessionSummary, member?: boolean) => RowItem,
  closed?: (id: string) => boolean,
  title = '',
  fresh: RowItem[] = [],
): RowSection[] {
  const sections: RowSection[] = [];
  const add = (groups: readonly ThreadGroup[], pin: boolean) => {
    const singles = pin ? 'pinned' : 'threads';
    let rows: RowItem[] | undefined;
    let first = true;
    for (const { id, title: name, members } of groups) {
      if (closed && id && name) {
        const needs = members.filter(needsYouNow).length;
        const working = members.filter(isWorkingThread).length;
        const state = needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : working ? `${working} working` : '';
        sections.push({
          id,
          title: name,
          count: state || plural(members.length, 'thread'),
          icon: <GroupMark {...{ id, name }} pinned={pin} tone={needs ? 'attention' : working ? 'work' : undefined} />,
          // Its threads are in one card (index.css), each with a short row.
          look: 'tray',
          folds: true,
          open: !closed(id),
          rows: members.map((member) => item(member, true)),
        });
        rows = undefined;
      } else {
        if (!rows) {
          rows = [];
          sections.push({
            id: first ? singles : `${singles}:${members[0].id}`,
            title: pin ? 'Pinned' : first ? title : '',
            ...(pin && { icon: <Pin />, look: 'tray' }),
            rows,
          });
          first = false;
        }
        for (const member of members) rows.push(item(member));
      }
    }
  };
  add(pinned, true);
  if (fresh.length) sections.push({ id: 'drafts', title: '', rows: fresh });
  add(others, false);
  return sections;
}

/** What a person can do with the draft of a new thread. */
const OF_DRAFT = [{ value: 'discard', label: 'Discard draft', icon: <X />, inRow: true }];

/** A group, or a thread on its own. */
const keyOf = ({ id, members }: ThreadGroup) => id ?? members[0].id;

export function useThreadSections({
  sections,
  projectOf,
  doing,
  customModels,
  current,
  title = '',
  wide,
  settles,
  cards,
  fresh,
}: ThreadRowsData): readonly RowSection[] {
  const drafts = useDrafts();
  // The message box on the screen shows its own draft. Under another page it is out of sight.
  const { newTask, openPage } = useContext(PaneContext);
  const place = openPage && openPage !== 'settings' ? undefined : newTask?.place;
  const [make] = useState(rowMaker);
  const pinned = useHeldOrder(sections.pinned, keyOf);
  const others = useHeldOrder(sections.others, keyOf);
  return useMemo(() => {
    const item = (s: SessionSummary, member?: boolean) =>
      make(s, {
        project: projectOf.get(s.project_id),
        doing: doing[s.id],
        draft: (s.id !== current && s.stage !== 'archived' && drafts.words(s.id)) || undefined,
        customModels,
        settles,
        member,
        columns: wide?.columns,
        // Only the words of a request depend on the room and on the code that reads it.
        fits: wide && (s.ask ? wide.fits : 0),
        asked: s.ask && wide?.asked,
      });
    const news = (fresh ? drafts.fresh() : []).flatMap((d) => {
      const project = projectOf.get(projectOfDraft(d.place));
      return project && d.place !== place && (fresh === true || fresh === project.id) ? [draftItem(d, project)] : [];
    });
    return groupSections({ pinned, others }, item, cards?.closed, title, news);
  }, [
    fresh,
    place,
    make,
    pinned,
    others,
    projectOf,
    doing,
    customModels,
    current,
    title,
    wide,
    settles,
    cards,
    drafts,
  ]);
}

/** What a person can do with a thread in a list. */
function useThreadPress(
  control: RefObject<RowsControl | null>,
  projectOf: ReadonlyMap<string, Project>,
  customModels?: readonly CustomModel[],
  onButton?: (value: string, id: string) => boolean,
) {
  const a = useTaskActions();
  const store = useStore();
  return useMemo(() => {
    const find = (id: string) => store.shown().sessions.find((s) => s.id === id);
    const items = (id: string) => {
      const s = find(id);
      return s ? taskMenuItems(s, a, 'row') : [];
    };
    return {
      onOpen: (id: string) => openRow(a, id),
      actions: (id: string) => (placeOfRow(id) === undefined ? menuData(items(id), 'settle') : OF_DRAFT),
      onAction: (action: string, id: string) => {
        const place = placeOfRow(id);
        if (place !== undefined) return a.discardDraft?.(place);
        if (onButton?.(action, id)) return;
        if (action === 'rename') control.current?.rename(id);
        else pressOf(items(id), action)?.();
      },
      tipOf: (id: string) => {
        const { sessions } = store.shown();
        const s = sessions.find((row) => row.id === id);
        if (!s || isLost(s)) return undefined;
        const kids = sessions.filter((row) => row.spawned_by === s.id);
        const settledKids = kids.filter((row) => row.stage === 'settled').length;
        const activeKids = kids.filter((row) => (row.stage ?? 'active') === 'active');
        const parts = activeKids.length || settledKids ? childParts(activeKids, settledKids) : undefined;
        return <ThreadTip of={[s, projectOf.get(s.project_id), customModels, parts]} />;
      },
      rename: {
        label: 'Thread name',
        can: (id: string) => {
          const s = find(id);
          return !!s && canRename(s, a);
        },
        onRename: (name: string, id: string) => void a.rename(id, name),
        suggest: (id: string) => {
          const s = find(id);
          return s && a.regenerateTitle
            ? {
                label: 'Suggest a title',
                icon: <Sparkles />,
                disabled: !!s.title_pending || !!a.titling?.[id],
                reason: 'A title is being written',
                // The title is made in the background: the row shows it when it is there, and a line says how it ended.
                run: () => a.regenerateTitle!(id),
              }
            : undefined;
        },
      },
    };
  }, [a, store, control, projectOf, customModels, onButton]);
}

type ThreadRowsProps = Readonly<
  {
    label: string;
    projectOf: ReadonlyMap<string, Project>;
    customModels?: readonly CustomModel[];
    control?: RefObject<RowsControl | null>;
    /** A press on a button beside a row, or null for one that the menu of the row has too. */
    onButton?: (value: string, id: string) => boolean;
    /** A question that is open in the row of its thread. */
    question?: { contentOf: (id: string) => ReactNode; opened: string | null; onOpenedChange: () => void };
    /** The place that this list has in common with another one (lib/rowLists.ts). */
    place?: string;
  } & Pick<
    RowsProps,
    'current' | 'fits' | 'onFold' | 'className' | 'empty' | 'memory' | 'onOpen' | 'wide' | 'buttonsOf' | 'marks'
  > &
    ({ sections: readonly RowSection[]; rows?: undefined } | { rows: readonly RowItem[]; sections?: undefined })
>;

/** A list of Threads with what a person can do with each. `onOpen`: in place of opening the Thread. */
export function ThreadRows({
  projectOf,
  customModels,
  control,
  onButton,
  question,
  place,
  wide,
  ...list
}: ThreadRowsProps) {
  const own = useRef<RowsControl>(null);
  const view = useRef<HTMLDivElement>(null);
  useRowList(control ?? own, view, place);
  useListUse(view);
  useShowPinned({ control: control ?? own, view }, list.sections);
  const press = useThreadPress(control ?? own, projectOf, customModels, onButton);
  const given = { ...press, ...list, wide, control: control ?? own, ref: view };
  return question ? <Rows {...given} {...question} /> : <Rows {...given} />;
}
