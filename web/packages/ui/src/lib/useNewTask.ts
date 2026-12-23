import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import {
  ACCOUNT_NOT_LINKED,
  SIGNED_OUT,
  assistedUnavailable,
  describeError,
  errorCode,
  newRequestId,
  provider,
  resolveTaskDefaults,
  type ApiClient,
  type Meta,
  type Project,
  type SessionSummary,
  type Settings,
  type TaskDefaults,
} from '../api';
import type { FirstMessage } from '../components/Composer';
import type { Action } from '../state';
import { kindOf } from './attachments';
import { createRequest, draftKey, writeDraft, type DraftAttachment } from './drafts';
import { sessionsUpdate } from './overlays';

/** A touch screen: focusing the composer would raise the keyboard over the conversation just opened. */
export const COARSE = '(pointer: coarse)';

/** A new Thread's draft: its Project, the settings it starts on, and `tick`, which refocuses its composer when New thread is chosen again. */
export interface NewTaskDraft {
  projectId: string;
  defaults: TaskDefaults;
  tick: number;
  /** Its provider had not answered yet, so the defaults name no model; they are read again once it has. */
  unanswered?: boolean;
}

/**
 * A new Thread, from its draft to its first Send: `startTask` opens the draft for a Project, its composer takes
 * focus, and `createTask` creates the Thread and sends the message when the draft is sent.
 */
export function useNewTask({
  api,
  meta,
  metaError,
  away,
  projects,
  settings,
  select,
  setNotice,
  setFirstSendNotice,
  newTask,
  paneReady,
  setNewTask,
  refreshMeta,
  dispatch,
}: {
  api: ApiClient;
  meta: Meta | null;
  metaError: string | null;
  /** Another view than Home is on screen. */
  away: boolean;
  projects: Project[];
  settings: Settings;
  select: (id: string | null) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  /** Records the notice that a new Thread's first message was not sent, with its Thread and what else it said. */
  setFirstSendNotice: Dispatch<SetStateAction<{ task: string; text: string; rest: string | null } | null>>;
  newTask: NewTaskDraft | null;
  /** The draft's pane can show: its composer takes the focus from then on. */
  paneReady: boolean;
  setNewTask: Dispatch<SetStateAction<NewTaskDraft | null>>;
  refreshMeta: () => void;
  dispatch: Dispatch<Action>;
}) {
  const newTaskTick = useRef(0);
  // A Project picked before the provider list has loaded: its draft opens once it has, unless another view was opened meanwhile.
  const early = useRef<string | null>(null);
  const draftOf = useCallback(() => {
    const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
    if (!defaults) return null;
    const from = provider(meta, defaults.provider);
    // An Assisted default the provider cannot offer starts in Safe, never Allow all, and says so.
    const why = defaults.mode === 'assisted' ? assistedUnavailable(from) : '';
    return { defaults: why ? { ...defaults, mode: 'safe' as const } : defaults, why, unanswered: !!from?.starting };
  }, [meta, settings.task_defaults, settings.hidden_models]);
  // One create per project at a time; the request ID survives a failure so a retry is idempotent.
  const creating = useRef(new Map<string, { id: string; busy: boolean }>());
  /** New task: a draft for the Project on the Task defaults of Settings, with its composer focused; no request until its first Send. */
  const startTask = useCallback(
    (projectId: string) => {
      if (!meta && !metaError) {
        select(null);
        early.current = projectId;
        return;
      }
      const draft = projects.some((p) => p.id === projectId) && draftOf();
      if (!draft) {
        setNotice(
          `Could not start a thread: ${meta ? 'No provider is available.' : 'The provider list has not loaded yet.'}`,
        );
        return;
      }
      select(null);
      const { defaults, why, unanswered } = draft;
      setNewTask({ projectId, defaults, tick: ++newTaskTick.current, unanswered });
      if (why) setNotice(`Assisted is unavailable (${why}), so this thread starts in Safe.`);
    },
    [projects, draftOf, meta, metaError, select, setNotice, setNewTask],
  );
  useEffect(() => {
    const projectId = early.current;
    if (!projectId || (!meta && !metaError)) return;
    early.current = null;
    if (!away) startTask(projectId);
  }, [meta, metaError, away, startTask]);
  const unanswered = !!newTask?.unanswered;
  useEffect(() => {
    const draft = unanswered && draftOf();
    if (draft && !draft.unanswered) setNewTask((d) => d && { ...d, defaults: draft.defaults, unanswered: false });
  }, [unanswered, draftOf, setNewTask]);
  // Read at a press, so the Thread actions keep their identity (and the rows their renders) as Projects or Settings change.
  const latestStartTask = useRef(startTask);
  useLayoutEffect(() => {
    latestStartTask.current = startTask;
  }, [startTask]);
  const draftTick = newTask?.tick;
  useEffect(() => {
    if (paneReady && draftTick !== undefined && !window.matchMedia(COARSE).matches)
      document.getElementById('composer-text')?.focus();
  }, [paneReady, draftTick]);

  /**
   * A new Task's first Send: create the Task with the chosen settings, upload the held
   * attachments to it, send the message, then open it. A failed create throws, so the draft
   * keeps the text and says why; once the Task exists it opens whatever happens next, and a
   * message that was not accepted waits in its composer with the reason on the notice line.
   *
   * With `issue`, the service names the Task and writes its first message from that open issue, with
   * the text as the instruction. `stay` leaves the page as it is, as others start with it: why its
   * message was not sent is then the answer, not a notice.
   */
  const createTask = useCallback(
    async (projectId: string, first: FirstMessage, issue?: { number: number; stay: boolean }): Promise<string> => {
      const key = issue ? `${projectId}#${issue.number}` : projectId;
      const entry = creating.current.get(key) ?? { id: newRequestId(), busy: false };
      if (entry.busy) throw new Error('This thread is already being created.');
      creating.current.set(key, { ...entry, busy: true });
      let { text, command } = first;
      let s: SessionSummary;
      try {
        const info = provider(meta, first.settings.provider);
        if (info?.starting) throw new Error(`${info.reason} Your message stays here.`);
        // Signed out, the service decides: a custom model runs without the sign-in.
        if (info && !info.available && !info.signed_out)
          throw new Error(`${info.display_name} is unavailable: ${info.reason || 'not installed'}`);
        const from = issue && (await api.readIssue(projectId, issue.number, command?.args ?? text));
        if (from) {
          text = command ? `/${command.name} ${from.text}` : from.text;
          command = command && { ...command, args: from.text };
        }
        // The task names the branch, not the command it is sent with.
        const about = first.command?.args || first.text;
        s = await api.createSession({
          ...createRequest(projectId, first.settings, entry.id),
          ...(from && { name: from.name, issue: from.issue }),
          ...(first.startAfter && { start_after: first.startAfter }),
          // A place that makes a branch is made before the message is sent: the message goes along, to name the branch.
          ...(first.place && {
            place: {
              ...first.place,
              ...(about.trim() &&
                (first.place.mode === 'branch' || (first.place.mode === 'worktree' && !first.place.branch)) && {
                  about: about.slice(0, 2000),
                }),
            },
          }),
        });
      } catch (e) {
        creating.current.set(key, { ...entry, busy: false });
        if (errorCode(e) === SIGNED_OUT || errorCode(e) === ACCOUNT_NOT_LINKED) refreshMeta();
        throw new Error(issue ? describeError(e) : `Could not start the thread: ${describeError(e)}`, { cause: e });
      }
      creating.current.delete(key);
      // The service starts an Assisted Thread in Safe when the CLI refuses Assisted at the open.
      const fellBack = first.settings.mode === 'assisted' && s.mode === 'safe';
      if (fellBack) refreshMeta();
      sessionsUpdate(() => dispatch({ type: 'upsert_session', session: s }));
      // The draft's answer to the spec offer belongs to the Thread; a service without the route keeps none.
      if (first.spec) await api.specAction(s.id, { action: first.spec }).catch(() => {});
      // The issue its first step starts from: a refused record leaves the Thread without its "From issue" only.
      if (first.spec === 'accept' && first.specIssue)
        await api.specAction(s.id, { action: 'issue', issue: first.specIssue }).catch(() => {});
      // Every file goes up, so one that fails costs none of the others; the stored ones wait in the draft.
      const ups = await Promise.allSettled(first.uploads.map((u) => api.upload(s.id, u.file, () => {}).done));
      const sent: DraftAttachment[] = [];
      const lost: string[] = [];
      let failed = '';
      ups.forEach((r, i) => {
        const file = first.uploads[i].file;
        if (r.status === 'fulfilled') {
          // The kind the service sniffed, not the name's: a draft kept after a failed Send shows it.
          sent.push({
            id: r.value.id,
            name: r.value.name,
            size: r.value.size ?? file.size,
            kind: kindOf(r.value.mime),
          });
          return;
        }
        lost.push(file.name);
        failed ||= `${file.name} did not upload: ${describeError(r.reason)}`;
      });
      if (!failed) {
        try {
          const extras = {
            ...(first.files.length ? { files: first.files } : {}),
            ...(sent.length ? { attachments: sent.map((a) => a.id) } : {}),
          };
          const stepExtras = first.spec_step ? { ...extras, spec_step: true } : extras;
          const sub = command
            ? await api.command(s.id, command.name, command.args, newRequestId(), extras)
            : await api.prompt(s.id, text, newRequestId(), 'send', stepExtras);
          if (sub.status !== 'accepted' && sub.status !== 'queued')
            failed = sub.error || `the message was ${sub.status}`;
        } catch (e) {
          failed = describeError(e);
        }
      }
      if (failed) {
        // Without a storage the notice still says what happened.
        writeDraft(draftKey(s.id), { text, files: first.files, attachments: sent });
      }
      const fallback = fellBack ? 'Assisted is unavailable, so this thread starts in Safe.' : null;
      if (issue?.stay) {
        if (fallback) setNotice(fallback);
        return failed;
      }
      select(s.id);
      const notices = fallback ? [fallback] : [];
      // A browser file cannot be kept past this page, so the notice names each one to attach again.
      if (failed)
        notices.push(
          `The thread was created, but its first message was not sent: ${failed}. The message is in its composer${
            lost.length ? `; attach ${lost.join(', ')} again` : ''
          }.`,
        );
      const notice = notices.join(' ');
      if (notice) setNotice(notice);
      if (failed) setFirstSendNotice({ task: s.id, text: notice, rest: fallback });
      return '';
    },
    [select, meta, api, refreshMeta, dispatch, setNotice, setFirstSendNotice],
  );
  return { startTask, latestStartTask, createTask };
}
