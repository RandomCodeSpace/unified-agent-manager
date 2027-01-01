// The list of threads, as the sidebar, the rail and Search show it: `threadItem` makes the rows, and here is what a
// person can do with one. A press, the menu, the tip and a new name read the thread only when somebody asks.

import { Rows, Translation, type RowItem, type RowSection, type RowsControl, type RowsProps } from '@nodaic/ui';
import { Pin, Sparkles } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { type CustomModel, type Doing, type Project, type SessionSummary } from '../../api';
import { useDrafts } from '../../lib/useDrafts';
import { useStore } from '../../lib/page';
import { useRowList } from '../../lib/rowLists';
import { childParts, type threadTree, type ThreadBranch } from '../../lib/tasks';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { menuData, pressOf } from '../ui/actions';
import { ThreadTip } from '../ui/late';
import { isLost, rowMaker, type WideList } from './items';

/** For a list that is not on screen: what the threads do now draws nothing there. */
export const NO_DOING: Readonly<Record<string, Doing>> = {};

export interface ThreadRowsData {
  sections: ReturnType<typeof threadTree>;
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
  /** Without it no card closes, and none counts its settled threads: a result of a search is only a part of them. */
  cards?: {
    closed: (id: string) => boolean;
    /** How many settled threads each thread started (lib/tasks.ts settledChildren): a card counts them as done. */
    settled?: ReadonlyMap<string, number>;
  };
}

/** The sections of a list: the pinned threads in a tray, then the others. A thread that started others is a card with them. */
export function useThreadSections({
  sections: { pinned, others },
  projectOf,
  doing,
  customModels,
  current,
  title = '',
  wide,
  settles,
  cards,
}: ThreadRowsData): readonly RowSection[] {
  const drafts = useDrafts();
  const [make] = useState(rowMaker);
  return useMemo(() => {
    const item = (s: SessionSummary, more?: Parameters<typeof make>[1]) =>
      make(s, {
        project: projectOf.get(s.project_id),
        doing: doing[s.id],
        draft: s.id !== current && s.stage !== 'archived' && drafts.has(s.id),
        customModels,
        settles,
        columns: wide?.columns,
        // Only the words of a request depend on the room and on the code that reads it.
        fits: wide && (s.ask ? wide.fits : 0),
        asked: s.ask && wide?.asked,
        ...more,
      });
    const branch = ({ thread, children }: ThreadBranch): RowItem => {
      if (!children.length) return item(thread);
      return item(thread, {
        children: children.map((c) => item(c, { child: true, foreign: c.project_id !== thread.project_id })),
        parts: cards && childParts(children, cards.settled?.get(thread.id)),
        closed: cards?.closed(thread.id),
      });
    };
    const list: RowSection[] = [];
    if (pinned.length)
      list.push({ id: 'pinned', title: 'Pinned', icon: <Pin />, look: 'tray', rows: pinned.map(branch) });
    list.push({ id: 'threads', title, rows: others.map(branch) });
    return list;
  }, [make, pinned, others, projectOf, doing, customModels, current, title, wide, settles, cards, drafts]);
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
      onOpen: a.select,
      actions: (id: string) => menuData(items(id), 'settle'),
      onAction: (action: string, id: string) => {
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

/** The name of a card, and of the button that opens and closes it. */
const WORDS = { rowsIn: (title: string) => `Child threads of ${title}` };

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
  const press = useThreadPress(control ?? own, projectOf, customModels, onButton);
  const given = { ...press, ...list, wide, control: control ?? own, ref: view };
  return (
    <Translation words={WORDS}>
      {question ? <Rows cards {...given} {...question} /> : <Rows cards {...given} />}
    </Translation>
  );
}
