// The settings that a search can find, by page: their names, other words for them, what they are now and what they can be.
// The pages themselves come only when one opens, so nothing here may import one.

import {
  DEFAULT_COMPACT_THRESHOLD,
  PROVIDER_LABEL,
  assistedUnavailable,
  modelCatalog,
  provider as providerOf,
  resolveTaskDefaults,
  type AlertFormat,
  type AlertKind,
  type ProviderInfo,
  type Settings,
} from '../../api';
import { formatCount } from '../../lib/cost';
import { cheapestLabel, effortLabel, modelChoices, sizeLabel, UTILITY_NONE } from '../../lib/models';
import type { Motion } from '../../lib/motion';
import { currentLook, type Look, type Theme } from '../../lib/theme';
import { counted } from '../../lib/worktrees';
import type { AddSetting, Catalog, SearchSources } from './parts';

/** The id of the prices on the page of the models. */
export const PRICES = 'token-prices';

/** Every feature's switch is found in Features, on or off. */
export function searchFeatures(add: AddSetting, { settings: s }: SearchSources) {
  const words = 'specification plan tasks specify speckit company constitution extensions';
  add('features', 'spec-kit', 'Spec Kit', words, !!s.spec_kit);
  if (s.spec_kit) {
    add('features', 'spec-kit-constitution', 'Company constitution', 'spec kit rules principles path address');
    add('features', 'spec-kit-extensions', 'Extensions to install', 'spec kit extension names');
  }
  add('features', 'check-gate', 'Check gate', 'check command tests', !!s.check_gate);
  const peer = 'threads can message each other messaging peer link projects uam_send';
  add('features', 'thread-messages', 'Thread messaging', peer, s.thread_messages !== false);
  const events = 'issue label pipeline pull merge request';
  add('features', 'routine-events', 'Event triggers for routines', events, !!s.routine_events);
  add('features', 'backups', 'Backups', 'backup export import restore', !!s.backups);
  const launch = 'launch card create thread other projects high risk mode allow all';
  add('features', 'allow-all-launch', 'Start threads without confirmation', launch, !!s.allow_all_launch);
  add('features', 'autopilot', 'Autopilot', 'unattended execution high risk mode', !!s.autopilot);
  const merge = 'auto merge automerge squash pull request checks ci high risk';
  add('features', 'merge-when-green', 'Merge when green', merge, !!s.merge_when_green);
  const browser = 'edge chrome computer sign-in web page uam_browser high risk';
  add('features', 'my-browser', 'My browser', browser, !!s.my_browser);
  const computer = 'windows powershell command script uam_powershell high risk';
  add('features', 'my-computer', 'My computer', computer, !!s.my_computer);
}

/** The compaction thresholds that a person can choose, in percent. */
export const COMPACT_THRESHOLDS = [50, 55, 60, 65, 70, 75, 80, 85, 90];

/** What a new thread uses today: the setting checked against the live catalog, or the provider's own defaults until it is set. */
export function newThreadDefaults(meta: Catalog, settings: Settings) {
  const value = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
  if (!value) return null;
  const chosen = providerOf(meta, value.provider);
  const catalog = modelCatalog(meta, value.provider);
  const model = catalog.find((m) => m.id === value.model);
  const modes = [
    { value: 'safe', label: 'Safe' },
    ...(value.mode === 'assisted' || (chosen?.capabilities.assisted_permissions && !assistedUnavailable(chosen))
      ? [{ value: 'assisted', label: 'Assisted' }]
      : []),
    { value: 'yolo', label: 'Allow all' },
  ];
  const sizes = [
    ...(model?.context_sizes?.some((s) => s.id === 'default') ? [] : [{ value: 'default', label: 'Default' }]),
    ...(model?.context_sizes ?? []).map((s) => ({
      value: s.id as string,
      label: `${sizeLabel(s.id)}, ${formatCount(s.tokens)}`,
    })),
  ];
  const efforts = [
    { value: '', label: 'Default' },
    ...(model?.efforts ?? []).map((e) => ({ value: e, label: effortLabel(e) })),
  ];
  return { value, chosen, catalog, model, modes, sizes, efforts };
}

export function searchNewThreads(add: AddSetting, { settings, meta }: SearchSources) {
  const now = newThreadDefaults(meta, settings);
  const labels = (items: { label: string }[]) => items.map((item) => item.label);
  if (now) {
    const { value, chosen, catalog, model, modes, sizes, efforts } = now;
    const mode = 'default permissions prompts ask yolo';
    add('new-threads', 'new-threads-mode', 'Approval mode', mode, labelOf(modes, value.mode), labels(modes));
    if (catalog.length)
      add(
        'new-threads',
        'new-threads-model',
        'Model',
        'default provider',
        model?.name,
        modelChoices(catalog, settings.hidden_models?.[chosen?.name ?? ''], value.model)
          .filter((m) => !m.note)
          .map((m) => m.model.name),
      );
    const effort = 'default reasoning thinking';
    add('new-threads', 'new-threads-effort', 'Effort', effort, labelOf(efforts, value.effort), labels(efforts));
    const size = value.context_size || 'default';
    add('new-threads', 'new-threads-context', 'Context size', 'window tokens', labelOf(sizes, size), labels(sizes));
  }
  add(
    'new-threads',
    'compact-threshold',
    'Compact the conversation when its context reaches',
    'compaction threshold',
    `${settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD}%`,
    COMPACT_THRESHOLDS.map((n) => `${n}%`),
  );
  const issues = 'github gitlab gh glab issue list story assigned to me link start several threads';
  add('new-threads', 'open-issues', 'Open issues on the new thread page', issues, !!settings.open_issues);
  const prompt = 'system prompt rules main agent copilot working';
  add('new-threads', 'own-prompt', 'Use the instructions of UAM', prompt, !!settings.own_prompt);
  if (settings.own_prompt)
    add('new-threads', 'agent-prompt', 'Instructions', prompt, settings.agent_prompt ? 'Your own text' : 'Default');
  add(
    'new-threads',
    'output-styles',
    'Output styles',
    'default style tone formatting library add',
    settings.output_style || PROVIDER_LABEL,
    [PROVIDER_LABEL, ...[...(meta?.output_styles ?? []), ...(settings.output_styles ?? [])].map((s) => s.name)],
  );
}

/** How often finished Threads are checked for the settle suggestion, in minutes (store.SettleCheckMinutes). */
export const SETTLE_CHECK_MINUTES = [5, 15, 30, 60];

export const DEFAULT_SETTLE_CHECK_MINUTES = 15;

export const SEND = [
  { value: 'steer', label: 'Send now' },
  { value: 'queue', label: 'After this turn' },
];

/** The choices of Resume interrupted turns; In Allow all is the default. */
export const RESUME_TURNS = [
  { value: 'never', label: 'Never' },
  { value: 'allow_all', label: 'In Allow all' },
  { value: 'always', label: 'Always' },
];

const labelOf = (items: { value: string; label: string }[], value: string) =>
  items.find((item) => item.value === value)?.label;

const labels = (items: { label: string }[]) => items.map((item) => item.label);

export function searchConversation(add: AddSetting, { settings: s }: SearchSources) {
  const send = labelOf(SEND, s.send_default);
  add(
    'conversation',
    'send-default',
    'Enter while a thread is running',
    'keyboard steer queue composer',
    send,
    labels(SEND),
  );
  add('conversation', 'suggest-replies', 'Suggest replies', 'suggested reply', s.suggest_replies !== false);
  add('conversation', 'suggest-settle', 'Suggest settling', 'settle finished', s.suggest_settle !== false);
  if (s.suggest_settle !== false)
    add(
      'conversation',
      'settle-check-minutes',
      'Check finished threads every',
      'settle interval minutes',
      `${s.settle_check_minutes ?? DEFAULT_SETTLE_CHECK_MINUTES} min`,
      SETTLE_CHECK_MINUTES.map((n) => `${n} min`),
    );
  const limit = 'limit parallel concurrent waiting line start memory rate limit';
  add(
    'conversation',
    'thread-limit',
    'Limit the threads that work at the same time',
    limit,
    s.thread_limit ? String(s.thread_limit) : 'No limit',
  );
  add('conversation', 'failure-retry', 'Retry failed turns', 'rate limit context full', s.failure_retry !== false);
  const fusion = 'rate limit auto mode recovery fallback';
  add(
    'conversation',
    'auto-mode-recovery',
    'Offer Fusion when a model is rate-limited',
    fusion,
    !!s.auto_mode_recovery,
  );
  add(
    'conversation',
    'resume-interrupted',
    'Resume interrupted turns',
    'restart reboot crash never always allow all',
    labelOf(RESUME_TURNS, s.resume_turns ?? 'allow_all'),
    labels(RESUME_TURNS),
  );
}

export function searchWorktrees(add: AddSetting, { settings }: SearchSources) {
  add('worktrees', 'default-project-dir', 'Default project location', 'folder directory home path');
  add(
    'worktrees',
    'threads-in-folder',
    'New threads in',
    'place folder worktree branch origin default checkout',
    settings.threads_in_folder ? 'Project folder' : 'New worktree',
    ['New worktree', 'Project folder'],
  );
  add('worktrees', 'branch-prefix', 'Branch prefix', 'branch name');
  add('worktrees', 'worktree-folder', 'Worktree folder', 'worktreePathTemplate path location');
  const remote = 'clean up origin github gitlab push';
  add(
    'worktrees',
    'delete-remote-branches',
    'Delete merged branches on the remote too',
    remote,
    !settings.keep_remote_branches,
  );
  const setup = 'worktree setup install dependencies ports .worktreeinclude';
  add('worktrees', 'setup-commands', 'Setup command of each project', setup);
  if (settings.check_gate)
    add('worktrees', 'check-commands', 'Check command of each project', 'check gate commands tests');
}

export function searchGit(add: AddSetting, { settings: s }: SearchSources) {
  const fix = 'send failed pipelines back to the thread ci actions fix loop';
  add('git', 'ci-fix-loop', 'Failed pipelines', fix, !!s.ci_fix_loop);
  const review = 'send review comments back to the thread pr pull request feedback';
  add('git', 'review-feedback', 'Review comments', review, !!s.review_feedback);
  const investigate = 'automatic investigation ci utility';
  add('git', 'gitlab-auto', 'Investigate failed GitLab pipelines', investigate, !!s.gitlab_auto_investigate);
  add('git', 'ship', 'Ship', 'commit push open merge pull request one click', !!s.ship);
  const second = 'ship second opinion reviewer check';
  if (s.ship) add('git', 'ship-review', 'Review by a second model', second, !!s.ship_review);
  add('git', 'git-commit-prompt', 'Commit messages', 'git conventional prompt');
  add('git', 'git-mr-prompt', 'Pull and merge requests', 'git pr mr description prompt');
  const trailer = 'coauthor co-authored-by attribution trailer';
  add('git', 'git-coauthor', 'Co-author', trailer, !!s.coauthor?.enabled);
}

export function searchModels(add: AddSetting) {
  add('models', PRICES, 'Token costs', 'prices pricing usd dollars model input output cache read write litellm');
  add('models', 'providers', 'Add provider', 'custom byom endpoint openai compatible api key base url decision');
}

/** The Decision model's choices: the account's own, each provider's, and the custom models with that role. */
export function decisionItems(providers: ProviderInfo[], settings: Settings) {
  const active = settings.decision_model ?? '';
  const first = providers.find((p) => p.available && p.capabilities.decision_model);
  const items = [
    { value: '', label: first ? `Account default, ${first.capabilities.decision_model}` : 'Account default' },
    ...providers.flatMap((p) =>
      (p.capabilities.decision_models ?? []).map((m) => ({
        value: `${p.name}/${m.id}`,
        label: `${p.display_name}, ${m.name}`,
        disabled: !p.available,
      })),
    ),
    ...(settings.custom_models ?? [])
      .filter((m) => m.role)
      .map((m) => ({
        value: `custom:${m.name}/${m.model_id}`,
        label: `${m.name}, ${m.display_name || m.model_id}`,
        disabled: m.key_present === false,
      })),
  ];
  if (!items.some((item) => item.value === active))
    items.push({ value: active, label: `${active} (unavailable)`, disabled: true });
  return items;
}

/** The Utility model's name for a provider's choice: None, a model by ID (its name when the catalog lists it), or Cheapest. */
function utilityModelName(utility: ProviderInfo, choice: string): string {
  if (choice === UTILITY_NONE) return 'None';
  if (choice) return utility.models.find((m) => m.id === choice)?.name ?? choice;
  return cheapestLabel(utility);
}

/** The providers whose models can be the Utility model. */
export const titledProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.titles);

export function searchBackgroundAI(add: AddSetting, { settings, meta }: SearchSources) {
  const titled = titledProviders(meta);
  for (const p of titled) {
    const choice = settings.title_model?.[p.name] ?? '';
    add(
      'background',
      `utility-model-${p.name}`,
      titled.length === 1 ? 'Utility model' : `Utility model of ${p.display_name}`,
      'titles drafts',
      utilityModelName(p, choice),
      [
        cheapestLabel(p),
        'None (no utility AI)',
        ...modelChoices(p.models, settings.hidden_models?.[p.name], choice)
          .filter((m) => !m.note)
          .map((m) => m.model.name),
      ],
    );
  }
  const decisions = decisionItems(meta?.providers ?? [], settings);
  add(
    'background',
    'decision-model',
    'Decision model',
    'settle checks title ci failure classification project icon',
    decisions.find((d) => d.value === (settings.decision_model ?? ''))?.label,
    decisions.map((d) => d.label),
  );
  add('background', 'utility-limit', 'Daily limit', 'calls budget credits no unlimited');
  const retitle = 'title rename decision';
  add('background', 'retitle-threads', 'Retitle threads as they change', retitle, !!settings.retitle_threads);
}

/** The providers that sign in to an account. */
export const accountProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.account);

export function searchAccounts(add: AddSetting, { meta }: SearchSources) {
  for (const p of accountProviders(meta)) {
    const words = 'copilot account sign in out token change github device code';
    add('accounts', `account-${p.name}`, p.display_name, words);
    add('accounts', 'copilot-token', p.signed_out ? 'Sign in with a token' : 'Use another token', 'copilot github pat');
    if (p.capabilities.cli_update)
      add('accounts', 'copilot-cli', 'Copilot CLI', 'version update restart runtime connections stalled');
  }
  add('accounts', 'gitlab', 'GitLab', 'host token glab pat sign in authentication connection access check');
}

function searchBrowsers(add: AddSetting, { settings }: SearchSources) {
  if (settings.my_browser) {
    add('computer', 'my-browser-state', 'My browser', 'edge chrome setup connect forwarding ssh remote debugging');
    add('computer', 'browser-port', 'Port of My browser', 'browser forwarding ssh remote debugging 9222');
  }
  const words = 'chrome chromium headless web page playwright playwright-cli uam_browser sandbox';
  add('computer', 'server-browser-state', 'Browser on the server', words);
}

function searchMyComputer(add: AddSetting, { settings }: SearchSources) {
  if (!settings.my_computer) return;
  add('computer', 'my-computer-state', 'My computer', 'windows powershell script connect tunnel ssh');
  add('computer', 'computer-key', 'Key of My computer', 'powershell script key secret');
  add('computer', 'computer-port', 'Port of My computer', 'computer powershell forwarding ssh 9223');
  const rules = 'allowed commands computer powershell list rule allow always';
  add('computer', 'computer-rules', 'Commands that run without a question', rules);
  add('computer', 'computer-history', 'What ran', 'history computer powershell commands log audit download');
}

export function searchComputer(add: AddSetting, sources: SearchSources) {
  const { my_browser, my_computer } = sources.settings;
  if (!my_browser && !my_computer) return;
  searchBrowsers(add, sources);
  searchMyComputer(add, sources);
}

export function searchHealth(add: AddSetting) {
  add('health', 'uam-restart', 'Restart UAM', 'version update service binary');
}

export function searchAccess(add: AddSetting, { settings, access }: SearchSources) {
  if (access) {
    add('access', 'logout', 'This browser', 'log out sign out');
    add('access', 'logout-others', 'Sign out all other browsers', 'log out lost device phone session revoke');
    add('access', 'access-token', 'Make a new access token', 'rotate replace leaked sign in');
  }
  add('access', 'saved-secrets', 'Saved passwords and tokens', 'password token secret credential remember forget');
  const trusted = settings.trusted_domains?.length;
  const words = 'domain trusted allow list csp intranet';
  add('access', 'trusted-domains', 'Trusted domains', words, trusted ? counted(trusted, 'domain') : 'None');
}

export const FORMATS: { value: AlertFormat; label: string }[] = [
  { value: 'json', label: 'Plain JSON' },
  { value: 'text', label: 'Slack/Teams text' },
  { value: 'ntfy', label: 'ntfy' },
];

export const KINDS: { value: AlertKind; label: string }[] = [
  { value: 'question', label: 'A thread needs an answer' },
  { value: 'permission', label: 'A thread needs a permission' },
  { value: 'failed', label: 'A thread failed' },
  { value: 'finished', label: 'A thread finished' },
  { value: 'ship', label: 'The Ship of a thread is stuck' },
  { value: 'disk', label: 'A disk is nearly full' },
];

export function searchAlerts(add: AddSetting) {
  add('alerts', 'notify', 'Notify me when a thread needs me or finishes', 'notifications push alerts browser');
  // What the address has is read only when the page opens.
  add('alerts', 'alerts-on', 'Send alerts to a web address', 'webhook url address', undefined, []);
  add(
    'alerts',
    'alerts-format',
    'Format',
    'alert webhook',
    undefined,
    FORMATS.map((f) => f.label),
  );
  add(
    'alerts',
    'alerts-kinds',
    'Send when',
    'alert notices',
    undefined,
    KINDS.map((k) => k.label),
  );
}

export function searchBackups(add: AddSetting, { settings }: SearchSources) {
  if (!settings.backups) return;
  add('backups', 'backup-usage', 'Include the detailed usage database', 'make backup export');
  add('backups', 'backup-keys', 'Include keys and tokens', 'make backup export secrets passphrase');
}

export const looks: Record<Look, string> = { paper: 'Paper', transit: 'Transit' };

export const themes: Record<Theme, string> = { light: 'Light', dark: 'Dark', system: 'Match system' };

export const motions: Record<Motion, string> = { system: 'Match system', on: 'On', off: 'Off' };

export function searchLook(add: AddSetting, { theme, motion }: SearchSources) {
  add('look', 'look', 'Look', 'appearance design font colours', looks[currentLook()], Object.values(looks));
  add('look', 'theme', 'Theme', 'appearance', themes[theme], Object.values(themes));
  add('look', 'motion', 'Motion', 'animation reduced', motions[motion], Object.values(motions));
}
