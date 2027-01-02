// A request that waits, in the words and parts of its form on the message field: what the head says, which form its body
// has, what a permission is about, and which button allows what.

import type { Interaction, Option, SecretRequest } from '../api';
import { hintPath } from './filePaths.ts';
import { isRisky, leavesSandbox, shellRequest, type ShellRequest } from './shellRisk.ts';
import { PERMISSION_WORDS } from './tasks.ts';
import { stripInlineMarkdown } from './words.ts';

/**
 * The form of a request. `choice` is one question of the agent, `several` some of them in one request, and `fields` the
 * form of a server or one with its own buttons. `confirm` is a yes or no that UAM asks before it does something for the
 * agent: its buttons stand where those of a permission do.
 */
export type RequestShape =
  | 'permission'
  | 'plan'
  | 'secret'
  | 'browser'
  | 'computer'
  | 'confirm'
  | 'link'
  | 'fields'
  | 'several'
  | 'choice';

export function shapeOf(ix: Interaction): RequestShape {
  if (ix.kind === 'permission') return 'permission';
  if (ix.kind === 'plan_review') return 'plan';
  if (ix.secret) return 'secret';
  // UAM itself asks these.
  if (ix.id.startsWith('uam-browser-')) return 'browser';
  if (ix.id.startsWith('uam-computer-')) return 'computer';
  if (/^uam-(?:approval|confirm)-/.test(ix.id)) return 'confirm';
  if (ix.elicitation?.mode === 'url') return 'link';
  if (ix.options?.length || ix.elicitation?.source) return 'fields';
  return (ix.questions?.length ?? 0) > 1 ? 'several' : 'choice';
}

/** Whether a press on a choice answers the request: it has one question, and that takes one choice. */
export const onePress = (ix: Interaction): boolean => {
  const question = ix.questions?.[0];
  return shapeOf(ix) === 'choice' && !!question?.choices?.length && !question.multiple;
};

/** Whether the answer of a request is typed in the message field; a permission leaves the field to the message. */
export const usesMessageField = (ix: Interaction): boolean => {
  const shape = shapeOf(ix);
  return shape === 'plan' || (shape === 'choice' && !!ix.questions?.[0]?.custom);
};

/** A write request's detail is the path, a blank line and the CLI's git patch (CLI 1.0.113 starts it with a blank line of its own): those two parts, or null for any other detail. */
function writePatch(detail?: string): { path: string; patch: string } | null {
  const cut = detail?.indexOf('\n\n') ?? -1;
  const patch = !detail || cut < 0 ? '' : detail.slice(cut + 2).replace(/^\n+/, '');
  if (!detail || !patch.startsWith('diff --git ')) return null;
  return { path: detail.slice(0, cut), patch };
}

const first = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const line = (text?: string) => text?.trim().split('\n')[0] ?? '';

/** What a permission is about, read from its title and detail as the Copilot adapter writes them (permission.go). */
export interface PermissionFacts {
  shell?: ShellRequest;
  write?: { path: string; patch: string };
  /** The paths that a command wants, or whatever else the detail says. */
  text?: string;
  /** It reaches outside the Thread's folder. */
  outside: boolean;
  /** Something marks it as risky: then no answer has the blue button. */
  risky: boolean;
}

export function permissionFacts(ix: Interaction, roots: string[]): PermissionFacts {
  const detail = ix.detail ?? '';
  // A path in the Thread's folder reads relative to it.
  const inFolder = (path: string) => roots.map((root) => hintPath(path, root)).find(Boolean);
  const away = (path: string) => path.startsWith('/') && !inFolder(path);
  if (ix.title === 'Run shell command') {
    const shell = shellRequest(detail, roots);
    return { shell, outside: shell.outside, risky: isRisky(shell) };
  }
  if (ix.title === 'Access paths outside the workspace') {
    // The paths, a blank line, then the command that wants them. Only the command is checked, since the paths are outside
    // the project by definition.
    const cut = detail.indexOf('\n\n');
    const command = cut < 0 ? '' : detail.slice(cut + 2);
    if (!command) return { text: detail, outside: true, risky: true };
    const shell = shellRequest(command, roots);
    return { shell, text: detail.slice(0, cut), outside: true, risky: true };
  }
  const unsandboxed = leavesSandbox(detail);
  const write = writePatch(detail);
  if (write) {
    const { path, patch } = write;
    const outside = away(path);
    return { write: { path: inFolder(path) ?? path, patch }, outside, risky: outside || unsandboxed };
  }
  const file = ix.title === 'Read file' || ix.title === 'Write file' || !!ix.path_access;
  const outside = file && away(line(detail));
  return { text: (file && inFolder(detail)) || detail, outside, risky: outside || unsandboxed };
}

/** The words of the head: what kind of request it is, and what it asks. */
export interface RequestHead {
  kind: string;
  title: string;
  /** The title is the complete question, so the body does not need it a second time. */
  whole?: boolean;
}

/** What a permission would do, as an order: "Run a shell command outside the project". */
export function permissionTitle(ix: Pick<Interaction, 'title'>, outside: boolean): string {
  const words = PERMISSION_WORDS[ix.title];
  if (!words) return ix.title;
  return `${first(words)}${outside && !words.endsWith('outside the project') ? ' outside the project' : ''}`;
}

/** `agent`: the name of the subagent that asks; `outside`: as in PermissionFacts. */
export function requestHead(
  ix: Interaction,
  { agent, outside = false }: { agent?: string; outside?: boolean },
): RequestHead {
  const from = agent ? ` from ${agent}` : '';
  const text = ix.questions?.[0]?.text ?? '';
  switch (shapeOf(ix)) {
    case 'permission':
      return { kind: `Permission${from}`, title: permissionTitle(ix, outside) };
    case 'plan':
      return { kind: 'Plan ready', title: stripInlineMarkdown(line(ix.plan?.summary)) };
    case 'secret':
      return {
        kind: ix.secret!.program ? `${ix.secret!.program} asks` : 'The agent asks',
        title: hostKey(text)
          ? 'Trust this server?'
          : ix.secret!.credential || ix.secret!.name || line(text) || ix.title,
      };
    case 'browser':
      return { kind: 'Your browser', title: ix.title };
    case 'computer':
      return { kind: 'Your computer', title: line(text) || ix.title };
    case 'confirm': {
      const [question = ''] = confirmText(text);
      return {
        kind: agent ? `${first(agent)} asks` : 'The agent asks',
        title: question.length > HEAD_MAX ? ix.title : question,
      };
    }
    case 'link':
      return { kind: ix.title, title: line(ix.detail) };
    case 'fields':
      return ix.elicitation ? { kind: ix.title, title: line(ix.detail) } : { kind: `Form${from}`, title: ix.title };
    case 'several':
    case 'choice': {
      const { header } = ix.questions?.[0] ?? {};
      const only = shapeOf(ix) === 'choice';
      // A title that names nobody new says less than the question itself.
      const named = ix.title && ix.title !== 'Question from Copilot' ? ix.title : '';
      const asked = text.trim().includes('\n') || text.length > HEAD_MAX ? '' : stripInlineMarkdown(text.trim());
      const title = only
        ? asked || header || named || stripInlineMarkdown(line(text))
        : named || line(ix.detail) || header || asked;
      const whole = only && isTitle(text) && title === stripInlineMarkdown(text.trim());
      return { kind: `Question${from}`, title, ...(whole && { whole }) };
    }
  }
}

/**
 * What UAM asks for the agent, in parts: the question, what follows from a yes, and what the agent says itself. It has
 * names, paths and words of the agent: data, never Markdown.
 */
export function confirmText(text: string): string[] {
  const end = text.search(/\?(?=\s|$)/) + 1 || text.length;
  return [text.slice(0, end), ...text.slice(end).split(/\n|\s(?=Its first message: )/)]
    .map((part) => part.trim())
    .filter(Boolean);
}

/** The choices that UAM itself offers beside a yes (owner_confirm.go, create_task.go). */
const NOT_YES = ['Cancel', 'Decline', 'Use subagents instead'];

/** The answers to what UAM asks, by their place. `declines`: one of them is a no, so the form needs no other one. */
export function confirmChoices(ix: Interaction): { no: string[]; yes?: string; declines: boolean; risky: boolean } {
  const choices = ix.questions?.[0]?.choices ?? [];
  const yes = choices.find((choice) => !NOT_YES.includes(choice));
  const no = choices.filter((choice) => choice !== yes);
  return {
    no,
    yes,
    declines: no.some((choice) => choice === 'Cancel' || choice === 'Decline'),
    // Work can be lost: a command of Git stands behind it, or it deletes a routine.
    risky: !!ix.detail || !!yes?.startsWith('Delete '),
  };
}

/** The head has one line: about so many letters fit on a wide page. */
const HEAD_MAX = 80;

/** A short text of one line reads as a title. A longer one would be a wall of heavy text. */
export const isTitle = (text: string): boolean => text.length <= 240 && !text.trim().includes('\n');

/** The server and the key in ssh's question about a server that it does not know, and what else it says; null for any other text. */
export function hostKey(text: string): { server: string; kind: string; key: string; more: string } | null {
  const host = /^The authenticity of host '(.+)' can't be established\.$/m.exec(text);
  const print = /^(\S+) key fingerprint is (\S+?)\.?$/m.exec(text);
  if (!host || !print) return null;
  const more = text
    .split('\n')
    .filter((l) => l !== host[0] && l !== print[0] && !/^Are you sure you want to continue connecting\b/.test(l))
    .join('\n')
    .trim();
  return { server: host[1], kind: print[1], key: print[2], more };
}

// Managed requests omit the automatic approval flag. Only known one-time choices can be primary.
function oneTimeOption(options: readonly Option[]): Option | undefined {
  return (
    options.find((o) => !o.reject && o.allow_once) ??
    options.find((o) => !o.reject && !o.hint && (o.id === 'approve_once' || o.id === 'once'))
  );
}

/** What an option that counts for more than its request allows ("every rm command"), from the hint of the Copilot adapter. */
export const allowedFor = (option: Option): string | undefined =>
  /^Allows (.+) without asking until this Copilot session ends\.$/.exec(option.hint ?? '')?.[1];

/** One button of a permission. */
export interface PermissionButton {
  option: Option;
  /** The words on the button; a wider yes says in `scope` what it allows. */
  words: string;
  /** What it covers beyond this request. */
  scope?: string;
  primary: boolean;
}

/**
 * The buttons of a permission by their place, whatever the order of the provider: no, the wider ones, and yes, which has
 * the place of Send. With a risk none is primary: a press on the blue button must not be a habit there.
 */
export function permissionButtons(
  options: readonly Option[],
  risky: boolean,
): { no: PermissionButton[]; wider: PermissionButton[]; yes?: PermissionButton } {
  const once = oneTimeOption(options);
  const plain = (option: Option): PermissionButton => {
    const allows = allowedFor(option);
    return {
      option,
      words: allows ? 'Allow in this session' : option.label,
      scope: option === once ? undefined : allows ? `In this session: ${allows}` : option.hint,
      primary: option === once && !risky,
    };
  };
  const others = options.filter((o) => !o.reject && o !== once);
  return {
    no: options.filter((o) => o.reject).map(plain),
    // One that says what it covers comes first: it is the wider one.
    wider: [...others.filter((o) => o.hint), ...others.filter((o) => !o.hint)].map(plain),
    yes: once && plain(once),
  };
}

/** What the button does with the value: it names who gets it. */
export function secretAction(secret: SecretRequest): string {
  if (secret.input === 'confirm') return 'Answer yes';
  return secret.program ? `Send to ${secret.program}` : 'Run with secret';
}

/** What becomes of the value, beside the buttons. */
export function secretNote(secret: SecretRequest, text: string): string {
  if (secret.input === 'secret') return 'Hidden from the agent, never on disk';
  return hostKey(text) ? 'ssh keeps the key for the next time' : 'Goes to this command only, not to the agent';
}

/** What "Always allow" adds to the owner's list, as `computer.go` writes it: the rule itself, or that it is this command. */
export const computerRule = (text: string): string =>
  (text.split('\n\n')[1] ?? '').replace(/^([^`]*)`([^`]*)`$/, '$1$2');
