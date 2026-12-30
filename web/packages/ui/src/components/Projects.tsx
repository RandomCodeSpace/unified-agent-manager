import {
  Card,
  Code,
  ColorChoice,
  type ColorChoiceOption,
  ConfirmDialog,
  DescriptionList,
  Dialog,
  Heading as NdHeading,
  IconChoice,
  type IconChoiceOption,
  Separator,
  Steps,
} from '@nodaic/ui';
import { DirectoryAccess } from './DirectoryAccess';
import { useApi } from '../ApiContext';
import { ArrowRight, Clock, FolderMinus, FolderOpen, History, RefreshCw } from 'lucide-react';
import { Suspense, useEffect, useRef, useState, type SubmitEvent } from 'react';
import {
  DEFAULT_BRANCH_PREFIX,
  describeError,
  offers,
  isStatus,
  type Badge,
  type BadgeColor,
  type BranchLinkDetection,
  type Project,
  type SessionSummary,
} from '../api';
import { Loading, Note, ProjectBadge, useApp } from './common';
import { cn } from '../lib/cn';
import { cleanPath } from '../lib/folders';
import { styleItems } from './OutputStyles';
import { SkillChoices } from './SkillChoices';
import { PreviousSessionsDialog, canImport } from './PreviousSessions';
import { Field } from './TaskDefaults';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { BADGE_SERIES, PROJECT_ICONS, PROJECT_EMOJI, projectIcon } from './common/status';
import { usePresence } from './ui/collapse';
import { useOpenAnchor } from './ui/confirm';
import { Input } from './ui/input';
import { Select } from './ui/select';
import { lazyAgain } from '../lib/lazyAgain';

/** The colors to pick for a Project's badge, each a color of data of the look. */
const COLORS: ColorChoiceOption<BadgeColor>[] = [
  { value: 'red', label: 'Red', series: 8 },
  { value: 'orange', label: 'Orange', series: 2 },
  { value: 'amber', label: 'Amber', series: 4 },
  { value: 'lime', label: 'Lime', series: 7 },
  { value: 'green', label: 'Green', series: 3 },
  { value: 'cyan', label: 'Cyan', series: 5 },
  { value: 'blue', label: 'Blue', series: 1 },
  { value: 'pink', label: 'Pink', series: 6 },
];
const ICONS: IconChoiceOption[] = [
  ...PROJECT_ICONS.map(([value, label, Glyph]) => ({ value, label, icon: <Glyph /> })),
  ...PROJECT_EMOJI.map(([value, label]) => ({ value, label, text: value })),
];
/** The badges of earlier versions that show as one of these. */
const COLOR_AS: Partial<Record<BadgeColor, BadgeColor>> = { teal: 'green', violet: 'blue' };

/** The folder picker loads when Add project opens, never with the app. */
const FolderPicker = lazyAgain(() => import('./FolderPicker').then((m) => ({ default: m.FolderPicker })));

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
      actions={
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
      <div className="mb-4">
        <Steps
          aria-label="Project setup"
          direction="row"
          narrow="line"
          options={[
            { label: 'Choose folder', state: review ? 'done' : 'current' },
            { label: 'Review project', state: review ? 'current' : 'open' },
          ]}
        />
      </div>
      {/* Keep the browser mounted through review so Back restores the same folder and selection. */}
      <div ref={chooser} hidden={review} className={cn('flex-col gap-3', review ? 'hidden' : 'flex')}>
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
            wide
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
              <NdHeading level={3} size="m" className="break-words">
                Ready to add {name.trim() || folderName}?
              </NdHeading>
              <Note>Review where your threads will run.</Note>
            </div>
          </div>
          <Card>
            <DescriptionList
              items={[{ key: 'folder', label: 'Folder', value: <span className="break-all">{dir}</span> }]}
            />
          </Card>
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
          <Checkbox checked={suggestIcon} disabled={busy} onCheckedChange={setSuggestIcon}>
            Let AI choose an icon from the project name if the folder has none
          </Checkbox>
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
  const { meta, settings } = useApp();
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
      const updated = await api.updateProject(project.id, {
        name: name.trim(),
        ...(draftBadge && {
          badge: { icon: badge.icon ?? '', color: badge.color, pinned: !!badge.pinned },
        }),
        ...(changed && { branch_link: link.trim() }),
        ...(style !== (project.output_style ?? '') && { output_style: style }),
        ...(skillsChanged && { skills: skills ?? null }),
        ...(prefix.trim() !== (project.branch_prefix ?? '') && { branch_prefix: prefix.trim() }),
      });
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
      more
      title={
        <span className="flex items-center gap-2">
          <ProjectBadge badge={badge} />
          Edit project
        </span>
      }
      description={project.scratch ? undefined : <span className="text-caption">{project.dir}</span>}
      actions={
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
            disabled={!name.trim() || generating}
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
            <ProjectBadge badge={badge} size="l" />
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
            <IconChoice
              label="Icon"
              options={ICONS}
              value={image ? '' : icon}
              series={BADGE_SERIES[badge.color]}
              onValueChange={(value) => {
                setBadge({ ...badge, icon: value, pinned: true });
                setLocalChoice(false);
              }}
            />
          )}
          {choosing && (
            <ColorChoice
              label="Color"
              options={COLORS}
              value={COLOR_AS[badge.color] ?? badge.color}
              onValueChange={(color) => setBadge({ ...badge, color })}
            />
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
            hint="How agents in this Project's threads write their replies; a thread can pick its own in Tools."
            hintVisible
          >
            <Select
              wide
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
            hint={`What this Project's new thread branches start with. Leave empty to use the one in Settings${globalPrefix ? ` (${globalPrefix})` : ', no prefix'}.`}
            hintVisible
          >
            <Input
              id="edit-branch-prefix"
              code
              spellCheck={false}
              autoComplete="off"
              aria-describedby="edit-branch-prefix-hint"
              placeholder={globalPrefix || 'No prefix'}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
            />
          </Field>
        )}
        {!project.scratch && <DirectoryAccess key={project.id} id={project.id} project collapsed />}
        <section aria-labelledby="edit-skills" className="flex min-w-0 flex-col gap-1">
          <h3 id="edit-skills" className="text-caption text-muted">
            Skills for new threads
          </h3>
          <div className="max-h-64 overflow-y-auto overscroll-contain px-2">
            <SkillChoices projectId={project.id} value={skills} onChange={setSkills} />
          </div>
        </section>
        {/* The Project's other doors, secondary here: Routines opens its view in place of this dialog; the others open over it and land back on their button. */}
        <Separator className="mt-1" />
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
  const anchor = useOpenAnchor(open);
  const [error, setError] = useState<string | null>(null);
  const unarchived = tasks.filter((t) => t.stage !== 'archived').length;

  async function confirm() {
    setError(null);
    try {
      // A 409 says what is in the way: an unarchived thread, or worktrees still on disk.
      await api.deleteProject(project.id);
      onRemoved(project.id);
      onClose();
    } catch (e) {
      setError(describeError(e));
      // The question stays open, with the reason.
      throw e;
    }
  }

  return (
    <ConfirmDialog
      open={open}
      anchor={anchor}
      onOpenChange={(o) => !o && onClose()}
      onClosed={onClosed}
      title={`Remove ${project.name}?`}
      description={
        <>
          This removes the project and its {tasks.length === 1 ? 'one thread' : `${tasks.length} threads`} from UAM. The
          directory <Code>{project.dir}</Code> and the provider conversations in it are untouched.
        </>
      }
      className="min-[40rem]:w-96"
      confirmLabel="Remove project"
      variant="danger"
      disabled={unarchived > 0}
      errorText={error ?? undefined}
      onConfirm={confirm}
    >
      <div className="flex min-w-0 items-center gap-2 text-ui font-medium text-ink">
        <ProjectBadge badge={project.badge} />
        <span className="truncate" title={project.name}>
          {project.name}
        </span>
      </div>
      {unarchived > 0 && (
        <Note tone="warn">
          {unarchived === 1 ? 'One thread is' : `${unarchived} threads are`} not archived. Archive every thread before
          removing this project.
        </Note>
      )}
    </ConfirmDialog>
  );
}
