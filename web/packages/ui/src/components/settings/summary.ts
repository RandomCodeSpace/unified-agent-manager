// What the Settings navigation says about each page: what needs the user, and the current values.
import type { ProviderInfo, Settings } from '../../api';
import { customProviders } from '../../lib/customModels';
import { accountProblem, cliProblem } from '../../lib/health';
import { MOTION_NOTICE } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { purposeLabel } from '../../lib/utility';
import { diskLowText, percentFree, sizeText } from '../../lib/worktrees';
import type { PageAttention, SettingsPage } from '../SettingsNav';
import { titledProviders, utilityModelName } from './background-ai';
import { accountProviders } from './copilot';
import { featuresSummary } from './features';
import { modelGroups } from './models';
import { newThreadsSummary } from './new-tasks';
import type { Catalog } from './parts';

/** What needs the user, marked on its page in the rail. */
export function pageAttention({
  settings,
  meta,
  restart,
  utilityPaused,
  pausedPurposes,
  repliesPaused,
  motionNotice,
}: Readonly<{
  settings: Settings;
  meta: Catalog;
  restart: boolean;
  utilityPaused: boolean;
  pausedPurposes: string[];
  repliesPaused: boolean;
  motionNotice: boolean;
}>): Partial<Record<SettingsPage, PageAttention>> {
  const missingKeys = customProviders(settings.custom_models ?? []).filter((p) => !p.key_present);
  const attention: Partial<Record<SettingsPage, PageAttention>> = {};
  if (utilityPaused) attention['background-ai'] = { tone: 'warning', text: 'Background AI is paused for today' };
  else if (pausedPurposes.length)
    attention['background-ai'] = {
      tone: 'warning',
      text: `Paused for today: ${pausedPurposes.map(purposeLabel).join(', ')}`,
    };
  if (repliesPaused) attention.composer = { tone: 'warning', text: 'Suggested replies are paused for today' };
  if (missingKeys.length)
    attention.providers = { tone: 'error', text: `API key missing: ${missingKeys.map((p) => p.name).join(', ')}` };
  const broken = accountProblem(accountProviders(meta)) || cliProblem(meta?.providers);
  if (broken) attention.copilot = { tone: 'error', text: broken };
  if (restart) attention.uam = { tone: 'warning', text: 'Restart available' };
  if (meta?.disk?.low) attention.worktrees = { tone: 'warning', text: diskLowText(meta.disk) };
  if (motionNotice) attention.browser = { tone: 'warning', text: MOTION_NOTICE };
  return attention;
}

/** GitHub Copilot's line: signed in or out, and a CLI update when one waits; none without an account. */
function accountSummary(accounts: ProviderInfo[], cliUpdate: ProviderInfo['cli_update']): string | undefined {
  if (!accounts.length) return undefined;
  const signed = accounts.some((p) => p.signed_out) ? 'Signed out' : 'Signed in';
  return [signed, cliUpdate && `CLI ${cliUpdate} available`].filter(Boolean).join(' · ');
}

/** The current values under each page's name in the phone's list. */
export function pageSummary({
  settings,
  meta,
  theme,
}: Readonly<{ settings: Settings; meta: Catalog; theme: Theme }>): Partial<Record<SettingsPage, string>> {
  const utility = titledProviders(meta).at(0);
  const cliUpdate = meta?.providers.find((p) => p.cli_update)?.cli_update;
  const configured = customProviders(settings.custom_models ?? []);
  const menuModels = modelGroups(meta, settings).flatMap((g) => g.models.map((m) => ({ owner: g.owner, id: m.id })));
  const utilityChoice = utility ? (settings.title_model?.[utility.name] ?? '') : '';
  const customCount = configured.reduce((n, p) => n + p.models.length, 0);
  const customNoun = customCount === 1 ? 'model' : 'models';
  return {
    'new-tasks': newThreadsSummary(meta, settings),
    composer: `Enter while running: ${settings.send_default === 'steer' ? 'Send now' : 'After this turn'} · Suggested replies ${settings.suggest_replies === false ? 'off' : 'on'} · Child hand-offs ${settings.handoff_evidence ? 'on' : 'off'} · Retry failed turns ${settings.failure_retry ? 'on' : 'off'}`,
    models: meta
      ? `${menuModels.filter((m) => !settings.hidden_models?.[m.owner]?.includes(m.id)).length} of ${menuModels.length} in the menus`
      : undefined,
    'background-ai': utility && `Utility model: ${utilityModelName(utility, utilityChoice)}`,
    copilot: [
      accountSummary(accountProviders(meta), cliUpdate),
      `Failed pipelines sent back ${settings.ci_fix_loop ? 'on' : 'off'}`,
      `Review comments sent back ${settings.review_feedback ? 'on' : 'off'}`,
      `Merge when green ${settings.merge_when_green ? 'on' : 'off'}`,
    ]
      .filter(Boolean)
      .join(' · '),
    providers: configured.length
      ? `${configured.map((p) => p.name).join(', ')} · ${customCount} ${customNoun}`
      : 'None added',
    uam: meta?.service && `Running ${meta.service.running}`,
    features: featuresSummary(settings),
    browser: `Theme: ${{ light: 'Light', dark: 'Dark', system: 'Match system' }[theme]}`,
    worktrees: meta?.disk && `${sizeText(meta.disk.free_bytes)} free · ${percentFree(meta.disk)}%`,
  };
}
