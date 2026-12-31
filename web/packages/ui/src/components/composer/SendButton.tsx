import { ButtonGroup, Menu } from '@nodaic/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import type { PromptMode } from '../../api';
import { ASIDE_COMMAND } from '../AskAside';
import { useMedia } from '../common';
import { Button } from '../ui/button';
import { PHONE } from '../../lib/phone';
import { secretAction, shapeOf } from '../../lib/requests';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Tip } from '../ui/tooltip';
import {
  AFTER_SETUP,
  CHOICE_ICON,
  CHOICE_LABEL,
  MODIFIED_KEY,
  WAIT_START,
  secretOf,
  type ComposerTask,
} from './shared';
import type { SendRules } from './useSendRules';

/** What the box holds, as far as the control row says it: never the text, which changes on every key. */
export interface HeldMessage {
  /** The text box holds more than blanks. */
  hasText: boolean;
  /** The command the text starts with, and whether it has arguments. */
  cmdName: string;
  cmdArgs: boolean;
  /** `/btw` asks aside here. */
  asideOK: boolean;
  /** What the button does while a past prompt is edited; '' without one. */
  editing: string;
  /** The text box answers the open request, and no option does. */
  ownText: boolean;
  /** The options picked on the open question, or the plan's action. */
  staged: string[];
}

/** What the buttons of the control row do. */
export interface SendHandlers {
  onSend: (mode: PromptMode) => void;
  /** The Send menu's other item while Compact first is offered: sends this message at once, without compacting. */
  onSendWithoutCompacting: () => void;
  /** Any press of Send, also while it cannot send: a command list a close held back loads again. */
  onSendPress: () => void;
  onDecline: (how?: 'decline' | 'cancel') => void;
}

interface SendProps {
  task: ComposerTask;
  message: HeldMessage;
  rules: SendRules;
  busy: string | null;
  handlers: SendHandlers;
}

/** The send button's name: what Enter does now. */
function describeSend({
  task: { newTask, answering, live },
  message: { ownText, cmdName, cmdArgs, editing, staged },
  rules,
  busy,
}: SendProps): string {
  if (answering) {
    if (busy === 'answer') return 'Submitting…';
    const secret = secretOf(answering);
    if (secret) return secretAction(secret);
    const { options, elicitation } = answering.interaction;
    if (answering.kind === 'question') return options?.[0]?.label ?? (elicitation?.mode === 'url' ? 'Done' : 'Answer');
    if (ownText) return 'Send feedback';
    return staged.includes('exit_only') ? 'Leave planning' : 'Approve plan';
  }
  if (editing) return busy === 'send' ? 'Submitting…' : editing;
  if (busy === rules.enter) return 'Submitting…';
  // The ticked open issues, which Send starts a Thread from each.
  const issues = newTask?.issues;
  if (issues) return issues === 1 ? 'Start thread' : `Start ${issues} threads`;
  if (cmdName === ASIDE_COMMAND) return cmdArgs ? 'Ask aside' : 'Show asides';
  if (cmdName) return `Run /${cmdName}`;
  if (rules.compactOffered) return 'Compact and send';
  if (!live) return 'Send';
  return CHOICE_LABEL[rules.primary];
}

/** Why Send waits while the token note shows. */
const tokenReason = (tokens: string) => `${tokens} in the text: choose in the note above`;

/** The send button's tip: why it is blocked, or what Enter and Ctrl+Enter do. */
function describeTip(
  { task: { session, newTask, answering }, message: { cmdName, cmdArgs, editing }, rules }: SendProps,
  label: string,
): ReactNode {
  const secret = secretOf(answering);
  if (rules.blocked) return rules.blocked;
  if (session.state === 'starting' && !session.setup_started_at) return WAIT_START;
  if (rules.empty && secret) return 'Enter the value first.';
  if (rules.empty)
    return answering ? 'Choose an option or type an answer first.' : 'Type a message or attach a file first.';
  if (rules.tokens) return tokenReason(rules.tokens);
  if (rules.sendOff && rules.settingsSteerReason) return rules.settingsSteerReason;
  if (session.setup_started_at) return AFTER_SETUP;
  if (secret) return secret.input === 'confirm' ? secretAction(secret) : `${secretAction(secret)} (Enter)`;
  if (rules.twoChoices) {
    if (rules.primary === 'steer' && rules.steerBlocked) return rules.steerBlocked;
    return (
      <>
        {rules.primary === 'steer'
          ? 'Send now: the agent reads it before its next step (Enter)'
          : 'After this turn: sent when the current turn ends (Enter)'}
        <span className="block text-muted">
          {MODIFIED_KEY}: {CHOICE_LABEL[rules.other].toLowerCase()} · Shift+Enter adds a line
        </span>
      </>
    );
  }
  return (
    <>
      {answering
        ? 'Answer (Enter)'
        : cmdName === ASIDE_COMMAND
          ? cmdArgs
            ? 'Ask aside (Enter): never sent to the agent'
            : 'Show this thread’s asides (Enter)'
          : cmdName
            ? `Run /${cmdName} (Enter)`
            : rules.compactOffered
              ? 'Compact the conversation, then send (Enter)'
              : newTask?.issues || editing
                ? `${label} (Enter)`
                : 'Send (Enter)'}
      <span className="block text-muted">Shift+Enter adds a line</span>
    </>
  );
}

/** Send's menu names both ways while there are two: the turn-time pair, or Compact first and its skip. */
function describeMenu({ rules, handlers }: SendProps): ActionItem[] | null {
  if (rules.cannotSubmit) return null;
  const { enter, modified, primary, other, steerBlocked } = rules;
  const item = (choice: 'steer' | 'queue'): ActionItem => {
    const off = choice === 'steer' ? steerBlocked : '';
    return {
      key: choice,
      label: CHOICE_LABEL[choice],
      hint: off ? undefined : choice === enter ? '↵' : choice === modified ? MODIFIED_KEY : undefined,
      disabled: !!off,
      reason: off,
      takesFocus: true,
      onSelect: () => handlers.onSend(choice),
    };
  };
  if (rules.twoChoices) return [item(primary), item(other)];
  if (!rules.compactOffered) return null;
  return [
    { key: 'compact', label: 'Compact first', hint: '↵', takesFocus: true, onSelect: () => handlers.onSend('send') },
    {
      key: 'plain',
      label: 'Send without compacting',
      detail: 'Sends the whole conversation again',
      takesFocus: true,
      onSelect: handlers.onSendWithoutCompacting,
    },
  ];
}

/** The form's submit button with its tip. Send looks disabled but stays hoverable, so the tip can say why it is off. */
function Submit({
  label,
  loadingFor,
  size,
  className,
  enterSends = true,
  pressSays = false,
  typedBefore = false,
  children,
  ...props
}: Readonly<
  SendProps & {
    label: string;
    /** The request the button waits for. */
    loadingFor: string;
    size: 'md' | 'icon-md';
    className?: string;
    enterSends?: boolean;
    /** A press while it cannot send goes on all the same: a form then says at each field what is missing. */
    pressSays?: boolean;
    /** The text was in the field before its form came, as in an edit. The form takes that for the draft of the one before, and refuses the first submit. */
    typedBefore?: boolean;
    children: ReactNode;
  }
>) {
  const { rules, busy, handlers } = props;
  const why = rules.blocked || (rules.tokens && tokenReason(rules.tokens));
  return (
    <Tip label={describeTip(props, label)}>
      <Button
        type={typedBefore ? 'button' : 'submit'}
        size={size}
        round={size === 'icon-md'}
        variant="primary"
        aria-label={why ? `${label}. ${why}` : label}
        aria-keyshortcuts={enterSends ? 'Enter' : undefined}
        className={className}
        loading={busy === loadingFor}
        aria-disabled={rules.sendOff || undefined}
        onClick={(e) => {
          handlers.onSendPress();
          if (rules.sendOff && !pressSays) e.preventDefault();
          else if (typedBefore) handlers.onSend(rules.enter);
        }}
      >
        {children}
      </Button>
    </Tip>
  );
}

/** One Send for what Enter does; a chevron beside it names both ways while there are two. */
export function SendButton(props: Readonly<SendProps>) {
  const { task, rules, busy } = props;
  const label = describeSend(props);
  const issues = task.newTask?.issues;
  const items = describeMenu(props);
  const Icon = rules.twoChoices ? CHOICE_ICON[rules.primary] : CHOICE_ICON.steer;
  return (
    <ButtonGroup label="Send" className="shrink-0">
      <Submit
        {...props}
        label={label}
        loadingFor={rules.twoChoices ? rules.primary : rules.enter}
        size={issues ? 'md' : 'icon-md'}
      >
        {issues ? label : <Icon aria-hidden="true" strokeWidth={2.25} />}
      </Submit>
      {items && (
        <Menu
          side="top"
          align="end"
          trigger={
            <Tip label="More send options">
              <Button
                size="icon-md"
                variant="primary"
                round={!issues}
                aria-label="More send options"
                className="w-6 pointer-coarse:w-11"
                loading={busy === rules.other}
              >
                <ChevronDown aria-hidden="true" strokeWidth={2.25} />
              </Button>
            </Tip>
          }
        >
          <ActionItems items={items} />
        </Menu>
      )}
    </ButtonGroup>
  );
}

/** The Send of an answer and of an edit: its name in words, so that neither reads as another Send. */
export function AnswerButton(props: Readonly<SendProps>) {
  const phone = useMedia(PHONE);
  const label = describeSend(props);
  const { answering } = props.task;
  // A yes to a program, and a link that was opened, have no field to press Enter in.
  const enterSends = secretOf(answering)?.input !== 'confirm' && answering?.interaction.elicitation?.mode !== 'url';
  return (
    <Submit
      {...props}
      label={label}
      loadingFor={answering ? 'answer' : 'send'}
      size="md"
      enterSends={enterSends}
      pressSays={!!answering && shapeOf(answering.interaction) === 'fields'}
      typedBefore={!answering}
    >
      <span>{label}</span>
      {!phone && enterSends && (
        <span aria-hidden="true" className="text-caption">
          ↵
        </span>
      )}
    </Submit>
  );
}

/** Send while a subagent is on screen: it never sends, and says why. */
export function NoSendButton() {
  return (
    <Tip label="Subagents take no messages">
      <Button
        size="icon-md"
        variant="primary"
        round
        aria-disabled="true"
        aria-label="Send. Subagents take no messages"
        className="shrink-0"
      >
        <CHOICE_ICON.steer aria-hidden="true" strokeWidth={2.25} />
      </Button>
    </Tip>
  );
}
