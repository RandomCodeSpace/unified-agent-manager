// What every Settings page shares: its cards, its rows, and how a change is saved.
import { useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { useApi } from '../../ApiContext';
import { firstSentence } from '../../lib/firstSentence';
import { describeError, type Settings, type SettingsPatch } from '../../api';
import type { Motion } from '../../lib/motion';
import type { Theme } from '../../lib/theme';
import { Note, Skeleton, useApp } from '../common';
import { SETTINGS_PAGES, type settingSearch } from '../SettingsNav';
import { Row, SectionActionSlot } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { HelpTip } from '../ui/tooltip';

// Fit short choices to their labels. On a phone, let longer labels like “Match system” wrap within the track.
export const SETTINGS_SEGMENTS =
  'h-auto min-h-7 w-fit max-w-full pointer-coarse:h-auto pointer-coarse:min-h-11 [&_[role=radio]]:px-1.5 [&_[role=radio]]:whitespace-normal';

/**
 * One titled group inside the Settings dialog. Its Add button reaches the header's right through `SectionAction`.
 */
export function Section({
  id,
  title,
  subtitle,
  help,
  hidden = false,
  children,
}: Readonly<{
  id: string;
  title: string;
  subtitle?: string;
  help?: ReactNode;
  hidden?: boolean;
  children?: ReactNode;
}>) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const pageTitle = SETTINGS_PAGES.some((p) => p.label === title);
  return (
    // Plain `flex`: `not-hidden:flex` never applied (the cards stayed display block and lost their gaps); preflight keeps `[hidden]` at display none.
    <section
      hidden={hidden}
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-4 px-1 [&_button[role=combobox]]:w-fit [&_button[role=combobox]]:min-w-40 [&_button[role=combobox]]:max-w-80"
    >
      {/* On a phone, the head goes with its title: an empty line would leave a gap (Settings.tsx). */}
      <div data-page-head={(pageTitle && !subtitle && !help) || undefined} className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {/* A page's own title: a phone shows it in the sheet's head already, and says the first sentence of its help
              in its place (`data-page-title`, `data-page-help`: Settings.tsx). */}
          <div className="flex items-center gap-1">
            <h2
              id={`${id}-title`}
              data-page-title={pageTitle || undefined}
              tabIndex={id === 'token-prices' || id === 'trusted-domains' || id.startsWith('account-') ? -1 : undefined}
              className="text-display-sm text-ink"
            >
              {title}
            </h2>
            {pageTitle && typeof help === 'string' && (
              <p data-page-help aria-hidden="true" className="hidden text-caption text-muted">
                {firstSentence(help)}
              </p>
            )}
            {help && (
              <HelpTip label={title} id={`${id}-help`}>
                {help}
              </HelpTip>
            )}
          </div>
          {subtitle && <p className="text-caption text-muted">{subtitle}</p>}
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

/** A setting that is on or off. Find a setting comes to it by its `id`. */
export function SwitchRow({
  id,
  label,
  help,
  helpVisible,
  checked,
  disabled,
  onChange,
}: Readonly<{
  id: string;
  label: string;
  help: ReactNode;
  helpVisible?: boolean;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}>) {
  return (
    <Row id={id} label={label} help={help} helpVisible={helpVisible}>
      <Switch
        aria-label={label}
        aria-describedby={`${id}-help`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </Row>
  );
}

/** A whole number from 0 with its Save; an empty field is null, which `empty` names. The field, `<id>-input`, keeps what is typed until it is saved. */
export function NumberRow({
  id,
  name,
  label,
  help,
  empty,
  value: saved,
  disabled,
  onSave,
}: Readonly<{
  id: string;
  /** The form's name. */
  name: string;
  label: string;
  help: ReactNode;
  empty: string;
  value: number | null;
  disabled: boolean;
  onSave: (value: number | null) => Promise<unknown>;
}>) {
  // `unread`: the field holds text that is no number, which it reports as empty; that is never null.
  const [draft, setDraft] = useState<{ text: string; unread: boolean } | null>(null);
  const value = draft?.text ?? (saved === null ? '' : String(saved));
  const parsed = value.trim() === '' ? null : Number(value);
  const valid = !draft?.unread && (parsed === null || (Number.isInteger(parsed) && parsed >= 0));
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!valid) return;
    await onSave(parsed);
    setDraft(null);
  }
  return (
    // The label in the label column, the field and its Save together beside it.
    <form aria-label={name} onSubmit={(e) => void save(e)}>
      <Row id={id} label={label} htmlFor={`${id}-input`} help={help}>
        <Input
          id={`${id}-input`}
          className="w-28"
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          placeholder={empty}
          aria-describedby={`${id}-help`}
          aria-invalid={!valid || undefined}
          disabled={disabled}
          value={value}
          onChange={(e) => setDraft({ text: e.target.value, unread: e.target.validity.badInput })}
        />
        <Button type="submit" variant="primary" size="lg" disabled={disabled || !valid || parsed === saved}>
          Save
        </Button>
      </Row>
    </form>
  );
}

/** The model catalog did not load: the reason and a retry; nothing while it is here or on its way. */
export function CatalogError() {
  const { metaError, refreshMeta } = useApp();
  if (!metaError) return null;
  return (
    <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 flex-1">Could not load the model catalog: {metaError}</span>
      <Button size="sm" variant="secondary" onClick={refreshMeta}>
        Retry
      </Button>
    </Note>
  );
}

export type Catalog = ReturnType<typeof useApp>['meta'];

/** "2 of 4 on": a page of switches in the list of pages. */
export const onCount = (settings: Settings, keys: readonly (keyof Settings)[]) =>
  `${keys.filter((k) => settings[k]).length} of ${keys.length} on`;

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
