// What the list of pages says about each page: at its end that it needs the owner, and on a phone its present state.
import type { Health, ProviderInfo, Settings, UtilityLog } from '../../api';
import { customProviders } from '../../lib/customModels';
import { accountProblem, cliProblem } from '../../lib/health';
import { MOTION_NOTICE } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { purposeLabel } from '../../lib/utility';
import { diskLowText, sizeText } from '../../lib/worktrees';
import type { PageWord, SettingsPage } from '../SettingsNav';
import { accountProviders } from './accounts';
import { featuresState } from './features';
import { gitState } from './git';
import { modelGroups } from './models';
import { newThreadsState } from './new-threads';
import type { Catalog } from './parts';

type Today = UtilityLog['today'] | null;

/** What needs the owner, in words at the end of the page's row. A feature that is off is only said. */
export function pageWords({
  settings,
  meta,
  today,
  health,
  restart,
  motionNotice,
}: Readonly<{
  settings: Settings;
  meta: Catalog;
  today: Today;
  /** The last run of the checks in this window. */
  health: Health | null;
  restart: boolean;
  motionNotice: boolean;
}>): Partial<Record<SettingsPage, PageWord>> {
  const words: Partial<Record<SettingsPage, PageWord>> = {};
  const attention = (text: string, title: string): PageWord => ({ text, title, tone: 'attention' });
  const paused = today?.paused_purposes ?? [];
  if (today?.paused) words.background = attention('Paused', 'Background AI is paused for today');
  else if (paused.length)
    words.background = attention('Paused', `Paused for today: ${paused.map(purposeLabel).join(', ')}`);
  if (repliesPaused(settings, today))
    words.conversation = attention('Paused', 'Suggested replies are paused for today');
  const missing = customProviders(settings.custom_models ?? []).filter((p) => !p.key_present);
  if (missing.length) words.models = attention('No key', `API key missing: ${missing.map((p) => p.name).join(', ')}`);
  const broken = accountProblem(accountProviders(meta)) || cliProblem(meta?.providers);
  if (broken) words.accounts = { text: broken === 'Signed out' ? broken : '1 error', title: broken, tone: 'danger' };
  if (meta?.disk?.low) words.worktrees = attention('Disk low', diskLowText(meta.disk));
  const errors = health?.checks.filter((c) => c.state === 'broken') ?? [];
  if (errors.length)
    words.health = {
      text: errors.length === 1 ? '1 error' : `${errors.length} errors`,
      title: errors.map((c) => c.name).join(', '),
      tone: 'danger',
    };
  else if (restart) words.health = attention('Restart', 'Restart available');
  if (!settings.backups) words.backups = { text: 'Off', title: 'This feature is off', tone: 'neutral' };
  if (motionNotice) words.look = attention('Motion', MOTION_NOTICE);
  return words;
}

/** Suggested replies are paused after answers that nobody could use, while all else goes on. */
export const repliesPaused = (settings: Settings, today: Today): boolean =>
  settings.suggest_replies !== false && !!today?.paused_purposes?.includes('suggest-replies');

/** Who is signed in to Copilot, and the update of the CLI that waits. */
function accountState(accounts: ProviderInfo[], settings: Settings): string | undefined {
  const signed = accounts.length && (accounts.some((p) => p.signed_out) ? 'Signed out' : 'Signed in');
  const update = accounts.find((p) => p.cli_update)?.cli_update;
  return [signed, update && `CLI ${update} available`, ...(settings.gitlab_hosts ?? []).map((h) => h.host)]
    .filter(Boolean)
    .join(', ');
}

/** The line under each page's name on a phone, in about 40 characters. A page with nothing to say has none. */
export function pageStates({
  settings,
  meta,
  theme,
  today,
}: Readonly<{ settings: Settings; meta: Catalog; theme: Theme; today: Today }>): Partial<Record<SettingsPage, string>> {
  const models = modelGroups(meta, settings).flatMap((g) => g.models.map((m) => ({ owner: g.owner, id: m.id })));
  const shown = models.filter((m) => !settings.hidden_models?.[m.owner]?.includes(m.id));
  return {
    features: featuresState(settings),
    'new-threads': newThreadsState(meta, settings),
    conversation: `Enter while running: ${settings.send_default === 'steer' ? 'Send now' : 'After this turn'}`,
    worktrees: meta?.disk && `${sizeText(meta.disk.free_bytes)} free of ${sizeText(meta.disk.total_bytes)}`,
    git: gitState(settings),
    models: meta ? `${shown.length} of ${models.length} in the menus` : undefined,
    background: today
      ? today.unlimited
        ? `${today.calls} calls today, no limit`
        : `${today.calls} of ${today.limit} calls used today`
      : undefined,
    accounts: accountState(accountProviders(meta), settings),
    health: meta ? `UAM ${meta.service?.running ?? meta.version} is running` : undefined,
    backups: settings.backups ? 'On' : 'Off',
    look: `Theme: ${{ light: 'Light', dark: 'Dark', system: 'Match system' }[theme]}`,
  };
}
