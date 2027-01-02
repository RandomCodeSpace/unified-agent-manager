// The way to a thread as breadcrumbs: the threads above it (`spawned_by`), from the first one, its project, and then the
// thread and its subagents, which each head adds. Every level opens something. A long way keeps its ends, and what is
// between them is in the menu behind "…".
import { Breadcrumbs, type Crumb } from '@nodaic/ui';
import { taskName, type Project, type SessionSummary } from '../../api';
import { usePage } from '../../lib/page';
import { PHONE } from '../../lib/phone';
import type { State } from '../../state';
import { ProjectBadge, useMedia } from '../common';
import { useTaskActions } from '../taskActions';

/** A thread above, or null for one that is gone: what started that one is not known. */
type Above = { id: string; name: string; badge?: Project['badge'] } | null;

/** The threads above `id`, the first one first. */
function aboveOf({ sessions, projects }: State, id: string | undefined): Above[] {
  const out: Above[] = [];
  const seen = new Set<string>();
  for (let at = id; at && !seen.has(at);) {
    seen.add(at);
    const one = sessions.find((s) => s.id === at);
    out.unshift(
      one
        ? {
            id: one.id,
            name: taskName(one) || 'New thread',
            badge: projects.find((p) => p.id === one.project_id)?.badge,
          }
        : null,
    );
    at = one?.spawned_by;
  }
  return out;
}

export function Trail({
  session,
  project,
  own,
  label,
  className,
}: Readonly<{
  session: SessionSummary;
  project: Project | undefined;
  /** The thread, and what is open in it. */
  own: readonly Crumb[];
  label?: string;
  className?: string;
}>) {
  const { select, showProject } = useTaskActions();
  const phone = useMedia(PHONE);
  // As text, which is the same value while nothing in it changed.
  const above = JSON.parse(usePage((s) => JSON.stringify(aboveOf(s, session.spawned_by)))) as Above[];
  const items: Crumb[] = above.map((one, i) =>
    one
      ? {
          id: one.id,
          label: one.name,
          icon: one.badge && <ProjectBadge badge={one.badge} />,
          tip: `Open the thread ${one.name}`,
          onPress: () => select(one.id),
        }
      : // A thread that is gone is only said to have been.
        { id: `gone-${i}`, label: 'Another thread' },
  );
  if (project)
    items.push({
      id: 'project',
      label: project.name,
      icon: <ProjectBadge badge={project.badge} />,
      iconOnly: phone,
      tip: `Show the threads of ${project.name}`,
      onPress: showProject && (() => showProject(project.id)),
    });
  items.push(...own);
  return (
    <Breadcrumbs
      oneLine
      aria-label={label}
      className={className}
      fold="Show the levels above"
      // A phone has room for the name, and for the mark of the project if that is all there is above it.
      most={phone ? (items.length > 2 ? 1 : 2) : 3}
      items={items}
    />
  );
}
