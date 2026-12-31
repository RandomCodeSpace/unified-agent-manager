// The page of a new thread: the message field with all that is fixed at the start, the projects, and the open issues to
// start from.

import { Conversation } from '@nodaic/chat';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  offers,
  provider,
  type Project,
  type SessionDetail,
  type SessionSummary,
  type TaskDefaults,
  type ThreadPlace,
} from '../../api';
import { cn } from '../../lib/cn';
import { moveFiles } from '../../lib/draftFiles';
import { moveDraft, newTaskKey } from '../../lib/drafts';
import { usePage } from '../../lib/page';
import { defaultPlace } from '../../lib/places';
import { specKitFor } from '../../lib/specKit';
import { Composer, type FirstMessage, type NewTask } from '../Composer';
import { OpenIssuesList, OpenIssuesNotes, useOpenIssues, type StartIssue } from '../OpenIssues';
import { PlaceChoice } from '../PlacePicker';
import { StartPicker } from '../StartPicker';
import { ProjectBadge, useApp } from '../common';
import { StartAgent } from '../composer/StartAgent';
import { ProjectRows } from '../newThread/ProjectRows';
import { TaskList } from '../taskActions';

const noRename = () => {};

interface NewThreadProps {
  project: Project;
  defaults: TaskDefaults;
  /** Creates the Thread and sends its first message, or starts it from an open issue (`StartIssue`). */
  onSend: (projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]) => Promise<string>;
  onNotice: (text: string) => void;
  /** Opens this page for another Project. */
  onProject: (id: string) => void;
  onAddProject: () => void;
  /** Opens a new routine of the Project, in place of this page. */
  onRoutine: (projectId: string) => void;
  /** Leaves the empty draft for Home (Esc in its composer). */
  onLeave?: () => void;
}

/**
 * A new Thread before its first message: nothing exists on the service yet, so there is no state, Changes or menu. The
 * message field stands at the top, with all that is fixed at the start in its row; under it the Projects, and the open
 * issues to start from. Another Project takes the text, the files and the settings along (`moveDraft`). `onSend` creates
 * the Thread and delivers the message (App `createTask`).
 */
export function NewTaskPane({ leading, ...all }: Readonly<NewThreadProps & { leading?: ReactNode }>) {
  const { project, defaults, onProject } = all;
  const { meta } = useApp();
  const [session, setSession] = useState<SessionDetail>(() => ({
    id: '',
    project_id: '',
    provider: defaults.provider,
    name: '',
    title: '',
    workdir: '',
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
  const onSettings = useCallback((s: Partial<SessionSummary>) => setSession((d) => ({ ...d, ...s })), []);
  const [moving, setMoving] = useState(false);
  const move = (id: string) => {
    if (id !== project.id) {
      // The field closes first: it puts its draft and its files away as it does.
      flushSync(() => setMoving(true));
      const [from, to] = [newTaskKey(project.id), newTaskKey(id)];
      if (moveDraft(from, to)) moveFiles(from, to);
      // An agent and a list of skills are the Project's own.
      onSettings({ agent: undefined, skills: undefined });
      setMoving(false);
    }
    onProject(id);
  };
  const here = useMemo(
    () => ({ ...session, project_id: project.id, workdir: project.dir }),
    [session, project.id, project.dir],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="relative z-10 flex shrink-0 border-b border-hairline px-1.5 py-1.5 sm:px-2 [@media(max-height:40rem)]:py-0.5">
        <div className={cn('flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:pr-1', !leading && 'sm:pl-4')}>
          {leading}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-5 min-w-0 items-center gap-1.5 text-meta text-muted">
              <ProjectBadge badge={project.badge} size="s" />
              <span className="min-w-0 truncate">{project.name}</span>
            </div>
            <h1 className="min-w-0 truncate text-heading text-ink max-sm:text-title">New thread</h1>
          </div>
        </div>
      </header>
      {!moving && <NewThread key={project.id} {...all} session={here} onSettings={onSettings} onProject={move} />}
    </div>
  );
}

function NewThread({
  project,
  session,
  onSettings,
  onSend,
  onNotice,
  onProject,
  onAddProject,
  onRoutine,
  onLeave,
}: Readonly<
  Omit<NewThreadProps, 'defaults'> & {
    session: SessionDetail;
    onSettings: (change: Partial<SessionSummary>) => void;
  }
>) {
  const { settings } = useApp();
  const projects = usePage((s) => s.projects);
  // Where the Thread runs: chosen in the field's row, applied by the first message.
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
    <Conversation place="own" size="large" width="full" label="New thread" atEnd onToEnd={() => {}}>
      <Composer
        session={session}
        onRename={noRename}
        onSessionUpdate={onSettings}
        newTask={newTask}
        startControls={
          <>
            <PlaceChoice
              project={project}
              place={place}
              count={ticked}
              onPlace={(next) => {
                issues.keepPlace();
                setPlace(next);
              }}
            />
            <StartPicker
              projectId={project.id}
              after={after}
              onAfter={setAfter}
              onRoutine={() => onRoutine(project.id)}
            />
            <StartAgent session={session} onChange={onSettings} />
          </>
        }
      />
      {issues.shown ? <OpenIssuesNotes control={issues} /> : <div className="h-4" />}
      <div className={cn('grid gap-x-8 gap-y-6', issues.shown ? 'lg:grid-cols-[17rem_minmax(0,1fr)]' : 'max-w-175')}>
        <ProjectRows
          projects={projects}
          chosen={project.id}
          onPick={onProject}
          onAdd={onAddProject}
          folders={!issues.shown}
        />
        {issues.shown && <OpenIssuesList control={issues} />}
      </div>
    </Conversation>
  );
}
