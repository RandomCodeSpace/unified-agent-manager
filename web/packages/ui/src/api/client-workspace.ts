import { PAGE_ID, dirsQuery, enc, type Transport } from './transport.ts';
import type { MessagePair, PreviousSession } from './types-interactions.ts';
import type {
  AccountUsage,
  Badge,
  CLIRestart,
  DeviceSignIn,
  DirList,
  FileList,
  Meta,
  ProviderAccount,
  ProviderCLI,
  ServiceStatus,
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
  Configuration,
  ConfigurationDefinition,
  ConfigurationDraft,
  ConfigurationFile,
  ConfigurationKind,
  GitLabStatus,
  McpServerInput,
  McpServers,
  PinnedChart,
  Project,
  Routine,
  RoutineInput,
  SearchResults,
  SkillOption,
} from './types-workspace.ts';

export function workspaceEndpoints({ call, slow, runCommand }: Transport) {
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
    meta: () => call<Meta>('GET', '/api/meta'),
    /** The running and installed UAM; the service looks at its binary first, at most every few seconds. */
    service: () => call<ServiceStatus>('GET', '/api/service'),
    /** Restarts the service onto the installed UAM now, or once no Task works or waits. */
    restartService: () => call<ServiceStatus>('POST', '/api/service/restart', {}),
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
      call<{ icon: string; local: boolean }>('POST', `/api/projects/${enc(id)}/icon`, options),
    updateProject: (
      id: string,
      body: {
        name?: string;
        badge?: { icon: string; color: Badge['color'] };
        branch_link?: string;
        output_style?: string;
        skills?: string[] | null;
        branch_prefix?: string;
        check_command?: string;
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
    /** Without `bodies`, agents and skills are listed without `content` (hook and instruction files keep theirs). */
    configuration: (projectId = '', bodies = true) => {
      const query = [projectId ? `project_id=${encodeURIComponent(projectId)}` : '', bodies ? '' : 'content=0']
        .filter(Boolean)
        .join('&');
      return call<Configuration>('GET', `/api/configuration${query ? `?${query}` : ''}`);
    },
    /** One listed file with its content; `path` selects it when several in the scope share the name. */
    configurationFile: (kind: ConfigurationKind, name: string, projectId = '', path?: string) => {
      const query = [
        projectId ? `project_id=${encodeURIComponent(projectId)}` : '',
        path ? `path=${encodeURIComponent(path)}` : '',
      ]
        .filter(Boolean)
        .join('&');
      return call<ConfigurationFile>(
        'GET',
        `/api/configuration/${kind}/${encodeURIComponent(name)}${query ? `?${query}` : ''}`,
      );
    },
    draftConfiguration: (kind: Exclude<ConfigurationKind, 'instructions'>, brief: string, projectId = '') =>
      call<ConfigurationDraft>(
        'POST',
        `/api/configuration/${kind}/draft${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        { brief },
      ),
    saveConfiguration: (
      kind: ConfigurationKind,
      name: string,
      body: { content: string; revision: string; path?: string },
      projectId = '',
    ) =>
      call<ConfigurationFile>(
        'PUT',
        `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        body,
      ),
    setConfigurationDisabled: (
      kind: ConfigurationKind,
      name: string,
      body: { disabled: boolean; revision: string; path: string },
      projectId = '',
    ) =>
      call<ConfigurationFile>(
        'PUT',
        `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        body,
      ),
    deleteConfiguration: (kind: ConfigurationKind, name: string, revision: string, projectId = '', path?: string) =>
      call<void>(
        'DELETE',
        `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        { revision, ...(path ? { path } : {}) },
      ),
    /** Copilot's global disabled-skills setting for one name; applies to every skill with that name and changes no file. */
    setSkillGloballyDisabled: (name: string, disabled: boolean, projectId = '') =>
      call<void>(
        'POST',
        `/api/configuration/skills/global-disabled${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        { name, disabled },
      ),
    listSkills: (source: string, projectId = '') =>
      slow<{ output: string }>(
        `/api/configuration/skills/list${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        { source },
      ),
    installSkills: (source: string, skills: string[], projectId = '') =>
      slow<{ output: string; installed: string[] }>(
        `/api/configuration/skills/install${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
        { source, skills },
      ),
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
    /** Settings → Worktrees: the Thread worktrees, the disk and the ones removed on settling. */
    worktrees: () => call<Worktrees>('GET', '/api/worktrees'),
    /** Removes a listed worktree, keeping its branch; one with changes needs `force` (409 `worktree_unsaved` without). */
    removeWorktree: (path: string, force: boolean) => slow<void>('/api/worktrees/remove', { path, force }),
    /** Settings → Session stats: scans every Copilot session journal on the server and rewrites its key=value file. */
    sessionStats: (scan = false) =>
      call<SessionStats>('GET', scan ? '/api/session-stats?scan=1' : '/api/session-stats'),
    /** Web Push: the service's public key, and this browser's subscription (lib/notify.ts). */
    pushKey: () => call<{ public_key: string }>('GET', '/api/push'),
    pushSubscribe: (subscription: PushSubscriptionJSON) => call<void>('POST', '/api/push/subscribe', subscription),
    pushUnsubscribe: (endpoint: string) => call<void>('POST', '/api/push/unsubscribe', { endpoint }),
    /** The Task this tab shows while it is visible ("" for none): the service pushes no notice for it. */
    viewing: (task: string) => call<void>('POST', '/api/viewing', { page: PAGE_ID, task }),

    /** The custom agents a Task of the Project can run as with this provider: user-invocable ones, metadata only. */
    taskAgents: (projectId: string, provider: string) =>
      call<{ agents: ConfigurationDefinition[] }>(
        'GET',
        `/api/projects/${enc(projectId)}/agents?provider=${encodeURIComponent(provider)}`,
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
    mcpServers: () => call<McpServers>('GET', '/api/mcp'),
    addMcpServer: (body: McpServerInput) => call<McpServers>('POST', '/api/mcp/servers', body),
    updateMcpServer: (name: string, body: McpServerInput) =>
      call<McpServers>('PUT', `/api/mcp/servers/${enc(name)}`, body),
    enableMcpServer: (name: string, enabled: boolean) =>
      call<McpServers>('PATCH', `/api/mcp/servers/${enc(name)}`, { enabled }),
    removeMcpServer: (name: string) => call<McpServers>('DELETE', `/api/mcp/servers/${enc(name)}`),
    routines: (projectId: string) => call<{ routines: Routine[] }>('GET', `/api/projects/${enc(projectId)}/routines`),
    /** Every Project's routines, oldest first. */
    allRoutines: () => call<{ routines: Routine[] }>('GET', '/api/routines'),
    createRoutine: (projectId: string, body: RoutineInput) =>
      call<Routine>('POST', `/api/projects/${enc(projectId)}/routines`, body),
    updateRoutine: (id: string, body: Partial<RoutineInput>) =>
      call<Routine>('PATCH', `/api/routines/${enc(id)}`, body),
    deleteRoutine: (id: string) => call<void>('DELETE', `/api/routines/${enc(id)}`),
    runRoutine: (id: string) => call<Routine>('POST', `/api/routines/${enc(id)}/run`),
  };
}
