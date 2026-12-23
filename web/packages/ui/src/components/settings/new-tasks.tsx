import { DEFAULT_COMPACT_THRESHOLD, modelCatalog, resolveTaskDefaults, type Settings } from '../../api';
import { effortLabel, modelChoices } from '../../lib/models';
import { useApp } from '../common';
import { Field, Row, TaskDefaultsFields, contextItems, modeItems } from '../TaskDefaults';
import { Segmented } from '../ui/segmented';
import { Select } from '../ui/select';
import {
  CatalogError,
  PendingSection,
  SETTINGS_SEGMENTS,
  Section,
  SwitchRow,
  type AddSetting,
  type Catalog,
  type SearchSources,
  type SettingsSave,
} from './parts';

/** The compaction thresholds Settings offers, in percent. */
const COMPACT_THRESHOLDS = [50, 55, 60, 65, 70, 75, 80, 85, 90];

/** What New task uses today: the setting checked against the live catalog, or the provider's own defaults until it is set. */
function newThreadDefaults(meta: Catalog, settings: Settings) {
  const taskDefaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
  const defaultModel =
    taskDefaults &&
    meta?.providers.find((p) => p.name === taskDefaults.provider)?.models.find((m) => m.id === taskDefaults.model);
  return { taskDefaults, defaultModel };
}

/** New threads' line: the default model, effort and mode, once the defaults resolve. */
export function newThreadsSummary(meta: Catalog, settings: Settings): string | undefined {
  const { taskDefaults, defaultModel } = newThreadDefaults(meta, settings);
  if (!taskDefaults) return undefined;
  const mode = { safe: 'Safe', assisted: 'Assisted', yolo: 'Allow all' }[taskDefaults.mode];
  return [defaultModel?.name ?? 'Provider default', effortLabel(taskDefaults.effort), mode].filter(Boolean).join(' · ');
}

export function searchNewTasks(add: AddSetting, { settings, meta }: SearchSources) {
  const { taskDefaults, defaultModel } = newThreadDefaults(meta, settings);
  if (taskDefaults) {
    const provider = meta?.providers.find((p) => p.name === taskDefaults.provider);
    const modes = modeItems(provider, taskDefaults.mode);
    add(
      'new-tasks',
      'new-tasks-mode',
      'Default approval mode',
      'permissions prompts ask yolo',
      modes.find((m) => m.value === taskDefaults.mode)?.label,
      modes.map((m) => m.label),
    );
    if (provider?.models.length) {
      add(
        'new-tasks',
        'new-tasks-model',
        'Default model',
        'provider',
        defaultModel?.name,
        modelChoices(provider.models, settings.hidden_models?.[provider.name], taskDefaults.model)
          .filter((m) => !m.note)
          .map((m) => m.model.name),
      );
    }
    add(
      'new-tasks',
      'new-tasks-effort',
      'Effort',
      'reasoning thinking',
      effortLabel(taskDefaults.effort) || 'Default',
      ['Default', ...(defaultModel?.efforts ?? []).map(effortLabel)],
    );
    const sizes = contextItems(defaultModel);
    add(
      'new-tasks',
      'new-tasks-context-size',
      'Context size',
      'window tokens',
      sizes.find((s) => s.value === taskDefaults.context_size)?.label,
      sizes.map((s) => s.label),
    );
    add(
      'new-tasks',
      'compact-threshold',
      'Compact the conversation when its context reaches',
      'compaction threshold',
      `${settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD}%`,
      COMPACT_THRESHOLDS.map((n) => `${n}%`),
    );
  }
  add(
    'new-tasks',
    'threads-in-folder',
    'New threads start in',
    'place folder worktree branch origin default checkout',
    settings.threads_in_folder ? 'Project folder' : 'New worktree from the remote',
    ['New worktree from the remote', 'Project folder'],
  );
  add(
    'new-tasks',
    'open-issues',
    'Open issues on the new thread page',
    'github gitlab gh glab issue list start several threads',
    !!settings.open_issues,
  );
}

export function NewTasksPage({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const { settings, meta, metaError, loaded } = useApp();
  const catalogPending = !meta && !metaError;
  const { taskDefaults } = newThreadDefaults(meta, settings);
  // The saved default model when the owner hid it in Settings: New threads shows the fallback and says why.
  const savedDefault = settings.task_defaults;
  const hiddenDefault =
    taskDefaults &&
    savedDefault?.provider === taskDefaults.provider &&
    savedDefault.model !== taskDefaults.model &&
    settings.hidden_models?.[savedDefault.provider]?.includes(savedDefault.model)
      ? modelCatalog(meta, savedDefault.provider).find((m) => m.id === savedDefault.model)
      : undefined;
  return !loaded || catalogPending ? (
    <PendingSection id="new-tasks" title="New threads" label={loaded ? 'Loading the model catalog…' : ''} />
  ) : (
    <Section
      id="new-tasks"
      title="New threads"
      help="What a new thread starts with, in every project. The composer can still change each one before the first message."
    >
      <CatalogError />
      {/* One stacked column of fields, the compaction threshold with them rather than out at the card's edge. */}
      <div className="flex max-w-xl flex-col gap-3">
        {/* The model fields need the catalog; without it they are left out, never saved from a guess. */}
        {taskDefaults && (
          <TaskDefaultsFields
            prefix="new-tasks"
            value={taskDefaults}
            disabled={saving}
            hiddenDefault={
              hiddenDefault && {
                name: hiddenDefault.name,
                onShow: () =>
                  void save({
                    hidden_models: {
                      ...settings.hidden_models,
                      [taskDefaults.provider]: (settings.hidden_models?.[taskDefaults.provider] ?? []).filter(
                        (id) => id !== hiddenDefault.id,
                      ),
                    },
                  }),
              }
            }
            onChange={(change) => {
              // The page shows a fallback in place of a default model hidden in Settings. A change to another
              // field keeps the saved model, effort and context size. A saved model no longer offered gives way
              // to the fallback, as the service refuses it.
              const saved = settings.task_defaults;
              const hidden =
                saved?.provider === taskDefaults.provider &&
                saved.model !== taskDefaults.model &&
                modelCatalog(meta, saved.provider).some((m) => m.id === saved.model);
              void save({ task_defaults: { ...(hidden ? saved : taskDefaults), ...change } });
            }}
          />
        )}
        <Field
          id="compact-threshold"
          label="Compact the conversation when its context reaches"
          hint="Compacting earlier keeps answers faster and cheaper but drops older detail sooner. A thread already open picks up a change the next time it reopens."
        >
          <Select
            id="compact-threshold"
            className="w-40 max-w-full"
            aria-describedby="compact-threshold-hint"
            value={String(settings.compact_threshold ?? DEFAULT_COMPACT_THRESHOLD)}
            disabled={saving}
            items={COMPACT_THRESHOLDS.map((n) => ({
              value: String(n),
              label: n === DEFAULT_COMPACT_THRESHOLD ? `${n}% (default)` : `${n}%`,
            }))}
            onValueChange={(v) =>
              void save({ compact_threshold: Number(v) === DEFAULT_COMPACT_THRESHOLD ? null : Number(v) })
            }
          />
        </Field>
      </div>
      <Row
        id="threads-in-folder"
        label="New threads start in"
        help="A new worktree gives each thread its own copy of the repository, from the newest commit of the default branch on origin. A project without git or without a remote always uses its folder. You can pick another place for each thread."
      >
        <Segmented
          aria-labelledby="threads-in-folder-label"
          aria-describedby="threads-in-folder-help"
          className={SETTINGS_SEGMENTS}
          disabled={saving}
          value={settings.threads_in_folder ? 'folder' : 'worktree'}
          onValueChange={(v) => void save({ threads_in_folder: v === 'folder' })}
          items={[
            { value: 'worktree', label: 'New worktree from the remote' },
            { value: 'folder', label: 'Project folder' },
          ]}
        />
      </Row>
      <SwitchRow
        id="open-issues"
        label="Open issues on the new thread page"
        help="A new thread in a Project with a GitHub or GitLab remote lists the repository's open issues. Tick one or more to start a thread from each. UAM reads the list with gh or glab when the page opens, and never writes to an issue."
        checked={!!settings.open_issues}
        disabled={saving}
        onChange={(open_issues) => void save({ open_issues })}
      />
    </Section>
  );
}
