// How a page of Settings keeps what is typed, and how each of its rows says what became of its change.
import type { Setting } from '@nodaic/ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useApi } from '../../ApiContext';
import { DEFAULT_BRANCH_PREFIX, describeError, type Settings, type SettingsPatch } from '../../api';
import { gitLabSaved } from '../../lib/gitlabMemory';
import { moved } from '../../lib/moved';
import { useApp } from '../common/primitives';

type Answer = NonNullable<ComponentProps<typeof Setting>['answer']>;

/** How a change ends in its row. */
interface End {
  /** What the row says while it waits, and after it. Without `done`, the row says nothing more. */
  doing?: string;
  done?: string | false;
  undo?: () => void;
}

export interface Rows {
  /** What the row `id` says about its last change. */
  answerOf: (id: string) => Answer | null;
  /** The change of the row `id` is on its way. */
  waits: (id: string) => boolean;
  /** Does `work` for the row `id`, which says how it went. False when it was refused; "Try again" does it once more. */
  run: (id: string, work: () => Promise<unknown>, end?: End) => Promise<boolean>;
  /**
   * Saves a change of the settings. The page shows it at once and takes it back if the service refuses it. `form`: a
   * form that stays until it is saved, so the page shows only what the service stored, and there is no Undo.
   */
  save: (id: string, patch: SettingsPatch, form?: boolean) => Promise<boolean>;
  /** Saves `patch` as what takes the last change back: after it, the row says nothing more. */
  takeBack: (id: string, patch: SettingsPatch) => Promise<boolean>;
}

const nothing = () => Promise.resolve(false);
const RowsContext = createContext<Rows>({
  answerOf: () => null,
  waits: () => false,
  run: nothing,
  save: nothing,
  takeBack: nothing,
});
export const useRows = () => useContext(RowsContext);

/** The kept state, and who shows some of it. */
const newKept = (kept = new Map<string, unknown>()) => ({ kept, shows: new Set<() => void>() });
const KeptContext = createContext(newKept());

/**
 * State that this window keeps while the page is closed: what is typed and not saved, by the setting. Never for a key, a
 * token or a passphrase. All that use one `name` have the same state.
 */
export function useKept<T>(name: string, first: T): [T, (next: T | ((now: T) => T)) => void] {
  const { kept, shows } = useContext(KeptContext);
  const [start] = useState(first);
  const read = useCallback(() => (kept.has(name) ? (kept.get(name) as T) : start), [kept, name, start]);
  const value = useSyncExternalStore(
    useCallback(
      (show) => {
        shows.add(show);
        return () => shows.delete(show);
      },
      [shows],
    ),
    read,
  );
  const keep = useCallback(
    (next: T | ((now: T) => T)) => {
      const to = next instanceof Function ? next(read()) : next;
      if (to === start) kept.delete(name);
      else kept.set(name, to);
      for (const show of shows) show();
    },
    [kept, name, read, shows, start],
  );
  return [value, keep];
}

/** The names of a list, with those that a person removed at their old places: there they offer "Undo" for a moment. */
export function useLeft(names: readonly string[]) {
  const [left, setLeft] = useState<{ name: string; at: number }[]>([]);
  const rows = [...names];
  for (const { name, at } of left) if (!names.includes(name)) rows.splice(at, 0, name);
  const forget = (name: string) => setLeft((was) => was.filter((one) => one.name !== name));
  return {
    rows,
    leave: (name: string) => setLeft((was) => [...was, { name, at: rows.indexOf(name) }]),
    /** What `ListItem` says in the place of a row that is gone. */
    leftOf: (name: string, undo: () => void) =>
      names.includes(name) ? null : { text: 'Removed', onUndo: undo, onEnd: () => forget(name) },
    forget,
  };
}

/** What a setting is while the service leaves it out, where that is not off or empty. */
const LEFT_OUT: Partial<Settings> = {
  suggest_replies: true,
  suggest_settle: true,
  failure_retry: true,
  resume_turns: 'allow_all',
  branch_prefix: DEFAULT_BRANCH_PREFIX,
};

/** The change that puts back what `patch` changes, or null where the service has no way back to "never set". */
function backTo(settings: Settings, patch: SettingsPatch): SettingsPatch | null {
  const back: Record<string, unknown> = {};
  for (const [key, next] of Object.entries(patch)) {
    const was = settings[key as keyof Settings] ?? LEFT_OUT[key as keyof Settings];
    if (key === 'task_defaults' && !was) return null;
    if (key === 'hidden_models' || key === 'title_model') {
      // The service changes only the providers that are named.
      const before = (was ?? {}) as Record<string, unknown>;
      back[key] = Object.fromEntries(
        Object.keys(next as object).map((name) => [name, before[name] ?? (key === 'title_model' ? '' : [])]),
      );
    } else if (was !== undefined) back[key] = was;
    else if (typeof next === 'boolean') back[key] = false;
    else if (typeof next === 'string') back[key] = '';
    else back[key] = Array.isArray(next) ? [] : next && typeof next === 'object' ? {} : null;
  }
  return back;
}

/** A change of a row: what the settings that it names were then, and what they become. */
interface Change {
  from: SettingsPatch | null;
  to: SettingsPatch;
}

/** What the change makes of the settings `now`. */
const made = (now: Settings, { from, to }: Change): SettingsPatch => {
  const [has, had] = [now, from ?? {}] as Record<string, unknown>[];
  return Object.fromEntries(Object.entries(to).map(([key, next]) => [key, moved(has![key], had![key], next)]));
};

/** The settings as they are saved: one change after the other, each shown at the press. */
function usePatch() {
  const api = useApi();
  const { settings, dispatch, refreshMeta } = useApp();
  /** What the service has, and the changes on their way to it. */
  const stored = useRef(settings);
  const waiting = useRef<Change[]>([]);
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!waiting.current.length) stored.current = settings;
  }, [settings]);
  return useCallback(
    async (change: Change, form = false) => {
      const show = () =>
        dispatch({
          type: 'settings',
          settings: waiting.current.reduce((now, one) => ({ ...now, ...made(now, one) }) as Settings, stored.current),
        });
      const shown: Change = form ? { from: null, to: {} } : change;
      waiting.current.push(shown);
      show();
      const sent = turn.current.then(() => api.updateWebSettings(form ? change.to : made(stored.current, change)));
      turn.current = sent.catch(() => {});
      try {
        stored.current = await sent;
        if (change.to.gitlab_hosts) gitLabSaved();
        // These change a provider's cheapest_model and utility_note, which only the service computes.
        if (change.to.hidden_models || change.to.title_model) refreshMeta();
      } finally {
        waiting.current = waiting.current.filter((one) => one !== shown);
        show();
      }
    },
    [api, dispatch, refreshMeta],
  );
}

/** The rows of the open `page`. Another page starts with rows that say nothing. */
export function SettingsRows({
  page,
  kept,
  children,
}: Readonly<{ page: string | null; kept: Map<string, unknown>; children: ReactNode }>) {
  const { settings } = useApp();
  const patchSettings = usePatch();
  const [said, setSaid] = useState<{ page: string | null; answers: Record<string, Answer | undefined> }>({
    page,
    answers: {},
  });
  if (said.page !== page) setSaid({ page, answers: {} });
  const now = useRef(settings);
  useEffect(() => {
    now.current = settings;
  });
  const rows = useMemo((): Omit<Rows, 'answerOf' | 'waits'> => {
    const last: Record<string, unknown> = {};
    const run: Rows['run'] = async (id, work, end = {}) => {
      const mine = {};
      last[id] = mine;
      // Two quick presses are two changes: the row tells about the last one.
      const say = (answer?: Answer) =>
        last[id] === mine &&
        setSaid((was) => (was.page === page ? { page, answers: { ...was.answers, [id]: answer } } : was));
      say({ kind: 'saving', text: end.doing });
      try {
        await work();
        say(end.done === false ? undefined : { kind: 'saved', text: end.done, onUndo: end.undo });
        return true;
      } catch (e) {
        say({
          kind: 'refused',
          text: `${end.doing ? '' : 'Not saved. '}${describeError(e)}`,
          onRetry: () => void run(id, work, end),
        });
        return false;
      }
    };
    const undo = (id: string, change: Change) => run(id, () => patchSettings(change), { done: false });
    const takeBack: Rows['takeBack'] = (id, patch) => undo(id, { from: now.current, to: patch });
    const save: Rows['save'] = (id, patch, form = false) => {
      const from = form ? null : backTo(now.current, patch);
      return run(id, () => patchSettings({ from, to: patch }, form), {
        undo: from ? () => void undo(id, { from: patch, to: from }) : undefined,
      });
    };
    return { run, save, takeBack };
  }, [page, patchSettings]);
  const { answers } = said;
  const [store] = useState(() => newKept(kept));
  const value = useMemo(
    () => ({
      ...rows,
      answerOf: (id: string) => answers[id] ?? null,
      waits: (id: string) => answers[id]?.kind === 'saving',
    }),
    [rows, answers],
  );
  return (
    <KeptContext value={store}>
      <RowsContext value={value}>{children}</RowsContext>
    </KeptContext>
  );
}
