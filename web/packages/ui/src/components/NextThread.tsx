import { ArrowRight } from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { needsYouOrder } from '../lib/tasks';
import { TaskTitle } from './common';
import { TaskList } from './taskActions';

/** What the owner does in the conversation: it is their work again, so the way out leaves. Scrolling by itself (a reply that streams) is not. */
const WORKS = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/**
 * After a reply in the Thread `after`, the way to the next one that waits: "Next: Tidy zsh startup · 6 wait", in the
 * order of Home's Needs you. It sits over the conversation's foot, on the count line's row, so nothing moves as it
 * comes and goes. It keeps the Thread it names while that one waits. `onWork`: the owner works on here, which ends it.
 */
export function NextThread({
  after,
  scroller,
  onWork,
}: Readonly<{ after: string; scroller: RefObject<HTMLElement | null>; onWork: () => void }>) {
  const { sessions, projects, filter, openTask } = useContext(TaskList);
  const waiting = needsYouOrder(projects, sessions, filter ?? null).filter((s) => s.id !== after);
  const [named, setNamed] = useState<string>();
  const next = waiting.find((s) => s.id === named) ?? waiting[0];
  if (next && next.id !== named) setNamed(next.id);
  const work = useEffectEvent((e: Event) => {
    // Tab only passes through, on its way to the line.
    if (!(e instanceof KeyboardEvent && (e.key === 'Tab' || e.key === 'Shift'))) onWork();
  });
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const on = (e: Event) => work(e);
    for (const type of WORKS) el.addEventListener(type, on, { passive: true });
    return () => {
      for (const type of WORKS) el.removeEventListener(type, on);
    };
  }, [scroller]);
  if (!next) return null;
  return (
    <div data-next-thread="" className="min-w-0 bg-canvas animate-fade-in sm:max-w-3/5">
      <button
        type="button"
        className="flex h-8 max-w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-caption text-muted hover:bg-fill-hover active:bg-fill-strong pointer-coarse:h-11"
        onClick={() => openTask(next.id)}
      >
        <span className="flex min-w-0 whitespace-pre">
          {'Next: '}
          <TaskTitle session={next} className="truncate font-medium text-ink" />
          {waiting.length > 1 && <span className="shrink-0 tabular-nums">{` · ${waiting.length} wait`}</span>}
        </span>
        <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </div>
  );
}
