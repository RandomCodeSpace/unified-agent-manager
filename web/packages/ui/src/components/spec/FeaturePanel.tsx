import { ArrowRight, Check, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import type { SpecDelta, SpecFeature, SpecStep, SpecTool } from '../../api';
import { cn } from '../../lib/cn';
import { useInlineEscape } from '../../lib/overlays';
import {
  autoRunMode,
  autoRunWords,
  currentStep,
  extensionStepsOn,
  specToolEnabled,
  skippable,
  stepTasks,
  stepWord,
} from '../../lib/spec';
import { Button } from '../ui/button';
import { useApp, useSettings } from '../common';
import { Meter } from '../ui/meter';
import { PanelFoot } from '../ui/panel';
import { PanelHeader, PanelWidthButton, SidePanel } from '../ui/side-panel';
import { ChangeDialog, type Change } from './ExtensionChange';
import { IssueLink } from './FromIssue';
import { MoreSteps } from './MoreSteps';
import { ToolBadge } from './SpecParts';
import { shownRows, SuggestionRow, UndoLine, useSuggestions } from './Suggestions';
import type { SpecControl } from './useSpec';

/**
 * The Feature panel (mock 2C): every step of the Thread's feature or change with its files, open questions, task
 * groups and spec deltas, and the next step in its foot. A right side panel like Changes; a file opens in the
 * Files preview.
 */
export function FeaturePanel({
  tool,
  feature,
  control,
  inline,
  open,
  onClose,
  onClosed,
  onOpenFile,
}: Readonly<{
  tool: SpecTool;
  feature: SpecFeature;
  control: SpecControl;
  inline: boolean;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  /** `specs`: the file is in the Project's specs repo folder of that label. */
  onOpenFile: (path: string, opener: HTMLElement, specs?: string) => void;
}>) {
  useInlineEscape(inline && open, onClose);
  const settings = useSettings();
  const thread = control.state?.thread;
  // The step row's held or auto state, as one line under the steps.
  const auto = autoRunWords(autoRunMode(settings, control.permission, thread), feature, thread);
  const hooksShown = extensionStepsOn(settings);
  const noun = tool === 'speckit' ? 'Feature' : 'Change';
  const slash = feature.dir.lastIndexOf('/');
  const issue = control.state?.thread?.issue;
  const { index, count, label } = currentStep(feature);
  const next = feature.next;
  const tasks = feature.tasks;
  // The step that works through tasks.md: the current one while it does, Implement (Apply) once all is done.
  const taskStep = feature.complete
    ? feature.steps.find((s) => s.id === 'implement' || s.id === 'apply')?.id
    : stepTasks(feature)
      ? feature.current
      : undefined;
  return (
    <SidePanel id="spec" inline={inline} open={open} onClose={onClose} onClosed={onClosed} label={noun}>
      <PanelHeader>
        <ToolBadge tool={tool} />
        <h2 className="min-w-0 flex-1 truncate text-title text-ink">{noun}</h2>
        <PanelWidthButton />
        <Button size="icon-md" aria-label={`Close ${noun.toLowerCase()}`} className="text-muted" onClick={onClose}>
          <X />
        </Button>
      </PanelHeader>
      <div
        role="region"
        aria-label={`The ${noun.toLowerCase()}'s steps`}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pt-1 pb-4"
      >
        <p className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <span className="min-w-0 truncate" title={feature.specs ? `${feature.specs}/${feature.dir}` : feature.dir}>
            {feature.specs && (tool === 'speckit' ? `specs repo · ${feature.specs}/` : `store ${feature.specs} · `)}
            {feature.dir.slice(0, slash + 1)}
            <span className="font-mono text-code-sm text-ink">{feature.dir.slice(slash + 1)}</span>
          </span>
          {issue && <IssueLink issue={issue} short />}
        </p>
        <ol aria-label="Steps" className="flex flex-col">
          {feature.steps.map((step, i) => (
            <StepItem
              key={step.id}
              tool={tool}
              step={step}
              last={i === feature.steps.length - 1}
              tasks={tasks?.total && step.id === taskStep ? tasks : undefined}
              deltas={step.id === 'specs' ? feature.deltas : undefined}
              hooks={hooksShown}
              specs={feature.specs}
              onOpenFile={onOpenFile}
            />
          ))}
        </ol>
        {auto && (
          <p data-spec-auto-line={auto.kind} className="text-caption text-body">
            <strong className="font-semibold text-ink">{auto.lead}</strong> {auto.text}
          </p>
        )}
        {/* One scroll column: the steps at full height, then the Project's extensions and suggestions. */}
        {tool === 'speckit' && control.state?.extensions && (
          <Extensions
            project={control.projectName}
            projectId={control.projectId}
            installed={control.state.extensions}
          />
        )}
      </div>
      <PanelFoot className="h-auto min-h-12 flex-wrap justify-end py-2">
        <span className="mr-auto">
          {feature.complete
            ? `${count} of ${count} steps`
            : feature.running
              ? `${label} running`
              : `step ${index + 1} of ${count}`}
        </span>
        <MoreSteps feature={feature} control={control} off={!control.canRun} />
        {next &&
          !feature.complete &&
          (feature.running ? (
            <Button size="sm" variant="secondary" disabled>
              {stepWord(tool, next.step)}
              <ArrowRight />
            </Button>
          ) : (
            <>
              {skippable(tool, next) && (
                <Button size="sm" disabled={!control.canRun} onClick={() => void control.skip(next.step)}>
                  Skip to {stepWord(tool, next.skip_to)}
                </Button>
              )}
              <Button size="sm" variant="primary" disabled={!control.canRun} onClick={() => control.run(next.command)}>
                {next.label}
                <ArrowRight />
              </Button>
            </>
          ))}
      </PanelFoot>
    </SidePanel>
  );
}

/** The Feature panel shows at most this many suggestions; See all opens the rest in Settings. */
const SHORT_SUGGESTIONS = 3;

/**
 * The Project's Spec Kit extensions (r8 A), read-only: Manage opens Settings → SDD on this Project. With suggestions on,
 * a short Suggested list under them (mock B): Install asks with the shipped confirmation, Not useful leaves an undo line.
 */
function Extensions({
  project,
  projectId,
  installed,
}: Readonly<{ project: string; projectId: string; installed: { id: string; name: string }[] }>) {
  const { openSdd, settings, specChanged } = useApp();
  const api = useApi();
  const names = installed.map((e) => e.name);
  const suggest = useSuggestions(projectId, !!settings.sdd_suggest_extensions && specToolEnabled(settings, 'speckit'));
  const [change, setChange] = useState<Change | null>(null);
  const [changeOpen, setChangeOpen] = useState(false);
  const [opened, setOpened] = useState(0);
  // Installed since the list was read (here or in Settings): those leave it.
  const rows = suggest.data
    ? shownRows(suggest.data, suggest.hidden).filter(({ row }) => !installed.some((e) => e.id === row.id))
    : [];
  const live = rows.filter((r) => !r.undo).length;
  const shown = rows.filter((r, i) => r.undo || rows.slice(0, i).filter((x) => !x.undo).length < SHORT_SUGGESTIONS);
  return (
    <section
      aria-label={`Extensions in ${project}`}
      className="flex shrink-0 flex-col gap-1 border-t border-hairline pt-2.5 text-ui"
    >
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 truncate font-semibold text-ink">Extensions in {project}</h3>
        {names.length > 0 && <span className="text-caption text-muted tabular-nums">{names.length}</span>}
        {openSdd && settings.sdd_found?.speckit && (
          <Button
            variant="link"
            className="ml-auto text-ui font-semibold"
            aria-label={`Manage extensions in ${project}`}
            onClick={() => openSdd(projectId)}
          >
            Manage
          </Button>
        )}
      </div>
      {names.length > 0 && <p className="text-body">{names.join(', ')}</p>}
      {shown.length > 0 && (
        <div
          id={`spec-suggested-${projectId}`}
          className="mt-1.5 flex flex-col gap-2 rounded-sm bg-fill/60 px-3 py-2.5"
          aria-label={`Suggested for ${project}`}
          role="group"
        >
          <div className="flex items-center gap-2">
            <h4 className="font-semibold text-ink">Suggested</h4>
            {live > 0 && <span className="text-caption text-muted tabular-nums">{live}</span>}
            {openSdd && (
              <Button
                variant="link"
                className="ml-auto"
                aria-label={`See all suggestions for ${project} in Settings`}
                onClick={() => openSdd(projectId)}
              >
                See all
              </Button>
            )}
          </div>
          <ul aria-label={`Suggested for ${project}`} className="flex flex-col divide-y divide-hairline">
            {shown.map(({ row, undo }) =>
              undo ? (
                <UndoLine
                  key={`${row.source}:${row.id}`}
                  row={row}
                  project={project}
                  onUndo={() => suggest.undo(row)}
                />
              ) : (
                <SuggestionRow
                  key={`${row.source}:${row.id}`}
                  row={row}
                  short
                  busy={suggest.loading}
                  onInstall={() => {
                    setChange({
                      action: 'install',
                      ext: row,
                      project: { id: projectId, name: project, speckit: true, installed: installed.length },
                      client: api,
                    });
                    setOpened((n) => n + 1);
                    setChangeOpen(true);
                  }}
                  onDismiss={() => suggest.dismiss(row)}
                />
              ),
            )}
          </ul>
          {suggest.actionError && <p className="text-caption text-error">{suggest.actionError}</p>}
        </div>
      )}
      {change && (
        <ChangeDialog
          key={opened}
          change={change}
          catalogUrl={suggest.data?.catalogs.find((c) => c.name === change.ext.source)?.url ?? ''}
          open={changeOpen}
          onOpenChange={setChangeOpen}
          onClosed={() => setChange((c) => (changeOpen ? c : null))}
          onDone={() => {
            setChangeOpen(false);
            // The panel reads its Project's extensions again, and the list leaves the installed one out.
            specChanged?.();
            suggest.reload();
          }}
          finalFocus={() =>
            document.getElementById(`spec-suggested-${projectId}`)?.querySelector<HTMLElement>('button') ?? null
          }
        />
      )}
    </section>
  );
}

function Marker({ state }: Readonly<{ state: SpecStep['state'] }>) {
  if (state === 'done')
    return (
      <span className="flex size-4 items-center justify-center rounded-full bg-positive text-on-positive">
        <Check aria-hidden="true" className="size-3" strokeWidth={3} />
      </span>
    );
  if (state === 'current' || state === 'running')
    return (
      <span
        className={cn(
          'flex size-4 items-center justify-center rounded-full border-2',
          state === 'running' ? 'border-activity' : 'border-ink',
        )}
      >
        <span className={cn('size-1.5 rounded-full', state === 'running' ? 'bg-activity' : 'bg-ink')} />
      </span>
    );
  return <span className="block size-4 rounded-full border-[1.5px] border-hairline-strong" />;
}

const STATE_WORD: Record<SpecStep['state'], string> = {
  done: 'done',
  current: 'next',
  running: 'running',
  pending: 'to do',
  skipped: 'skipped',
};

function StepItem({
  tool,
  step,
  last,
  tasks,
  deltas,
  hooks,
  specs,
  onOpenFile,
}: Readonly<{
  tool: SpecTool;
  step: SpecStep;
  last: boolean;
  tasks?: SpecFeature['tasks'];
  deltas?: SpecDelta[] | null;
  /** Its extension hooks show (`extensionStepsOn`). */
  hooks: boolean;
  /** The specs repo folder its files are in, absent for the Thread's folder. */
  specs?: string;
  onOpenFile: (path: string, opener: HTMLElement, specs?: string) => void;
}>) {
  const lit = step.state === 'done' || step.state === 'current' || step.state === 'running';
  const files = step.files ?? [];
  return (
    <li className="relative flex gap-3 pb-3 last:pb-0">
      {!last && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-5 bottom-0.5 left-[7px] w-0.5 rounded-full',
            step.state === 'done' ? 'bg-positive' : 'bg-fill-strong',
          )}
        />
      )}
      <span aria-hidden="true" className="mt-0.5 shrink-0">
        <Marker state={step.state} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className={cn('text-ui font-medium', lit ? 'text-ink' : 'text-muted')}>
          {step.label}
          {tasks && step.state !== 'done' && !step.summary && ` · ${tasks.done} of ${tasks.total}`}
          <span className="sr-only">, {STATE_WORD[step.state]}</span>
          {step.state === 'skipped' && <span className="font-normal"> · skipped</span>}
          {step.optional && step.state === 'pending' && <span className="font-normal"> · optional</span>}
        </p>
        {hooks && !!step.hooks && (
          <p className="text-caption text-muted">
            {step.hooks === 1 ? '1 hook' : `${step.hooks} hooks`}, {step.hooks_ran ?? 0} ran
          </p>
        )}
        {(files.length > 0 || step.summary) && (
          <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted">
            {files.map((path) => (
              <button
                key={path}
                type="button"
                title={`Open ${specs ? `${specs}/` : ''}${path}`}
                className="rounded-xs bg-tint-well px-1 font-mono text-code-sm text-file-link hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                onClick={(e) => onOpenFile(path, e.currentTarget, specs)}
              >
                {path.slice(path.lastIndexOf('/') + 1)}
              </button>
            ))}
            {step.summary && (
              <span>
                {files.length > 0 && '· '}
                {step.summary}
              </span>
            )}
          </p>
        )}
        {step.open?.map((q) => (
          <p key={q} className="rounded-sm bg-attention-wash px-2 py-1 text-caption text-attention">
            {q}
          </p>
        ))}
        {deltas?.map((d) => (
          <p key={d.capability} className="flex flex-wrap items-center gap-1 text-caption text-muted">
            {d.capability}
            {d.added > 0 && <Delta className="bg-diff-add-bg text-diff-add-text">+{d.added} ADDED</Delta>}
            {d.modified > 0 && <Delta className="bg-warning-wash text-warning">~{d.modified} MODIFIED</Delta>}
            {d.removed > 0 && <Delta className="bg-diff-del-bg text-diff-del-text">−{d.removed} REMOVED</Delta>}
            {d.renamed > 0 && <Delta className="bg-fill text-body">{d.renamed} RENAMED</Delta>}
          </p>
        ))}
        {tasks && (
          <div className="mt-1 flex flex-col gap-1.5">
            <Meter
              share={tasks.done / tasks.total}
              fill={step.state === 'running' ? 'bg-activity' : 'bg-positive'}
              className="h-1"
            />
            {tasks.groups && tasks.groups.length > 0 && (
              <ul aria-label={`${stepWord(tool, step.id)} task groups`} className="flex flex-col gap-1 text-caption">
                {tasks.groups.map((g) => (
                  <li key={g.title} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-body">{g.title}</span>
                    <span className="shrink-0 text-muted tabular-nums">
                      {g.done} / {g.total}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function Delta({ className, children }: Readonly<{ className: string; children: ReactNode }>) {
  return <span className={cn('rounded-xs px-1 font-mono text-code-sm font-semibold', className)}>{children}</span>;
}
