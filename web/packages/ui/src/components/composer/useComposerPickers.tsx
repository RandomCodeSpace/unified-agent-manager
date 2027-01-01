import { ChoicePopup, type Choice } from '@nodaic/ui';
import { MessagesSquare } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { LIVE, describeError, type Command, type FileEntry } from '../../api';
import {
  applyPick,
  argumentTrigger,
  commandPending,
  commandReason,
  filterCommands,
  triggerAt,
  enterInPicker,
} from '../../lib/composer';
import { usePage } from '../../lib/page';
import { THREAD_ADDRESS, tagName, threadsFor } from '../../lib/threadTags';
import { withAside } from '../AskAside';
import { projectTile } from '../common/status';
import { FileIcon } from '../FileIcon';
import { CommandRow, FilePath, ThreadRow, commandLabel } from './Picker';
import { MAX_FILE_REFS, NO_COMMANDS, WAIT_START, sentence, type ComposerTask } from './shared';
import { type MessageBoxState } from './useMessageBox';
import { type ComposerRequest } from './useRequest';

/** The keys of the list, under its rows. */
const HINTS = [
  { keys: '↑↓', label: 'Move' },
  { keys: '↵', label: 'Use' },
  { keys: 'Esc', label: 'Close' },
];

/** One row: what it shows, and all of it in words for a screen reader. */
const row = (value: string, name: string, shown: ReactNode) => ({
  value,
  label: name,
  content: <span className="flex min-w-0 items-baseline gap-2">{shown}</span>,
});

/** The list a `/`, `$` or `@` in the text opens (commands, skills, threads, files), and the Task's commands it reads. */
export function useComposerPickers({
  task: { session, newTask, answering, live, locked, shut },
  box,
  request: { busy, setError },
  autopilotOffered,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  request: ComposerRequest;
  autopilotOffered: boolean;
}) {
  const api = useApi();
  const { text, caret, files, threads, tags } = box;
  const projects = usePage((s) => s.projects);
  /** The trigger whose list the owner closed: it stays closed until the text has another. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  /** The settings menu shows the execution modes, which are a command of the Task. */
  const [executionOpen, setExecutionOpen] = useState(false);
  const [commandVersion, setCommandVersion] = useState(0);
  const commandKey = `${session.id}:${session.stage}:${session.open}:${live}:${session.mode}:${session.execution?.mode}:${commandVersion}`;
  const [commandList, setCommandList] = useState<{
    key: string;
    commands: Command[] | null;
    error: string | null;
  } | null>(null);
  let commands: Command[] | null = null;
  if (newTask) commands = NO_COMMANDS;
  else if (commandList?.key === commandKey) commands = commandList.commands;
  // `/btw` asks aside (AskAside): first in the list wherever the old Ask aside button showed, and
  // offered even when the Task's own list failed to load, since it does not depend on it.
  const asideOK = !!session.capabilities.aside && !locked && !newTask;
  if (asideOK && (commands || commandList?.key === commandKey))
    commands = withAside(commands ?? NO_COMMANDS, !!session.open);
  const commandsError = commandList?.key === commandKey ? commandList.error : null;
  const fileSeq = useRef(0);

  const argument = useMemo(
    () => (triggerAt(text, caret) ? null : argumentTrigger(text, caret, commands ?? [])),
    [text, caret, commands],
  );
  const rawTrigger = useMemo(() => triggerAt(text, caret) ?? argument?.trigger ?? null, [text, caret, argument]);
  const triggerKey = rawTrigger ? `${rawTrigger.kind}${rawTrigger.start}` : null;
  // An answer is plain text, never a command or a file: while answering no picker opens and `/`, `$` and `@` are text.
  // A settled Thread's box takes files; its commands wait until it is open again.
  const takes = rawTrigger?.kind === '@' ? !shut : !locked;
  const trigger = rawTrigger && dismissed !== triggerKey && takes && !busy && !answering ? rawTrigger : null;
  const shapedCommand = !answering && /^[/$]\S/.test(text.trim());
  const pendingCommand = !answering && commandPending(text, commands, commandsError);
  const wantCommands = !locked && (executionOpen || trigger?.kind === '/' || trigger?.kind === '$' || pendingCommand);
  // Listing commands opens the conversation, so a close holds the list back (sign-in waits for every conversation to
  // close) until the owner focuses or types in the composer, sends, or opens the execution menu.
  const [wasOpen, setWasOpen] = useState(session.open);
  const [heldByClose, setHeldByClose] = useState(false);
  if (wasOpen !== session.open) {
    setWasOpen(session.open);
    setHeldByClose(!session.open);
  }
  const holdCommands = heldByClose && !executionOpen;
  const wakeCommands = () => {
    if (heldByClose) setHeldByClose(false);
  };
  /** Asks the Task for its commands again: one of them can have changed the list. */
  const reloadCommands = useCallback(() => setCommandVersion((v) => v + 1), []);
  const autopilotCommand = commands?.find(
    (c) => c.kind === 'command' && (c.name === 'autopilot' || c.aliases?.includes('autopilot')),
  );

  /** Why the execution mode cannot change now; empty when it can. */
  function describeExecutionReason(): string {
    if (locked) return 'This thread is read-only.';
    // A draft holds the choice for its launch (POST /api/sessions), which has no command to wait on.
    if (newTask) return '';
    if (session.state === 'starting') return WAIT_START;
    if (commandsError) return commandsError;
    if (!commands) return 'Loading…';
    if (!autopilotCommand) return 'Autopilot is unavailable for this provider.';
    return commandReason(autopilotCommand, LIVE.includes(session.state));
  }
  const executionReason = describeExecutionReason();

  // Fetching can reopen an exact closed conversation, but never submits a prompt.
  // Catalogue failures hold slash-shaped input instead of falling through to a prompt.
  useEffect(() => {
    if (newTask || !wantCommands || commands || commandsError || holdCommands) return;
    let current = true;
    api
      .commands(session.id)
      .then((list) => current && setCommandList({ key: commandKey, commands: list, error: null }))
      .catch((e) => current && setCommandList({ key: commandKey, commands: null, error: sentence(describeError(e)) }));
    return () => {
      current = false;
    };
  }, [newTask, wantCommands, commands, commandsError, holdCommands, commandKey, session.id, api]);

  // Files: debounced search; a stale answer never overwrites a newer one.
  const fileQuery = trigger?.kind === '@' ? trigger.query : null;
  const projectId = newTask?.projectId;
  const filesBase = newTask?.filesBase;
  const fileKey = fileQuery === null ? null : JSON.stringify([session.id, projectId, filesBase, fileQuery]);
  const [results, setResults] = useState<{ key: string; files: FileEntry[]; reason: string } | null>(null);
  const fileList = results?.key === fileKey ? results : null;
  useEffect(() => {
    if (fileQuery === null || fileKey === null) return;
    const seq = ++fileSeq.current;
    const timer = window.setTimeout(
      () => {
        (projectId ? api.projectFiles(projectId, fileQuery, 50, filesBase) : api.files(session.id, fileQuery))
          .then((r) => seq === fileSeq.current && setResults({ key: fileKey, files: r.files, reason: r.reason }))
          .catch((e) => seq === fileSeq.current && setResults({ key: fileKey, files: [], reason: describeError(e) }));
      },
      fileQuery === '' ? 0 : 120,
    );
    return () => window.clearTimeout(timer);
  }, [fileKey, fileQuery, session.id, projectId, filesBase, api]);

  const items = useMemo<Choice[]>(() => {
    if (!trigger) return [];
    if (argument) {
      return (argument.command.input_choices ?? [])
        .filter((c) => c.name.toLowerCase().includes(trigger.query.toLowerCase()))
        .map((c) => ({ value: c.name, label: c.name, detail: c.description }));
    }
    if (trigger.kind === '/' || trigger.kind === '$') {
      const matched = filterCommands(
        (commands ?? []).filter(
          (c) => (trigger.kind !== '$' || c.kind === 'skill') && (autopilotOffered || c.name !== 'autopilot'),
        ),
        trigger.query,
      );
      return [...matched.filter((c) => c.kind !== 'skill'), ...matched.filter((c) => c.kind === 'skill')].map((c) => {
        const reason = commandReason(c, live);
        return {
          ...row(c.name, commandLabel(c, live), <CommandRow c={c} off={!!reason} />),
          group: c.kind === 'skill' ? 'Skills' : 'Commands',
          disabled: !!reason,
          reason,
        };
      });
    }
    const named = threadsFor(threads, trigger.query, session).map(({ id, name, project_id }) => {
      const project = projects.find((p) => p.id === project_id);
      return {
        ...row(
          `#task=${id}`,
          `Thread ${name}${project ? `, ${project.name}` : ''}`,
          <ThreadRow name={name} project={project?.name} />,
        ),
        mark: (project && projectTile(project.badge).icon) ?? <MessagesSquare />,
        group: 'Threads',
      };
    });
    const found = (fileList?.files ?? []).map((f) => {
      const folder = f.type === 'directory';
      return {
        ...row(f.path, `${folder ? 'Directory' : 'File'} ${f.path}`, <FilePath f={f} />),
        mark: <FileIcon path={f.path} folder={folder} />,
        group: 'Files',
      };
    });
    return [...named, ...found];
  }, [trigger, argument, commands, fileList, live, autopilotOffered, threads, session, projects]);
  const filesLoading = fileQuery !== null && !fileList;
  const commandsLoading = !!wantCommands && !commands && !commandsError;

  function pick(value: string) {
    if (!trigger) return;
    const thread = trigger.kind === '@' && THREAD_ADDRESS.exec(value)?.[1];
    if (thread) {
      const name = tagName(threads.threads.find((t) => t.id === thread)!.name, thread, text, tags);
      box.tag([name, thread]);
      insert(applyPick(text, trigger, `@${name}`));
      return;
    }
    if (trigger.kind === '@' && !files.includes(value) && files.length >= MAX_FILE_REFS) {
      setError(`A message references at most ${MAX_FILE_REFS} files.`);
      return;
    }
    if (trigger.kind === '@') box.setFiles((f) => (f.includes(value) ? f : [...f, value]));
    insert(applyPick(text, trigger, argument ? value : `${trigger.kind}${value}`));
  }

  function insert(next: ReturnType<typeof applyPick>) {
    box.placeCaret(next.caret);
    box.put(next.text, next.caret);
    box.textarea.current?.focus();
  }

  const close = () => setDismissed(triggerKey);

  /** The list takes its keys itself; true when a key is for it all the same. */
  function takeKey(e: KeyboardEvent): boolean {
    if (!trigger || e.key !== 'Enter' || e.shiftKey) return false;
    // An empty list (no match, a reason, still loading): Enter closes it rather than sending a half-typed token.
    if (items.length === 0) {
      if (enterInPicker(0, !!argument) !== 'close') return false;
      close();
    }
    e.preventDefault();
    // With Ctrl or Cmd too, Enter takes the marked row and sends nothing: the list itself knows only the plain key.
    if (items.length && (e.ctrlKey || e.metaKey))
      e.currentTarget.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
    return true;
  }

  /** Opens the list again that the owner closed, for the next text that asks for one. */
  const reopen = () => setDismissed(null);

  /** The text changed to `next`: a list that was closed is over once its token is. */
  function onText(next: string, nextCaret: number) {
    if (!triggerAt(next, nextCaret)) reopen();
  }

  /** The line under the picker's rows: a reason, an error; none when there is nothing to say. */
  function describePickerNote(): string | null {
    if (trigger?.kind === '/' || trigger?.kind === '$') {
      if (newTask && !argument)
        return trigger.kind === '$'
          ? 'Skills are available after the first message.'
          : 'Commands are available after the first message. /plan with a task starts the thread in Plan.';
      return commandsError;
    }
    if (trigger?.kind === '@' && fileList?.reason) return sentence(fileList.reason);
    return null;
  }

  /** What the picker says instead of rows when there are none. */
  function describePickerEmpty(): string | null {
    if (trigger?.kind === '/' || trigger?.kind === '$') {
      if (argument) return 'Type arguments, then press Enter to run.';
      if (newTask) return null;
      if (commands?.length === 0) return 'This thread has no commands.';
      return trigger.query
        ? `No command matches “/${trigger.query}”. Enter closes the list; Enter again sends it as text.`
        : null;
    }
    if (trigger?.kind === '@')
      return trigger.query ? `No file or thread matches “${trigger.query}”.` : 'No files or threads to add.';
    return null;
  }

  /** The picker's heading: the command's arguments, skills, commands or files. */
  function describePickerTitle(): string {
    if (argument) return `/${argument.command.name} arguments`;
    if (trigger?.kind === '$') return 'Skills';
    if (trigger?.kind === '/') return 'Commands';
    return 'Threads and files';
  }

  return {
    commands,
    commandsError,
    reloadCommands,
    wakeCommands,
    asideOK,
    /** The text starts as a command does, whether or not one has that name. */
    shapedCommand,
    pendingCommand,
    autopilotCommand,
    executionReason,
    /** What the settings menu needs for the execution mode, which is a command of the Task. */
    execution: {
      reason: executionReason,
      error: commandsError,
      retry: reloadCommands,
      onOpenChange: setExecutionOpen,
    },
    onText,
    takeKey,
    reopen,
    list: trigger && (
      <ChoicePopup
        data-popup=""
        size="large"
        field={box.textarea}
        anchor={box.form}
        open
        // A new Thread's field stands at the top of the page.
        side={newTask ? 'bottom' : 'top'}
        onClose={close}
        label={describePickerTitle()}
        // The commands, the skills and the files have a title each.
        title={argument ? describePickerTitle() : undefined}
        options={items}
        onTake={pick}
        loading={trigger.kind !== '@' ? commandsLoading : filesLoading}
        empty={describePickerEmpty()}
        note={describePickerNote()}
        hints={HINTS}
      />
    ),
  };
}

export type ComposerPickers = ReturnType<typeof useComposerPickers>;
export type ExecutionControl = ComposerPickers['execution'];
