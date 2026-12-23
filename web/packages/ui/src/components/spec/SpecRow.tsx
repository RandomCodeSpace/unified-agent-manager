import {
  ArrowRight,
  Bot,
  Check,
  CircleDot,
  CircleHelp,
  FastForward,
  FileText,
  Pause,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type ServiceStatus,
  type SpecFeature,
  type SpecOrgChoices,
  type SpecProblem,
  type SpecSetup,
  type SpecStepAgent,
  type SpecStepAgents,
  type SpecTool,
  type SpecToolStatus,
  type SpecsRepoChoice,
} from '../../api';
import { cn } from '../../lib/cn';
import {
  FIRST_STEP,
  SPEC_TOOL_LABEL,
  autoRunMode,
  autoRunWords,
  blockerWords,
  currentStep,
  extensionStepsOn,
  firstStepText,
  issueStart,
  issueStep,
  issueTurn,
  skippable,
  stepAfterRunning,
  stepTasks,
  stepTurn,
  stepWord,
  type AgentLine,
  type SpecCommand,
  type SpecRow as Row,
} from '../../lib/spec';
import { Button, coarseHit } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Meter } from '../ui/meter';
import { Spinner } from '../ui/spinner';
import { Textarea } from '../ui/textarea';
import { clockTime, useApp } from '../common';
import { RestartConfirm, clearRestartReceipt, restartBusyCount, saveRestartReceipt } from '../UamService';
import { IssueCard, IssueField, IssueLink } from './FromIssue';
import { hookLabel } from '../../lib/specHooks';
import { MoreSteps } from './MoreSteps';
import { OrgFiles, type OrgEditing, type OrgError } from './OrgFiles';
import { SpecsRepoField, sameSpecsRepo, specsFolderProblem, specsLabel, storeId } from './SpecsRepo';
import type { SpecControl } from './useSpec';

const CLI: Record<SpecTool, string> = { speckit: 'specify', openspec: 'openspec' };
const WORK: Record<SpecTool, { thing: string; steps: string }> = {
  speckit: { thing: 'feature', steps: 'Specify, Plan, Tasks and Implement' },
  openspec: { thing: 'change', steps: 'Propose, Apply and Archive' },
};

/** The tool's name on a quiet tile with a page glyph: the row's, the panel's and the dialog's lead. */
export function ToolBadge({ tool, className }: Readonly<{ tool: SpecTool; className?: string }>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-sm bg-fill px-2 text-ui font-medium text-ink',
        className,
      )}
    >
      <FileText aria-hidden="true" className="size-3.5" />
      {SPEC_TOOL_LABEL[tool]}
    </span>
  );
}

/** A message that ran a step: "Spec Kit · Clarify" in place of the command, which stays in its hover and its Copy. */
export function SpecMessageBadge({ spec }: Readonly<{ spec: SpecCommand }>) {
  return (
    <span
      title={spec.command}
      className="mr-1.5 inline-flex h-6 items-center gap-1.5 rounded-full bg-raised px-2 align-[-0.2em] text-ui font-medium whitespace-nowrap text-ink shadow-raised"
    >
      <FileText aria-hidden="true" className="size-3.5" />
      {SPEC_TOOL_LABEL[spec.tool]}
      {spec.step && (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span className="sr-only">, </span>
          {spec.step}
        </>
      )}
    </span>
  );
}

/** The agent lines UAM added to a step's message, each with an agent glyph and the agent's name as code. */
export function SpecAgentLines({ lines }: Readonly<{ lines: AgentLine[] }>) {
  return (
    <span className="mt-1 flex flex-col gap-0.5 text-ui text-body">
      {lines.map((l) => (
        <span key={`${l.before}${l.name}`} className="flex min-w-0 items-center gap-1.5">
          <Bot aria-hidden="true" className="size-3.5 shrink-0 text-activity" />
          <span className="min-w-0">
            {l.before}
            {agentCode(l.name)}
            {l.after}
          </span>
        </span>
      ))}
    </span>
  );
}

const agentCode = (name: string) => (
  <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm text-ink">{name}</code>
);

/** Names in a sentence: "a", "a and b", "a, b and c". */
function andList(items: ReactNode[]): ReactNode {
  return items.map((it, i) => (
    <Fragment key={i}>
      {i > 0 && (i === items.length - 1 ? ' and ' : ', ')}
      {it}
    </Fragment>
  ));
}

const KIND_WORDS = { test: 'test tasks', parallel: 'parallel [P] tasks' } as const;

/**
 * The step row's sub-line while Send steps to agents named agents for the step that runs or just ran: whom Copilot
 * started and when, a task kind tasks.md had none of, and, once the turn ended, the agents Copilot never started.
 */
function StepAgentsLine({ agents }: Readonly<{ agents: SpecStepAgents }>) {
  const named = agents.agents.filter((a) => !a.none);
  const started = named.filter((a) => a.started_at);
  const waiting = named.filter((a) => !a.started_at);
  const none = agents.agents.filter((a) => a.none && a.kind !== 'step');
  const names = (list: SpecStepAgent[]) => andList([...new Set(list.map((a) => a.name))].map((n) => agentCode(n)));
  const noneWords = none.map((a) => ` · ${KIND_WORDS[a.kind as 'test' | 'parallel']}: none in this feature`).join('');
  if (agents.ended && !started.length && waiting.length) {
    return (
      <p data-step-agents="skipped" className="flex basis-full items-center gap-1.5 text-caption text-warning">
        <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0">Copilot did the step itself: the turn ended without starting {names(waiting)}.</span>
      </p>
    );
  }
  const first = started.map((a) => a.started_at!).sort()[0];
  return (
    <p
      data-step-agents={started.length ? 'started' : 'waiting'}
      className={cn('flex basis-full items-center gap-1.5 text-caption', started.length ? 'text-body' : 'text-muted')}
    >
      {started.length > 0 && <Check aria-hidden="true" className="size-3.5 shrink-0 text-positive" strokeWidth={2.5} />}
      <span className="min-w-0">
        {started.length ? (
          <>
            Copilot started {names(started)}
            {started.length === 1 && first && ` at ${clockTime(first, true)}`}
          </>
        ) : (
          <>Copilot has not started {names(waiting)} yet</>
        )}
        {started.length > 0 && waiting.length > 0 && (
          <span className={agents.ended ? 'text-warning' : 'text-muted'}>
            {' '}
            · {agents.ended ? 'the turn ended without starting' : 'not started yet:'} {names(waiting)}
          </span>
        )}
        {noneWords}
      </span>
    </p>
  );
}

/**
 * A first step started from a GitLab issue (f2 shared): its badge and "From issue #N", then a line that says the issue
 * went in as quoted data, and the owner's notes. The message's Copy and hover keep the whole turn.
 */
export function IssueStartMessage({ spec }: Readonly<{ spec: SpecCommand }>) {
  const start = issueStart(spec.rest);
  if (!start) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1">
        <SpecMessageBadge spec={spec} />
        {start.url ? (
          <IssueLink issue={{ iid: start.iid, url: start.url }} />
        ) : (
          <span className="text-ui text-activity">From issue #{start.iid}</span>
        )}
      </span>
      <span className="text-caption text-muted">
        Issue #{start.iid} title, labels and description went in as quoted data
        {start.notes ? `, then your notes: "${start.notes}"` : '.'}
      </span>
    </div>
  );
}

/** One dot per step: green done, a wide pill for the current one (blue while it runs), grey still to come. */
function StepDots({ feature }: Readonly<{ feature: SpecFeature }>) {
  return (
    <span aria-hidden="true" data-spec-dots="" className="flex shrink-0 items-center gap-1">
      {feature.steps.map((s) => (
        <span
          key={s.id}
          title={s.label}
          className={cn(
            'h-1.5 rounded-full',
            s.state === 'done' && 'w-1.5 bg-positive',
            s.state === 'current' && 'w-4 bg-ink',
            s.state === 'running' && 'w-4 bg-activity',
            s.state === 'pending' && 'w-1.5 bg-hairline-strong',
            s.state === 'skipped' && 'w-1.5 bg-transparent ring-1 ring-hairline-strong ring-inset',
          )}
        />
      ))}
    </span>
  );
}

function Pill({ tone, children }: Readonly<{ tone: 'attention' | 'activity'; children: ReactNode }>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center rounded-full px-2 text-ui whitespace-nowrap max-sm:px-1.5',
        tone === 'attention' ? 'bg-attention-wash text-attention' : 'bg-activity-wash text-activity',
      )}
    >
      {children}
    </span>
  );
}

/**
 * What a problem says, with no install or upgrade instructions: the owner installs the tools their own way. `files`:
 * the Thread has a feature whose files the Feature panel still lists.
 */
function problemWords(
  t: SpecToolStatus,
  problem: Exclude<SpecProblem, ''>,
  files: boolean,
): { title: string; body: ReactNode } {
  const name = t.label || SPEC_TOOL_LABEL[t.tool];
  const cli = <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{CLI[t.tool]}</code>;
  switch (problem) {
    case 'unsupported_version':
      return {
        title: t.version
          ? `This Project uses ${name} ${t.version}, which this UAM doesn't support yet.`
          : `This Project uses a ${name} setup this UAM doesn't support yet.`,
        body: `UAM guides ${name} ${t.supported}.${files ? ` You can still open this ${WORK[t.tool].thing}'s files.` : ''}`,
      };
    case 'cli_missing':
      return {
        title: `This Project uses ${name}, but the ${name} CLI is not installed.`,
        body: <>Its steps call {cli}, which UAM cannot find. Check again once it is on this machine.</>,
      };
    case 'cli_outside_path':
      return {
        title: `${name} is installed, but UAM cannot see it yet.`,
        body: (
          <>
            Found at <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{t.cli.path}</code> in your
            login shell, outside the PATH UAM started with. A restart picks it up; running Threads continue after it.
          </>
        ),
      };
    case 'not_for_copilot':
      return {
        title: `This Project uses ${name}, but not for Copilot.`,
        body: `It was set up for another agent, so Copilot has no ${name} steps.${
          t.setup?.mode === 'add_copilot'
            ? ` Set it up for Copilot to use them here.`
            : ' Check again once it has them.'
        }`,
      };
    case 'store_elsewhere':
      return {
        title: `This Project keeps its ${name} specs outside the repository.`,
        body: `Its config sets a store, and UAM reads only inside the Thread's folder, so it cannot follow the steps.`,
      };
  }
}

/**
 * Restart UAM for a CLI UAM's PATH misses, as the logo menu's: at once with no Thread busy, else after the confirm that
 * names the busy Threads (Restart now first, then Restart when idle, then Cancel).
 */
function RestartButton({ disabled, onError }: Readonly<{ disabled: boolean; onError: (reason: string) => void }>) {
  const api = useApi();
  const { refreshMeta } = useApp();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [pressing, setPressing] = useState(false);
  const [confirm, setConfirm] = useState<ServiceStatus | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState<'now' | 'idle' | null>(null);
  async function restart(status: ServiceStatus, now: boolean, kind?: 'now' | 'idle') {
    setRunning(kind ?? null);
    saveRestartReceipt(status, now);
    try {
      await api.restartService({ now });
      setConfirmOpen(false);
      refreshMeta();
    } catch (e) {
      clearRestartReceipt();
      onError(`Could not restart: ${describeError(e)}`);
    } finally {
      setRunning(null);
    }
  }
  async function press() {
    onError('');
    setPressing(true);
    try {
      const status = await api.service();
      if (status.error) onError(`Could not restart: ${status.error}`);
      else if (status.restart === 'pending' || status.restart === 'restarting') refreshMeta();
      else if (restartBusyCount(status) > 0) {
        setConfirm(status);
        setConfirmOpen(true);
      } else await restart(status, false);
    } catch (e) {
      onError(`Could not restart: ${describeError(e)}`);
    } finally {
      setPressing(false);
    }
  }
  return (
    <>
      <Button ref={setAnchor} size="sm" variant="primary" disabled={disabled || pressing} onClick={() => void press()}>
        Restart UAM
      </Button>
      {confirm && (
        <RestartConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={anchor}
          side="bottom"
          align="end"
          busy={confirm.busy ?? []}
          busyTotal={restartBusyCount(confirm)}
          runningAction={running}
          onForce={() => void restart(confirm, true, 'now')}
          onIdle={() => void restart(confirm, false, 'idle')}
        />
      )}
    </>
  );
}

/**
 * The row on top of the composer (owner picks 1A, 2A, R3A, S1A): the offer, a warning with its fix, the offer to set a
 * tool up, the setup in flight, then the feature's step with its next step as a button, and its end. A step goes
 * through `control.run` with whatever is typed; `answering`: a question waits in the composer, so the step waits too.
 */
export function SpecTopRow({
  row,
  control,
  answering,
  disabled,
}: Readonly<{
  row: Row;
  control: SpecControl;
  answering: boolean;
  disabled: boolean;
}>) {
  // `org`: this Project's changes to the org files' defaults; `orgError`: the file that stopped the last try; `first`:
  // the text sent with the first step, from Settings until edited for this setup.
  const [dialog, setDialog] = useState<{
    tool: SpecToolStatus;
    mode: 'init' | 'add_copilot';
    org: SpecOrgChoices;
    orgError?: OrgError;
    first: string;
    /** The owner's notes for a first step that starts from a GitLab issue. */
    notes: string;
    /** Where this setup sends the specs, when the owner changed it here: saved just before the setup runs. */
    specs?: SpecsRepoChoice | null;
    specsError?: string;
  } | null>(null);
  const { settings } = useApp();
  const api = useApi();
  // The Project's specs repo as the service has it: the repo and this Project's folder there.
  const savedSpecs: SpecsRepoChoice | null = control.state?.specs_repo
    ? {
        dir: control.state.specs_repo.repo,
        folder: control.state.specs_repo.dir.slice(control.state.specs_repo.dir.lastIndexOf('/') + 1),
      }
    : null;
  const [dialogOpen, setOpen] = useState(false);
  // A setup an org file stopped opens the dialog again, maybe before its closing finished: that must not unmount it.
  const openNow = useRef(false);
  const setDialogOpen = (open: boolean) => {
    openNow.current = open;
    setOpen(open);
  };
  const [restartError, setRestartError] = useState('');
  const off = disabled || control.busy;
  const error = control.error || restartError || (control.issues ? control.issueError : '');
  const project = control.projectName;
  const firstDefault = (tool: SpecToolStatus) => tool.setup && firstStepText(settings, tool.tool, tool.setup.kind);
  const openSetup = (tool: SpecToolStatus, mode: 'init' | 'add_copilot') => {
    setDialog({ tool, mode, org: {}, first: firstDefault(tool) ?? '', notes: '' });
    setDialogOpen(true);
  };
  const confirmSetup = async () => {
    if (!dialog) return;
    const { tool, mode, org, first: text, notes, specs } = dialog;
    const issue = mode === 'init' ? control.issue : null;
    if (specs !== undefined && !sameSpecsRepo(specs, savedSpecs)) {
      try {
        await api.setSpecsRepo(control.projectId, specs);
      } catch (e) {
        setDialog({ ...dialog, specsError: describeError(e) });
        return;
      }
    }
    setDialogOpen(false);
    const ok = await control.runSetup(tool.tool, mode, Object.keys(org).length ? org : undefined);
    if (typeof ok === 'object') {
      // Nothing was written: the dialog comes back with the file's reason and this Project's choices.
      setDialog({ ...dialog, orgError: ok });
      setDialogOpen(true);
      return;
    }
    if (!ok) return;
    if (mode === 'add_copilot') {
      await control.check();
      return;
    }
    // Set up and start: an open Thread finds the tool again and reloads its skills, takes the tool, and its first
    // step goes as the turn.
    if (!control.draft) await control.check();
    await control.answer('accept');
    const first = tool.setup?.first_step;
    // An issue goes with Specify (Propose). A setup that starts with Constitution (Explore) runs that step as set up,
    // and the issue waits on the Thread for Specify (Propose); a draft's goes with its first message.
    if (issue && first === FIRST_STEP[tool.tool]) control.run(issueTurn(`/${tool.tool}-${first}`, issue, notes));
    else {
      if (issue) await control.keepIssue();
      if (first) control.run(stepTurn(`/${tool.tool}-${first}`, text));
    }
  };
  // From issue on the row's first step (A): a button, then the field, then the issue in the composer as its input.
  const [issueOpen, setIssueOpen] = useState(false);
  const firstStep = issueStep(row);
  const fromIssue = control.issues && !!firstStep && !answering;
  const issueButton = fromIssue && !control.issue && (
    <Button size="sm" variant="secondary" disabled={off} onClick={() => setIssueOpen(true)}>
      <CircleDot />
      From issue
    </Button>
  );
  const withIssue = fromIssue && control.issue ? ` with #${control.issue.iid}` : '';

  let body: ReactNode;
  let tone: 'plain' | 'warning' | 'success' = 'plain';
  switch (row.kind) {
    case 'offer': {
      const t = row.tool.tool;
      const name = SPEC_TOOL_LABEL[t];
      body = (
        <>
          <ToolBadge tool={t} />
          <p className="min-w-48 flex-1 text-ui text-body">
            <strong className="font-semibold text-ink">This Project uses {name}.</strong> Build this Thread as a{' '}
            {WORK[t].thing}? UAM takes it through {WORK[t].steps}.
          </p>
          <span className="flex shrink-0 items-center gap-1">
            <Button size="sm" disabled={off} onClick={() => void control.answer('decline')}>
              Not now
            </Button>
            <Button size="sm" variant="primary" disabled={off} onClick={() => void control.answer('accept')}>
              Use {name}
            </Button>
          </span>
        </>
      );
      break;
    }
    case 'warning':
    case 'setup-failed': {
      tone = 'warning';
      const words =
        row.kind === 'warning'
          ? problemWords(row.tool, row.problem, !!row.feature && !!control.togglePanel)
          : { title: `Could not set up ${SPEC_TOOL_LABEL[row.tool]} in ${project}.`, body: row.reason };
      let action: ReactNode;
      if (row.kind === 'warning' && row.problem === 'cli_outside_path')
        action = <RestartButton disabled={off} onError={setRestartError} />;
      else if (row.kind === 'warning' && row.problem === 'not_for_copilot' && row.tool.setup?.mode === 'add_copilot') {
        const t = row.tool;
        action = (
          <Button size="sm" variant="primary" disabled={off} onClick={() => openSetup(t, 'add_copilot')}>
            Set up for Copilot
          </Button>
        );
      } else
        action = (
          <Button size="sm" variant="primary" disabled={off} onClick={() => void control.check()}>
            Check again
          </Button>
        );
      const filesOf = row.kind === 'warning' && row.feature ? control.togglePanel : undefined;
      body = (
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
            <p className="min-w-48 flex-1 text-ui font-semibold text-ink">{words.title}</p>
            <span className="flex shrink-0 items-center gap-1">
              {row.kind === 'warning' && (
                <Button size="sm" disabled={off} onClick={() => void control.answer('decline')}>
                  Not now
                </Button>
              )}
              {filesOf && (
                <Button size="sm" variant="secondary" aria-pressed={!!control.panelOpen} onClick={filesOf}>
                  Show files
                </Button>
              )}
              {action}
            </span>
          </div>
          <p className="text-caption text-body">{words.body}</p>
        </div>
      );
      break;
    }
    case 'setup': {
      const [first, second] = row.tools;
      body = (
        <>
          {!second && <ToolBadge tool={first.tool} />}
          <p className="min-w-48 flex-1 text-ui text-body">
            {second ? (
              <>
                <strong className="font-semibold text-ink">
                  {SPEC_TOOL_LABEL.speckit} and {SPEC_TOOL_LABEL.openspec} are installed.
                </strong>{' '}
                Use one in {project}?
              </>
            ) : (
              <>
                <strong className="font-semibold text-ink">{first.label} is installed on this machine.</strong> Set it
                up in {project} and build this Thread as a {WORK[first.tool].thing}?
              </>
            )}
          </p>
          <span className="flex max-w-full shrink-0 flex-wrap items-center gap-1 pointer-coarse:gap-y-4">
            <Button size="sm" disabled={off} onClick={() => void control.answer('decline')}>
              Not now
            </Button>
            <Button size="sm" disabled={off} onClick={() => void control.dismissSetup()}>
              Not in this Project
            </Button>
            {second && (
              <Button size="sm" variant="secondary" disabled={off} onClick={() => openSetup(second, 'init')}>
                <FileText />
                Set up {second.label}…
              </Button>
            )}
            <Button size="sm" variant="primary" disabled={off} onClick={() => openSetup(first, 'init')}>
              {second && <FileText />}
              Set up {first.label}…
            </Button>
          </span>
        </>
      );
      break;
    }
    case 'specs-missing':
      tone = 'warning';
      body = (
        <p className="flex min-w-0 flex-1 items-start gap-2 text-ui text-ink">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>
            Specs repo not found: <code className="font-mono text-code-sm">{row.repo}</code>. The Feature panel shows
            nothing until it is back or the Project picks again.
          </span>
        </p>
      );
      break;
    case 'setting-up':
      body = (
        <>
          <ToolBadge tool={row.tool} />
          <Spinner />
          <span role="status" className="min-w-0 flex-1 truncate text-ui font-medium text-activity">
            Setting up {SPEC_TOOL_LABEL[row.tool]} in {project}…
          </span>
          {row.command && <span className="shrink-0 text-caption text-muted">{row.command}</span>}
        </>
      );
      break;
    case 'start': {
      const word = stepWord(row.tool, row.step);
      body = (
        <>
          <ToolBadge tool={row.tool} />
          <span className="min-w-0 flex-1 truncate text-ui text-body">
            <strong className="font-semibold text-ink">{word}</strong> ·{' '}
            {fromIssue && issueOpen ? 'from a GitLab issue' : 'first step'}
          </span>
          {answering ? (
            <Pill tone="attention">Waiting for you</Pill>
          ) : fromIssue && issueOpen ? (
            <IssueField control={control} disabled={off} onClose={() => setIssueOpen(false)} />
          ) : (
            <span className="flex shrink-0 items-center gap-1">
              {issueButton}
              <Button
                size="sm"
                variant="primary"
                disabled={off || !control.canRun}
                onClick={() => control.run(row.command)}
              >
                Run {word}
                {withIssue}
                <ArrowRight />
              </Button>
            </span>
          )}
        </>
      );
      break;
    }
    case 'step':
      body = (
        <StepRow
          tool={row.tool}
          feature={row.feature}
          agents={row.agents}
          control={control}
          answering={answering}
          off={off || !control.canRun}
          issue={
            fromIssue
              ? {
                  open: issueOpen,
                  field: <IssueField control={control} disabled={off} onClose={() => setIssueOpen(false)} />,
                  button: issueButton,
                  with: withIssue,
                }
              : undefined
          }
        />
      );
      break;
    case 'done': {
      tone = 'success';
      const { feature } = row;
      const tasks = stepTasks(feature);
      body = (
        <>
          <ToolBadge tool={row.tool} />
          <Check aria-hidden="true" className="size-4 shrink-0 text-positive" strokeWidth={2.5} />
          <p className="min-w-0 flex-1 truncate text-ui text-body">
            <strong className="font-semibold text-ink">
              {row.tool === 'speckit' ? 'Feature done' : 'Change done'}
            </strong>
            {tasks && ` · ${tasks.done} of ${tasks.total} tasks`} · {feature.steps.length} of {feature.steps.length}{' '}
            steps
          </p>
          <span className="flex shrink-0 items-center gap-1">
            {control.reviewChanges && (
              <Button size="sm" variant="secondary" onClick={control.reviewChanges}>
                Review changes
              </Button>
            )}
            {control.startNext && (
              <Button size="sm" variant="primary" onClick={control.startNext}>
                Start next {WORK[row.tool].thing}
                <ArrowRight />
              </Button>
            )}
          </span>
        </>
      );
      break;
    }
  }

  return (
    <>
      <div
        role="group"
        aria-label={row.kind === 'step' || row.kind === 'done' || row.kind === 'start' ? 'Spec steps' : 'Spec tools'}
        data-spec-row={row.kind}
        className={cn(
          'flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-t-lg px-2.5 py-2 pointer-coarse:gap-y-4',
          tone === 'warning' && 'bg-warning-wash',
          tone === 'success' && 'bg-success-wash',
        )}
      >
        {body}
        {fromIssue && control.issue && (
          <IssueCard issue={control.issue} onRemove={control.dropIssue} className="mt-1 basis-full" />
        )}
        {error && (
          <p role="alert" className="basis-full text-caption text-error">
            {error}
          </p>
        )}
        {control.note && <p className="basis-full text-caption text-muted">{control.note}</p>}
      </div>
      <div className="fade-rule" aria-hidden="true" />
      {dialog && (
        <SetupDialog
          tool={dialog.tool}
          mode={dialog.mode}
          project={project}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onClosed={() => !openNow.current && setDialog(null)}
          onConfirm={() => void confirmSetup()}
          org={dialog.org}
          onOrg={(org) => {
            // A new choice for the file that stopped the last try makes its reason stale.
            const failed = dialog.orgError?.kind;
            const stale = failed && JSON.stringify(org[failed]) !== JSON.stringify(dialog.org[failed]);
            setDialog({ ...dialog, org, ...(stale && { orgError: undefined }) });
          }}
          orgError={dialog.orgError}
          firstText={dialog.first}
          firstDefault={firstDefault(dialog.tool)}
          onFirstText={(first) => setDialog({ ...dialog, first })}
          control={control}
          notes={dialog.notes}
          onNotes={(notes) => setDialog({ ...dialog, notes })}
          specsOn={!!settings.sdd_specs_repo}
          savedSpecs={savedSpecs}
          specs={dialog.specs}
          specsError={dialog.specsError}
          onSpecs={(specs) => setDialog({ ...dialog, specs, specsError: undefined })}
        />
      )}
    </>
  );
}

/** The step row (2A): the tool, the step and its place, a blocker, and the next step as the button. */
function StepRow({
  tool,
  feature,
  agents,
  control,
  answering,
  off,
  issue,
}: Readonly<{
  tool: SpecTool;
  feature: SpecFeature;
  agents?: SpecStepAgents;
  control: SpecControl;
  answering: boolean;
  off: boolean;
  /** From issue, when the next step is the tool's first: the field while open, the button, and the Run's " with #N". */
  issue?: { open: boolean; field: ReactNode; button: ReactNode; with: string };
}>) {
  const current = currentStep(feature);
  const { index, count } = current;
  const tasks = stepTasks(feature);
  const next = feature.next;
  // The step that runs, or the one that just ran, with the agents its message named.
  const named = agents && (feature.running || agents.ended) ? agents : undefined;
  const stepAgent = named?.agents.find((a) => a.kind === 'step')?.name;
  const label = named && !feature.running ? stepWord(tool, named.step) : current.label;
  const runningHook = extensionStepsOn(useApp().settings) && feature.running_hook;
  // Converge's open tasks are Implement's to do: the row counts them, and its button runs Implement.
  const conv = feature.current === 'converge' ? feature.convergence : undefined;
  const place = issue?.open
    ? 'from a GitLab issue'
    : tasks
      ? `${tasks.done} of ${tasks.total} tasks`
      : conv && conv.done < conv.total
        ? `${conv.done} of ${conv.total} convergence tasks`
        : `step ${index + 1} of ${count}`;
  const lead = (
    <>
      <ToolBadge tool={tool} />
      <span className="min-w-0 truncate text-ui text-body">
        <strong className="font-semibold text-ink">{label}</strong>
        {runningHook && ` · ${hookLabel(runningHook)}`} · {stepAgent ? agentCode(stepAgent) : place}
      </span>
      {tasks ? (
        <Meter
          share={tasks.done / tasks.total}
          fill={feature.running ? 'bg-activity' : 'bg-positive'}
          className="w-24 shrink sm:w-40"
        />
      ) : (
        <StepDots feature={feature} />
      )}
    </>
  );
  const blocker = feature.blockers?.[0];
  const { settings } = useApp();
  const thread = control.state?.thread;
  // Starting the next step by itself (mock D): what follows the running step and who starts it, or why it waits.
  const auto = autoRunMode(settings, control.permission, thread);
  const then = auto && feature.running ? stepAfterRunning(feature, thread) : undefined;
  const note = feature.running ? null : autoRunWords(auto, feature, thread);
  const question = note?.kind === 'question';
  // The owner's Hold, or a due step UAM held after a restart or a refusal: Resume lets it go.
  const holding = !!auto && (!!thread?.hold || !!thread?.pending?.held);
  return (
    <>
      {control.togglePanel ? (
        <button
          type="button"
          aria-pressed={!!control.panelOpen}
          aria-label={`${label}, ${place}. Show the steps`}
          title="Show the steps"
          className={cn(
            "relative -my-1 -ml-1 flex min-w-0 items-center gap-2 rounded-md py-1 pr-1.5 pl-1 after:absolute after:content-[''] hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-focus",
            coarseHit,
          )}
          onClick={control.togglePanel}
        >
          {lead}
        </button>
      ) : (
        <span className="flex min-w-0 items-center gap-2">{lead}</span>
      )}
      <span className="min-w-2 flex-1" />
      <span className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 pointer-coarse:gap-y-4">
        {answering ? (
          <Pill tone="attention">Waiting for you</Pill>
        ) : feature.running ? (
          <Pill tone="activity">Running</Pill>
        ) : question ? (
          <Pill tone="attention">
            <CircleHelp aria-hidden="true" className="mr-1 size-3.5" />1 question for you
          </Pill>
        ) : (
          blocker && <Pill tone="attention">{blockerWords(blocker)}</Pill>
        )}
        {!issue?.open && (
          <MoreSteps
            feature={feature}
            control={control}
            off={off}
            open={control.moreOpen}
            onOpenChange={control.setMoreOpen}
          />
        )}
        {!issue?.open && !answering && then && (
          <>
            <span data-spec-then="" className="inline-flex min-w-0 items-center gap-1 px-1 text-ui text-body">
              <FastForward aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
              Then <strong className="font-semibold text-ink">{then.label}</strong>
              <span className="text-muted">
                · {thread?.hold ? 'held for you' : auto === 'yolo' ? 'starts by itself' : 'Decision model decides'}
              </span>
            </span>
            {thread?.hold ? (
              <Button size="sm" variant="secondary" disabled={control.busy} onClick={() => void control.hold(false)}>
                <FastForward />
                Resume
              </Button>
            ) : (
              <Button size="sm" variant="secondary" disabled={control.busy} onClick={() => void control.hold(true)}>
                <Pause />
                Hold
              </Button>
            )}
          </>
        )}
        {issue?.open
          ? issue.field
          : !answering &&
            next &&
            !then &&
            (feature.running ? (
              <Button size="sm" variant="secondary" disabled>
                {next.step === feature.current ? 'Next' : stepWord(tool, next.step)}
                <ArrowRight />
              </Button>
            ) : (
              <>
                {question && control.goToQuestion && (
                  <Button size="sm" variant="ghost" onClick={control.goToQuestion}>
                    Go to question
                  </Button>
                )}
                {holding && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={control.busy}
                    onClick={() => void control.hold(false)}
                  >
                    <FastForward />
                    Resume
                  </Button>
                )}
                {skippable(tool, next) && (
                  <Button size="sm" disabled={off} onClick={() => void control.skip(next.step)}>
                    Skip to {stepWord(tool, next.skip_to)}
                  </Button>
                )}
                {issue?.button}
                <Button size="sm" variant="primary" disabled={off} onClick={() => control.run(next.command)}>
                  {next.label}
                  {issue?.with}
                  <ArrowRight />
                </Button>
              </>
            ))}
      </span>
      {named && named.agents.length > 0 && <StepAgentsLine agents={named} />}
      {!answering && note && (
        <p data-spec-auto={note.kind} className="flex basis-full items-start gap-1.5 text-caption text-body">
          {note.kind === 'held' ? (
            <Pause aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted" />
          ) : (
            <Sparkles aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted" />
          )}
          <span>
            <strong className="font-semibold text-ink">{note.lead}</strong> {note.text}
          </span>
        </p>
      )}
    </>
  );
}

const firstStepWords: Record<string, string> = {
  constitution: "Copilot asks for your project's principles and writes constitution.md.",
  explore: 'Copilot reads the existing code and describes it before the first change is proposed.',
  specify: 'Copilot writes the spec from your description.',
  propose: 'Copilot writes the proposal from your description.',
};

/** "`.specify/` (scripts, templates)": the path as code, the words after it plain. */
function Added({ entry }: Readonly<{ entry: string }>) {
  const m = /^(\S+)(.*)$/.exec(entry);
  if (!m) return <>{entry}</>;
  return (
    <>
      <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{m[1]}</code>
      {m[2]}
    </>
  );
}

/** OpenSpec's in-repo init adds, as the service previews them. */
const OPENSPEC_ADDS = ['openspec/', '.github/skills/'];

/**
 * What an init runs where specs go to `chosen`: Spec Kit inits in the specs repo folder; OpenSpec makes that folder a
 * store, then inits in the Project.
 */
function runs(
  tool: SpecTool,
  setup: SpecSetup,
  chosen: SpecsRepoChoice | null,
  project: string,
  code: (s: string) => ReactNode,
): ReactNode {
  if (!chosen || setup.mode !== 'init') return code(setup.command);
  const label = specsLabel(chosen);
  if (tool === 'speckit')
    return (
      <>
        {code(setup.command)} in {label}
      </>
    );
  return (
    <>
      {code(`openspec store setup ${storeId(chosen)}`)} in {label}, then {code(setup.command)} in {project}
    </>
  );
}

/** What an init adds where specs go to `chosen`; the service's own preview until the owner changes where. */
function addsFor(tool: SpecTool, setup: SpecSetup | undefined, chosen: SpecsRepoChoice | null, changed: boolean) {
  if (!setup) return [];
  if (!changed || setup.mode !== 'init') return setup.adds;
  if (tool === 'openspec')
    return chosen
      ? [
          `openspec/ in ${specsLabel(chosen)}/`,
          `openspec/config.yaml with store: ${storeId(chosen)}`,
          '.agents/skills/',
        ]
      : OPENSPEC_ADDS;
  const plain = setup.adds.map((a) => a.replace(/ in \S+\/$/, ''));
  return chosen ? plain.map((a) => `${a} in ${specsLabel(chosen)}/`) : plain;
}

/** The setup's confirmation (S2A): what UAM runs, what it adds and leaves alone, and the first step. Nothing is written before Set up. */
function SetupDialog({
  tool,
  mode,
  project,
  open,
  onOpenChange,
  onClosed,
  onConfirm,
  org,
  onOrg,
  orgError,
  firstText,
  firstDefault,
  onFirstText,
  control,
  notes,
  onNotes,
  specsOn,
  savedSpecs,
  specs,
  specsError,
  onSpecs,
}: Readonly<{
  tool: SpecToolStatus;
  mode: 'init' | 'add_copilot';
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  onConfirm: () => void;
  org: SpecOrgChoices;
  onOrg: (org: SpecOrgChoices) => void;
  /** The org file that stopped the last try, until this Project chooses again for it. */
  orgError?: OrgError;
  /** The text sent with the first step, and the Settings text it starts from. */
  firstText: string;
  /** Undefined from a service older than the first-step texts. */
  firstDefault?: string;
  onFirstText: (text: string) => void;
  /**
   * From issue (A4): the same field as the row's, for the first step. The issue goes with Specify (Propose): with that
   * step it is the step's input, and after Constitution (Explore) it waits on the Thread for it.
   */
  control: SpecControl;
  notes: string;
  onNotes: (notes: string) => void;
  /** Settings → SDD → Allow a specs repo is on: the dialog says where specs go, and Change picks again. */
  specsOn: boolean;
  savedSpecs: SpecsRepoChoice | null;
  /** The owner's choice here; undefined keeps the saved one. */
  specs?: SpecsRepoChoice | null;
  specsError?: string;
  onSpecs: (specs: SpecsRepoChoice | null) => void;
}>) {
  const setup: SpecSetup | undefined = tool.setup;
  const [specsOpen, setSpecsOpen] = useState(false);
  const chosen = specs === undefined ? savedSpecs : specs;
  const changed = specs !== undefined && !sameSpecsRepo(specs, savedSpecs);
  const specsProblem = chosen ? (chosen.dir ? specsFolderProblem(chosen.folder) : 'Choose the specs repo.') : '';
  // The org file whose Change field is open: setup waits for its Done or Cancel, and each opening starts with none.
  const [editing, setEditing] = useState<OrgEditing | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) setEditing(null);
  }
  const name = SPEC_TOOL_LABEL[tool.tool];
  const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{s}</code>;
  const setupFirst = mode === 'init' ? setup?.first_step : undefined;
  const [issueOpen, setIssueOpen] = useState(false);
  const fromIssue = !!setupFirst && control.issues;
  const issue = fromIssue ? control.issue : null;
  const first = setupFirst;
  // Whether the issue goes with this first step, or waits for Specify (Propose) after it.
  const issueNow = !!issue && first === FIRST_STEP[tool.tool];
  const orgFiles = mode === 'init' ? (setup?.org_files ?? []) : [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      className="max-w-sheet-wide"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <ToolBadge tool={tool.tool} />
          <span>{mode === 'init' ? `Set up ${name} in ${project}` : `Set up ${name} for Copilot in ${project}`}</span>
          {setup && (
            <span
              className={cn(
                'ml-auto inline-flex h-6 items-center rounded-full px-2 text-ui font-medium',
                setup.kind === 'new' ? 'bg-fill text-body' : 'bg-success-wash text-success',
              )}
            >
              {setup.kind === 'new' ? 'New project' : 'Existing code'}
            </span>
          )}
        </span>
      }
      footer={
        <>
          <span className="mr-auto self-center text-caption text-muted max-sm:basis-full">
            {orgError ? 'Nothing is written until every file is ready' : 'Review the new files in Changes'}
          </span>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" disabled={!setup || !!editing || !!specsProblem} onClick={onConfirm}>
            {orgError ? 'Try again' : mode === 'init' ? 'Set up and start' : 'Set up'}
          </Button>
        </>
      }
    >
      {specsOn && mode === 'init' && specsOpen && (
        <section aria-label="Specs go to" className="mb-4 flex flex-col gap-2">
          <h3 className="text-ui font-medium text-ink">Specs go to</h3>
          <SpecsRepoField projectName={project} value={chosen} onChange={onSpecs} tool={SPEC_TOOL_LABEL[tool.tool]} />
          {specsError && (
            <p role="alert" className="text-caption text-error">
              {specsError}
            </p>
          )}
        </section>
      )}
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui">
        <dt className="text-muted">UAM runs</dt>
        <dd className="min-w-0 break-words">{setup ? runs(tool.tool, setup, chosen, project, code) : '—'}</dd>
        <dt className="text-muted">Adds</dt>
        <dd className="min-w-0">
          {addsFor(tool.tool, setup, chosen, changed).map((entry, i, all) => (
            <span key={entry}>
              {i > 0 && (i === all.length - 1 ? ' and ' : ', ')}
              <Added entry={entry} />
            </span>
          ))}
        </dd>
        <dt className="text-muted">Leaves alone</dt>
        <dd className="min-w-0">
          Your code, {code('.gitignore')}, {code('AGENTS.md')}. No git commands; nothing is committed.
        </dd>
        {specsOn && mode === 'init' && !specsOpen && (
          <>
            <dt className="text-muted">Specs go to</dt>
            <dd className="min-w-0">
              {chosen ? (
                code(`${specsLabel(chosen)}/`)
              ) : (
                <>
                  {code('specs/')} in {project}
                </>
              )}{' '}
              ·{' '}
              <Button variant="link" className="text-positive" onClick={() => setSpecsOpen(true)}>
                Change
              </Button>
            </dd>
          </>
        )}
      </dl>
      {orgFiles.length > 0 && (
        <OrgFiles
          files={orgFiles}
          choices={org}
          onChoices={onOrg}
          error={orgError}
          editing={editing}
          onEditing={setEditing}
        />
      )}
      {first && (
        <div className="mt-4 flex flex-col gap-1.5 rounded-md bg-fill p-3 text-ui">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor="spec-first-text" className="text-caption text-muted">
              First step after setup
            </label>
            <strong className="font-semibold text-ink">
              {name} · {stepWord(tool.tool, first)}
            </strong>
            {!issueNow && firstText === firstDefault && (
              <span className="inline-flex h-5 items-center rounded-full bg-tint-well px-1.5 text-caption font-medium text-body">
                From Settings
              </span>
            )}
            {fromIssue && !issue && !issueOpen && (
              <Button variant="link" className="ml-auto text-activity" onClick={() => setIssueOpen(true)}>
                <CircleDot />
                From a GitLab issue
              </Button>
            )}
          </div>
          {fromIssue && issueOpen && !issue && (
            <IssueField control={control} disabled={false} onClose={() => setIssueOpen(false)} />
          )}
          {fromIssue && control.issueError && (
            <p role="alert" className="text-caption text-error">
              {control.issueError}
            </p>
          )}
          {issue && <IssueCard issue={issue} onRemove={control.dropIssue} lines={0} />}
          {issue && !issueNow && (
            <p className="text-caption text-body">
              Issue #{issue.iid} goes with {stepWord(tool.tool, FIRST_STEP[tool.tool])}, after{' '}
              {stepWord(tool.tool, first)}
            </p>
          )}
          <Textarea
            id="spec-first-text"
            rows={issueNow ? 2 : 4}
            className="bg-raised"
            placeholder={issueNow ? 'Add notes (optional)' : firstStepWords[first]}
            aria-describedby="spec-first-sends"
            value={issueNow ? notes : firstText}
            onChange={(e) => (issueNow ? onNotes(e.target.value) : onFirstText(e.target.value))}
          />
          <span id="spec-first-sends" className="font-mono text-code-sm text-muted">
            {issueNow
              ? `Sends /${tool.tool}-${first} with issue #${issue.iid}${notes.trim() ? ' and your notes' : ''}`
              : `Sends /${tool.tool}-${first} ${firstText.trim() ? 'with this text' : 'alone'}`}
          </span>
        </div>
      )}
    </Dialog>
  );
}
