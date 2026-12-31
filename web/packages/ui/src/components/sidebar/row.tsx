import { ContextMenu, Row } from '@nodaic/ui';
import { Check, CheckCheck, GitBranch, Sparkles } from 'lucide-react';
import { memo } from 'react';
import { readOnly, taskName, type CustomModel, type Project, type SessionSummary } from '../../api';
import { lineCountsText } from '../../lib/cost';
import { needsYouNow, putAwayWork, taskStatus } from '../../lib/tasks';
import { dateTime } from '../common/primitives';
import { ProjectBadge, TaskTitle } from '../common/status';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { ActionItems } from '../ui/actions';
import { Tip } from '../ui/tooltip';
import { uamText } from '../ui/uam';
import { DraftMark, useDraft } from './draftMark';
import { cardFold, threadRow, type RowLine, type RowLook } from './rowContent';

/** A shelf row's tip: the full title, its Project with the directory (none for No Project), and when the Task was created and settled. */
function shelfTip(s: SessionSummary, project: Project) {
  const at = (label: string, iso?: string) =>
    iso && (
      <span className="block">
        {label} <time dateTime={iso}>{dateTime(iso)}</time>
      </span>
    );
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      {!project.scratch && <span className="block text-muted [overflow-wrap:anywhere]">{project.dir}</span>}
      <span className="mt-1 block text-muted">
        {at('Created', s.created_at)}
        {at('Settled', s.settled_at)}
        {s.stage === 'settled' && s.settled_by && <span className="block">{SETTLED_BY[s.settled_by]}</span>}
      </span>
    </>
  );
}

/** Why the service settled a Task, in a Settled row's tip. */
const SETTLED_BY = {
  auto: 'Settled automatically after 7 quiet days',
  merged: 'Settled automatically once its branch was merged',
  reviewed: 'Settled after you reviewed it',
} as const;

/** This Task's own changes (contract C1), when the service reports them. */
type DiffStat = { files: number; additions: number; deletions: number };

/** The branch the Thread works on: its worktree's or its folder's, else (older servers, a detached head) the Project's. */
const taskBranch = (s: SessionSummary, project?: Project) => s.worktree?.branch ?? s.branch ?? project?.branch;

/** A Task row's tip, styled like a shelf row's: the full title, its Project, the state in words, the Thread's branch, the Task's changes and its folder's unsaved git work. */
function rowTip(s: SessionSummary, project: Project, status: string, diff?: DiffStat) {
  // The 7-day settle skips a Thread with unsaved work: the tip says why it is still here. The summary shows that work
  // only for a Thread in its own worktree; in a shared folder the folder's counts are not the Thread's.
  const stopsSettle = readOnly(s) ? null : putAwayWork(s);
  const quietDays = Math.floor((Date.now() - Date.parse(s.updated_at)) / 86_400_000);
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      <span className="mt-1 block text-muted">
        <span className="block">{status}</span>
        {s.routine_id && <span className="block">Started by a routine</span>}
        {s.settle_suggestion && <span className="block">Can settle: {s.settle_suggestion}</span>}
        {taskBranch(s, project) && (
          <span className="flex items-center gap-1">
            <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            {taskBranch(s, project)}
          </span>
        )}
        {diff && diff.files > 0 && (
          <span className="block">
            {diff.files} {diff.files === 1 ? 'file' : 'files'} changed ·{' '}
            {lineCountsText(diff.additions, diff.deletions)} lines
          </span>
        )}
        {stopsSettle && quietDays >= 7 && (
          <span className="block">{`Quiet ${quietDays} days; stays active until this work is saved`}</span>
        )}
      </span>
    </>
  );
}

/** The Settled shelf's row: the Project's mark and the title alone, quiet. Its tip holds the rest. */
const shelfRow = (s: SessionSummary, project: Project, selected: boolean, strong: boolean): RowLook => ({
  mark: <ProjectBadge badge={project.badge} />,
  children: (
    <>
      <span className="sr-only">{project.name}, </span>
      <TaskTitle session={s} />
    </>
  ),
  end: !selected && <DraftMark id={s.id} />,
  look: selected || strong ? 'strong' : 'quiet',
});

/** The row of a Thread that could not be drawn: the others stay, and this one still opens. */
export function LostRow({ id }: Readonly<{ id: string }>) {
  const { select } = useTaskActions();
  return (
    <Row data-task-row={id} onClick={() => select(id)}>
      This thread could not be shown
    </Row>
  );
}

/** `compact`: a row of the Settled shelf. */
export const TaskRow = memo(function TaskRow({
  session: s,
  project,
  selected,
  unread,
  named,
  compact = false,
  place,
  foreign = false,
  parts,
  waiting = 0,
  closed = false,
  holdsSelected = false,
  onFold,
  customModels,
  providerIcons,
}: Readonly<{
  session: SessionSummary;
  project: Project;
  selected: boolean;
  unread: boolean;
  /** The mark does not tell the Project apart: its name follows the title. */
  named: boolean;
  /** The list's shared clock refreshes relative times even when the Task has not changed. */ minute: number;
  compact?: boolean;
  /** Its place in the list, and as the head of a card its children (RowLine), each a plain value for the memo. */
  place: RowLine['place'];
  foreign?: boolean;
  parts?: string;
  waiting?: number;
  closed?: boolean;
  /** The open Thread is in this closed card. */
  holdsSelected?: boolean;
  /** Closes the card of this Thread and opens it. */
  onFold?: (id: string) => void;
  /** Settings' custom models: a failed turn on one names its cause in that provider's words. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads. */
  providerIcons: boolean;
}>) {
  const a = useTaskActions();
  const draft = useDraft(s.id, selected);
  const line: RowLine = { place, foreign, group: parts === undefined ? undefined : { parts, waiting, closed } };
  const items = taskMenuItems(s, a, 'row');
  // The menu's own Settle item, shown on hover only while its rules allow it.
  const settle = compact ? undefined : items.find((item) => item.key === 'settle' && !item.disabled);
  const renaming = a.renaming?.id === s.id && a.renaming.place === 'row';
  const status = taskStatus(s, unread, undefined, customModels);
  const SettleIcon = status.label === 'Finished' && s.settle_suggestion ? CheckCheck : Check;
  const diff = (s as SessionSummary & { diff?: DiffStat }).diff;
  const name = taskName(s) || 'New thread';
  const look = compact
    ? shelfRow(s, project, selected, unread || needsYouNow(s))
    : threadRow({ session: s, project, selected, unread, line, named, providerIcons, draft });
  return (
    <ContextMenu
      trigger={
        <Tip label={compact ? shelfTip(s, project) : rowTip(s, project, status.text, diff)} side="right">
          <Row
            {...look}
            {...cardFold(s, line, onFold)}
            data-task-row={s.id}
            data-unread={unread || undefined}
            chosen={selected || holdsSelected}
            chosenAs={holdsSelected ? 'location' : 'current'}
            onClick={() => a.select(s.id)}
            // Not on a finger: touch Settle is in the long-press and header menus.
            actionsOnTouch="hidden"
            actions={
              settle && [
                {
                  // With the points of the menu's own item where it asks first.
                  label: `Settle ${name}${settle.label.endsWith('…') ? '…' : ''}`,
                  icon: <SettleIcon />,
                  onClick: () => settle.onSelect?.(),
                },
              ]
            }
            rename={
              renaming || canRename(s, a)
                ? {
                    label: 'Thread name',
                    value: taskName(s),
                    open: renaming,
                    onOpen: () => a.startRename(s.id, 'row'),
                    onDone: (value) => (value === null ? a.cancelRename() : void a.rename(s.id, value)),
                    suggest: a.regenerateTitle && {
                      label: 'Suggest a title',
                      icon: <Sparkles />,
                      disabled: !!s.title_pending || !!a.titling?.[s.id],
                      reason: 'A title is being written',
                      // The title is made in the background: the row shows it when it is there, and a line says how it ended.
                      run: async () => {
                        a.cancelRename();
                        a.regenerateTitle!(s.id);
                        return null;
                      },
                    },
                  }
                : undefined
            }
          />
        </Tip>
      }
    >
      <ActionItems items={items} />
    </ContextMenu>
  );
});
