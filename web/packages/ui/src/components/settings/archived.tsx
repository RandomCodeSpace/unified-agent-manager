import { Link, List, ListCell, ListItem, Menu, MoreIcon, SettingGroup } from '@nodaic/ui';
import { useContext } from 'react';
import { taskName, type SessionSummary } from '../../api';
import { matchesTask } from '../../lib/tasks';
import { counted } from '../../lib/worktrees';
import { ProjectBadge, TaskTitle, dateTime, timeAgo, useMinuteTick } from '../common';
import { TaskList, taskMenuItems, useTaskActions } from '../taskActions';
import { ActionItems } from '../ui/actions';
import { Button } from '../ui/button';
import { SearchInput } from '../ui/input';
import { Page, Said } from './parts';
import { useKept } from './save';

/** The archived Threads of every Project, the newest one first. They have no place in the thread list. */
export function ArchivedPage() {
  const { sessions, projects } = useContext(TaskList);
  const a = useTaskActions();
  useMinuteTick();
  const [filter, setFilter] = useKept('archived filter', '');
  const projectOf = new Map(projects.map((p) => [p.id, p]));
  const archivedAt = (s: SessionSummary) => s.archived_at ?? s.updated_at;
  const archived = sessions
    .filter((s) => s.stage === 'archived' && projectOf.has(s.project_id))
    .sort((x, y) => archivedAt(y).localeCompare(archivedAt(x)));
  const wanted = filter.trim();
  const shown = wanted ? archived.filter((s) => matchesTask(s, projectOf.get(s.project_id)!, filter)) : archived;
  return (
    <Page>
      <SettingGroup
        title={wanted ? `${shown.length} of ${counted(archived.length, 'thread')}` : counted(archived.length, 'thread')}
        detail={archived.length > 0 && 'Open one to read it. Search in the thread list finds them too.'}
        aside={
          archived.length > 0 && (
            <SearchInput
              label="Filter archived threads"
              placeholder="Filter by thread, project or branch"
              className="order-1 w-full @min-[40rem]/nd-settings:w-72"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          )
        }
      >
        {archived.length === 0 && <Said>A thread that you archive stands here, to read only.</Said>}
        {archived.length > 0 && !shown.length && <Said>No archived threads match “{wanted}”.</Said>}
        {shown.length > 0 && (
          <List columns aria-label="Archived threads">
            {shown.map((s) => {
              const project = projectOf.get(s.project_id)!;
              const at = archivedAt(s);
              const name = taskName(s) || 'New thread';
              return (
                <ListItem
                  key={s.id}
                  mark={<ProjectBadge badge={project.badge} />}
                  title={
                    <Link quiet onClick={() => a.select(s.id)}>
                      <TaskTitle session={s} />
                    </Link>
                  }
                  cells={
                    <ListCell numeric width="s" tone="neutral">
                      <span className="sr-only">Archived </span>
                      <time dateTime={at} title={dateTime(at)}>
                        {timeAgo(at)}
                      </time>
                    </ListCell>
                  }
                  actions={
                    <>
                      {a.unarchive && (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Unarchive ${name}`}
                          disabled={a.busy[s.id]}
                          onClick={() => a.unarchive?.(s.id)}
                        >
                          Unarchive
                        </Button>
                      )}
                      <Menu
                        align="end"
                        trigger={
                          <Button size="icon-sm" tone="neutral" aria-label={`More actions for ${name}`}>
                            <MoreIcon />
                          </Button>
                        }
                      >
                        {() => <ActionItems items={taskMenuItems(s, a, 'row')} />}
                      </Menu>
                    </>
                  }
                >
                  {project.name}
                </ListItem>
              );
            })}
          </List>
        )}
      </SettingGroup>
    </Page>
  );
}
