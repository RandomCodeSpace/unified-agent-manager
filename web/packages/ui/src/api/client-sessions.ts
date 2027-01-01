import { foregroundRead } from '../lib/reads.ts';
import {
  ApiError,
  PAGE_ID,
  PROMPT_TIMEOUT_MS,
  detailEventsQuery,
  enc,
  isStatus,
  routeMissing,
  type Transport,
} from './transport.ts';
import type { BodyData, BodyReference } from './types-events.ts';
import type {
  Answer,
  Interaction,
  RememberedSecret,
  PlanDraft,
  PlanReview,
  PromptExtras,
  PromptMode,
  PromptSettings,
  ResendResult,
  RewindMode,
  RewindPreview,
  RewindReceipt,
  Submission,
  TurnChanges,
} from './types-interactions.ts';
import type {
  Aside,
  AsideAnswer,
  Command,
  ContextBreakdown,
  ContextHeaviest,
  FileGrant,
  ResolvedFile,
  FileList,
  PermissionMode,
  Suggestions,
  TaskUsageMetrics,
  TimeSplit,
} from './types-platform.ts';
import type {
  BackgroundOutput,
  BackgroundTasks,
  Fusion,
  HistoryPage,
  ItemDiffData,
  SessionDetail,
  SessionSummary,
  Subagent,
  SubagentDetail,
  SubagentPage,
  TodoHistory,
  TurnTodos,
} from './types-session.ts';
import type {
  Artifact,
  Changes,
  Chart,
  FileDiff,
  GitLabItemState,
  GitLabPipelineState,
  McpSignIn,
  McpTaskStatus,
  McpTool,
  Reference,
  Reverted,
  Scope,
  IssueRef,
  SpecFeature,
  SpecKitChoice,
  ThreadPlace,
  TurnEvidence,
  TurnReceipts,
  Uncommitted,
} from './types-workspace.ts';

export function sessionEndpoints({ call, slow, download, filePreview, uploadFile }: Transport) {
  return {
    /** Every Thread on this server, as the sidebar lists them. */
    sessions: () => call<SessionSummary[]>('GET', '/api/sessions'),

    session: (id: string) => call<SessionDetail>('GET', `/api/sessions/${enc(id)}?history=recent&view=compact-v1`),
    history: (id: string, before: string, signal?: AbortSignal, direction: 'older' | 'newer' = 'older') =>
      foregroundRead(
        () =>
          call<HistoryPage>(
            'GET',
            `/api/sessions/${enc(id)}/history?${direction === 'older' ? 'before' : 'after'}=${enc(before)}&view=compact-v1`,
            undefined,
            false,
            signal,
          ),
        signal,
      ),

    /** The Thread's pipeline state and its GitLab project (`origin`): a local read that asks GitLab nothing. */
    gitlabPipeline: (id: string, signal?: AbortSignal) =>
      call<GitLabPipelineState>('GET', `/api/sessions/${enc(id)}/gitlab`, undefined, false, signal),
    /** The numbered items a reply that ends a turn cites, in the reply's order, each resolved from the Thread's own record. */
    references: (id: string, reply: string, signal?: AbortSignal) =>
      call<{ references?: Reference[] }>(
        'GET',
        `/api/sessions/${enc(id)}/references?reply=${encodeURIComponent(reply)}`,
        undefined,
        false,
        signal,
      ),
    /** Asks GitLab for the state of one item; `project` is where it is, "" for the Thread's own project. */
    gitlabItem: (id: string, kind: string, number: number, project: string, signal?: AbortSignal) =>
      call<GitLabItemState>(
        'GET',
        `/api/sessions/${enc(id)}/gitlab/item?${new URLSearchParams({ kind, number: `${number}`, project })}`,
        undefined,
        false,
        signal,
      ),
    refreshGitlabPipeline: (id: string, signal?: AbortSignal) =>
      call<GitLabPipelineState>('POST', `/api/sessions/${enc(id)}/gitlab/refresh`, undefined, false, signal),
    investigateGitlabPipeline: (id: string, commitSHA: string, pipelineId: number) =>
      slow<{ task_id: string }>(`/api/sessions/${enc(id)}/gitlab/investigate`, {
        commit_sha: commitSHA,
        pipeline_id: pipelineId,
      }),
    gitlabJobTrace: (id: string, jobId: number, commitSHA: string, pipelineId: number, signal?: AbortSignal) =>
      call<{ text: string; truncated: boolean }>(
        'GET',
        `/api/sessions/${enc(id)}/gitlab/jobs/${jobId}/trace?commit_sha=${enc(commitSHA)}&pipeline_id=${pipelineId}`,
        undefined,
        false,
        signal,
      ),

    createSession: (body: {
      project_id: string;
      provider: string;
      model?: string;
      effort?: string;
      context_size?: string;
      agent?: string;
      output_style?: string;
      skills?: string[];
      mode?: PermissionMode;
      name?: string;
      prompt?: string;
      request_id: string;
      /** Where the Thread runs; absent is the Project's current branch. */
      place?: ThreadPlace;
      /** The budget the Thread starts with, as `settings` sets it later. */
      budget?: { credits: number; quota_percent: number };
      /** Turn autopilot on before the first message; refused while the Autopilot setting is off. */
      autopilot?: boolean;
      /** The issue the Thread starts from; refused while another open Thread of the Project has it. */
      issue?: IssueRef;
      /** The Thread of this Project whose work ends before this one's first turn starts. */
      start_after?: string;
    }) => slow<SessionSummary>('/api/sessions', body),

    rename: (id: string, name: string) => call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, { name }),
    /** Changes a group: its name ('' is the automatic one) and its Threads. Without an `id` it makes a new group. */
    editGroup: (edit: { id?: string; name?: string; add?: readonly string[]; remove?: readonly string[] }) =>
      call<{ id: string; name?: string }>('POST', '/api/thread-groups', edit),
    /** Takes all Threads out of a group. */
    dropGroup: (id: string) => call<void>('DELETE', `/api/thread-groups/${enc(id)}`),
    /** The passwords and tokens that UAM remembers, without the values. */
    savedSecrets: () => call<{ secrets: RememberedSecret[] }>('GET', '/api/saved-secrets'),
    forgetSecret: (id: string) => call<void>('DELETE', `/api/saved-secrets/${enc(id)}`),
    /** The start of the last reply of each Thread that has one, at most 20 Threads. */
    lastReplies: (ids: readonly string[]) =>
      call<{ replies: Record<string, string> }>(
        'GET',
        `/api/last-replies?${ids.map((id) => `thread=${enc(id)}`).join('&')}`,
      ),
    /** Asks the Utility model for a new title from the conversation; it replaces the name too. 409 while a title is being made. */
    regenerateTitle: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/title`),
    /** Judges whether the Thread can settle now, also when its last turn was checked already; one decision call. 409 unless it is finished and waits for nothing. */
    checkSettle: (id: string) => slow<SessionSummary>(`/api/sessions/${enc(id)}/settle-check`),
    /** Turns the settle suggestion on or off for one Thread; off, the settle check skips it. 409 for a settled or archived Thread. */
    settleSuggestions: (id: string, on: boolean) =>
      slow<SessionSummary>(`/api/sessions/${enc(id)}/settle-suggestions/${on ? 'on' : 'off'}`),
    /** Starts a Ship: the agent commits, pushes and opens the request, and with `merge` UAM merges it once its checks pass. 409 says why the Thread cannot. */
    /** Ship; `accept` is the commit whose faults the question showed (`Ship.accept_review`). A 409 says it is not the newest. */
    ship: (id: string, merge: boolean, accept?: string) =>
      slow<SessionSummary>(`/api/sessions/${enc(id)}/ship`, { merge, accept_review: accept }),
    stopShip: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/ship/stop`),
    setModel: (id: string, model: string) => call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, { model }),
    settings: (
      id: string,
      body: {
        model?: string;
        effort?: string;
        context_size?: string;
        mode?: PermissionMode;
        agent?: string;
        budget?: { credits: number; quota_percent: number };
      },
    ) => call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, body),
    /** `force`: settle or archive even though the Thread has unsaved git work (otherwise a 409 `unsaved_work`, see `unsavedRefusal`). Pin and unpin set `pinned` on an active Thread. */
    stage: (
      id: string,
      action: 'settle' | 'reopen' | 'archive' | 'unarchive' | 'pin' | 'unpin',
      body?: { force: true },
    ) => slow<SessionSummary>(`/api/sessions/${enc(id)}/${action}`, body),
    /** The files of the Thread that are in no commit, read now: what Ship commits, and what a Settle leaves. */
    uncommitted: async (id: string): Promise<Uncommitted> => {
      try {
        return await call<Uncommitted>('GET', `/api/sessions/${enc(id)}/uncommitted`);
      } catch (e) {
        if (!routeMissing(e) && !isStatus(e, 405)) throw e;
        // An older service: its list of changes has them too.
        const { files } = await call<Changes>('GET', `/api/sessions/${enc(id)}/changes?scope=workspace`);
        return { total: files.length, files: files.map(({ path, old_path, status }) => ({ path, old_path, status })) };
      }
    },
    /** Archive's dry run: the 409 `unsaved_work` an unforced Archive would meet now (see `unsavedRefusal`), else nothing; nothing moves. */
    archiveCheck: (id: string) => call<void>('GET', `/api/sessions/${enc(id)}/archive`),
    /** Sends a queued prompt into the running turn now, as a steer. */
    steerQueued: (id: string, requestId: string) =>
      call<void>('POST', `/api/sessions/${enc(id)}/queue/${enc(requestId)}/steer`),
    queueAction: (id: string, action: 'resume' | 'clear') =>
      call<void>('POST', `/api/sessions/${enc(id)}/queue/${action}`),
    /** Replaces the text of one of the owner's waiting messages where it waits. */
    editQueued: (id: string, requestId: string, text: string) =>
      call<void>('PUT', `/api/sessions/${enc(id)}/queue/${enc(requestId)}`, { text }),
    cancelQueued: (id: string, requestId: string) =>
      call<void>('DELETE', `/api/sessions/${enc(id)}/queue/${enc(requestId)}`),
    cancelSubagent: (id: string, agentId: string) =>
      call<Subagent>('POST', `/api/sessions/${enc(id)}/subagents/${enc(agentId)}/cancel`, undefined, true),
    deleteSession: (id: string) => call<void>('DELETE', `/api/sessions/${enc(id)}`),
    /** Replies to send next for the Task's last completed turn; the service asks the Utility model once per state. */
    suggestions: (id: string, signal?: AbortSignal) =>
      call<Suggestions>('POST', `/api/sessions/${enc(id)}/suggestions`, undefined, false, signal),
    /** A new Task in the same Project with the same settings (or `model`) whose first message is this Task's last one. */
    rerun: (id: string, body: { model?: string; request_id: string }) =>
      slow<SessionSummary>(`/api/sessions/${enc(id)}/rerun`, body),
    fork: (id: string, body: { user_item_id: string; model: string; request_id: string }) =>
      slow<SessionSummary>(`/api/sessions/${enc(id)}/fork`, body),
    /** Clears the unresolved branch request for this reply and model; a Copilot session may still exist for it. */
    dismissFork: (id: string, body: { user_item_id: string; model: string }) =>
      call<void>('POST', `/api/sessions/${enc(id)}/fork/dismiss`, body),
    /** Readonly: what rewinding to before this owner message would remove and restore. */
    rewindPreview: (id: string, userItemId: string, signal?: AbortSignal) =>
      call<RewindPreview>(
        'GET',
        `/api/sessions/${enc(id)}/rewind/preview?user_item_id=${enc(userItemId)}`,
        undefined,
        false,
        signal,
      ),
    /** Executes a confirmed preview once; a repeated request ID returns its receipt. */
    rewind: (id: string, body: { user_item_id: string; mode: RewindMode; token: string; request_id: string }) =>
      slow<RewindReceipt>(`/api/sessions/${enc(id)}/rewind`, body),
    /** Rewinds to before an owner prompt, then sends the edited prompt once; nothing is sent unless history was truncated. */
    resend: (
      id: string,
      body: {
        rewind: { user_item_id: string; mode: RewindMode; token: string; request_id: string };
        prompt: {
          text: string;
          request_id: string;
          files?: string[];
          attachments?: string[];
          settings?: PromptSettings;
        };
      },
    ) => slow<ResendResult>(`/api/sessions/${enc(id)}/resend`, body),
    /** Rereads the conversation and releases a Task held by an applied or uncertain rewind; never rewinds again. */
    reconcileRewind: (id: string, requestId: string) =>
      slow<RewindReceipt>(`/api/sessions/${enc(id)}/rewind/reconcile`, { request_id: requestId }),
    /** Only after a failed reconcile: clears the hold with the outcome unknown; no history request is made. */
    releaseRewind: (id: string, requestId: string) =>
      call<RewindReceipt>('POST', `/api/sessions/${enc(id)}/rewind/release`, { request_id: requestId }),
    /** The whole conversation as a Markdown file. */
    exportMarkdown: (id: string, signal?: AbortSignal) => download(`/api/sessions/${enc(id)}/export`, signal),
    /**
     * A send that has no answer in PROMPT_TIMEOUT_MS fails, so the composer shows it instead of waiting for good. The service
     * may still take it; sending again with the same `request_id` returns that outcome instead of a second message.
     * `compact_first` compacts the conversation before the message is sent; the service ignores it while a turn runs or
     * messages wait. `reopen` makes a settled Thread active again with the message; one that is refused leaves it settled.
     */
    prompt: async (
      id: string,
      text: string,
      request_id: string,
      mode: PromptMode = 'send',
      extras: PromptExtras & {
        settings?: PromptSettings;
        compact_first?: boolean;
        spec_kit?: SpecKitChoice;
        reopen?: boolean;
      } = {},
    ) => {
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(), PROMPT_TIMEOUT_MS);
      try {
        return await call<Submission>(
          'POST',
          `/api/sessions/${enc(id)}/prompt`,
          { text, request_id, mode, ...extras },
          false,
          late.signal,
        );
      } catch (error) {
        if (late.signal.aborted)
          throw new ApiError(0, `The server did not answer in ${PROMPT_TIMEOUT_MS / 1000} seconds`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    /** Runs a listed command; the rules of a send (409 while a turn runs, no queue or steer). */
    command: (id: string, name: string, args: string, request_id: string, extras: PromptExtras = {}) =>
      slow<Submission>(`/api/sessions/${enc(id)}/command`, { request_id, name, arguments: args, ...extras }),
    commands: async (id: string) =>
      (await call<{ commands: Command[] }>('GET', `/api/sessions/${enc(id)}/commands`)).commands,
    files: (id: string, q: string, limit = 50, signal?: AbortSignal) =>
      call<FileList>('GET', `/api/sessions/${enc(id)}/files?q=${enc(q)}&limit=${limit}`, undefined, false, signal),
    /** Switches the Project folder a started Thread runs in to a new `uam/…` branch or an existing one, at once; 409 with the reason while it cannot (`branch_busy`, `branch_dirty`). */
    switchBranch: (id: string, place: { mode: 'branch' } | { mode: 'switch'; branch: string; remote?: boolean }) =>
      slow<SessionSummary>(`/api/sessions/${enc(id)}/git/branch`, place),
    /** The entries directly inside one folder of the Task's directory ("" is the top), folders first; git decides what is listed. */
    tree: (id: string, dir: string, signal?: AbortSignal) =>
      call<FileList>('GET', `/api/sessions/${enc(id)}/files/tree?dir=${enc(dir)}`, undefined, false, signal),
    upload: uploadFile,
    filePreview,
    createFileGrant: (id: string, path: string, signal: AbortSignal) =>
      call<FileGrant>('POST', `/api/sessions/${enc(id)}/file-grants`, { path }, false, signal),
    revokeFileGrant: (id: string, grantId: string) =>
      call<void>('DELETE', `/api/sessions/${enc(id)}/file-grants/${enc(grantId)}`),
    /** Which of `paths` are files or folders of the Task's directory; a name marked `search` needs `searchFiles`. */
    resolveFiles: (id: string, paths: string[], signal?: AbortSignal) =>
      foregroundRead(
        () =>
          call<{ files: ResolvedFile[] }>(
            'POST',
            `/api/sessions/${enc(id)}/files/resolve`,
            { paths },
            false,
            signal,
            true,
          ),
        signal,
        'low',
      ),
    /** `resolveFiles` with a search of the directory. It can take long, so it takes no place from the other reads. */
    searchFiles: (id: string, paths: string[], signal?: AbortSignal) =>
      call<{ files: ResolvedFile[] }>(
        'POST',
        `/api/sessions/${enc(id)}/files/resolve`,
        { paths, search: true },
        false,
        signal,
        true,
      ),
    attachmentUrl: (id: string, attachmentId: string) => `/api/sessions/${enc(id)}/attachments/${enc(attachmentId)}`,
    /** An image file of the Task's directory, by absolute path or one relative to it. */
    rawFileUrl: (id: string, path: string) => `/api/sessions/${enc(id)}/files/raw?path=${enc(path)}`,
    /** Any file of the Task's directory by its "/"-separated path relative to it, as a path so a page's relative links resolve to its siblings; with `project`, that one file of another Project's folder. */
    viewFileUrl: (id: string, path: string, from: { project?: string } = {}) =>
      `/api/sessions/${enc(id)}/files/view/${path.split('/').map(enc).join('/')}${
        from.project ? `?project=${enc(from.project)}` : ''
      }`,
    /** A published artifact's page: that version's, or without one the latest's (the stable link). */
    artifactUrl: (id: string, artifactId: string, version?: number) =>
      `/api/sessions/${enc(id)}/artifacts/${enc(artifactId)}/${version ? `v/${version}/` : ''}`,
    artifacts: async (id: string, signal?: AbortSignal) =>
      (await call<{ artifacts: Artifact[] }>('GET', `/api/sessions/${enc(id)}/artifacts`, undefined, false, signal))
        .artifacts,
    /** Deletes one version, or without one the whole artifact. */
    deleteArtifact: (id: string, artifactId: string, version?: number) =>
      call<void>(
        'DELETE',
        `/api/sessions/${enc(id)}/artifacts/${enc(artifactId)}${version ? `/versions/${version}` : ''}`,
      ),
    /** A background shell's output after `cursor`; from its start with an empty cursor. */
    backgroundOutput: (id: string, taskId: string, cursor: string) =>
      call<BackgroundOutput>(
        'GET',
        `/api/sessions/${enc(id)}/background-tasks/${enc(taskId)}/output?cursor=${enc(cursor)}`,
      ),
    cancelBackgroundTask: (id: string, taskId: string) =>
      call<{ accepted: true; background_tasks: BackgroundTasks }>(
        'POST',
        `/api/sessions/${enc(id)}/background-tasks/${enc(taskId)}/cancel`,
      ),
    cancel: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/cancel`),
    close: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/close`),
    planReview: (id: string, requestId: string, signal?: AbortSignal) =>
      call<PlanReview>('GET', `/api/sessions/${enc(id)}/plan-reviews/${enc(requestId)}`, undefined, false, signal),
    planDraft: (id: string, signal?: AbortSignal) =>
      call<PlanDraft>('GET', `/api/sessions/${enc(id)}/plan`, undefined, false, signal),
    respond: (id: string, iid: string, answer: Answer) =>
      call<Interaction>('POST', `/api/sessions/${enc(id)}/interactions/${enc(iid)}`, answer),
    /** Drops every session grant of the open conversation: Copilot cannot drop one alone. */
    clearSessionGrants: (id: string) => call<SessionSummary>('DELETE', `/api/sessions/${enc(id)}/session-grants`),
    /** The latest turn's evidence; with `since`, also what changed between `since` and `until`. */
    turnChanges: (id: string, timingId: string, signal?: AbortSignal) =>
      call<TurnChanges>('GET', `/api/sessions/${enc(id)}/turns/${enc(timingId)}/changes`, undefined, false, signal),
    turnTodos: (id: string, timingId: string, signal?: AbortSignal) =>
      call<TurnTodos>('GET', `/api/sessions/${enc(id)}/turns/${enc(timingId)}/todos`, undefined, false, signal),
    todoHistory: (id: string, signal?: AbortSignal) =>
      call<TodoHistory>('GET', `/api/sessions/${enc(id)}/todos/history`, undefined, false, signal),
    /** The provider's estimate of one prompt's AI credits on a credit-budget Thread's model; no `credits` without one. */
    budgetPrediction: (id: string, signal?: AbortSignal) =>
      call<{ credits?: number }>('GET', `/api/sessions/${enc(id)}/budget/prediction`, undefined, false, signal),
    contextBreakdown: (id: string, attribution = false, signal?: AbortSignal) =>
      call<ContextBreakdown>(
        'GET',
        `/api/sessions/${enc(id)}/context${attribution ? '?attribution=true' : ''}`,
        undefined,
        false,
        signal,
      ),
    /** Undefined where the runtime reports no prompt prefix. */
    contextPrefix: async (id: string, signal?: AbortSignal) =>
      (await call<ContextBreakdown>('GET', `/api/sessions/${enc(id)}/context?prefix=true`, undefined, false, signal))
        .prefix,
    /** Null until the conversation has initialized its context. */
    contextHeaviest: async (id: string, signal?: AbortSignal) =>
      (
        await call<{ heaviest: ContextHeaviest | null }>(
          'GET',
          `/api/sessions/${enc(id)}/context/heaviest`,
          undefined,
          false,
          signal,
        )
      ).heaviest,
    evidence: (id: string, look?: { since: string; until: string }, signal?: AbortSignal) =>
      call<TurnEvidence>(
        'GET',
        `/api/sessions/${enc(id)}/evidence${look ? `?since=${enc(look.since)}&until=${enc(look.until)}` : ''}`,
        undefined,
        false,
        signal,
      ),
    /** The receipts of the replies named, at most 64, by the reply's item ID. */
    receipts: (id: string, replies: readonly string[]) =>
      call<Record<string, TurnReceipts>>(
        'GET',
        `/api/sessions/${enc(id)}/receipts?${replies.map((reply) => `reply=${enc(reply)}`).join('&')}`,
      ),
    changes: (id: string, scope: Scope, signal?: AbortSignal) =>
      call<Changes>('GET', `/api/sessions/${enc(id)}/changes?scope=${scope}`, undefined, false, signal),
    changeFile: (id: string, scope: Scope, path: string, signal?: AbortSignal) =>
      call<FileDiff>(
        'GET',
        `/api/sessions/${enc(id)}/changes/file?scope=${scope}&path=${enc(path)}`,
        undefined,
        false,
        signal,
      ),
    /**
     * Puts back one hunk (as the task scope's patch shows it, from its @@ line), or without one the whole file, which `digest`
     * (the listed file's) guards; 409 when the file changed since, or when no commit holds it and the Thread did not create it.
     */
    /**
     * A renamed file's whole-file revert names its old path too, which comes back as `path` goes. `undo` is for a page
     * that asks nothing before it, as the file is `undoable`: one that cannot be undone after all is then refused with
     * the code `no_undo` and changes nothing.
     */
    revertChange: (id: string, path: string, hunk?: string, digest?: string, oldPath?: string, undo?: boolean) =>
      call<Reverted>('POST', `/api/sessions/${enc(id)}/changes/revert`, {
        path,
        hunk,
        digest,
        old_path: oldPath,
        undo,
      }),
    /**
     * Brings back what the revert that answered `undo` took away. It changes nothing when that is used or too old
     * (`undo_gone`), or when a file is not as the revert left it (`undo_changed`): the refusal's message says why.
     */
    undoRevert: (id: string, undo: string) => call<void>('POST', `/api/sessions/${enc(id)}/changes/undo`, { undo }),
    gitInit: (id: string) => slow<void>(`/api/sessions/${enc(id)}/git/init`),
    subagent: (id: string, agentId: string, signal?: AbortSignal) =>
      foregroundRead(
        () =>
          call<SubagentDetail>('GET', `/api/sessions/${enc(id)}/subagents/${enc(agentId)}`, undefined, false, signal),
        signal,
      ),
    /** The Copilot Fusion turns the Thread's conversation recorded, oldest first. */
    fusionTurns: (id: string, signal?: AbortSignal) =>
      foregroundRead(
        () => call<{ turns: Fusion[] }>('GET', `/api/sessions/${enc(id)}/fusion`, undefined, false, signal),
        signal,
      ),
    olderSubagents: (id: string, before: string, signal?: AbortSignal) =>
      foregroundRead(
        () =>
          call<SubagentPage>(
            'GET',
            `/api/sessions/${enc(id)}/subagents?before=${enc(before)}`,
            undefined,
            false,
            signal,
          ),
        signal,
      ),
    subagentHistory: (
      id: string,
      agentId: string,
      before: string,
      signal?: AbortSignal,
      direction: 'older' | 'newer' = 'older',
    ) =>
      foregroundRead(
        () =>
          call<HistoryPage>(
            'GET',
            `/api/sessions/${enc(id)}/subagents/${enc(agentId)}/history?${direction === 'older' ? 'before' : 'after'}=${enc(before)}&view=compact-v1`,
            undefined,
            false,
            signal,
          ),
        signal,
      ),
    itemDiff: (id: string, itemId: string, agentId: string, eventId: string, path: string, signal?: AbortSignal) =>
      foregroundRead(
        () =>
          call<ItemDiffData>(
            'GET',
            `/api/sessions/${enc(id)}/items/${enc(itemId)}/diff?agent_id=${enc(agentId)}&event_id=${enc(eventId)}&path=${enc(path)}`,
            undefined,
            false,
            signal,
          ),
        signal,
      ),
    itemBody: (id: string, itemId: string, agentId: string, signal?: AbortSignal) =>
      foregroundRead(
        () =>
          call<BodyData>(
            'GET',
            `/api/sessions/${enc(id)}/items/${enc(itemId)}?agent_id=${enc(agentId)}`,
            undefined,
            false,
            signal,
          ),
        signal,
      ),
    detailEventsUrl: (
      id: string,
      agentId: string,
      bodies: BodyReference[],
      agentBefore?: string,
      epoch?: string,
      agentUntil?: string,
    ) => `/api/events/detail?${detailEventsQuery(id, agentId, bodies, agentBefore, epoch, agentUntil)}`,
    /** The page's one event stream, opened on Thread `id` (none for null); `watch=1` names it, so watchEvents moves it to another Thread. */
    eventsUrl: (id: string | null) =>
      `/api/events?${id ? `session=${enc(id)}&` : ''}tool_output=delta&history=recent&view=compact-v1&page=${PAGE_ID}&watch=1`,
    /** Points the event stream named `stream` at Thread `id` (none for null); it then sends a `thread` frame. `order` rises with each call, so a late one changes nothing. */
    watchEvents: (stream: string, id: string | null, order: number) =>
      call<void>('POST', '/api/events/watch', { stream, session: id ?? '', order }),

    /** The chart a Task drew with the `uam_chart` call `callId`. */
    chart: (id: string, callId: string, signal?: AbortSignal) =>
      call<Chart>('GET', `/api/sessions/${enc(id)}/chart?call=${enc(callId)}`, undefined, false, signal),
    taskUsageMetrics: (id: string, signal?: AbortSignal) =>
      call<TaskUsageMetrics>('GET', `/api/sessions/${enc(id)}/usage-metrics`, undefined, false, signal),
    taskTimeSplit: (id: string, signal?: AbortSignal) =>
      call<TimeSplit>('GET', `/api/sessions/${enc(id)}/time-split`, undefined, false, signal),
    /** `question` goes to the model; `typed`, what the owner asked, is what the Task keeps. */
    askAside: (id: string, question: string, typed: string, signal?: AbortSignal) =>
      slow<AsideAnswer>(`/api/sessions/${enc(id)}/aside`, { question, typed }, signal),
    asides: (id: string) => call<{ asides: Aside[] }>('GET', `/api/sessions/${enc(id)}/asides`).then((r) => r.asides),
    taskMcp: (id: string, summary = false) =>
      call<McpTaskStatus>('GET', `/api/sessions/${enc(id)}/mcp${summary ? '?summary=1' : ''}`),
    taskMcpAction: (id: string, name: string, action: 'enable' | 'disable' | 'restart') =>
      call<McpTaskStatus>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/${action}?summary=1`),
    reconnectTaskMcp: (id: string) => call<McpTaskStatus>('POST', `/api/sessions/${enc(id)}/mcp/reconnect?summary=1`),
    taskMcpTools: (id: string, name: string) =>
      call<{ tools: McpTool[] }>('GET', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/tools`),
    startMcpSignIn: (id: string, name: string, again: boolean) =>
      call<McpSignIn>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/sign-in`, { again }),
    finishMcpSignIn: (id: string, name: string, url: string) =>
      call<void>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/sign-in/finish`, { url }),
    /** The feature that the Thread builds with Spec Kit, read from disk; null for none. */
    specFeature: async (id: string, signal?: AbortSignal) =>
      (await call<{ feature?: SpecFeature }>('GET', `/api/sessions/${enc(id)}/spec`, undefined, false, signal))
        .feature ?? null,
  };
}
