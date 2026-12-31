import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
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
  type SessionSummary,
  type Settings,
  type TaskDefaults,
} from '../api';
import type { FirstMessage } from '../components/Composer';
import type { StartIssue } from '../components/OpenIssues';
import { kindOf } from './attachments';
import { createRequest, draftKey, ownSettings, sentWith, writeDraft, type DraftAttachment } from './drafts';
import { sessionsUpdate } from './overlays';
import { usePage, useStore } from './page';
import type { useCatalog } from './useMeta';
import type { useNoticeLine } from './useNoticeLine';
import type { PageCode } from './usePageCode';
import type { ViewState } from './useViewState';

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
  catalog: { meta, metaError, refreshMeta },
  view: { newTask, viewOpen, set },
  select,
  noticeLine: { setNotice, setFirstSendNotice },
  code: { views },
}: {
  api: ApiClient;
  catalog: ReturnType<typeof useCatalog>;
  view: ViewState;
  select: (id: string | null) => void;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** The code of a Thread, once it is here. */
  code: PageCode;
}) {
  // The draft's pane can show: its composer takes the focus from then on.
  const paneReady = !!views;
  const { setNewTask } = set;
  const store = useStore();
  const { dispatch } = store;
  const newTaskTick = useRef(0);
  // A Project picked before the provider list has loaded: its draft opens once it has, unless another view was opened meanwhile.
  const early = useRef<string | null>(null);
  const draftOf = useCallback(
    (settings: Settings) => {
      const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
      if (!defaults) return null;
      const from = provider(meta, defaults.provider);
      // An Assisted default the provider cannot offer starts in Safe, never Allow all, and says so.
      const why = defaults.mode === 'assisted' ? assistedUnavailable(from) : '';
      return { defaults: why ? { ...defaults, mode: 'safe' as const } : defaults, why, unanswered: !!from?.starting };
    },
    [meta],
  );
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
      const { projects, settings } = store.now();
      const draft = projects.some((p) => p.id === projectId) && draftOf(settings);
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
    [store, draftOf, meta, metaError, select, setNotice, setNewTask],
  );
  useEffect(() => {
    const projectId = early.current;
    if (!projectId || (!meta && !metaError)) return;
    early.current = null;
    // Not over another view than Home.
    if (!store.now().selectedId && !viewOpen) startTask(projectId);
  }, [store, meta, metaError, viewOpen, startTask]);
  /** The settings while a draft waits for its provider, whose answer gives it the defaults of then. */
  const awaited = usePage((s) => (newTask?.unanswered ? s.settings : null));
  useEffect(() => {
    const draft = awaited && draftOf(awaited);
    if (draft && !draft.unanswered) setNewTask((d) => d && { ...d, defaults: draft.defaults, unanswered: false });
  }, [awaited, draftOf, setNewTask]);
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
    async (projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]): Promise<string> => {
      const key = issue ? `${projectId} ${issue.url}` : projectId;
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
        const from =
          issue &&
          (await api.readIssue(
            projectId,
            issue.number,
            command?.args ?? text,
            ...(issue.project ? [issue.project] : []),
          ));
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
      let sentAs: string | undefined;
      if (!failed) {
        sentAs = newRequestId();
        try {
          const extras = {
            ...(first.files.length ? { files: first.files } : {}),
            ...(sent.length ? { attachments: sent.map((a) => a.id) } : {}),
            ...(first.specKit && { spec_kit: first.specKit }),
          };
          const sub = command
            ? await api.command(s.id, command.name, command.args, sentAs, extras)
            : await api.prompt(s.id, text, sentAs, 'send', extras);
          if (sub.status !== 'accepted' && sub.status !== 'queued') {
            failed = sub.error || `the message was ${sub.status}`;
            if (sub.status !== 'uncertain') sentAs = undefined;
          }
        } catch (e) {
          failed = describeError(e);
        }
      }
      if (failed) {
        // Without a storage the notice still says what happened.
        writeDraft(draftKey(s.id), {
          text,
          files: first.files,
          attachments: sent,
          specKit: first.specKit,
          sentAs,
          sentWith: sentWith(
            first.files,
            sent.map((a) => a.id),
            command ? command.name : ownSettings(s),
          ),
        });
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
