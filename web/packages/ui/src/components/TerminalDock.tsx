import { useEffect, useEffectEvent, useState, type Ref } from 'react';
import type { Project } from '../api';
import { cn } from '../lib/cn';
import { useResizable } from '../lib/useResizable';
import { CommandRunner, type TerminalHandle } from './CommandRunner';
import { EXIT_MS } from './ui/collapse';

/**
 * Settings → Terminal's command runner, docked under the Task view as part of the layout (DESIGN.md Terminal):
 * the Task view gives it the height, nothing is covered. Its top edge drags that height. It stays
 * across Task switches, hides (its command running) while another view fills the pane, and ends with Close, which ends the command.
 * Its content slides up over the band once mounted and back down when `open` turns false, then `onClosed` lets the owner unmount it; the edge stays put.
 */
export function TerminalDock({
  project,
  thread,
  open,
  hidden,
  panel,
  onClose,
  onClosed,
}: Readonly<{
  project: Project;
  thread?: { id: string; dir: string };
  open: boolean;
  hidden: boolean;
  panel: Ref<TerminalHandle>;
  onClose: (to: Project | null) => void;
  onClosed: () => void;
}>) {
  const { panelRef, handleProps } = useResizable('terminal-h', 320, 160, 'y');
  // The slide starts one frame after mount, so the first paint is below the band; hiding for another view never replays it.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const closed = useEffectEvent(onClosed);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(closed, EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [open]);
  // A dock that first renders closed lost its exit (the sign-in screen replaced it): it only reports closed and shows nothing.
  const [opened] = useState(open);
  if (!opened) return null;
  return (
    <section
      ref={panelRef}
      aria-label="Terminal"
      data-command-runner=""
      className={cn('relative flex h-[var(--panel-h,320px)] shrink-0 flex-col bg-canvas', hidden && 'hidden')}
    >
      <div
        {...handleProps}
        // A finger's lies above the panel: its header's buttons reach to the panel's top.
        className="group/handle absolute inset-x-0 -top-1 z-10 flex h-2 cursor-row-resize items-center focus-visible:outline-2 focus-visible:outline-focus pointer-coarse:-top-2"
        title="Drag to resize · double-click to reset"
      >
        <div className="fade-rule w-full transition-[scale] duration-100 group-hover/handle:scale-y-200 group-hover/handle:bg-accent group-hover/handle:bg-none group-active/handle:bg-accent group-active/handle:bg-none" />
      </div>
      {/* Clips the slide to the band, so the page never gains a scrollable overflow below it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-clip">
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col transition-transform',
            shown && open ? 'translate-y-0 duration-160 ease-app' : 'translate-y-full duration-120 ease-exit',
          )}
          inert={!open}
        >
          <CommandRunner ref={panel} project={project} thread={thread} onClose={onClose} />
        </div>
      </div>
    </section>
  );
}
