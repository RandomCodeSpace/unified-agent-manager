import { useCallback, useRef, useState } from 'react';
import { unsavedRefusal, type Changes as ChangesData, type GitPending } from '../api';
import { rowAnchor } from '../components/ui/dialog';

/**
 * A Settle or Archive the service refused over unsaved git work (`unsaved_work`): the Thread's own changes, or all its own worktree's work.
 * An Archive not refused yet has no `pending`: the same popover asks plainly, and a refusal fills it in place.
 */
export interface UnsavedTarget {
  kind: 'settle' | 'archive';
  /** Where the confirmation hangs: the sidebar row or the control that asked, read as it was activated (`rowAnchor`). */
  anchor: Element | null;
  pending: GitPending | null;
  /** The first changed files, as the service named them. */
  paths: string[];
  /** Puts the Thread away anyway (`force`); without `pending`, the plain request, whose refusal fills this target in. */
  force: () => Promise<unknown>;
  /** Opens the Thread's Changes. */
  openChanges?: () => void;
}

/**
 * The state behind `SettleGuard` (components/SettleGuard.tsx). `askUnsaved` and `askArchive` open the confirmation when a Settle or an Archive
 * meets unsaved work; `guard` is what the popover takes.
 */
export function useUnsavedGuard() {
  // Settle and Archive of a Thread whose folder has unsaved git work ask first (SettleGuard): the service refuses
  // without `force`, naming the counts and the first files. `changesRequest` asks the Thread's view to open its Changes.
  const [unsaved, setUnsaved] = useState<UnsavedTarget | null>(null);
  const [unsavedOpen, setUnsavedOpen] = useState(false);
  const [forcing, setForcing] = useState(false);
  const [changesRequest, setChangesRequest] = useState<{ id: string; at: number } | null>(null);
  // Counts openings: a confirm whose request reopened the popover with a refusal leaves it open.
  const unsavedAsked = useRef(0);
  const archiveCheck = useRef(0);
  /** Opens the confirmation; `list` reads the folder's first changed files when no refusal named them. */
  const openUnsaved = useCallback((t: UnsavedTarget, list?: () => Promise<ChangesData>) => {
    archiveCheck.current += 1;
    unsavedAsked.current += 1;
    setUnsaved(t);
    setUnsavedOpen(true);
    list?.()
      .then((c) => {
        const paths = c.files
          .filter((f) => f.status !== 'untracked')
          .slice(0, 3)
          .map((f) => f.path);
        setUnsaved((u) => (u === t ? { ...t, paths } : u));
      })
      .catch(() => {});
  }, []);
  /**
   * Settle or Archive a Thread. Unsaved work the summary knows will stop it (`known`, see `putAwayWork`) opens the
   * confirmation at once, with no request; otherwise `request` runs, and a refusal over work the summary did not know
   * (a shared folder's Thread's own changes) opens it instead of failing.
   * The anchor is read now, as the control is activated: the row stays on screen while its hover Settle leaves it.
   */
  const askUnsaved = useCallback(
    async <T>(
      known: GitPending | null,
      request: () => Promise<T>,
      target: (refused: Pick<UnsavedTarget, 'pending' | 'paths' | 'anchor'>) => UnsavedTarget,
      list: () => Promise<ChangesData>,
    ): Promise<T | void> => {
      // Read now; a refusal while the plain Archive asks keeps that popover and its anchor.
      const anchor = rowAnchor();
      if (known) return openUnsaved(target({ pending: known, paths: [], anchor }), list);
      try {
        return await request();
      } catch (e) {
        const refused = unsavedRefusal(e);
        if (!refused) throw e;
        openUnsaved(target({ ...refused, anchor }));
      }
    },
    [openUnsaved],
  );
  /**
   * Archive asks once: its dry run (`check`) reads the Thread's unsaved work before the popover opens, so it opens as
   * the plain question or with the files. Any other failure (an older instance's 405) opens the plain one, whose
   * request still meets the service's refusal in place.
   */
  const askArchive = useCallback(
    (
      check: () => Promise<unknown>,
      target: (refused: Pick<UnsavedTarget, 'pending' | 'paths' | 'anchor'>) => UnsavedTarget,
      plain: () => Promise<unknown>,
    ) => {
      const anchor = rowAnchor();
      const checkId = ++archiveCheck.current;
      void check()
        .then(() => null, unsavedRefusal)
        .then((refused) => {
          if (checkId !== archiveCheck.current) return;
          openUnsaved(
            refused
              ? target({ ...refused, anchor })
              : { kind: 'archive', anchor, pending: null, paths: [], force: plain },
          );
        });
    },
    [openUnsaved],
  );
  const guard = {
    target: unsaved,
    open: unsavedOpen,
    onOpenChange: (o: boolean) => !o && setUnsavedOpen(false),
    onClosed: () => setUnsaved(null),
    busy: forcing,
    onConfirm: () => {
      if (!unsaved) return;
      const asked = unsavedAsked.current;
      setForcing(true);
      void unsaved
        .force()
        .catch(() => {})
        .finally(() => {
          setForcing(false);
          if (unsavedAsked.current === asked) setUnsavedOpen(false);
        });
    },
  };
  return { guard, askUnsaved, askArchive, changesRequest, setChangesRequest, setUnsavedOpen };
}
