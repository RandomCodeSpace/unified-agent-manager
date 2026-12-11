import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  describeError,
  isStatus,
  routeMissing,
  type Configuration,
  type ConfigurationDraft,
  type ConfigurationFile,
  type ConfigurationKind,
  type Project,
} from '../../api';
import { useApi } from '../../ApiContext';
import { Note, Skeleton, useApp } from '../common';
import { useCardReader } from '../ConfigCards';
import { Field, SectionAction } from '../TaskDefaults';
import { Button } from '../ui/button';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Select } from '../ui/select';
import { HelpTip } from '../ui/tooltip';
import { AiDraftPanel, SimilarSkillsSection, SkillInstaller, resolveUtilityAi } from './ConfigurationAssist';
import { ConfigurationForm } from './ConfigurationForm';
import {
  ConfigurationCardGrid,
  ConfigurationConflicts,
  ItemConfirms,
  groupConfigurationFiles,
} from './ConfigurationList';
import { ConfigurationReader, ConfigurationViewer } from './DocumentViewer';
import {
  LABELS,
  REFERENCES,
  createDraft,
  documentOf,
  fileName,
  resolveAgentModels,
  suggestedDraft,
  withFile,
  type Draft,
} from './model';

/**
 * One kind's files in Settings. Agents, Skills, Hooks and Instructions share one scope (`scope`, changed through
 * `onScope`); a kind with a form open or a write in flight holds it (`onHold`), and the others' Scope waits (`heldBy`).
 */
export function ConfigurationSettings({
  kind,
  projects,
  terminal,
  scope,
  onScope,
  heldBy,
  onHold,
}: Readonly<{
  kind: ConfigurationKind;
  projects: Project[];
  terminal: boolean;
  scope: string;
  onScope: (projectId: string) => void;
  /** The kind holding the shared scope, when another one does. */ heldBy?: ConfigurationKind;
  onHold: (kind: ConfigurationKind, held: boolean) => void;
}>) {
  const api = useApi();
  const { meta, metaError, loaded, settings, refreshMeta } = useApp();
  const [projectId, setProjectId] = useState(scope);
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<Configuration | null>(null);
  const [globalData, setGlobalData] = useState<Configuration | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [viewed, setViewed] = useState<{ file: ConfigurationFile; kind: ConfigurationKind } | null>(null);
  const [bodyError, setBodyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openingEdit, setOpeningEdit] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [brief, setBrief] = useState('');
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [generatedBy, setGeneratedBy] = useState('');
  const [similarSkills, setSimilarSkills] = useState<NonNullable<ConfigurationDraft['similar_skills']>>([]);
  const [openingSkill, setOpeningSkill] = useState<string | null>(null);
  const [skillViewError, setSkillViewError] = useState<string | null>(null);
  const skillViewRequest = useRef(0);
  const editRequest = useRef(0);
  const scopeRef = useRef(projectId);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [filter, setFilter] = useState('');
  const cards = useCardReader<ConfigurationFile>();
  const [view, setView] = useState('preview');
  const removal = useConfirm<{ file: ConfigurationFile; projectId: string }>();
  const activation = useConfirm<{ file: ConfigurationFile; projectId: string }>();
  const discard = useConfirm<boolean>();
  const globalSkill = useConfirm<{ name: string; enabled: boolean }>();
  const label = LABELS[kind];
  const locked = kind !== 'instructions' && !terminal;
  if (projectId !== scope) {
    setProjectId(scope);
    setData(null);
    setGlobalData(null);
    setGlobalError(null);
    setLoadError(null);
    setError(null);
    setSuccess(null);
    setGenerationError(null);
    setOpeningEdit(false);
  }
  useEffect(() => {
    scopeRef.current = projectId;
    editRequest.current++;
  }, [projectId]);
  const holding = busy || openingEdit || installing || generating || !!draft;
  useEffect(() => {
    onHold(kind, holding);
    return () => onHold(kind, false);
  }, [kind, holding, onHold]);
  const { unavailableCustomModels, models, invalidModel, invalidEffort, modelStatus } = resolveAgentModels(
    kind,
    draft,
    meta,
    metaError,
    loaded,
    settings,
  );
  const { utilityProvider, utilityModel, generationUnavailable } = resolveUtilityAi(
    meta,
    metaError,
    loaded,
    locked,
    settings,
    unavailableCustomModels,
  );
  const briefTooLong = new TextEncoder().encode(brief.trim()).length > 8192;
  useEffect(() => {
    let current = true;
    api.configuration(projectId, false).then(
      (next) => {
        if (!current) return;
        setData(next);
        setLoadError(null);
        setGlobalData(null);
        setGlobalError(null);
        if (
          projectId &&
          kind !== 'instructions' &&
          next.conflicts?.some(
            (conflict) =>
              conflict.kind === kind && conflict.paths.some((path) => !next[kind].some((file) => file.path === path)),
          )
        ) {
          api.configuration('', false).then(
            (global) => {
              if (current) setGlobalData(global);
            },
            (e: unknown) => {
              if (current) setGlobalError(describeError(e));
            },
          );
        }
      },
      (e: unknown) => {
        if (current)
          setLoadError(
            routeMissing(e)
              ? 'This service does not support configuration management yet. Update the service and retry.'
              : describeError(e),
          );
      },
    );
    return () => {
      current = false;
    };
  }, [projectId, reload, kind, api]);
  function refresh() {
    setGlobalData(null);
    setGlobalError(null);
    setReload((value) => value + 1);
  }
  function clearSuggestions() {
    skillViewRequest.current++;
    setSimilarSkills([]);
    setOpeningSkill(null);
    setSkillViewError(null);
  }
  /** The listed file with its body: agents and skills are listed without one, and a loaded body joins this scope's listing. */
  async function loadBody(
    file: ConfigurationFile,
    fileKind: ConfigurationKind,
    fileScope: string,
  ): Promise<ConfigurationFile> {
    if (file.content !== undefined || file.metadata_only) return file;
    const loaded = await api.configurationFile(fileKind, file.name, fileScope, file.path);
    const merged = { ...file, content: loaded.content ?? '', revision: loaded.revision };
    if (fileKind === kind && fileScope === scopeRef.current)
      setData((current) => current && withFile(current, kind, merged));
    return merged;
  }
  function openBody(file: ConfigurationFile) {
    const openScope = projectId;
    setBodyError(null);
    loadBody(file, kind, openScope).catch((e: unknown) => {
      if (scopeRef.current === openScope) setBodyError(describeError(e));
    });
  }
  async function viewFile(file: ConfigurationFile, fileKind: ConfigurationKind, scope: string) {
    skillViewRequest.current++;
    setOpeningSkill(null);
    setSkillViewError(null);
    try {
      setViewed({ file: await loadBody(file, fileKind, scope), kind: fileKind });
    } catch (e) {
      setError(describeError(e));
    }
  }
  async function viewSimilarSkill(skill: NonNullable<ConfigurationDraft['similar_skills']>[number]) {
    if (openingSkill) return;
    const request = ++skillViewRequest.current;
    setOpeningSkill(skill.path);
    setSkillViewError(null);
    try {
      const file =
        data?.skills.find((entry) => entry.path === skill.path && entry.content !== undefined) ??
        (await api.configuration(skill.project_id ?? '')).skills.find((entry) => entry.path === skill.path);
      if (!file) throw new Error(`${skill.name} is no longer available at the suggested path.`);
      if (request === skillViewRequest.current) setViewed({ file, kind: 'skills' });
    } catch (e) {
      if (request === skillViewRequest.current) setSkillViewError(`Could not open ${skill.name}: ${describeError(e)}`);
    } finally {
      if (request === skillViewRequest.current) setOpeningSkill(null);
    }
  }
  /** Opens the form: empty, or on a listed file whose body is loaded first when the listing left it out. */
  async function edit(file?: ConfigurationFile, expectedScope?: string) {
    if (busy || openingEdit || installing || generating || draft) return;
    if (expectedScope !== undefined && expectedScope !== scopeRef.current) return;
    clearSuggestions();
    setError(null);
    setSuccess(null);
    setConflict(false);
    setGeneratedBy('');
    if (!file || file.content !== undefined || file.metadata_only) {
      setDraft(createDraft(file));
      return;
    }
    const request = ++editRequest.current;
    const editScope = projectId;
    setOpeningEdit(true);
    try {
      const loaded = await loadBody(file, kind, editScope);
      if (request === editRequest.current && scopeRef.current === editScope) {
        setDraft(createDraft(loaded));
      }
    } catch (e) {
      if (request === editRequest.current && scopeRef.current === editScope) {
        setError(describeError(e));
      }
    } finally {
      if (request === editRequest.current) setOpeningEdit(false);
    }
  }
  async function generate(event: SubmitEvent) {
    event.preventDefault();
    if (
      kind === 'instructions' ||
      draft ||
      generating ||
      busy ||
      openingEdit ||
      installing ||
      generationUnavailable ||
      !brief.trim() ||
      briefTooLong
    )
      return;
    clearSuggestions();
    setGenerating(true);
    setGenerationError(null);
    setError(null);
    setSuccess(null);
    try {
      const suggestion = await api.draftConfiguration(kind, brief.trim(), projectId);
      setDraft(suggestedDraft(kind, suggestion));
      setGeneratedBy(`${suggestion.provider} / ${suggestion.utility_model}`);
      setSimilarSkills(suggestion.similar_skills ?? []);
      setConflict(false);
    } catch (e) {
      setGenerationError(
        routeMissing(e)
          ? 'This service does not support AI configuration drafts yet. Update the service and retry.'
          : describeError(e),
      );
    } finally {
      setGenerating(false);
    }
  }
  async function reloadSaved() {
    if (!draft) return;
    setBusy(true);
    try {
      const next = await api.configuration(projectId);
      const files = kind === 'instructions' ? (next.instruction_files ?? [next.instructions]) : next[kind];
      const matches = files.filter(
        (entry) =>
          entry.editable && !entry.error && (draft.path ? entry.path === draft.path : entry.name === draft.name),
      );
      setData(next);
      discard.close();
      if (matches.length !== 1) {
        setError(
          draft.path
            ? `The file at ${draft.path} is no longer available for editing. Your draft is kept; cancel to select another file.`
            : 'Could not select one saved definition with this name. Your draft is kept; cancel to choose the file to edit.',
        );
        return;
      }
      setDraft(createDraft(matches[0]));
      setError(null);
      setConflict(false);
    } catch (e) {
      setError(describeError(e));
      discard.close();
    } finally {
      setBusy(false);
    }
  }
  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!draft || busy || locked || invalidModel || invalidEffort) return;
    setError(null);
    setSuccess(null);
    try {
      const content = documentOf(kind, draft);
      setBusy(true);
      const saved = await api.saveConfiguration(
        kind,
        draft.name.trim(),
        { content, revision: draft.revision, ...(draft.revision && draft.path ? { path: draft.path } : {}) },
        projectId,
      );
      setData((current) => current && withFile(current, kind, saved));
      clearSuggestions();
      setDraft(null);
      setSuccess(
        `${kind === 'instructions' ? fileName(draft) : draft.name} saved. New and reopened threads use the updated file.`,
      );
      refresh();
    } catch (e) {
      setError(describeError(e));
      // A new agent, skill or hook has no saved version to reload: its 409 is a taken name, which the error says.
      setConflict(isStatus(e, 409) && (kind === 'instructions' || !!draft.revision));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    const target = removal.target;
    if (!target) return;
    const { file, projectId: scope } = target;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await api.deleteConfiguration(kind, file.name, file.revision, scope, file.path);
      removal.close();
      cards.close();
      setSuccess(`${file.name} removed.`);
      refresh();
    } catch (e) {
      setError(describeError(e));
      removal.close();
    } finally {
      setBusy(false);
    }
  }
  async function setDisabled() {
    const target = activation.target;
    if (!target) return;
    const { file, projectId: scope } = target;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await api.setConfigurationDisabled(
        kind,
        file.name,
        { path: file.path, revision: file.revision, disabled: !file.disabled },
        scope,
      );
      activation.close();
      cards.close();
      setSuccess(
        `${file.name} ${file.disabled ? 'enabled' : 'disabled'}. New and reopened threads use the updated configuration.`,
      );
      refresh();
    } catch (e) {
      setError(describeError(e));
      activation.close();
    } finally {
      setBusy(false);
    }
  }
  async function setGlobalSkill() {
    const target = globalSkill.target;
    if (!target) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await api.setSkillGloballyDisabled(target.name, target.enabled, projectId);
      globalSkill.close();
      cards.close();
      setSuccess(
        `${target.name} turned ${target.enabled ? 'off' : 'on'} in Copilot's global setting. New and reopened threads use it.`,
      );
      refresh();
    } catch (e) {
      setError(describeError(e));
      globalSkill.close();
    } finally {
      setBusy(false);
    }
  }
  const { discoveredFiles, files, conflictDetails, unreadableSkills, scopeLabel, discovery, shown, groups } =
    groupConfigurationFiles(data, kind, projectId, filter);
  const actionsOff = locked || busy || openingEdit || installing || generating || !!draft;
  // The listing's entry for the open card, so a body loaded after opening shows in its reader.
  const openedItem = cards.reader?.item;
  const opened =
    openedItem &&
    (discoveredFiles.find(
      (file) =>
        file.path === openedItem.path &&
        file.name === openedItem.name &&
        !!file.metadata_only === !!openedItem.metadata_only,
    ) ??
      openedItem);
  const confirms = (
    <ItemConfirms
      kind={kind}
      projects={projects}
      files={files}
      busy={busy}
      removal={removal}
      activation={activation}
      globalSkill={globalSkill}
      onRemove={() => void remove()}
      onSetDisabled={() => void setDisabled()}
      onSetGlobalSkill={() => void setGlobalSkill()}
    />
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Field
        id={`${kind}-scope`}
        label="Scope"
        hint={`${heldBy ? `Save or cancel the open ${LABELS[heldBy]} form to change it. ` : ''}${projectId ? 'Project files are shared with Copilot CLI in this project.' : 'Global files apply to Copilot threads across projects on this server.'} Agents, skills, hooks and instructions share this scope.`}
      >
        <Select
          id={`${kind}-scope`}
          className="max-w-xl"
          value={projectId}
          disabled={holding || !!heldBy}
          items={[
            { value: '', label: 'Global (all projects)' },
            ...projects.map((project) => ({ value: project.id, label: project.name })),
          ]}
          onValueChange={onScope}
        />
      </Field>
      <div className="flex items-center gap-1 text-ui">
        <a className="text-accent underline" href={REFERENCES[kind]} target="_blank" rel="noreferrer">
          Native {kind} reference
        </a>
        <HelpTip label={`${label} configuration`}>
          Advanced documents support the full native format, including fields not shown in the form. Available options
          depend on the installed Copilot CLI version. Copilot reads these files when a thread opens or reopens. A
          running thread keeps its current configuration.
          {kind === 'instructions' &&
            !projectId &&
            ' Copilot uses copilot-instructions.md for global instructions. AGENTS.md belongs to a project unless an extra instruction directory is explicitly configured with COPILOT_CUSTOM_INSTRUCTIONS_DIRS.'}
        </HelpTip>
      </div>
      {locked && (
        <Note>
          Turn on Terminal in UAM and access to manage {kind}. These files can configure commands that run as the
          service user.
        </Note>
      )}
      {loadError ? (
        <Note tone="error" role="alert">
          {loadError}{' '}
          <Button size="sm" onClick={refresh}>
            Retry
          </Button>
        </Note>
      ) : !data ? (
        <Skeleton label={`Loading ${kind}…`} rows={3} />
      ) : (
        <>
          {!draft && kind !== 'instructions' && (
            <>
              <SectionAction>
                <Button
                  size="sm"
                  variant="secondary"
                  data-section-add=""
                  disabled={locked || busy || openingEdit || installing || generating}
                  onClick={() => void edit()}
                >
                  Add {label}
                </Button>
              </SectionAction>
              <AiDraftPanel
                kind={kind}
                brief={brief}
                briefTooLong={briefTooLong}
                generating={generating}
                busy={busy || openingEdit}
                installing={installing}
                generationUnavailable={generationUnavailable}
                generationError={generationError}
                utilityProvider={utilityProvider}
                utilityModel={utilityModel}
                onBriefChange={setBrief}
                onGenerate={(event) => void generate(event)}
              />
            </>
          )}
          {kind === 'skills' && !draft && (
            <SkillInstaller
              key={projectId}
              projectId={projectId}
              allowed={terminal}
              locked={generating || busy || openingEdit}
              onBusy={setInstalling}
              onInstalled={refresh}
            />
          )}
          {kind !== 'instructions' && metaError && (
            <Button className="self-start" size="sm" disabled={generating} onClick={refreshMeta}>
              Retry model catalog
            </Button>
          )}
          {draft && (
            <>
              <SimilarSkillsSection
                kind={kind}
                generatedBy={generatedBy}
                similarSkills={similarSkills}
                openingSkill={openingSkill}
                skillViewError={skillViewError}
                onViewSkill={(skill) => void viewSimilarSkill(skill)}
              />
              <ConfigurationForm
                kind={kind}
                draft={draft}
                busy={busy}
                locked={locked}
                error={error}
                models={models}
                modelStatus={modelStatus}
                invalidModel={invalidModel}
                invalidEffort={invalidEffort}
                onChange={setDraft}
                onSave={(event) => void save(event)}
                onCancel={() => {
                  clearSuggestions();
                  setDraft(null);
                  setError(null);
                  setGeneratedBy('');
                }}
              />
            </>
          )}
          {draft && conflict && (
            <div className="flex flex-wrap items-center gap-2">
              <Note>Your draft is kept above. Copy any changes you need before reloading the saved version.</Note>
              <Button disabled={busy} variant="secondary" onClick={() => discard.ask(true)}>
                Reload saved version
              </Button>
            </div>
          )}
          {!draft && error && (
            <Note tone="error" role="alert">
              {error}
            </Note>
          )}
          {success && <Note role="status">{success}</Note>}
          <ConfigurationConflicts
            kind={kind}
            projectId={projectId}
            data={data}
            globalData={globalData}
            globalError={globalError}
            files={files}
            discovery={discovery}
            conflictDetails={conflictDetails}
            unreadableSkills={unreadableSkills}
            actionsOff={actionsOff}
            onRefresh={refresh}
            onViewFile={(file, fileKind, s) => void viewFile(file, fileKind, s)}
            onAskActivation={(target) => activation.ask(target)}
            onAskRemoval={(target) => removal.ask(target)}
          />
          <ConfigurationCardGrid
            kind={kind}
            files={files}
            shown={shown}
            groups={groups}
            filter={filter}
            opened={opened}
            readerOpen={!!cards.reader?.open}
            controlsId={cards.id}
            onFilterChange={setFilter}
            onOpenCard={(file, button) => {
              setView('preview');
              if (!draft) setError(null);
              cards.show(file, button);
              openBody(file);
            }}
          />
        </>
      )}
      {viewed && <ConfigurationViewer file={viewed.file} kind={viewed.kind} onClose={() => setViewed(null)} />}
      {cards.reader && opened ? (
        <ConfigurationReader
          reader={cards.reader}
          id={cards.id}
          opened={opened}
          kind={kind}
          scopeLabel={scopeLabel}
          locked={locked}
          actionsOff={actionsOff}
          hasDraft={!!draft}
          error={error}
          bodyError={bodyError}
          view={view}
          onViewChange={setView}
          onOpenBody={openBody}
          onEdit={(file) => {
            const editScope = projectId;
            cards.close(() => void edit(file, editScope));
          }}
          onToggleDisabled={(file) => activation.ask({ file, projectId })}
          onRemove={(file) => removal.ask({ file, projectId })}
          onToggleGlobalSkill={(name, enabled) => globalSkill.ask({ name, enabled })}
          onClose={() => cards.close()}
          onClosed={cards.closed}
          confirms={confirms}
        />
      ) : (
        confirms
      )}
      <AlertDialog
        {...discard.props}
        title="Reload saved version?"
        description="Discards your unsaved draft and loads the file currently saved on the server. Copy any changes you want to keep before continuing."
        confirmLabel="Discard draft and reload"
        busy={busy}
        onConfirm={() => void reloadSaved()}
      />
    </div>
  );
}
