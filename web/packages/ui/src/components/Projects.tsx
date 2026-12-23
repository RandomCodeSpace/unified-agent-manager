import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { ArrowRight, Check, Clock, FolderMinus, FolderOpen, History, RefreshCw, RotateCcw } from 'lucide-react';
import { Suspense, lazy, useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  PICKED_BADGE_COLORS,
  DEFAULT_BRANCH_PREFIX,
  describeError,
  offers,
  isStatus,
  type Badge,
  type BranchLinkDetection,
  type Project,
  type SessionSummary,
  type SpecTool,
} from '../api';
import { Loading, Note, ProjectBadge, useApp } from './common';
import { cn } from '../lib/cn';
import { specToolEnabled } from '../lib/spec';
import { cleanPath } from '../lib/folders';
import { styleItems } from './OutputStyles';
import { SkillChoices } from './SkillChoices';
import { StepAgentsTable, stepAgentProvider, stepAgentsDiffer, useStepAgentChoices } from './spec/StepAgents';
import { SpecsRepoField, sameSpecsRepo, specsFolderProblem } from './spec/SpecsRepo';
import { PreviousSessionsDialog, canImport } from './PreviousSessions';
import { Field } from './TaskDefaults';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { BADGE_TEXT, PROJECT_ICONS, PROJECT_EMOJI, projectIcon } from './common/status';
import { usePresence } from './ui/collapse';
import { AlertDialog, Dialog } from './ui/dialog';
import { Input } from './ui/input';
import { Select } from './ui/select';
import { Uam } from './ui/uam';

/** The folder picker loads when Add project opens, never with the app. */
const FolderPicker = lazy(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** Add a project by directory. A 409 means the directory already has one: that project is selected instead. */
/** Shared by the three dialogs: `open` drives the transition, `onClosed` fires after it, then the owner unmounts. */
export interface DialogLifecycle {
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
}

export function AddProjectDialog({
  open,
  onClose,
  onClosed,
  onAdded,
  onExisting,
}: DialogLifecycle & {
  onAdded: (p: Project) => void;
  onExisting: (projectId: string) => void;
}) {
  const api = useApi();
  const { meta } = useApp();
  const recent = meta?.recent_workdirs ?? [];
  const first = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLDivElement>(null);
  const [dir, setDir] = useState<string | null>(null);
  const [start, setStart] = useState('');
  const [browseKey, setBrowseKey] = useState(0);
  const [review, setReview] = useState(false);
  const [name, setName] = useState('');
  const [suggestIcon, setSuggestIcon] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = !!dir?.trim().startsWith('/');
  const folderName =
    cleanPath(dir ?? '')
      .split('/')
      .filter(Boolean)
      .at(-1) ?? '/';

  useEffect(() => {
    if (review) first.current?.focus();
    else
      (
        chooser.current?.querySelector<HTMLElement>('[role="listbox"]') ??
        chooser.current?.querySelector<HTMLInputElement>('input')
      )?.focus();
  }, [review]);

  function choose(path: string) {
    if (!path.startsWith('/')) return;
    setDir(path);
    setError(null);
    setReview(true);
  }

  function openRecent(path: string) {
    setDir(null);
    setStart(path);
    setBrowseKey((key) => key + 1);
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!review || !ready || !dir || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await api.createProject({ dir: dir.trim(), name: name.trim() || undefined });
      onAdded(added);
      if (suggestIcon && !added.badge.image) void api.suggestProjectIcon(added.id, { assign: true }).catch(() => {});
      onClose();
    } catch (err) {
      const existing = isStatus(err, 409) ? err.body.project_id : undefined;
      if (typeof existing === 'string' && existing) {
        onExisting(existing);
        onClose();
        return;
      }
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onClosed={onClosed}
      initialFocus={first}
      title={review ? 'Add a project' : 'Choose a project folder'}
      description="Threads will run inside the folder you choose."
      className="max-w-sheet-wide"
      footer={
        <>
          {!review && dir && (
            <div className="mr-auto flex min-w-0 flex-1 items-center gap-2 self-center text-caption text-muted max-sm:basis-full">
              <FolderOpen aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 truncate" title={dir}>
                {dir}
              </span>
            </div>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => (review ? setReview(false) : onClose())}>
            {review ? 'Back' : 'Cancel'}
          </Button>
          {review ? (
            <Button type="submit" form="add-project" variant="primary" loading={busy} disabled={!ready}>
              Add project
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!ready}
              onClick={(e) => {
                // React can reuse this button as the review's submit button during this click.
                e.preventDefault();
                if (dir) choose(cleanPath(dir));
              }}
            >
              Continue
              <ArrowRight />
            </Button>
          )}
        </>
      }
    >
      <ol aria-label="Project setup" className="mb-5 flex items-center gap-3 text-caption">
        <li
          aria-current={!review ? 'step' : undefined}
          className={cn('flex items-center gap-2', review ? 'text-muted' : 'text-ink')}
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary">
            {review ? <Check aria-hidden="true" className="size-3.5" /> : '1'}
          </span>
          Choose folder
        </li>
        <li aria-hidden="true" className="h-px min-w-3 flex-1 bg-hairline" />
        <li
          aria-current={review ? 'step' : undefined}
          className={cn('flex items-center gap-2', review ? 'text-ink' : 'text-muted')}
        >
          <span
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-full',
              review ? 'bg-primary text-on-primary' : 'bg-sunken',
            )}
          >
            2
          </span>
          Review project
        </li>
      </ol>
      {/* Keep the browser mounted through review so Back restores the same folder and selection. */}
      <div ref={chooser} hidden={review} className={cn('flex-col gap-4', review ? 'hidden' : 'flex')}>
        <Suspense fallback={<Loading />}>
          <FolderPicker
            key={browseKey}
            id="add-dir-picker"
            start={start}
            variant="project"
            onTargetChange={setDir}
            onUse={choose}
            onClose={onClose}
          />
        </Suspense>
        {recent.length > 0 && (
          <Select
            aria-label="Recent folders"
            value=""
            items={[
              { value: '', label: 'Recent folders…', hidden: true },
              ...recent.map((w) => ({ value: w, label: w })),
            ]}
            onValueChange={(path) => path && openRecent(path)}
          />
        )}
      </div>
      {review && (
        <form id="add-project" className="flex flex-col gap-4" onSubmit={submit}>
          <div className="flex items-start gap-3">
            <FolderOpen aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted" />
            <div className="min-w-0">
              <h3 className="break-words text-title text-ink">Ready to add {name.trim() || folderName}?</h3>
              <Note>Review where your threads will run.</Note>
            </div>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 rounded-sm bg-canvas p-3 text-ui">
            <dt className="text-muted">Folder</dt>
            <dd className="break-all text-ink">{dir}</dd>
          </dl>
          <Field id="add-name" label="Project name" hint="Leave empty to use the folder name.">
            <Input
              id="add-name"
              ref={first}
              placeholder="Defaults to the folder name"
              aria-describedby="add-name-hint"
              value={name}
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <label htmlFor="add-suggest-icon" className="flex items-center gap-2 text-ui text-body">
            <Checkbox id="add-suggest-icon" checked={suggestIcon} disabled={busy} onCheckedChange={setSuggestIcon} />
            Let AI choose an icon from the project name if the folder has none
          </label>
          {error && (
            <Note tone="error" role="alert">
              {error}
            </Note>
          )}
        </form>
      )}
    </Dialog>
  );
}

/** Where a detected branch link came from: the GitLab project's own web address, or the origin remote. */
const detectedFrom = (d: BranchLinkDetection | null) =>
  !d
    ? ''
    : d.source === 'gitlab' && d.gitlab_url
      ? ` Read from GitLab: ${d.gitlab_url}.`
      : ' Built from the origin remote.';

/**
 * Project settings' Spec Kit extensions (p1), for a Project with Spec Kit: what it has installed, and Manage, which
 * opens Settings → SDD on it. Installing stays there.
 */
function SpecExtensionsRow({ project, onManage }: Readonly<{ project: Project; onManage?: () => void }>) {
  const api = useApi();
  const [installed, setInstalled] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.projectSpec(project.id, controller.signal).then(
      (s) => {
        const speckit = s.tools?.find((t) => t.tool === 'speckit');
        setInstalled(speckit?.configured && s.extensions ? s.extensions : null);
      },
      // A service without the spec routes, or one that could not read them: no row.
      () => {},
    );
    return () => controller.abort();
  }, [api, project.id]);
  if (!installed) return null;
  return (
    <section aria-label="Spec Kit extensions" className="flex min-w-0 items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="text-ui font-medium text-ink">Spec Kit extensions</h3>
        <p className="text-caption text-muted">
          {installed.length
            ? `${installed.length} installed: ${installed.map((e) => e.name).join(', ')}`
            : 'None installed'}
        </p>
      </div>
      {onManage && (
        <Button variant="secondary" size="sm" aria-label="Manage Spec Kit extensions" onClick={onManage}>
          Manage
        </Button>
      )}
    </section>
  );
}

/**
 * Project settings' step agents (rsa D), while Settings → SDD sends steps to agents: Settings' table for the tools set
 * up in the Project, with its own agents offered too. A row that follows Settings shows the Settings value in grey;
 * a changed row is plain with a dot. Saved with the dialog.
 */
function ProjectStepAgents({
  project,
  value,
  onChange,
}: Readonly<{ project: Project; value: Record<string, string>; onChange: (next: Record<string, string>) => void }>) {
  const api = useApi();
  const { settings } = useApp();
  const base = settings.sdd_step_agent_map ?? {};
  const { agents, error } = useStepAgentChoices(true, project.id, stepAgentProvider(settings));
  const [tools, setTools] = useState<SpecTool[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.projectSpec(project.id, controller.signal).then(
      (s) => setTools((s.tools ?? []).filter((t) => t.configured).map((t) => t.tool)),
      () => setTools([]),
    );
    return () => controller.abort();
  }, [api, project.id]);
  if (!tools) return null;
  const found = settings.sdd_found;
  const shown = (tools.length ? tools : (['speckit', 'openspec'] as const).filter((t) => !found || found[t])).filter(
    (tool) => specToolEnabled(settings, tool),
  );
  if (!shown.length) return null;
  const differ = stepAgentsDiffer(value, base);
  return (
    <section aria-labelledby="edit-step-agents" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id="edit-step-agents" className="text-ui font-semibold text-ink">
          Step agents
        </h3>
        {differ > 0 && (
          <span className="flex items-center gap-1.5 text-ui text-muted">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-activity" />
            {differ} differ{differ === 1 ? 's' : ''} from Settings
          </span>
        )}
        <span className="flex-1" />
        {Object.keys(value).length > 0 && (
          <Button variant="ghost" size="sm" onClick={() => onChange({})}>
            <RotateCcw />
            Use Settings for all
          </Button>
        )}
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <StepAgentsTable
        id="edit-step-agent"
        tools={shown}
        agents={agents}
        value={value}
        base={base}
        onChange={onChange}
      />
      <p className="text-caption text-muted">
        A row that follows Settings shows the Settings value in grey. Picking the same agent as Settings makes the row
        follow Settings again.
      </p>
    </section>
  );
}

/**
 * The one place for a Project: its name, with Previous sessions (import) and Remove project
 * opening over it, so closing either lands back here. What new Tasks start with is in Settings.
 */
export function EditProjectDialog({
  open,
  onClose,
  onClosed,
  project,
  liveBadge = project.badge,
  tasks,
  onUpdated,
  onRemoved,
  onRoutines,
}: DialogLifecycle & {
  project: Project;
  liveBadge?: Badge;
  tasks: SessionSummary[];
  onUpdated: (p: Project) => void;
  onRemoved: (id: string) => void;
  onRoutines?: () => void;
}) {
  const api = useApi();
  const { meta, settings, openSdd } = useApp();
  const first = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(project.name);
  const [draftBadge, setBadge] = useState<Badge>();
  // Track the file while editing without replacing the owner's draft or the other fields' saved values.
  const badge = draftBadge ? { ...draftBadge, image: liveBadge.image } : liveBadge;
  const image = badge.pinned ? undefined : badge.image;
  const [choosing, setChoosing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [localChoice, setLocalChoice] = useState(false);
  const [icon, iconName] = projectIcon(badge);
  async function regenerate() {
    setGenerating(true);
    setError(null);
    try {
      const choice = await api.suggestProjectIcon(project.id, { exclude: icon });
      setBadge({ ...badge, icon: choice.icon || undefined, pinned: false });
      setLocalChoice(choice.local && !choice.image);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setGenerating(false);
    }
  }
  const [link, setLink] = useState(project.branch_link ?? '');
  const [style, setStyle] = useState(project.output_style ?? '');
  const [prefix, setPrefix] = useState(project.branch_prefix ?? '');
  const globalPrefix = settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX;
  const builtin = meta?.output_styles ?? [];
  const styled = !!(settings.output_styles?.length || builtin.length);
  const [stepAgents, setStepAgents] = useState(project.step_agents ?? {});
  // Specs go to: the Project's own folder (null) or a specs repo, with Settings → SDD → Allow a specs repo on.
  const specsShown = !project.scratch && !!settings.sdd_specs_repo && settings.spec_tools !== false;
  const [specs, setSpecs] = useState(project.specs_repo ?? null);
  const specsChanged = specsShown && !sameSpecsRepo(specs, project.specs_repo);
  const specsProblem =
    specsChanged && specs ? (specs.dir ? specsFolderProblem(specs.folder) : 'Choose the specs repo.') : '';
  const stepAgentsShown = !project.scratch && settings.sdd_step_agents && settings.spec_tools !== false;
  const stepAgentsChanged = stepAgentsShown && JSON.stringify(stepAgents) !== JSON.stringify(project.step_agents ?? {});
  const [skills, setSkills] = useState(project.skills);
  const skillsChanged = JSON.stringify(skills) !== JSON.stringify(project.skills);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<BranchLinkDetection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previous, setPrevious] = useState(false);
  const previousPresence = usePresence(previous);
  const [removing, setRemoving] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (generating || busy) return;
    setBusy(true);
    setError(null);
    try {
      // An untouched link is not sent, so a rename never turns off one still to be detected.
      const changed = link.trim() !== (project.branch_link ?? '');
      let updated = await api.updateProject(project.id, {
        name: name.trim(),
        ...(draftBadge && {
          badge: { icon: badge.icon ?? '', color: badge.color, pinned: !!badge.pinned },
        }),
        ...(changed && { branch_link: link.trim() }),
        ...(style !== (project.output_style ?? '') && { output_style: style }),
        ...(skillsChanged && { skills: skills ?? null }),
        ...(prefix.trim() !== (project.branch_prefix ?? '') && { branch_prefix: prefix.trim() }),
        ...(stepAgentsChanged && { step_agents: stepAgents }),
      });
      if (specsChanged) updated = await api.setSpecsRepo(project.id, specs);
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  /** Fills the field with the link the server reads from origin; the owner saves it with Save. */
  async function detect() {
    setDetecting(true);
    setError(null);
    try {
      const found = await api.detectBranchLink(project.id);
      setLink(found.branch_link);
      setDetected(found);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setDetecting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onClosed={onClosed}
      initialFocus={first}
      title={
        <span className="flex items-center gap-2">
          <ProjectBadge badge={badge} />
          Edit project
        </span>
      }
      description={project.scratch ? undefined : <span className="text-caption">{project.dir}</span>}
      footer={
        <>
          {/* In the foot, not the scrolling form, so it shows at any height (a phone's) without a scroll. */}
          {error && (
            <Note tone="error" role="alert" className="w-full">
              {error}
            </Note>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="edit-project"
            variant="primary"
            loading={busy}
            disabled={!name.trim() || generating || !!specsProblem}
          >
            Save
          </Button>
        </>
      }
    >
      <form id="edit-project" className="flex flex-col gap-4" onSubmit={submit}>
        {/* No Project keeps its name, and has no branches, remote or previous sessions to offer. */}
        <Field id="edit-name" label="Name">
          <Input
            id="edit-name"
            ref={first}
            value={name}
            disabled={project.scratch}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <fieldset className="@container flex min-w-0 flex-col gap-2" disabled={busy || generating}>
          <legend className="mb-1 text-ui font-medium text-ink">Project icon</legend>
          <div className="flex flex-wrap items-center gap-2">
            <ProjectBadge badge={badge} className="size-8 rounded-sm text-display-md" />
            <Button variant="secondary" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
              Choose icon
            </Button>
            <Button
              variant="ghost"
              loading={generating}
              onClick={regenerate}
              title="Check the project folder first. If it has no icon, ask AI using only the saved project name."
            >
              <RefreshCw aria-hidden="true" />
              Regenerate
            </Button>
          </div>
          <span role="status" className={image || localChoice ? 'text-caption text-muted' : 'sr-only'}>
            {image ? `Using ${image.path}` : `${localChoice ? 'Picked locally. ' : ''}${iconName}, ${badge.color}`}
          </span>
          {badge.pinned && !project.scratch && (
            <Button
              variant="secondary"
              className="self-start"
              onClick={() => {
                setBadge({ ...badge, pinned: false });
                setLocalChoice(false);
              }}
            >
              {badge.image ? `Use ${badge.image.path}` : 'Use project icon when available'}
            </Button>
          )}
          {choosing && (
            <div className="grid grid-cols-5 justify-items-center gap-1 @min-[356px]:grid-cols-10 pointer-coarse:@max-[480px]:grid-cols-5">
              {[...PROJECT_ICONS, ...PROJECT_EMOJI].map(([value, label]) => (
                <Button
                  key={value}
                  variant={!image && value === icon ? 'secondary' : 'ghost'}
                  size="icon-md"
                  aria-label={label}
                  title={label}
                  aria-pressed={!image && value === icon}
                  className="aria-pressed:ring-2 aria-pressed:ring-primary"
                  onClick={() => {
                    setBadge({ ...badge, icon: value, pinned: true });
                    setLocalChoice(false);
                  }}
                >
                  <ProjectBadge
                    badge={{ ...badge, icon: value, pinned: true }}
                    className="size-6 bg-transparent text-chat-lg"
                  />
                </Button>
              ))}
              {PICKED_BADGE_COLORS.map((color) => (
                <Button
                  key={color}
                  variant="ghost"
                  size="icon-md"
                  aria-label={`Use ${color}`}
                  title={color}
                  aria-pressed={badge.color === color}
                  onClick={() => setBadge({ ...badge, color })}
                >
                  <span
                    className={cn('flex size-5 items-center justify-center rounded-full bg-current', BADGE_TEXT[color])}
                  >
                    {badge.color === color && <Check aria-hidden="true" className="text-canvas" />}
                  </span>
                </Button>
              ))}
            </div>
          )}
        </fieldset>
        {!project.scratch && (
          <Field
            id="edit-branch-link"
            label="Branch link"
            hint={`An https address with {branch} where the branch name goes.${detectedFrom(detected?.branch_link === link ? detected : null)}`}
            hintVisible
          >
            <div className="flex items-center gap-2">
              <Input
                id="edit-branch-link"
                className="min-w-0 flex-1"
                spellCheck={false}
                aria-describedby="edit-branch-link-hint"
                placeholder="https://github.com/org/repo/tree/{branch}"
                value={link}
                onChange={(e) => setLink(e.target.value)}
              />
              {offers(project, 'detect_link') && (
                <Button variant="secondary" loading={detecting} onClick={() => void detect()}>
                  Detect from git remote
                </Button>
              )}
            </div>
          </Field>
        )}
        {styled && (
          <Field
            id="edit-output-style"
            label="Output style"
            hint="How agents in this Project's Threads write their replies; a Thread can pick its own in Tools."
            hintVisible
          >
            <Select
              id="edit-output-style"
              aria-describedby="edit-output-style-hint"
              value={style}
              items={styleItems(settings, project.output_style ?? '', builtin)}
              onValueChange={setStyle}
            />
          </Field>
        )}
        {!project.scratch && (
          <Field
            id="edit-branch-prefix"
            label="Branch prefix"
            hint={`What this Project's new Thread branches start with. Leave empty to use the one in Settings${globalPrefix ? ` (${globalPrefix})` : ', no prefix'}.`}
            hintVisible
          >
            <Input
              id="edit-branch-prefix"
              className="font-mono text-code-sm"
              spellCheck={false}
              autoComplete="off"
              aria-describedby="edit-branch-prefix-hint"
              placeholder={globalPrefix || 'No prefix'}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
            />
          </Field>
        )}
        {settings.spec_tools !== false && (specsShown || !!project.specs_repo_note) && (
          <section aria-labelledby="edit-specs" className="flex min-w-0 flex-col gap-2">
            <h3 id="edit-specs" className="text-ui font-medium text-ink">
              Specs
            </h3>
            {project.specs_repo_note && <Note tone="warn">{project.specs_repo_note}.</Note>}
            {specsShown && (
              <SpecsRepoField
                projectName={project.name}
                value={specs}
                onChange={setSpecs}
                disabled={busy}
                moved={!project.specs_repo}
              />
            )}
            {specsProblem && <Note tone="error">{specsProblem}</Note>}
          </section>
        )}
        {!project.scratch && specToolEnabled(settings, 'speckit') && (
          <SpecExtensionsRow
            project={project}
            onManage={
              openSdd && settings.sdd_found?.speckit
                ? () => {
                    onClose();
                    openSdd(project.id);
                  }
                : undefined
            }
          />
        )}
        {stepAgentsShown && <ProjectStepAgents project={project} value={stepAgents} onChange={setStepAgents} />}
        {!project.scratch && <DirectoryAccess key={project.id} id={project.id} project collapsed />}
        <section aria-labelledby="edit-skills" className="flex min-w-0 flex-col gap-1">
          <h3 id="edit-skills" className="text-caption text-muted">
            Skills for new Threads
          </h3>
          <div className="max-h-64 overflow-y-auto overscroll-contain px-2">
            <SkillChoices projectId={project.id} value={skills} onChange={setSkills} />
          </div>
        </section>
        {/* The Project's other doors, secondary here: Routines opens its view in place of this dialog; the others open over it and land back on their button. */}
        <div className="fade-rule mt-1" aria-hidden="true" />
        <div className="flex flex-wrap gap-2 pt-3">
          {onRoutines && (
            <Button
              variant="secondary"
              onClick={() => {
                onClose();
                onRoutines();
              }}
            >
              <Clock />
              Routines
            </Button>
          )}
          {canImport(meta) && !project.scratch && (
            <Button variant="secondary" onClick={() => setPrevious(true)}>
              <History />
              Previous sessions
            </Button>
          )}
          {!project.scratch && (
            <Button
              variant="secondary"
              onClick={() => {
                setRemoving(true);
                setRemoveOpen(true);
              }}
            >
              <FolderMinus />
              Remove project
            </Button>
          )}
        </div>
      </form>
      {previousPresence.mounted && (
        <PreviousSessionsDialog
          open={previous}
          project={project}
          onClose={() => setPrevious(false)}
          onClosed={previousPresence.onClosed}
        />
      )}
      {removing && (
        <RemoveProjectDialog
          open={removeOpen}
          onClose={() => setRemoveOpen(false)}
          onClosed={() => setRemoving(false)}
          project={project}
          tasks={tasks}
          onRemoved={(id) => {
            onRemoved(id);
            onClose();
          }}
        />
      )}
    </Dialog>
  );
}

export function RemoveProjectDialog({
  open,
  onClose,
  onClosed,
  project,
  tasks,
  onRemoved,
}: DialogLifecycle & { project: Project; tasks: SessionSummary[]; onRemoved: (id: string) => void }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unarchived = tasks.filter((t) => t.stage !== 'archived').length;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      // A 409 says what is in the way: an unarchived thread, or worktrees still on disk.
      await api.deleteProject(project.id);
      onRemoved(project.id);
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onClosed={onClosed}
      title={`Remove ${project.name}?`}
      description={
        <>
          This removes the project and its {tasks.length === 1 ? 'one thread' : `${tasks.length} threads`} from <Uam />.
          The directory <code className="rounded-xs bg-sunken px-1 font-sans text-caption">{project.dir}</code> and the
          provider conversations in it are untouched.
        </>
      }
      confirmLabel="Remove project"
      busy={busy}
      disabled={unarchived > 0}
      onConfirm={() => void confirm()}
    >
      <div className="mt-3 flex min-w-0 items-center gap-2 text-ui font-medium text-ink">
        <ProjectBadge badge={project.badge} />
        <span className="truncate" title={project.name}>
          {project.name}
        </span>
      </div>
      {unarchived > 0 && (
        <Note tone="warn" className="mt-3">
          {unarchived === 1 ? 'One thread is' : `${unarchived} threads are`} not archived. Archive every thread before
          removing this project.
        </Note>
      )}
      {error && (
        <Note tone="error" role="alert" className="mt-3">
          {error}
        </Note>
      )}
    </AlertDialog>
  );
}
