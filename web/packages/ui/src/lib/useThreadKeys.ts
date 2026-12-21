import { useEffect, useEffectEvent, useMemo } from 'react';
import { readOnly, type Project, type SessionSummary } from '../api';
import type { Auth } from '../state';
import { keysTaken } from './overlays';
import { cycleTask, needsYouNow, sidebarTasks, threadTree, type newsReader } from './tasks';

/** The Thread shortcuts that work from anywhere: Alt+N for a new Thread, Alt+J and Alt+K through the Threads that need the owner. */
export function useThreadKeys({
  auth,
  openNewTask,
  projects,
  sessions,
  filter,
  hasNews,
  selectedId,
  select,
}: {
  auth: Auth;
  openNewTask: () => void;
  projects: Project[];
  sessions: SessionSummary[];
  filter: string | null;
  hasNews: ReturnType<typeof newsReader>;
  selectedId: string | null;
  select: (id: string | null) => void;
}) {
  // Alt+N opens it from anywhere but a menu, a dialog or the terminal (Ctrl+N is the browser's); the pen's own tooltip, which names the shortcut, does not stand in the way.
  // The terminal's keys are its command line's: on macOS, Option+N types a character there.
  useEffect(() => {
    if (auth !== 'in') return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.code !== 'KeyN' || e.defaultPrevented || keysTaken())
        return;
      if (e.target instanceof Element && e.target.closest('[data-command-runner]')) return;
      e.preventDefault();
      openNewTask();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [auth, openNewTask]);

  // Alt+J / Alt+K open the next / previous Task among the sidebar's Tasks that need the user, in list order, wrapping.
  // Not in the terminal (its keys are the shell's), a menu or a dialog, nor in a text field where the key types a character (macOS Option+J is "∆").
  const needsYouIds = useMemo(() => {
    const active = sidebarTasks(projects, sessions, filter).filter((s) => !readOnly(s));
    const { pinned, others } = threadTree(active, filter ? sessions : active);
    const visible = new Set(active);
    return [...pinned, ...others]
      .flatMap(({ thread, children }) => [thread, ...children])
      .filter((s) => visible.has(s) && needsYouNow(s, hasNews))
      .map((s) => s.id);
  }, [projects, sessions, filter, hasNews]);
  // Read at the key press, so a press right after the rows commit (before passive effects run) sees them.
  const cycleNeedsYou = useEffectEvent((e: KeyboardEvent) => {
    const next = cycleTask(needsYouIds, selectedId, e.code === 'KeyJ' ? 1 : -1);
    if (!next) return;
    e.preventDefault();
    if (next !== selectedId) select(next);
  });
  useEffect(() => {
    if (auth !== 'in') return;
    const onKey = (e: KeyboardEvent) => {
      if (
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (e.code !== 'KeyJ' && e.code !== 'KeyK') ||
        e.defaultPrevented ||
        keysTaken()
      )
        return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-command-runner]')) return;
      const field =
        target instanceof HTMLElement && (target.isContentEditable || !!target.closest('input, textarea, select'));
      if (field && e.key.toLowerCase() !== (e.code === 'KeyJ' ? 'j' : 'k')) return;
      cycleNeedsYou(e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [auth]);
}
