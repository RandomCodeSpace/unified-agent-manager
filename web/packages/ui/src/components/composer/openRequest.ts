// The open request as its form (AskForm) needs it: what it is, what the head says, its buttons and the quiet words beside
// them. How this looks is only in AskForm.

import type { ComposerLive } from '@nodaic/chat';
import { useMemo } from 'react';
import type { Option, PlanAction, SessionDetail } from '../../api';
import { answered, fieldHint } from '../../lib/answer';
import {
  computerRule,
  confirmChoices,
  permissionButtons,
  permissionFacts,
  requestHead,
  secretNote,
  shapeOf,
  usesMessageField,
  type PermissionFacts,
  type RequestHead,
  type RequestShape,
} from '../../lib/requests';
import { subagentName } from '../../lib/subagents';
import { PLAN_ACTION_LABEL } from '../Plan';
import type { Asking, ComposerTask, Requests } from './shared';
import type { ComposerAnswer } from './useAnswer';
import type { AnswerPicks } from './usePicks';

/** The open request, read once for all parts of its form. */
export interface Ask {
  asking: Asking;
  shape: RequestShape;
  head: RequestHead;
  /** What a permission is about; null for any other request. */
  facts: PermissionFacts | null;
  /** The text line shows: for the answer, or below a permission for a message that guides the turn. */
  field: boolean;
}

export type Place = Pick<SessionDetail, 'workdir' | 'real_workdir' | 'subagents'>;

export function readAsk(asking: Asking, { workdir, real_workdir, subagents }: Place): Ask {
  const { interaction } = asking;
  const roots = [workdir, real_workdir].filter((root): root is string => !!root);
  const facts = asking.kind === 'permission' ? permissionFacts(interaction, roots) : null;
  const { agent_id: id } = interaction;
  const by = id ? subagents.find((one) => one.id === id) : undefined;
  return {
    asking,
    shape: shapeOf(interaction),
    head: requestHead(interaction, {
      agent: id && (by ? subagentName(by) : 'a subagent'),
      outside: facts?.outside,
    }),
    facts,
    field: asking.permitted && (asking.kind === 'permission' || usesMessageField(interaction)),
  };
}

export function useAsk(asking: Asking | null, { workdir, real_workdir, subagents }: SessionDetail): Ask | null {
  return useMemo(
    () => asking && readAsk(asking, { workdir, real_workdir, subagents }),
    [asking, workdir, real_workdir, subagents],
  );
}

/**
 * A question waits only for its answer: the model, the permissions and the pages come back after it. A permission, a
 * command for the owner's computer and a plan keep them, because there they change what happens next.
 */
export const onlyAnswers = ({ shape }: Ask): boolean =>
  ['choice', 'several', 'fields', 'secret', 'link', 'confirm'].includes(shape);

const WAIT_STATES = [
  { value: 'open', label: 'open', tone: 'attention' },
  { value: 'waits', label: 'waiting', tone: 'neutral' },
] as const;

/** The head of the field while a request has it. The steps of the turn and the counts of its work stay where they are. */
export function useAskHead(
  ask: Ask | null,
  requests: Requests,
  live: ComposerLive | undefined,
): ComposerLive | undefined {
  const { list } = requests;
  return useMemo(() => {
    if (!ask) return live;
    const { interaction } = ask.asking;
    const at = list.findIndex((one) => one.interaction.id === interaction.id);
    return {
      ...live,
      state: ask.head.kind,
      text: ask.head.title,
      code: false,
      tone: 'attention',
      since: interaction.time,
      time: undefined,
      detail: undefined,
      detailLabel: undefined,
      defaultOpen: undefined,
      onOpenChange: undefined,
      onOpen: undefined,
      open: undefined,
      openLabel: undefined,
      progress:
        list.length > 1
          ? {
              label: 'Requests',
              text: `${at + 1} of ${list.length}`,
              states: WAIT_STATES,
              items: list.map((_, i) => (i === at ? 'open' : 'waits')),
            }
          : undefined,
    };
  }, [ask, list, live]);
}

/** A longer note stands in the body, where all of it can be read. */
const NOTE_MAX = 110;

export interface FormProps {
  ask: Ask;
  task: ComposerTask;
  picks: AnswerPicks;
  answer: ComposerAnswer;
  busy: string | null;
}

/** What each wider yes allows from now on: of a permission, or as a rule for the owner's computer. */
function scopesOf({ shape, asking: { interaction } }: Ask): string[] {
  if (shape === 'computer') return [computerRule(interaction.questions?.[0]?.text ?? '')];
  if (shape !== 'permission') return [];
  const wider = permissionButtons(interaction.options ?? [], true).wider.filter((b) => b.scope);
  // One of some names its button, so that nobody reads it as the scope of another.
  return wider.map((b) => (wider.length > 1 ? `${b.words}: ${b.scope!.replace(/^In this session: /, '')}` : b.scope!));
}

const noteFits = ([scope = '', ...more]: readonly string[]) =>
  !more.length && scope.length <= NOTE_MAX && !/\s\s/.test(scope);

/**
 * The scope that cannot stand in the foot: it is long, it has more than one space together, which only the body shows, or
 * there is more than one and each belongs to its own button.
 */
export function longScope(ask: Ask): string {
  const scopes = scopesOf(ask);
  return noteFits(scopes) ? '' : scopes.join('\n');
}

/** The quiet words before the buttons. */
export function noteOf({ ask, picks }: FormProps, hasText: boolean): string {
  const { shape, asking } = ask;
  const { interaction } = asking;
  if (!asking.permitted) return '';
  const scopes = scopesOf(ask);
  if (scopes.length) return noteFits(scopes) ? scopes[0] : '';
  if (shape === 'browser') return 'Waiting for your browser';
  if (shape === 'secret') return secretNote(interaction.secret!, interaction.questions?.[0]?.text ?? '');
  if (ask.field && asking.kind !== 'permission' && hasText && !picks.ownText && picks.staged.length)
    return 'Your text stays here. The choice above is sent, not the text.';
  // The plan can be so long that nobody sees which action the button takes.
  if (asking.kind === 'plan') return picks.staged[0] ? PLAN_ACTION_LABEL[picks.staged[0] as PlanAction] : '';
  if (asking.kind !== 'question') return '';
  const { questions } = asking;
  if (questions.length > 1)
    return `${questions.filter((q, i) => answered(q, picks.formPicks[i])).length} of ${questions.length} answered`;
  if (shape !== 'choice') return '';
  const [question] = questions;
  if (question?.multiple) return `${picks.staged.length} of ${question.choices?.length ?? 0} picked`;
  const hint = fieldHint(question?.field);
  return hint.charAt(0).toUpperCase() + hint.slice(1);
}

/** A button that answers by itself. */
export interface AnswerWith {
  key: string;
  words: string;
  /** More about it than its words. */
  tip?: string;
  primary?: boolean;
  /** It allows more than this one request: the note or the body says what. */
  scope?: boolean;
  press: () => void;
}

/** The buttons of the open request by their place. `yes` is null where the button of the form sends it (AnswerButton). */
export function buttonsOf({ ask, answer, picks }: FormProps): {
  no: AnswerWith[];
  wider: AnswerWith[];
  yes: AnswerWith | null;
} {
  const { shape, asking, facts } = ask;
  const { interaction } = asking;
  if (asking.kind === 'permission') {
    const { no, wider, yes } = permissionButtons(interaction.options ?? [], !!facts?.risky);
    const decide = ({ option, words, scope, primary }: (typeof no)[number]): AnswerWith => ({
      key: option.id,
      words,
      tip: scope ? option.label : option === yes?.option ? 'This request only' : undefined,
      scope: !!scope,
      primary,
      press: () => void answer.press(option.id, { decision: option.id }),
    });
    return { no: no.map(decide), wider: wider.map(decide), yes: yes ? decide(yes) : null };
  }
  if (asking.kind === 'plan') return { no: [], wider: [], yes: null };
  const decline = (words: string, tip: string): AnswerWith => ({
    key: 'decline',
    words,
    tip,
    press: () => void answer.decline(),
  });
  switch (shape) {
    case 'browser':
      return { no: [decline('Continue without it', 'The agent goes on without your browser')], wider: [], yes: null };
    case 'computer': {
      // Run once is the first choice. No key answers it: a command runs only after a press on its button.
      const [once, ...more] = (asking.questions[0]?.choices ?? []).map((choice, i): AnswerWith => ({
        key: choice,
        words: choice,
        primary: i === 0,
        scope: i > 0,
        press: () => void answer.press(choice, { answers: [[choice]] }),
      }));
      return { no: [decline('Do not run', 'The agent goes on without this command')], wider: more, yes: once ?? null };
    }
    case 'confirm': {
      const { no, yes, declines, risky } = confirmChoices(interaction);
      const choose = (choice: string, primary = false): AnswerWith => ({
        key: choice,
        words: choice,
        primary,
        press: () => void answer.press(choice, { answers: [[choice]] }),
      });
      const others = no.map((choice) => choose(choice));
      return {
        // Another way to do the work stands between no and yes.
        no: declines ? others : [decline('Decline', 'The agent goes on without it')],
        wider: declines ? [] : others,
        // As for a permission: with a risk, a press on the blue button must not be a habit.
        yes: yes ? choose(yes, !risky) : null,
      };
    }
    case 'fields': {
      const actions: readonly Option[] = interaction.options ?? [];
      if (!actions.length) break;
      // An agent that offers its own way out (Cancel, Skip) gets no second one from UAM.
      const ownExit = actions.slice(1).some((a) => /\b(cancel|skip|dismiss)\b/i.test(`${a.id} ${a.label}`));
      const dismiss: AnswerWith = { key: 'cancel', words: 'Dismiss', press: () => void answer.decline('cancel') };
      // The fields that must have an answer are for the first action; another one goes without them.
      const others = actions.slice(1).map((a): AnswerWith => ({
        key: a.id,
        words: a.label,
        press: () =>
          void answer.press(a.id, {
            decision: a.id,
            answers: picks.formPicks.map((p) => (p.typed.trim() ? [p.typed.trim()] : [...p.choices])),
          }),
      }));
      return {
        no: ownExit ? others : [dismiss, ...others],
        wider: [],
        yes: null,
      };
    }
  }
  return {
    no: [
      decline('Decline', shape === 'secret' ? 'Give no value: the command fails' : 'Decline to answer this question'),
    ],
    wider: [],
    yes: null,
  };
}
