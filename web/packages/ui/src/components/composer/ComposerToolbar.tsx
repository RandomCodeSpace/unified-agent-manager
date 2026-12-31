import { Tag } from '@nodaic/ui';
import { Archive, ArchiveRestore } from 'lucide-react';
import { memo, useState, type ReactNode, type RefObject } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { sameProps, sameFacts } from '../../lib/sameProps';
import { ASIDE_COMMAND } from '../AskAside';
import { ComposerTools, type ToolsHandle, type ToolsTrigger } from '../ComposerTools';
import { PlaceFoot } from '../PlacePicker';
import { Loading } from '../common';
import { Button } from '../ui/button';
import { AskStart } from './AskForm';
import { AttachButton } from './AttachButton';
import { ModelMenu, grantsOf } from './ModelMenu';
import { NoSendButton, SendButton, type HeldMessage, type SendHandlers } from './SendButton';
import { ReadOnlyValues } from './ReadOnlyValues';
import type { Ask } from './openRequest';
import { permissionFace } from './permissionFace';
import { StopButton } from './StopButton';
import { ToolsButton } from './ToolsButton';
import type { ComposerTask } from './shared';
import type { ComposerAnswer } from './useAnswer';
import type { AttachControl } from './useComposerAttachments';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';
import type { AnswerPicks } from './usePicks';
import type { ComposerReopen } from './useReopen';
import type { SendRules } from './useSendRules';
import type { ComposerStop } from './useStop';

interface ToolbarProps {
  task: ComposerTask;
  message: HeldMessage;
  rules: SendRules;
  handlers: SendHandlers;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  attach: AttachControl;
  stop: ComposerStop;
  reopen: ComposerReopen;
  tools: RefObject<ToolsHandle | null>;
  busy: string | null;
  /** The Thread's Project: with it, the branch sits left of the actions. */
  project?: Project;
  /** A new Thread's own controls, beside the model. */
  startControls?: ReactNode;
  /** Beside the text, in one line with it. */
  oneLine?: boolean;
}

/** A request that waits, with what is picked and typed for it; absent while the row is the message's. */
interface AskParts {
  ask: Ask;
  picks: AnswerPicks;
  answer: ComposerAnswer;
}

/**
 * The control row. Memoized: a keystroke changes only the text box, and every fact here stays the same (each group's
 * functions keep their identity, useStableHandlers).
 */
export const ComposerToolbar = memo(
  function ComposerToolbar(props: Readonly<ToolbarProps & Partial<AskParts>>) {
    const { ask, picks, answer } = props;
    if (props.task.newTask) return <StartRow {...props} />;
    return ask && picks && answer ? (
      <AskRow {...props} ask={ask} picks={picks} answer={answer} />
    ) : props.oneLine && !props.task.shut ? (
      <LineRow {...props} />
    ) : (
      <ControlRow {...props} />
    );
  },
  (a, b) =>
    sameProps<ToolbarProps & Partial<AskParts>>(a, b, {
      task: sameFacts,
      message: sameFacts,
      rules: sameFacts,
      settings: sameFacts,
      execution: sameFacts,
      attach: sameFacts,
      stop: sameFacts,
      reopen: sameFacts,
    }),
);

/** The row of a new Thread: all that is fixed at its start. It goes to more lines where it is narrow, and Send keeps the end of the last one. */
function StartRow({
  task,
  message,
  rules,
  handlers,
  settings,
  choices,
  execution,
  attach,
  busy,
  startControls,
}: Readonly<ToolbarProps>) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <AttachButton task={task} attach={attach} />
      {settings.catalogPending ? (
        <div className="relative flex h-7 w-48 items-center overflow-hidden">
          <Loading label="Loading the model catalog…" className="min-h-0 whitespace-nowrap" />
        </div>
      ) : (
        <ModelMenu task={task} settings={settings} choices={choices} execution={execution} busy={!!busy} />
      )}
      {startControls}
      <span className="ml-auto flex shrink-0 items-center">
        <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
      </span>
    </div>
  );
}

/** The start of the foot of a request that waits: what else the owner can need meanwhile. */
function AskRow({
  ask,
  picks,
  answer,
  task,
  message,
  rules,
  handlers,
  settings,
  choices,
  execution,
  stop,
  tools,
  busy,
}: Readonly<ToolbarProps & AskParts>) {
  /** The model menu is open, from its button or from "More actions". */
  const [asked, setAsked] = useState(false);
  const { risky, executionChoice } = permissionFace(task, settings, grantsOf(task, settings).length);
  return (
    <Tools task={task} settings={settings} choices={choices} tools={tools} busy={!!busy}>
      {(trigger) => (
        <AskStart
          ask={ask}
          task={task}
          picks={picks}
          answer={answer}
          busy={busy}
          message={message}
          rules={rules}
          handlers={handlers}
          stopping={stop.stopping}
          tools={trigger}
          // With a risk to say, the button of the menu stands on the row.
          onModels={
            risky || settings.catalogPending
              ? undefined
              : () => {
                  setAsked(true);
                  execution.onOpenChange(executionChoice);
                }
          }
          extra={
            <>
              {(risky || asked) && !settings.catalogPending && (
                <ModelMenu
                  task={task}
                  settings={settings}
                  choices={choices}
                  execution={execution}
                  busy={!!busy}
                  openAtStart={asked}
                  // It stays while it is open, also when its choice took the risk away.
                  onOpened={() => setAsked(true)}
                  onClosed={() => setAsked(false)}
                  finalFocus={risky ? undefined : trigger.anchor}
                />
              )}
              <ToolsButton task={task} trigger={trigger} onlyFull />
            </>
          }
        />
      )}
    </Tools>
  );
}

/**
 * One control row (DESIGN.md Composer), each button with one subject: Attach, the model and the permission at left; the
 * ring, the branch, Stop and Send at right. A settled Thread has its state and Reopen first and its settings as text; an
 * archived one has this row alone, 44px.
 */
function ControlRow({
  task,
  message,
  rules,
  handlers,
  settings,
  choices,
  execution,
  attach,
  stop,
  reopen,
  tools,
  busy,
  project,
}: Readonly<ToolbarProps>) {
  const { session, subagent, locked, shut } = task;
  const settledRow = locked && !subagent;
  const aside = message.cmdName === ASIDE_COMMAND && message.asideOK;
  // The actions take the whole row on narrow phones when Send has a menu or an aside needs its label.
  const crowded = aside || (stop.shown && rules.twoChoices && !rules.cannotSubmit);
  return (
    // Its own width folds it, a phone's or a conversation's beside a panel: what is left keeps its words whole.
    <div className="flex min-w-0 items-center gap-1 @max-[30rem]/toolbar:gap-0">
      {settledRow && (
        <>
          <span
            className={cn(
              'mx-1.5 flex shrink-0 items-center gap-1.5 text-ui font-medium text-ink',
              // A narrow row has Attach and Send too: the text field above says that a message reopens it.
              !shut && '@max-[30rem]/toolbar:sr-only',
            )}
          >
            <Archive aria-hidden="true" className="size-3.5 text-muted @max-[30rem]/toolbar:hidden" />
            {session.stage === 'settled' ? 'Settled' : 'Archived'}
          </span>
          <Button size="sm" variant="secondary" loading={reopen.busy} onClick={reopen.reopen}>
            <ArchiveRestore />
            {session.stage === 'settled' ? 'Reopen' : 'Unarchive'}
          </Button>
          {session.stage === 'archived' && (
            <span className="mx-2 shrink-0 text-caption text-muted max-sm:sr-only">This thread is read-only.</span>
          )}
        </>
      )}
      {!shut && <AttachButton task={task} attach={attach} />}
      {settings.catalogPending ? (
        // One bar in the chips' 28px height with the delayed Loading line over it, so the row keeps its height and
        // the composer does not move when the catalogs land.
        <div className="relative flex h-7 max-w-48 grow basis-0 items-center overflow-hidden">
          <Loading label="Loading the model catalog…" className="min-h-0 whitespace-nowrap" />
        </div>
      ) : // A narrow row has its state and Reopen first, and the values behind the button's logo.
      settledRow || subagent ? (
        <ReadOnlyValues task={task} settings={settings} project={project} />
      ) : (
        <ModelMenu task={task} settings={settings} choices={choices} execution={execution} busy={!!busy} />
      )}
      {/* The room the row leaves, for the ring and then the branch. The branch gives way first, to its glyph with its name
          for screen readers; then the number beside the ring, which the ring shows too, and then the branch; only then do
          the effort and the model's name on the left. */}
      <span
        className={cn(
          'group/room @container/room flex min-w-11 flex-1 items-center justify-end gap-1',
          // On a phone the model's name gives way to the number beside the ring; on the narrowest one the number goes.
          !subagent && !!session.context?.limit && '@min-[20rem]/toolbar:min-w-16',
          // The narrowest phone then has no room for the ring: it is back once the message went.
          crowded && '@max-[20rem]/toolbar:hidden',
        )}
      >
        <Tools task={task} settings={settings} choices={choices} tools={tools} busy={!!busy}>
          {(trigger) => <ToolsButton task={task} trigger={trigger} />}
        </Tools>
        <span
          data-composer-foot=""
          className={cn(
            'flex min-w-0 items-center not-empty:min-w-11 @max-[9.5rem]/room:[&_.truncate]:sr-only',
            session.agent ? '@max-[7rem]/room:hidden' : '@max-[5.75rem]/room:hidden',
            settledRow && '@max-[30rem]/toolbar:hidden',
          )}
        >
          {project && <PlaceFoot session={session} project={project} />}
        </span>
      </span>
      {/* The actions keep the far right, so Stop rises in beside Send and nothing else moves. */}
      <span className="flex shrink-0 items-center gap-1">
        {/* Saving a setting is words: the Task's state glyph is the one ring. */}
        {busy === 'settings' && (
          <output className="shrink-0 text-caption text-muted @max-[20.5rem]/toolbar:sr-only">Saving…</output>
        )}
        {/* The /btw mode cue, drawn with the text that names it: Send's icon alone does not say it asks aside. */}
        {aside && (
          <Tag tone="info">
            <span>
              Aside<span className="@max-[30rem]/toolbar:sr-only"> · not sent to the agent</span>
            </span>
          </Tag>
        )}
        {(busy === 'stop' || stop.stopping) && (
          <output className="shrink-0 text-caption text-muted @max-[20.5rem]/toolbar:sr-only">Stopping…</output>
        )}
        <StopButton session={session} stop={stop} autopilot={settings.autopilot} busy={busy} locked={locked} />
        {subagent ? (
          <NoSendButton />
        ) : (
          !shut && <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
        )}
      </span>
    </div>
  );
}

/** Beside the text in one line. The ring comes with a nearly full context, and `/context` opens at the end of the line. */
function LineRow({ task, message, rules, handlers, settings, choices, stop, tools, busy }: Readonly<ToolbarProps>) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      {message.cmdName === ASIDE_COMMAND && message.asideOK && <Tag tone="info">Aside</Tag>}
      {(busy === 'stop' || stop.stopping) && <output className="text-caption text-muted">Stopping…</output>}
      <Tools task={task} settings={settings} choices={choices} tools={tools} busy={!!busy}>
        {(trigger) => (
          <>
            <span ref={trigger.anchor as RefObject<HTMLElement | null>} />
            <ToolsButton task={task} trigger={trigger} onlyFull />
          </>
        )}
      </Tools>
      <StopButton session={task.session} stop={stop} autopilot={settings.autopilot} busy={busy} locked={task.locked} />
      <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
    </div>
  );
}

/** The Tools panel with what opens it on the row; it also answers the composer's `/context` through `tools`. */
function Tools({
  task: { session, subagent, live, locked },
  settings,
  choices,
  tools,
  busy,
  children,
}: Readonly<
  Pick<ToolbarProps, 'task' | 'settings' | 'choices' | 'tools'> & {
    busy: boolean;
    children: (trigger: ToolsTrigger) => ReactNode;
  }
>) {
  return (
    <ComposerTools
      ref={tools}
      session={session}
      model={settings.catalog.find((m) => m.id === session.model)}
      agentReason={locked ? 'This thread is read-only.' : live || busy ? 'The agent changes between turns.' : undefined}
      subagent={subagent}
      onAgent={choices.onChooseAgent}
    >
      {children}
    </ComposerTools>
  );
}
