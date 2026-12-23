import { ArrowRight, Check, CircleDot, FileText, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { SPEC_TOOL_LABEL, issueStep, stepTasks, stepWord, type SpecRow as Row } from '../../lib/spec';
import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { IssueCard, IssueField } from './FromIssue';
import type { SpecControl } from './useSpec';
import { WORK, ToolBadge, Pill } from './SpecParts';
import { problemWords, RestartButton } from './SpecProblem';
import { StepRow } from './StepRow';
import { SetupDialog } from './SetupDialog';
import { useSetup } from './useSetup';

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
  const setup = useSetup(control);
  const [restartError, setRestartError] = useState('');
  const off = disabled || control.busy;
  const error = control.error || restartError || (control.issues ? control.issueError : '');
  const project = control.projectName;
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
            <strong className="font-semibold text-ink">This Project uses {name}.</strong> Build this thread as a{' '}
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
          <Button size="sm" variant="primary" disabled={off} onClick={() => setup.open(t, 'add_copilot')}>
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
                up in {project} and build this thread as a {WORK[first.tool].thing}?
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
              <Button size="sm" variant="secondary" disabled={off} onClick={() => setup.open(second, 'init')}>
                <FileText />
                Set up {second.label}…
              </Button>
            )}
            <Button size="sm" variant="primary" disabled={off} onClick={() => setup.open(first, 'init')}>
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
      {setup.dialog && <SetupDialog {...setup.dialog} control={control} />}
    </>
  );
}
