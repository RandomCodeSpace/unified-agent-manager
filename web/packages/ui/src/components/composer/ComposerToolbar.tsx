import { Archive, ArchiveRestore } from 'lucide-react';
import { memo, type RefObject } from 'react';
import type { Project } from '../../api';
import { cn } from '../../lib/cn';
import { sameProps, sameFacts } from '../../lib/sameProps';
import { ASIDE_COMMAND } from '../AskAside';
import type { ToolsHandle } from '../ComposerTools';
import { PlaceFoot } from '../PlacePicker';
import { Loading, useApp } from '../common';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { Tip } from '../ui/tooltip';
import { AttachButton } from './AttachButton';
import { ModelPicker, ModelValue } from './ModelPicker';
import { AnswerButton, NoSendButton, SendButton, type HeldMessage, type SendHandlers } from './SendButton';
import { SettingsMenu } from './SettingsMenu';
import { StopButton, StopMenu } from './StopButton';
import { secretOf, type ComposerTask } from './shared';
import type { AttachControl } from './useComposerAttachments';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';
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
}

/**
 * The control row. Memoized: a keystroke changes only the text box, and every fact here stays the same (each group's
 * functions keep their identity, useStableHandlers).
 */
export const ComposerToolbar = memo(
  function ComposerToolbar(props: Readonly<ToolbarProps>) {
    return props.task.answering ? <AnswerRow {...props} /> : <ControlRow {...props} />;
  },
  (a, b) =>
    sameProps<ToolbarProps>(a, b, {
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

/** A question, a plan or a secret: its buttons sit at the right of the answer's text field (the composer's row). */
function AnswerRow({
  task,
  message,
  rules,
  handlers,
  settings,
  choices,
  execution,
  attach,
  stop,
  tools,
  busy,
}: Readonly<ToolbarProps>) {
  const { session, locked } = task;
  const answering = task.answering!;
  const question = answering.kind === 'question';
  const secret = secretOf(answering);
  return (
    <div className={cn('ml-auto flex shrink-0 items-center gap-1.5', secret && 'pt-2')}>
      {!locked && <AttachButton task={task} attach={attach} />}
      {/* The risk stays in sight while the owner answers: the chip comes onto this row when it has a word to say. */}
      <SettingsMenu
        task={task}
        settings={settings}
        choices={choices}
        execution={execution}
        tools={tools}
        busy={!!busy}
        onlyRisk
      />
      {/* No Stop beside Decline and Answer, where a slip would stop the turn: it waits in this menu. */}
      <StopMenu session={session} stop={stop} autopilot={settings.autopilot} busy={busy} locked={locked} />
      {(busy === 'stop' || stop.stopping) && <output className="text-caption text-muted">Stopping…</output>}
      {question && answering.interaction.elicitation && (
        <Tip label="Dismiss this form without declining it">
          <Button
            size="md"
            variant="ghost"
            aria-label="Cancel"
            loading={busy === 'cancel'}
            disabled={!!busy || locked}
            onClick={() => handlers.onDecline('cancel')}
          >
            Cancel
          </Button>
        </Tip>
      )}
      {question && (
        // Neutral and in words: declining is an answer, not an alarm, and an X would read as closing the card.
        <Tip label={secret ? 'Give no value: the command fails' : 'Decline to answer this question'}>
          <Button
            size="md"
            variant="secondary"
            aria-label="Decline"
            loading={busy === 'decline'}
            disabled={!!busy || locked}
            onClick={() => handlers.onDecline()}
          >
            Decline
          </Button>
        </Tip>
      )}
      <AnswerButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
    </div>
  );
}

/**
 * One control row (DESIGN.md Composer): Attach, the model chip and the settings chip at left; the branch, Stop and Send
 * at right. A settled or archived Thread has this row alone, 44px: its state and Reopen first.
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
  const { session, newTask, subagent, locked } = task;
  const { openModels } = useApp();
  const settledRow = locked && !subagent;
  const settingsLocked = !!busy || locked;
  return (
    // Its own width folds it, a phone's or a conversation's beside a panel: what is left keeps its words whole.
    <div
      className={cn(
        '@container/toolbar flex min-w-0 items-center gap-1',
        settledRow ? 'min-h-11 pr-3 pl-3.5' : 'px-2 pt-1 pb-2',
      )}
    >
      {settledRow && (
        <>
          <span className="mr-1.5 flex shrink-0 items-center gap-1.5 text-ui font-medium text-ink">
            <Archive aria-hidden="true" className="size-3.5 text-muted" />
            {session.stage === 'settled' ? 'Settled' : 'Archived'}
          </span>
          <Button size="sm" variant="secondary" loading={reopen.busy} onClick={reopen.reopen}>
            <ArchiveRestore />
            {session.stage === 'settled' ? 'Reopen' : 'Unarchive'}
          </Button>
          {session.stage === 'archived' && (
            <span className="shrink-0 text-caption text-muted max-sm:sr-only">This thread is read-only.</span>
          )}
        </>
      )}
      {!locked && <AttachButton task={task} attach={attach} />}
      {settings.catalogPending ? (
        // One bar in the chips' 28px height with the delayed Loading line over it, so the row keeps its height and
        // the composer does not move when the catalogs land.
        <div className="relative flex h-7 max-w-48 grow basis-0 items-center overflow-hidden">
          <div aria-hidden="true" className="h-5 w-full rounded-sm bg-sunken" />
          <Loading label="Loading the model catalog…" className="absolute inset-0 min-h-0 px-2 whitespace-nowrap" />
        </div>
      ) : (
        <>
          {settledRow ? (
            <ModelValue settings={settings} />
          ) : (
            <ModelPicker
              task={task}
              settings={settings}
              disabled={settingsLocked}
              onModel={(model) => choices.onSettings({ model })}
            />
          )}
          {settings.hiddenModel && (
            <Tip label="This thread keeps it. Opens Settings, where you can show it in the menus again.">
              <Button variant="link" className="min-w-0 shrink @max-xl/toolbar:hidden" onClick={openModels}>
                <span className="truncate">You hid this model</span>
              </Button>
            </Tip>
          )}
          <SettingsMenu
            task={task}
            settings={settings}
            choices={choices}
            execution={execution}
            tools={tools}
            busy={!!busy}
          />
        </>
      )}
      {/* The branch takes the room the row leaves and gives way first. In a narrow row it keeps its glyph and its name
          for screen readers: the row has room for the actions. */}
      <span
        data-composer-foot=""
        className="ml-auto flex min-w-0 shrink-999 items-center not-empty:min-w-11 @max-xl/toolbar:[&_.truncate]:sr-only"
      >
        {project && !newTask && <PlaceFoot session={session} project={project} />}
      </span>
      {/* The actions keep the far right, so Stop rises in beside Send and nothing else moves. */}
      <span className="flex shrink-0 items-center gap-1">
        {/* Saving a setting is words: the Task's state glyph is the one ring. */}
        {busy === 'settings' && <output className="shrink-0 text-caption text-muted">Saving…</output>}
        {/* The /btw mode cue, drawn with the text that names it: Send's icon alone does not say it asks aside. */}
        {message.cmdName === ASIDE_COMMAND && message.asideOK && (
          <Chip tone="accent" className="shrink-0">
            Aside · not sent to the agent
          </Chip>
        )}
        {(busy === 'stop' || stop.stopping) && <output className="shrink-0 text-caption text-muted">Stopping…</output>}
        <StopButton session={session} stop={stop} autopilot={settings.autopilot} busy={busy} locked={locked} />
        {subagent ? (
          <NoSendButton />
        ) : (
          !locked && <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
        )}
      </span>
    </div>
  );
}
