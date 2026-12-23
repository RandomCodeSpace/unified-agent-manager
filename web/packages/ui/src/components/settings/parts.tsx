// What every Settings page shares: its cards, its rows, and how a change is saved.
import { useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Settings, type SettingsPatch } from '../../api';
import type { Motion } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { Skeleton, useApp } from '../common';
import { SETTINGS_PAGES, type settingSearch } from '../SettingsNav';
import { ROW_GRID, SectionActionSlot } from '../TaskDefaults';
import { HelpTip } from '../ui/tooltip';

// Fit short choices to their labels. On a phone, let longer labels like “Match system” wrap within the track.
export const SETTINGS_SEGMENTS =
  'h-auto min-h-7 w-fit max-w-full pointer-coarse:h-auto pointer-coarse:min-h-11 [&_[role=radio]]:px-1.5 [&_[role=radio]]:whitespace-normal';

/**
 * One titled group inside the Settings dialog.
 * A card that is one switch or one select takes it as `control`: the title labels it, in the rows' column system. Its
 * Add button reaches the header's right through `SectionAction`.
 */
export function Section({
  id,
  title,
  subtitle,
  help,
  control,
  hidden = false,
  children,
}: Readonly<{
  id: string;
  title: string;
  subtitle?: string;
  help?: ReactNode;
  control?: ReactNode;
  hidden?: boolean;
  children?: ReactNode;
}>) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const heading = (
    <div className="flex min-w-0 flex-col gap-0.5">
      {/* A page's own title: a phone shows it in the sheet's head already (`data-page-title`, hidden there). */}
      <div
        data-page-title={(!control && SETTINGS_PAGES.some((p) => p.label === title)) || undefined}
        className={control ? 'flex min-h-8 items-center gap-1' : 'flex items-center gap-1'}
      >
        <h2
          id={`${id}-title`}
          tabIndex={id === 'token-prices' || id === 'trusted-domains' || id.startsWith('account-') ? -1 : undefined}
          className="text-display-sm text-ink"
        >
          {title}
        </h2>
        {help && (
          <HelpTip label={title} id={`${id}-help`}>
            {help}
          </HelpTip>
        )}
      </div>
      {subtitle && <p className="text-caption text-muted">{subtitle}</p>}
    </div>
  );
  return (
    // Plain `flex`: `not-hidden:flex` never applied (the cards stayed display block and lost their gaps); preflight keeps `[hidden]` at display none.
    <section
      hidden={hidden}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 px-1 [&_button[role=combobox]]:w-fit [&_button[role=combobox]]:min-w-40 [&_button[role=combobox]]:max-w-80"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {control ? (
            <div className={ROW_GRID}>
              {heading}
              <div className="flex min-h-8 items-center">{control}</div>
            </div>
          ) : (
            heading
          )}
        </div>
        <div ref={setSlot} className="flex shrink-0 items-center gap-2 empty:hidden" />
      </div>
      <SectionActionSlot value={slot}>{children}</SectionActionSlot>
    </section>
  );
}

/** A section whose content is still on its way (the first snapshot, the catalogs): the card with its title over a skeleton. */
export function PendingSection({
  id,
  title,
  label,
  hidden = false,
}: Readonly<{ id: string; title: string; label: string; hidden?: boolean }>) {
  return (
    <section hidden={hidden} aria-labelledby={`${id}-title`} aria-busy="true" className="flex flex-col gap-4 px-1">
      <h2 id={`${id}-title`} className="text-display-sm text-ink">
        {title}
      </h2>
      <Skeleton label={label} rows={3} />
    </section>
  );
}

export type Catalog = ReturnType<typeof useApp>['meta'];

/** What Find a setting reads beside the pages' own words: each page adds its settings from it (`search…`). */
export interface SearchSources {
  settings: Settings;
  meta: Catalog;
  theme: Theme;
  motion: Motion;
  /** This browser can log out: the service asks for an access token. */
  access: boolean;
}
export type AddSetting = ReturnType<typeof settingSearch>['add'];

/** How a page saves. One change is saved at a time: `saving` turns the controls off. */
export interface SettingsSave {
  saving: boolean;
  save: (patch: Partial<Settings>, onSaved?: () => void) => Promise<boolean>;
  saveList: (patch: SettingsPatch, what: string) => Promise<boolean>;
  saveChecked: (patch: SettingsPatch) => Promise<string | null>;
}

/** The Settings window's save state: `error` is the last refused save, for the line under the pages. */
export function useSettingsSave(): SettingsSave & { error: string | null } {
  const api = useApi();
  const { settings, dispatch, refreshMeta } = useApp();
  const saveSequence = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Saves patch and says whether the service took it. `onSaved` runs as the stored settings come in. */
  async function save(patch: Partial<Settings>, onSaved?: () => void): Promise<boolean> {
    const sequence = ++saveSequence.current;
    const before = settings;
    dispatch({ type: 'settings', settings: { ...settings, ...patch } });
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) {
        dispatch({ type: 'settings', settings: saved });
        onSaved?.();
      }
      // Hiding a model or choosing the Utility model can change a provider's cheapest_model and utility_note, which only the service computes.
      if (patch.hidden_models || patch.title_model) refreshMeta();
      return true;
    } catch (e) {
      if (sequence === saveSequence.current) {
        dispatch({ type: 'settings', settings: before });
        setError(`Could not save the setting: ${describeError(e)}`);
      }
      return false;
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  /** Custom models and GitLab hosts are saved without the optimistic step: the page shows what the service stored (keys and tokens never come back). */
  async function saveList(patch: SettingsPatch, what: string) {
    const sequence = ++saveSequence.current;
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) dispatch({ type: 'settings', settings: saved });
      return true;
    } catch (e) {
      if (sequence === saveSequence.current) setError(`Could not save ${what}: ${describeError(e)}`);
      return false;
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  /**
   * Trusted domains and SDD's org files save without the optimistic step, so a server validation error leaves the saved
   * value untouched; the refusal comes back for the field to show.
   */
  async function saveChecked(patch: SettingsPatch): Promise<string | null> {
    const sequence = ++saveSequence.current;
    setError(null);
    setSaving(true);
    try {
      const saved = await api.updateWebSettings(patch);
      if (sequence === saveSequence.current) dispatch({ type: 'settings', settings: saved });
      return null;
    } catch (e) {
      return describeError(e);
    } finally {
      if (sequence === saveSequence.current) setSaving(false);
    }
  }

  return { saving, error, save, saveList, saveChecked };
}
