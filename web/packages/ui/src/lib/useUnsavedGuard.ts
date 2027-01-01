import type { OpenDetails } from '@nodaic/ui';
import { useCallback, useRef, useState } from 'react';
import { uncommittedRefusal, unsavedRefusal, type GitPending, type Uncommitted } from '../api';
import { rowAnchor } from '../components/ui/confirm';
import { codeHere } from './useThreadViews';

/**
 * A Settle or Archive the service refused over unsaved git work (`unsaved_work`): the Thread's own changes, or all its own worktree's work.
 * One that asks for another reason (a Ship, a dry run that failed) has no `pending`: the same question asks plainly, and a refusal fills it in place.
 */
export interface UnsavedTarget {
  /** The Thread. */
  id: string;
  kind: 'settle' | 'archive';
  /** Where the confirmation hangs: the sidebar row or the control that asked, read as it was activated (`rowAnchor`). */
  anchor: Element | null;
  pending: GitPending | null;
  /** The Thread ships: putting it away ends that, which nothing starts again. */
  ships: boolean;
  /** The first changed files, as the service named them. */
  paths: string[];
  /** Every file that is in no commit, new ones that `pending` does not count included; absent until the service named them. */
  uncommitted?: Uncommitted | null;
  /** Puts the Thread away anyway (`force`); without `pending`, the plain request, whose refusal fills this target in. */
  force: () => Promise<unknown>;
  /** Opens the Thread's Changes. */
  openChanges?: () => void;
}

export const SETTLE_WORDS = {
  settle: { verb: 'Settle', back: 'Reopen' },
  archive: { verb: 'Archive', back: 'Unarchive' },
} as const;

/** What the questions say when Git could not read all files that are in no commit. `some`: it read a part of them. */
export const unreadWords = (some: boolean) => `UAM could not read ${some ? 'all that' : 'what'} is not committed here.`;

/** Marks a list whose rows open the question in their own place (components/Home.tsx). */
export const ASKS_IN_ROW = 'data-asks-in-row';

/** What a refusal, or the read in its place, fills in. */
export type Refused = Pick<UnsavedTarget, 'pending' | 'paths' | 'uncommitted' | 'anchor'>;

/**
 * The state behind `SettleGuard` (components/SettleGuard.tsx). `askUnsaved` and `askPutAway` open the confirmation when a Settle or an Archive
 * meets unsaved work; `guard` is what the question takes. Until its code is here it is the only one that waits:
 * `dropOthers` takes the other dialogs away.
 */
export function useUnsavedGuard(dropOthers: () => void) {
  // Settle and Archive of a Thread whose folder has unsaved git work ask first (SettleGuard): the service refuses
  // without `force`, naming the counts and the first files. `changesRequest` asks the Thread's view to open its Changes.
  const [unsaved, setUnsaved] = useState<UnsavedTarget | null>(null);
  const [unsavedOpen, setUnsavedOpen] = useState(false);
  /** The row of the thread asks, and no window. */
  const [inRow, setInRow] = useState(false);
  const [changesRequest, setChangesRequest] = useState<{ id: string; at: number } | null>(null);
  // Counts openings: a confirm whose request filled the question again with a refusal leaves it open.
  const unsavedAsked = useRef(0);
  /** The Thread whose question is on the screen: that of another Thread waits for it. */
  const asking = useRef<string | null>(null);
  const waiting = useRef<Parameters<typeof openUnsaved>[]>([]);
  /** The newest dry run of each Thread: an older one asks nothing, and neither does one that a question overtook. */
  const checks = useRef(new Map<string, object>());
  /** The presses that ask for a dialog, counted, and the one whose dialog waited for its code last: older ones are over. */
  const presses = useRef(0);
  const waited = useRef(0);
  /** A dialog that waits for its code takes the place of all that was asked for before it. */
  const overtake = useCallback(() => {
    waited.current = ++presses.current;
  }, []);
  /** Opens the confirmation that `press` asked for; `list` reads the files that are in no commit when no refusal named them. */
  const openUnsaved = useCallback(
    (press: number, t: UnsavedTarget, list?: () => Promise<Uncommitted>) => {
      checks.current.delete(t.id);
      if (!codeHere()) {
        waited.current = press;
        dropOthers();
        asking.current = null;
        waiting.current = [];
      }
      if (asking.current && asking.current !== t.id) {
        waiting.current.push([press, t, list]);
        return;
      }
      // A refusal while the question is open fills it in where it is.
      if (asking.current !== t.id) setInRow(!!t.anchor?.closest(`[${ASKS_IN_ROW}]`));
      asking.current = t.id;
      unsavedAsked.current += 1;
      setUnsaved(t);
      setUnsavedOpen(true);
      list?.()
        .then((uncommitted) => {
          const paths = uncommitted.files
            .filter((f) => f.status !== 'untracked')
            .slice(0, 3)
            .map((f) => f.path);
          setUnsaved((u) => (u === t ? { ...t, paths, uncommitted } : u));
        })
        .catch(() => {});
    },
    [dropOthers],
  );
  /**
   * Settle or Archive a Thread. Unsaved work the summary knows will stop it (`known`, see `putAwayWork`) opens the
   * confirmation at once, with no request; otherwise `request` runs, and a refusal over work the summary did not know
   * (a shared folder's Thread's own changes) opens it instead of failing.
   * The anchor is read now, as the control is activated: the row stays on screen while its hover Settle leaves it.
   * Resolves with what `request` did, or nothing where the confirmation opened.
   */
  const askUnsaved = useCallback(
    async <T>(
      known: GitPending | null,
      request: () => Promise<T>,
      target: (refused: Refused) => UnsavedTarget,
      list: () => Promise<Uncommitted>,
      // Read now; a refusal while the plain question is open keeps that question and its anchor.
      anchor: Element | null = rowAnchor(),
    ): Promise<T | void> => {
      const press = ++presses.current;
      if (known) return openUnsaved(press, target({ pending: known, paths: [], anchor }), list);
      try {
        return await request();
      } catch (e) {
        const refused = unsavedRefusal(e);
        if (!refused) throw e;
        if (press >= waited.current)
          openUnsaved(press, target({ ...refused, uncommitted: uncommittedRefusal(e), anchor }));
      }
    },
    [openUnsaved],
  );
  /**
   * Archive, and Settle of a Thread that ships, ask only where something can get lost: the dry run (`check`) reads the
   * Thread's unsaved work. Without any the Thread is put away at once (`go`), and Undo stands in its place (lib/usePutAway.ts). With
   * some the question opens with the files. `ask`, read once the dry run is over, and any other failure of the dry run
   * (a running turn, an older instance's 405), opens it as the plain question, whose request still meets the service's
   * refusal in place. A newer press for the Thread, or a later dialog that waits for its code, ends it: then it does nothing.
   */
  const askPutAway = useCallback(
    (
      id: string,
      check: () => Promise<unknown>,
      target: (refused: Refused) => UnsavedTarget,
      go: (anchor?: Element | null) => Promise<unknown>,
      ask: () => boolean,
    ) => {
      const anchor = rowAnchor();
      const press = ++presses.current;
      const run = {};
      checks.current.set(id, run);
      const isOver = () => checks.current.get(id) !== run || press < waited.current;
      const question = (e?: unknown) => {
        if (isOver()) return;
        const refused = unsavedRefusal(e);
        openUnsaved(
          press,
          refused
            ? target({ ...refused, uncommitted: uncommittedRefusal(e), anchor })
            : { ...target({ pending: null, paths: [], anchor }), force: () => go() },
        );
      };
      void check().then(() => {
        if (isOver()) return;
        if (ask()) return question();
        checks.current.delete(id);
        void go(anchor).catch(() => {});
      }, question);
    },
    [openUnsaved],
  );
  /** Drops the questions, for a question whose code is not here: nothing closes on the screen. */
  const dropUnsaved = useCallback(() => {
    asking.current = null;
    waiting.current = [];
    setUnsaved(null);
    setUnsavedOpen(false);
  }, []);
  const guard = {
    target: unsaved,
    open: unsavedOpen,
    // The request closes it itself (`done`): a refusal that fills it in place keeps it open.
    onOpenChange: (o: boolean, details: OpenDetails) => {
      if (details.reason === 'done') details.cancel();
      else if (!o) setUnsavedOpen(false);
    },
    onClosed: () => {
      setUnsaved(null);
      asking.current = null;
      const next = waiting.current.shift();
      if (next) openUnsaved(...next);
    },
    onConfirm: () => {
      if (!unsaved) return;
      const asked = unsavedAsked.current;
      return unsaved
        .force()
        .catch(() => {})
        .finally(() => {
          if (unsavedAsked.current === asked) setUnsavedOpen(false);
        });
    },
  };
  /** The same question for the row that asks; none where it is a window. It closes without a movement. */
  const rowGuard = {
    target: inRow && unsavedOpen ? unsaved : null,
    onClose: () => {
      setUnsavedOpen(false);
      guard.onClosed();
    },
    onConfirm: async () => {
      const asked = unsavedAsked.current;
      await guard.onConfirm();
      if (unsavedAsked.current === asked) guard.onClosed();
    },
  };
  return {
    guard: { ...guard, open: unsavedOpen && !inRow },
    asks: unsavedOpen,
    rowGuard,
    askUnsaved,
    askPutAway,
    changesRequest,
    setChangesRequest,
    setUnsavedOpen,
    overtake,
    dropUnsaved,
  };
}
