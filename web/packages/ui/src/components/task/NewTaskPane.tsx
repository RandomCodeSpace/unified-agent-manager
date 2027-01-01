// The page of a new thread: the message field with all that is fixed at the start, the projects, and the open issues to
// start from.

import { Conversation } from '@nodaic/chat';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { offers, provider, type Project, type SessionDetail, type SessionSummary, type TaskDefaults } from '../../api';
import { cn } from '../../lib/cn';
import { moveFiles } from '../../lib/draftFiles';
import { freePlace, newTaskKey, type copyDraft } from '../../lib/drafts';
import { usePage } from '../../lib/page';
import { defaultPlace } from '../../lib/places';
import { specKitFor } from '../../lib/specKit';
import { forgetStart, keepStart, keptChoices, keptPlace } from '../../lib/startChoices';
import { PageNotices } from '../app/PageNotices';
import { Composer, type FirstMessage, type NewTask } from '../Composer';
import { OpenIssuesList, OpenIssuesNotes, useOpenIssues, type StartIssue } from '../OpenIssues';
import { PlaceChoice } from '../PlacePicker';
import { StartPicker } from '../StartPicker';
import { useApp } from '../common';
import { StartAgent } from '../composer/StartAgent';
import { ProjectRows } from '../newThread/ProjectRows';
import { TaskList } from '../taskActions';
import { PaneTitle } from './PaneTitle';

const noRename = () => {};

interface NewThreadProps {
  project: Project;
  /** Where its draft is kept (lib/drafts.ts). */
  place: string;
  defaults: TaskDefaults;
  /** Creates the Thread and sends its first message, or starts it from an open issue (`StartIssue`). */
  onSend: (projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]) => Promise<string>;
  onNotice: (text: string) => void;
  /** The draft went to another Project, where it is kept at `place`. */
  onMoved: (place: string, moved: true) => void;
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
  const { project, place, defaults, onMoved } = all;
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
    ...keptChoices(place, defaults, meta),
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
  const moveDraft = useRef<(to: string) => ReturnType<typeof copyDraft>>(null);
  const move = (id: string) => {
    if (id === project.id) return onMoved(place, true);
    const next = freePlace(id);
    const [from, to] = [newTaskKey(place), newTaskKey(next)];
    const result = moveDraft.current?.(to);
    if (result === 'failed') return all.onNotice('Could not save the draft. The project has not changed.');
    // The folder and the branch are the Project's own, so none from an earlier draft there.
    forgetStart(next);
    // Closing the field puts its files away.
    flushSync(() => setMoving(true));
    if (result === 'copied') {
      moveFiles(from, to);
      forgetStart(place);
    }
    // An agent and a list of skills are the Project's own.
    onSettings({ agent: undefined, skills: undefined });
    setMoving(false);
    onMoved(next, true);
  };
  const here = useMemo(
    () => ({ ...session, project_id: project.id, workdir: project.dir }),
    [session, project.id, project.dir],
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneTitle leading={leading} project={project}>
        New thread
      </PaneTitle>
      {!moving && (
        <NewThread key={place} {...all} session={here} onSettings={onSettings} onProject={move} moveDraft={moveDraft} />
      )}
    </div>
  );
}

function NewThread({
  moveDraft,
  project,
  place: from,
  defaults,
  session,
  onSettings,
  onSend,
  onNotice,
  onProject,
  onAddProject,
  onRoutine,
  onLeave,
}: Readonly<
  NewThreadProps & {
    moveDraft: NewTask['moveDraft'];
    session: SessionDetail;
    onSettings: (change: Partial<SessionSummary>) => void;
    /** Opens this page for another Project. */
    onProject: (id: string) => void;
  }
>) {
  const { settings } = useApp();
  const projects = usePage((s) => s.projects);
  // Where the Thread runs: chosen in the field's row, applied by the first message.
  const placeable = !project.no_git && (['worktree', 'branch', 'switch'] as const).some((o) => offers(project, o));
  const [pickedPlace, setPlace] = useState(() => keptPlace(from));
  useEffect(() => keepStart(from, session, defaults, pickedPlace), [from, session, defaults, pickedPlace]);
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
    from,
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
      forgetStart(from);
      return true;
    };
  });
  const specKit = specKitFor(settings, project);
  const newTask = useMemo(
    () => ({
      projectId: project.id,
      place: from,
      moveDraft,
      ...(filesBase ? { filesBase } : {}),
      ...(project.scratch ? { noFiles: true } : {}),
      send: (first: FirstMessage) => send.current(first),
      issues: ticked,
      specKit,
      onLeave,
    }),
    [project.id, from, project.scratch, onLeave, filesBase, ticked, specKit, moveDraft],
  );
  return (
    <Conversation place="own" size="large" width="full" label="New thread" atEnd onToEnd={() => {}}>
      <PageNotices />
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
