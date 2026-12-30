// A new thread before its first message: the composer, the folder and branch it will run in, when it starts, and the
// list of open issues to start from.

import { Conversation } from '@nodaic/chat';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  offers,
  provider,
  type Project,
  type SessionDetail,
  type SessionSummary,
  type TaskDefaults,
  type ThreadPlace,
} from '../../api';
import { defaultPlace } from '../../lib/places';
import { specKitFor } from '../../lib/specKit';
import { Composer, type FirstMessage, type NewTask } from '../Composer';
import { OpenIssuesList, OpenIssuesNotes, useOpenIssues, type StartIssue } from '../OpenIssues';
import { DraftPlaceFoot, PlaceFoot } from '../PlacePicker';
import { StartPicker } from '../StartPicker';
import { BAR_BOX, BAR_ROW, ProjectBadge, useApp } from '../common';
import { TaskList } from '../taskActions';
import { NewTaskIntro } from './TaskConversation';

/** The row under a new Thread's composer: where the Thread will run (PlacePicker) and when it starts (StartPicker). A Thread's branch and time split are on the composer's control row. */
function ComposerFoot({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // A phone gives the start a line of its own when it does not fit beside the place.
    <div
      data-composer-foot=""
      className="flex h-8 min-w-0 items-center gap-1 pt-1.5 pointer-coarse:h-13 max-sm:h-auto max-sm:min-h-8 max-sm:flex-wrap max-sm:pointer-coarse:h-auto max-sm:pointer-coarse:min-h-13 max-sm:pointer-coarse:gap-y-2 empty:hidden"
    >
      {children}
    </div>
  );
}

const noRename = () => {};

/**
 * A new Task before its first message: nothing exists on the service yet, so there is no
 * state, Changes or menu, only the Project's badge and a composer on the Project's
 * defaults. `onSend` creates the Task and delivers the message (App `createTask`).
 */
export function NewTaskPane({
  project,
  defaults,
  onSend,
  onNotice,
  onLeave,
  leading,
}: Readonly<{
  project: Project;
  defaults: TaskDefaults;
  /** Creates the Thread and sends its first message, or starts it from an open issue (`StartIssue`). */
  onSend: (projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]) => Promise<string>;
  onNotice: (text: string) => void;
  /** Leaves the empty draft for Home (Esc in its composer). */
  onLeave?: () => void;
  leading?: ReactNode;
}>) {
  const { meta, settings } = useApp();
  const [session, setSession] = useState<SessionDetail>(() => ({
    id: '',
    project_id: project.id,
    provider: defaults.provider,
    name: '',
    title: '',
    workdir: project.dir,
    conversation_id: '',
    model: defaults.model,
    last_model: '',
    effort: defaults.effort,
    context_size: defaults.context_size,
    mode: defaults.mode,
    // The launch starts Interactive unless the draft's Execution mode chooses Autopilot.
    execution: { known: true, mode: 'interactive' },
    stage: 'active',
    state: 'idle',
    open: false,
    pending: 0,
    subagents_running: 0,
    background_tasks_running: 0,
    state_detail: '',
    queued: 0,
    queue_paused: false,
    queue: [],
    history: 'loaded',
    turn_timings: [],
    seq: -1,
    created_at: '',
    updated_at: '',
    capabilities: provider(meta, defaults.provider)?.capabilities ?? {
      cancel: false,
      permissions: false,
      questions: false,
      session_diff: false,
      history: false,
      context_size: false,
      import: false,
      usage: false,
      titles: false,
    },
    items: [],
    interactions: [],
    subagents: [],
    history_truncated: false,
    last_submission: null,
  }));
  // The defaults change once a provider that was slow to start has answered. What the owner chose meanwhile stays.
  const [from, setFrom] = useState(defaults);
  if (from !== defaults) {
    setFrom(defaults);
    setSession((d) => ({
      ...d,
      ...(d.model === from.model && {
        provider: defaults.provider,
        model: defaults.model,
        effort: defaults.effort,
        context_size: defaults.context_size,
      }),
      mode: d.mode === from.mode ? defaults.mode : d.mode,
      capabilities: provider(meta, defaults.provider)?.capabilities ?? d.capabilities,
    }));
  }
  const onSettings = useCallback((s: SessionSummary) => setSession((d) => ({ ...d, ...s })), []);
  // Where the Thread runs: chosen at the composer's foot, applied by the first message.
  const placeable = !project.no_git && (['worktree', 'branch', 'switch'] as const).some((o) => offers(project, o));
  const [pickedPlace, setPlace] = useState<ThreadPlace | null>(null);
  const place = pickedPlace ?? defaultPlace(project, settings);
  const placed = placeable && place.mode !== 'current';
  // The Thread it starts after; '' starts it at once.
  const [after, setAfter] = useState('');
  const { sessions } = useContext(TaskList);
  // The service refuses one that is gone, so the choice goes with it.
  if (after && !sessions.some((s) => s.id === after && s.stage !== 'archived')) setAfter('');
  // The @ picker lists the branch the Thread will run on.
  const filesBase = !placed
    ? undefined
    : place.mode === 'worktree'
      ? (place.branch ?? (place.remote && place.base ? `origin/${place.base}` : place.base))
      : place.mode === 'switch'
        ? place.branch
        : undefined;
  const placeIn = (first: FirstMessage) => ({
    ...first,
    ...(placed && { place }),
    ...(after && { startAfter: after }),
  });
  const issues = useOpenIssues({
    project,
    place,
    setPlace,
    after,
    onStart: (first, issue) => onSend(project.id, placeIn(first), issue),
    onNotice,
  });
  const ticked = issues.chosen.length;
  // Read at the send, so a render of the list leaves the composer's props as they are.
  const send = useRef<NewTask['send']>(async () => false);
  useLayoutEffect(() => {
    send.current = async (first) => {
      if (issues.reading) throw new Error('UAM still reads the issue. Send again when it shows.');
      if (ticked) return issues.start(first);
      await onSend(project.id, placeIn(first));
      return true;
    };
  });
  const specKit = specKitFor(settings, project);
  const newTask = useMemo(
    () => ({
      projectId: project.id,
      ...(filesBase ? { filesBase } : {}),
      ...(project.scratch ? { noFiles: true } : {}),
      send: (first: FirstMessage) => send.current(first),
      issues: ticked,
      specKit,
      onLeave,
    }),
    [project.id, project.scratch, onLeave, filesBase, ticked, specKit],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className={BAR_ROW}>
        <div className={BAR_BOX}>
          {leading}
          <ProjectBadge badge={project.badge} />
          <h1 className="min-w-0 truncate text-title text-ink">{`New thread in ${project.name}`}</h1>
        </div>
      </header>
      <Conversation
        place="own"
        size="large"
        width="full"
        label="New thread"
        atEnd
        onToEnd={() => {}}
        dock={
          <>
            <OpenIssuesNotes control={issues} />
            <Composer session={session} onRename={noRename} onSessionUpdate={onSettings} newTask={newTask} />
            <ComposerFoot>
              {placeable ? (
                <DraftPlaceFoot
                  project={project}
                  place={place}
                  onPlace={(next) => {
                    issues.keepPlace();
                    setPlace(next);
                  }}
                />
              ) : (
                <PlaceFoot session={session} project={project} />
              )}
              <StartPicker projectId={project.id} after={after} onAfter={setAfter} />
            </ComposerFoot>
          </>
        }
      >
        {issues.shown ? <OpenIssuesList control={issues} /> : <NewTaskIntro />}
      </Conversation>
    </div>
  );
}
