import { PAGE_ID, dirsQuery, enc, type Transport } from './transport.ts';
import type { MessagePair, PreviousSession } from './types-interactions.ts';
import type {
  AccountUsage,
  BackupPreview,
  BackupRestore,
  Backups,
  Badge,
  CLIRestart,
  CleanResult,
  DeviceSignIn,
  DirList,
  FileList,
  Meta,
  ProviderAccount,
  ProviderCLI,
  ServiceStatus,
  Health,
  KeptBranch,
  Alerts,
  AlertsChange,
  SessionStats,
  Settings,
  SettingsPatch,
  TokenPriceCatalog,
  TokenUsageReport,
  UtilityLog,
  Worktrees,
} from './types-platform.ts';
import type { SessionSummary } from './types-session.ts';
import type {
  BranchLinkDetection,
  BranchList,
  CheckCommandFound,
  ConfigurationDefinition,
  GitLabStatus,
  PinnedChart,
  Project,
  Routine,
  RoutineInput,
  SearchResults,
  SkillOption,
  SpecExtensionResult,
  SpecExtensions,
  IssueStart,
  OpenIssues,
  SpecIssue,
  SpecIssueStatus,
  SpecSuggestions,
  SpecOrgChoices,
  SpecSetupResult,
  SpecState,
  SpecTool,
  SpecsRepoChoice,
  SpecsRepoFolder,
} from './types-workspace.ts';

export function workspaceEndpoints({ call, download, slow, runCommand, uploadBackup }: Transport) {
  return {
    directoryAccess: (scope: 'projects' | 'sessions', id: string, signal?: AbortSignal) =>
      call<{ directories: string[] | null; project_id?: string; project_directories?: string[] }>(
        'GET',
        `/api/${scope}/${enc(id)}/directories`,
        undefined,
        false,
        signal,
      ),
    changeDirectory: (scope: 'projects' | 'sessions', id: string, action: 'grant' | 'revoke', dir: string) =>
      call<{ directories: string[] | null; deferred?: number }>('POST', `/api/${scope}/${enc(id)}/directories`, {
        action,
        dir,
      }),
    auth: () => call<{ authenticated: boolean; required?: boolean }>('GET', '/api/auth'),
    login: (token: string) => call<void>('POST', '/api/login', { token }),
    logout: () => call<void>('POST', '/api/logout'),
    /** Ends every other browser's sign-in. `push_endpoint` is this browser's push subscription, the only one kept. */
    signOutOthers: (push_endpoint: string) => call<void>('POST', '/api/logout/others', { push_endpoint }),
    /** Replaces the access token, which is answered this once, and signs out every other browser. */
    newAccessToken: (push_endpoint: string) => call<{ token: string }>('POST', '/api/access-token', { push_endpoint }),
    meta: () => call<Meta>('GET', '/api/meta'),
    /** The running and installed UAM; the service looks at its binary first, at most every few seconds. */
    service: () => call<ServiceStatus>('GET', '/api/service'),
    /** Restarts the service onto the installed UAM now (when `now` is true), or once no Task works or waits. */
    restartService: (options?: { now?: boolean }) =>
      call<ServiceStatus>('POST', '/api/service/restart', options?.now ? { now: true } : {}),
    /** Cancels a pending service restart that has not begun. */
    cancelRestartService: () => call<ServiceStatus>('DELETE', '/api/service/restart'),
    account: (provider: string) => call<ProviderAccount>('GET', `/api/providers/${enc(provider)}/account`),
    /** The token goes to the provider's runtime only; nothing here keeps it. */
    signIn: (provider: string, token: string) =>
      call<ProviderAccount>('POST', `/api/providers/${enc(provider)}/account/sign-in`, { token }),
    signOut: (provider: string) => call<ProviderAccount>('POST', `/api/providers/${enc(provider)}/account/sign-out`),
    /** Starts a device-code sign-in, or returns the one in progress. */
    startDeviceSignIn: (provider: string) =>
      call<DeviceSignIn>('POST', `/api/providers/${enc(provider)}/account/device`),
    deviceSignIn: (provider: string) => call<DeviceSignIn>('GET', `/api/providers/${enc(provider)}/account/device`),
    cancelDeviceSignIn: (provider: string) => call<void>('DELETE', `/api/providers/${enc(provider)}/account/device`),
    /** Clears the linked account and signs out a sign-in the runtime stored; the next sign-in links its account. */
    unlink: (provider: string) => call<ProviderAccount>('DELETE', `/api/providers/${enc(provider)}/account/link`),
    /** The CLI's versions and update job, as last checked; `refresh` checks for a newer release first. */
    providerCli: (provider: string, refresh = false) =>
      call<ProviderCLI>('GET', `/api/providers/${enc(provider)}/cli${refresh ? '?refresh=1' : ''}`),
    /** Starts the update to the release the server picked, or returns the one running. */
    updateProviderCli: (provider: string) =>
      call<ProviderCLI>('POST', `/api/providers/${enc(provider)}/cli/update`, {}),
    /** Stops the provider's runtime whatever runs on it; working Threads stop, idle ones reopen on their next use. */
    restartProviderCli: (provider: string) =>
      call<CLIRestart>('POST', `/api/providers/${enc(provider)}/cli/restart`, {}),
    previous: (id: string) => call<PreviousSession[]>('GET', `/api/projects/${enc(id)}/previous`),
    importPrevious: (id: string, conversationId: string) =>
      call<SessionSummary>('POST', `/api/projects/${enc(id)}/previous/${enc(conversationId)}/import`),

    projects: async () => (await call<{ projects: Project[] }>('GET', '/api/projects')).projects,
    createProject: (body: { dir: string; name?: string }) => call<Project>('POST', '/api/projects', body),
    suggestProjectIcon: (id: string, options: { assign?: boolean; exclude?: string }) =>
      call<{ icon: string; local: boolean; image?: Badge['image'] }>('POST', `/api/projects/${enc(id)}/icon`, options),
    updateProject: (
      id: string,
      body: {
        name?: string;
        badge?: { icon: string; color: Badge['color']; pinned?: boolean };
        branch_link?: string;
        output_style?: string;
        skills?: string[] | null;
        branch_prefix?: string;
        check_command?: string;
        setup_command?: string;
        step_agents?: Record<string, string>;
      },
    ) => call<Project>('PATCH', `/api/projects/${enc(id)}`, body),
    /** The check command found in each Project's folder, by Project ID; a Project with none is absent. */
    checkCommands: () => call<Record<string, CheckCommandFound>>('GET', '/api/check-commands'),
    detectBranchLink: (id: string) => call<BranchLinkDetection>('POST', `/api/projects/${enc(id)}/branch-link/detect`),
    deleteProject: (id: string) => call<void>('DELETE', `/api/projects/${enc(id)}`),
    /** Subdirectories of an absolute directory; the service user's home without `path`. Dot-folders only with `hidden`; the 1,000 cap counts what is listed. */
    listDirs: (path?: string, hidden = false, filter = '') =>
      call<DirList>('GET', `/api/fs/dirs${dirsQuery(path, hidden, filter)}`),
    makeDir: (parent: string, name: string) => call<{ path: string }>('POST', '/api/fs/dirs', { parent, name }),

    webSettings: () => call<Settings>('GET', '/api/settings'),
    gitlabStatus: (projectId = '') =>
      call<GitLabStatus>('GET', `/api/glab${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    /** The service refuses an unknown key or value with 400 and changes nothing. */
    updateWebSettings: (body: SettingsPatch) => call<Settings>('PATCH', '/api/settings', body),
    /** Starts the settle check of every finished Thread not checked yet; `threads` is how many it checks. */
    suggestSettle: () => call<{ threads: number }>('POST', '/api/settle-check'),
    /** The model IDs an OpenAI-compatible endpoint lists; the service fetches them with the named key variable. */
    discoverModels: (body: {
      name?: string;
      base_url: string;
      api_key_env: string;
      api_key?: string;
      wire_api?: string;
    }) =>
      call<{ models: string[]; truncated?: boolean; key_present: boolean }>(
        'POST',
        '/api/settings/custom-models/discover',
        body,
      ),
    testDecisionModel: (body: {
      name: string;
      base_url: string;
      api_key_env: string;
      api_key?: string;
      wire_api?: string;
      model_id: string;
      system_one?: boolean;
    }) => call<{ ok: true }>('POST', '/api/settings/custom-models/test-decision', body),
    /** The cached account quotas; never calls the provider. */
    usage: () => call<AccountUsage>('GET', '/api/usage'),
    tokenUsage: () => call<TokenUsageReport>('GET', '/api/usage/tokens'),
    tokenPrices: () => call<TokenPriceCatalog>('GET', '/api/usage/prices'),
    utility: (before?: number, limit = 25) =>
      call<UtilityLog>('GET', `/api/utility?limit=${limit}${before ? `&before=${before}` : ''}`),
    /** Settings → Worktrees: the Thread worktrees, the disk and the ones removed on settling. `sizes`: the last list with the sizes measured since, which reads no branch again. */
    worktrees: (sizes = false) => call<Worktrees>('GET', sizes ? '/api/worktrees?sizes=1' : '/api/worktrees'),
    /** Removes a listed worktree, keeping its branch; one with changes needs `force` (409 `worktree_unsaved` without). */
    removeWorktree: (path: string, force: boolean) => slow<void>('/api/worktrees/remove', { path, force }),
    /** The hourly clean-up, now: what is merged goes, on the remote too. */
    cleanMerged: () => slow<CleanResult>('/api/worktrees/clean', {}),
    /** A page shows that UAM deletes merged branches on origin too (`Settings.remote_notice`), or its owner closed that. */
    remoteNotice: (closed: boolean) => call<void>('POST', '/api/worktrees/remote-notice', { closed }),
    /** Deletes one branch UAM made, merged or not, at the commit that was shown; a copy on the remote stays. */
    removeBranch: ({ project_id, branch, tip }: KeptBranch) =>
      slow<void>('/api/worktrees/branch/remove', { project_id, branch, tip }),
    /** Settings → Session stats: scans every Copilot session journal on the server and rewrites its key=value file. */
    health: () => call<Health>('GET', '/api/health'),
    /** The report's file, with the checks as `health` answered them last. */
    healthReport: () => download('/api/health/report'),
    /** Settings → Alerts: the notices sent to a web address. */
    alerts: () => call<Alerts>('GET', '/api/alerts'),
    changeAlerts: (body: AlertsChange) => call<Alerts>('PATCH', '/api/alerts', body),
    /** Sends one alert to the saved address and says what happened. */
    testAlerts: () => call<{ ok: boolean; text: string }>('POST', '/api/alerts/test', {}),
    sessionStats: (scan = false) =>
      call<SessionStats>('GET', scan ? '/api/session-stats?scan=1' : '/api/session-stats'),
    /** Settings → Backups: the list, the run in progress and the size estimate. */
    backups: () => call<Backups>('GET', '/api/backups'),
    /** Starts a backup in the background; a passphrase includes keys and tokens, encrypted. */
    makeBackup: (body: { usage_detail: boolean; passphrase?: string }) =>
      call<{ id: string }>('POST', '/api/backups', body),
    uploadBackup,
    /** Cancels the running job, or dismisses a failed one; answers the page as GET does. */
    cancelBackup: () => call<Backups>('DELETE', '/api/backups/running'),
    deleteBackup: (id: string) => call<void>('DELETE', `/api/backups/${enc(id)}`),
    backupDownloadUrl: (id: string) => `/api/backups/${enc(id)}/download`,
    previewBackup: (id: string, passphrase?: string) =>
      call<BackupPreview>(
        'POST',
        `/api/backups/${enc(id)}/preview`,
        passphrase ? { passphrase } : {},
        false,
        undefined,
        true,
      ),
    /** Replaces UAM's data with the backup's; UAM restarts when it is done. A wrong passphrase answers 422 with `tries_left`. */
    restoreBackup: (id: string, body: BackupRestore) =>
      call<{ id: string } | undefined>('POST', `/api/backups/${enc(id)}/restore`, body).catch(
        (err: unknown): undefined => {
          // A 202 with no body: the restore runs all the same.
          if (!(err instanceof SyntaxError)) throw err;
        },
      ),
    /** Web Push: the service's public key, and this browser's subscription (lib/notify.ts). */
    pushKey: () => call<{ public_key: string }>('GET', '/api/push'),
    pushSubscribe: (subscription: PushSubscriptionJSON) => call<void>('POST', '/api/push/subscribe', subscription),
    pushUnsubscribe: (endpoint: string) => call<void>('POST', '/api/push/unsubscribe', { endpoint }),
    /** The Task this tab shows while it is visible ("" for none): the service marks it read and pushes no notice for it. A visible tab also has the line of a full disk. */
    viewing: (task: string, visible: boolean) => call<void>('POST', '/api/viewing', { page: PAGE_ID, task, visible }),
    /** Marks these Threads as read in every browser; opening one does so by itself (`viewing`). */
    markRead: (tasks: string[]) => call<void>('POST', '/api/read', { tasks }),

    /** The custom agents a Task of the Project can run as with this provider: user-invocable ones, metadata only. */
    taskAgents: (projectId: string, provider: string) =>
      call<{ agents: ConfigurationDefinition[] }>(
        'GET',
        `/api/projects/${enc(projectId)}/agents?provider=${encodeURIComponent(provider)}`,
      ),
    /** The agents a step can be mapped to: the ones the model may start, without built-in and Spec Kit's own agents. Without a Project, Copilot's user, plugin and remote agents; with one, also the Project's own. */
    stepAgents: (projectId: string | null, provider: string) =>
      call<{ agents: ConfigurationDefinition[] }>(
        'GET',
        `${projectId ? `/api/projects/${enc(projectId)}` : '/api'}/step-agents?provider=${encodeURIComponent(provider)}`,
      ),
    /** The skills a Thread of the Project can be offered, without uam's own, and the Project's own list, absent for every skill (`thread-skills-v1`). */
    projectSkills: (projectId: string) =>
      call<{ skills: SkillOption[]; project_skills?: string[] }>('GET', `/api/projects/${enc(projectId)}/skills`),
    /** `limit`: how many deliveries the allow covers (the service's default when absent). */
    messagePair: (
      id: string,
      action: 'allow' | 'deny' | 'reset' | 'unlink',
      link = false,
      limit?: number,
      messageId?: string,
    ) =>
      call<MessagePair | undefined>(
        'POST',
        `/api/message-pairs/${enc(id)}/${action}`,
        action === 'allow' ? { link, limit, message_id: messageId } : undefined,
      ),
    /** Changes how many deliveries an allowed pair's allowance covers. */
    messagePairLimit: (id: string, limit: number) =>
      call<MessagePair | undefined>('POST', `/api/message-pairs/${enc(id)}/limit`, { limit }),

    /** The same listing for a Project's directory: a new Task's `@` picker, before the Task exists. */
    projectFiles: (id: string, q: string, limit = 50, base?: string) =>
      call<FileList>(
        'GET',
        `/api/projects/${enc(id)}/files?q=${enc(q)}&limit=${limit}${base ? `&base=${enc(base)}` : ''}`,
      ),
    /** The branches a new worktree can start from, local and remote, most recently committed first. */
    projectBranches: (id: string, signal?: AbortSignal) =>
      call<BranchList>('GET', `/api/projects/${enc(id)}/branches`, undefined, false, signal),
    runCommand,
    cancelCommand: (projectId: string, runId: string) =>
      call<void>('POST', `/api/projects/${enc(projectId)}/terminal/cancel`, { run_id: runId }),
    search: (q: string, signal?: AbortSignal) =>
      call<SearchResults>('GET', `/api/search?q=${enc(q)}`, undefined, false, signal),
    pinnedCharts: async (projectId: string, signal?: AbortSignal) =>
      (await call<{ charts: PinnedChart[] }>('GET', `/api/projects/${enc(projectId)}/charts`, undefined, false, signal))
        .charts,
    /** Runs an owner-pinned chart's command again, no model involved: at most once a minute (429 sooner). */
    refreshChart: (projectId: string, chartId: string) =>
      call<PinnedChart>('POST', `/api/projects/${enc(projectId)}/charts/${enc(chartId)}/refresh`, {}),
    unpinChart: (projectId: string, chartId: string) =>
      call<void>('DELETE', `/api/projects/${enc(projectId)}/charts/${enc(chartId)}`),
    routines: (projectId: string) => call<{ routines: Routine[] }>('GET', `/api/projects/${enc(projectId)}/routines`),
    /** Every Project's routines, oldest first. */
    allRoutines: () => call<{ routines: Routine[] }>('GET', '/api/routines'),
    createRoutine: (projectId: string, body: RoutineInput) =>
      call<Routine>('POST', `/api/projects/${enc(projectId)}/routines`, body),
    updateRoutine: (id: string, body: Partial<RoutineInput>) =>
      call<Routine>('PATCH', `/api/routines/${enc(id)}`, body),
    deleteRoutine: (id: string) => call<void>('DELETE', `/api/routines/${enc(id)}`),
    runRoutine: (id: string) => call<Routine>('POST', `/api/routines/${enc(id)}/run`),
    /** The folders a specs repo can be: Project folders, recent folders and their neighbours, git checkouts first. */
    specsRepos: async () => (await call<{ folders: SpecsRepoFolder[] }>('GET', '/api/specs-repos')).folders,
    /** One folder as the chooser lists it. */
    checkSpecsRepo: (dir: string, signal?: AbortSignal) =>
      call<SpecsRepoFolder>('GET', `/api/specs-repos/check?dir=${enc(dir)}`, undefined, false, signal),
    /** New specs repo: makes `name` in `parent` and runs git init there; nothing is pushed. */
    createSpecsRepo: (parent: string, name: string) =>
      call<SpecsRepoFolder>('POST', '/api/specs-repos', { parent, name }),
    /** Where a Project's new specs go: a specs repo, or null for its own folder. Nothing moves. */
    setSpecsRepo: (id: string, specsRepo: SpecsRepoChoice | null) =>
      call<Project>('PUT', `/api/projects/${enc(id)}/specs-repo`, { specs_repo: specsRepo }),
    /** The spec tools in a Project's folder, for a new Thread's draft (no `thread` or `feature`). */
    projectSpec: (id: string, signal?: AbortSignal) =>
      call<SpecState>('GET', `/api/projects/${enc(id)}/spec`, undefined, false, signal),
    /** Whether the Project offers From issue; the service checks glab's sign-in once per host and keeps it a while. */
    specIssueStatus: (id: string, signal?: AbortSignal) =>
      call<SpecIssueStatus>('GET', `/api/projects/${enc(id)}/spec/issue`, undefined, false, signal),
    /** Reads one issue of the Project's GitLab project: `#128`, `128` or its address. */
    readSpecIssue: (id: string, ref: string) => call<SpecIssue>('POST', `/api/projects/${enc(id)}/spec/issue`, { ref }),
    /** The open issues of the Project's repository; the service keeps its answer for a minute. */
    openIssues: (id: string, signal?: AbortSignal) =>
      call<OpenIssues>('GET', `/api/projects/${enc(id)}/issues`, undefined, false, signal),
    /** Reads one open issue, for a new Thread that does `instruction` with it. */
    readIssue: (id: string, number: number, instruction: string) =>
      call<IssueStart>('POST', `/api/projects/${enc(id)}/issues/${number}`, { instruction }),
    /** "Not in this Project": stops offering to set a spec tool up there. */
    dismissSpecSetup: (id: string) => call<void>('POST', `/api/projects/${enc(id)}/spec`, { action: 'dismiss_setup' }),
    /** Offer again: offers to set a spec tool up in the Project again; the answer is the Project's state. */
    offerSpecSetup: (id: string) => call<SpecState>('POST', `/api/projects/${enc(id)}/spec`, { action: 'offer_setup' }),
    /**
     * Runs the tool's own init (or adds Copilot to it) in the Project's folder; it may take up to a minute. An init first
     * writes the org files, with `org_files` changing or skipping their defaults for this Project.
     */
    setupSpec: (id: string, tool: SpecTool, mode: 'init' | 'add_copilot', org_files?: SpecOrgChoices) =>
      slow<SpecSetupResult>(`/api/projects/${enc(id)}/spec/setup`, { tool, mode, ...(org_files && { org_files }) }),
    /**
     * The Spec Kit extensions built into `specify` and listed in the org catalogs, with the Projects that have each;
     * `refresh` reads the catalogs again.
     */
    specExtensions: (refresh = false, signal?: AbortSignal) =>
      call<SpecExtensions>('GET', `/api/spec/extensions${refresh ? '?refresh=1' : ''}`, undefined, false, signal),
    /** The Spec Kit extensions suggested for a Project; the first read after a catalog change may wait on the Utility model. */
    specSuggestions: (projectId: string, refresh = false, signal?: AbortSignal) =>
      call<SpecSuggestions>(
        'GET',
        `/api/projects/${enc(projectId)}/spec/suggestions${refresh ? '?refresh=1' : ''}`,
        undefined,
        false,
        signal,
      ),
    /**
     * "Not useful" (`dismiss`) hides a suggestion for the Project until the catalog changes; `undo` brings it back.
     * `catalog` is the list's `catalog`: the service refuses (409) a change for catalogs that changed since.
     */
    changeSpecSuggestion: (
      projectId: string,
      body: { action: 'dismiss' | 'undo'; id: string; source: string; catalog: string },
    ) => call<void>('POST', `/api/projects/${enc(projectId)}/spec/suggestions`, body),
    /** Installs or removes a Spec Kit extension in a Project with Spec Kit's own command. */
    changeSpecExtension: (
      projectId: string,
      body: { action: 'install' | 'remove'; id: string; version: string; source: string },
    ) => slow<SpecExtensionResult>(`/api/projects/${enc(projectId)}/spec/extensions`, body),
  };
}
