import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import {
  modelCatalog,
  modelName,
  newRequestId,
  type PermissionMode,
  type PromptSettings,
  type SessionDetail,
  type SessionSummary,
  type TaskSettings,
} from '../../api';
import { changeSettings, ownSettings } from '../../lib/drafts';
import { visibleModels } from '../../lib/models';
import { SUMMARY_KEYS } from '../../state/lists';
import { useApp } from '../common';
import type { ComposerTask, NewTask } from './shared';
import { useStableHandlers } from './stable';
import type { CommandResults } from './useCommandResults';
import type { ComposerPickers } from './useComposerPickers';
import type { ComposerRequest } from './useRequest';

type Change = Partial<Omit<TaskSettings, 'provider'>>;

/**
 * The settings of the next message: the Task's own, or the ones chosen in the draft (`saved` with it) for a turn that
 * waits. Nothing here changes on a keystroke.
 */
export function useNextSettings(session: SessionDetail, newTask: NewTask | undefined, saved?: PromptSettings) {
  const { meta, metaError, settings: appSettings } = useApp();
  const [promptSettings, setPromptSettings] = useState<PromptSettings | null>(() => saved ?? null);
  // Kept across keystrokes, with the catalog and models below, so the memoized toolbar skips a key's render.
  const selection: PromptSettings = useMemo(
    () =>
      promptSettings ??
      ownSettings({ model: session.model, effort: session.effort, context_size: session.context_size }),
    [promptSettings, session.model, session.effort, session.context_size],
  );
  const selectionChanged =
    selection.model !== session.model ||
    selection.effort !== (session.effort ?? '') ||
    selection.context_size !== (session.context_size || 'default');
  const catalog = useMemo(() => modelCatalog(meta, session.provider), [meta, session.provider]);
  const hiddenModels = appSettings.hidden_models?.[session.provider];
  const models = useMemo(() => visibleModels(catalog, hiddenModels), [catalog, hiddenModels]);
  /** What was chosen and the service does not have yet, in order. */
  const [unsaved, setUnsaved] = useState<readonly Change[]>([]);
  const mode = session.mode ?? ('safe' as PermissionMode);
  /** What the menus show: a choice counts at once, also while another one is saved. */
  const shown = useMemo(
    () =>
      unsaved.reduce<TaskSettings>(
        (now, change) =>
          changeSettings(
            now,
            change,
            catalog.find((m) => m.id === change.model),
          ),
        { provider: session.provider, ...selection, mode },
      ),
    [unsaved, session.provider, selection, mode, catalog],
  );
  return {
    unsaved,
    setUnsaved,
    shown,
    promptSettings,
    setPromptSettings,
    selection,
    selectionChanged,
    // The catalogs are still on their way: the pickers' slot holds a skeleton, since their values would be a guess.
    catalogPending: !meta && !metaError,
    catalog,
    models,
    hiddenModel: hiddenModels?.includes(selection.model),
    selectedModel: catalog.find((m) => m.id === selection.model),
    modelLabel: modelName(meta, session.provider, selection.model),
    routed:
      session.last_model && session.last_model !== session.model
        ? modelName(meta, session.provider, session.last_model)
        : null,
    mode,
    // A choice says which one it is.
    modeUnknown: !newTask && !!session.mode_unknown && !unsaved.some((change) => change.mode),
    autopilot: session.execution?.mode === 'autopilot' || session.execution?.objective?.status === 'active',
    // Autopilot is offered only while its setting is on (docs/guide/approvals-and-safety.md, Execution mode); an instance too old to have the setting always offers it.
    autopilotOffered: !!appSettings.autopilot,
  };
}

export type NextSettings = ReturnType<typeof useNextSettings>;

/** What the toolbar's menus do: a draft holds each choice until its launch, a Task's go to the service. */
export function useSettingsChoices({
  task: { session, newTask, live },
  onSessionUpdate,
  settings: { promptSettings, setPromptSettings, selection, catalog, mode, autopilot, unsaved, setUnsaved },
  pickers,
  results,
  request: { busy, action },
  confirmRisk,
}: {
  task: ComposerTask;
  onSessionUpdate: (s: SessionSummary) => void;
  settings: NextSettings;
  pickers: ComposerPickers;
  results: CommandResults;
  request: ComposerRequest;
  confirmRisk: (run: () => void) => void;
}) {
  const api = useApi();
  const { dispatch } = useApp();
  const pendingExecution = useRef<{ mode: 'interactive' | 'autopilot'; id: string } | null>(null);

  const save = (change: Change) =>
    action('settings', async () => {
      try {
        onSessionUpdate(await api.settings(session.id, change));
      } finally {
        setUnsaved((all) => all.filter((one) => one !== change));
      }
    });
  // What was chosen while something else ran goes out after it.
  const saveNext = useEffectEvent(() => {
    if (!busy && unsaved.length) void save(unsaved[0]);
  });
  useEffect(() => saveNext(), [busy]);

  const settings = (body: Change) => {
    const changed = changeSettings(
      { provider: session.provider, ...selection, mode },
      body,
      catalog.find((m) => m.id === body.model),
    );
    if (newTask) return onSessionUpdate({ ...session, ...changed });
    if (body.mode === undefined && (live || promptSettings)) {
      setPromptSettings({ model: changed.model, effort: changed.effort, context_size: changed.context_size });
      return;
    }
    setUnsaved((all) => [...all, body]);
    if (!busy) void save(body);
  };

  /** The custom agent changes between turns only; a new Task keeps it for its create. */
  function chooseAgent(agent: string) {
    return action('settings', async () => onSessionUpdate(await api.settings(session.id, { agent })));
  }

  async function changeExecution(next: 'interactive' | 'autopilot') {
    // A draft holds the choice until its launch turns autopilot on before the first message.
    if (newTask) return onSessionUpdate({ ...session, execution: { known: true, mode: next } });
    const { autopilotCommand } = pickers;
    if (
      busy ||
      pickers.executionReason ||
      !autopilotCommand ||
      (session.execution?.known && session.execution.mode === next)
    )
      return;
    if (pendingExecution.current?.mode !== next) pendingExecution.current = { mode: next, id: newRequestId() };
    const { id } = pendingExecution.current;
    // A toolbar setting has no success banner, including after SSE or a page reload.
    // Errors and uncertain outcomes still use the existing submission feedback.
    results.dismiss(id);
    await action('execution', async () => {
      const sub = await api.command(session.id, autopilotCommand.name, next === 'autopilot' ? 'on' : 'off', id);
      results.setOutcome(sub);
      if (sub.status === 'accepted' || sub.status === 'rejected') pendingExecution.current = null;
      if (sub.status === 'accepted') {
        pickers.reloadCommands();
        // Only the summary changes: a whole detail would rebuild the conversation at its tail.
        const detail = await api.session(session.id);
        dispatch({
          type: 'upsert_session',
          session: Object.fromEntries(SUMMARY_KEYS.map((key) => [key, detail[key]])) as unknown as SessionSummary,
        });
      }
    });
  }

  return useStableHandlers({
    onSettings: settings,
    onChooseAgent: (agent: string) => void chooseAgent(agent),
    // Yolo with autopilot is the riskiest pair: every way into it is confirmed first.
    onChooseMode: (next: PermissionMode) => {
      if (next === 'yolo' && mode !== 'yolo' && autopilot) confirmRisk(() => settings({ mode: next }));
      else settings({ mode: next });
    },
    onChooseExecution: (next: 'interactive' | 'autopilot') => {
      if (next === 'autopilot' && mode === 'yolo' && !autopilot) confirmRisk(() => void changeExecution(next));
      else void changeExecution(next);
    },
  });
}

export type SettingsChoices = ReturnType<typeof useSettingsChoices>;
