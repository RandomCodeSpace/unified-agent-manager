import { ArrowRight, Check, CircleHelp, FastForward, Pause, Sparkles, TriangleAlert } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { SpecFeature, SpecStepAgent, SpecStepAgents, SpecTool } from '../../api';
import { cn } from '../../lib/cn';
import {
  autoRunMode,
  autoRunWords,
  blockerWords,
  currentStep,
  extensionStepsOn,
  skippable,
  stepAfterRunning,
  stepTasks,
  stepWord,
} from '../../lib/spec';
import { Button, coarseHit } from '../ui/button';
import { Meter } from '../ui/meter';
import { clockTime, useApp } from '../common';
import { hookLabel } from '../../lib/specHooks';
import { MoreSteps } from './MoreSteps';
import type { SpecControl } from './useSpec';
import { ToolBadge, agentCode, Pill } from './SpecParts';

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

/** The step row (2A): the tool, the step and its place, a blocker, and the next step as the button. */
export function StepRow({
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
