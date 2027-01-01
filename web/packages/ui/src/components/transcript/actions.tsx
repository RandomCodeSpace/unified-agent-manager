// What the owner can do with an entry or a step of the conversation. It is asked for when somebody opens its menu.
import type { InnerEntry } from '@nodaic/chat/next';
import type { ItemAction } from '@nodaic/ui';
import { ArrowUpRight, Copy, ExternalLink, FileDiff, FileText, GitBranch, Pencil, RotateCcw } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { describeError, type Item, type TurnTiming } from '../../api';
import { copyText } from '../../lib/clipboard';
import { nameTails, tailOf } from '../../lib/filePaths';
import { filesOf, namedFile } from '../../lib/fileReferences';
import { CUT } from '../../lib/heldText';
import { isRealUserTurn } from '../../lib/turnState';
import { agentIdOf } from '../../lib/transcript/timeline';
import { readableInput, toolKind } from '../../lib/transcript';
import type { BranchReply } from '../../lib/transcript/turns';
import { SHOW_FILES, blockFiles, changesOf, type ConversationEntry } from '../../state/entries';
import type { EntrySource } from '../../state/entryNews';
import { WorkdirContext, useOpenFile } from '../common';
import { NoticeLine } from '../app/PageNotices';
import { useBodyRead } from '../Details';
import { useActions } from '../Subagents';
import { useTaskActions } from '../taskActions';

type Entry = ConversationEntry | InnerEntry;
const NOTHING = 'There is nothing to copy.';

export interface OwnerActions {
  /** Branch the exact owner message at the final reply's stable foot. */
  onBranch?: BranchReply;
  /** Rewind to before the exact owner message of a finished reply. */
  onRewind?: BranchReply;
  /** Edit an owner message in the composer, to rewind and send the edit: the Edit on every message of the owner's. */
  onEdit?: BranchReply;
  /** Why no message can be edited now ('' when one can): Edit stays on each message, dimmed, and says this. */
  editBlocked?: string;
}

/** The turn whose menu this is, and the files that its line tells of: of the line of a block, or of one turn in its steps. */
function turnOf(of: Extract<EntrySource, { kind: 'turn' | 'part' }>) {
  const { turn } = of.kind === 'turn' ? of.said : of.view;
  const files =
    of.kind === 'turn' ? blockFiles(of.block, of.views) : blockFiles({ turns: [of.view.turn], away: [] }, [of.view]);
  return { ...turn, ...files };
}

/** What came from another agent opens it, and what somebody wrote can be copied. */
const wordsActions = ({ thread, agent, url, text, file }: Extract<EntrySource, { kind: 'words' }>): ItemAction[] => [
  ...(thread
    ? [{ value: 'thread', label: 'Open the thread', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
    : []),
  ...(agent
    ? [{ value: 'agent', label: 'Open the subagent', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
    : []),
  ...(file ? [{ value: 'subject', label: 'Open the file', icon: <FileText />, movesFocus: true }] : []),
  ...(url ? [{ value: 'url', label: 'Open in GitLab', icon: <ExternalLink />, inRow: true, href: url }] : []),
  ...(text ? [{ value: 'text', label: 'Copy text', icon: <Copy />, copies: text }] : []),
];

/**
 * The actions of each entry, and what a press on one of them does. `elementOf` finds an entry in the page: what a press
 * opens stands at it, and gives it the focus back.
 */
export function useEntryActions({
  source,
  elementOf,
  onBranch,
  onRewind,
  onEdit,
  editBlocked = '',
  onTurnChanges,
}: OwnerActions & {
  source: (id: string) => EntrySource | undefined;
  elementOf: (id: string) => HTMLElement | null;
  /** Opens the changes that the turn's record has. */
  onTurnChanges: (of: TurnTiming, anchor: HTMLElement | null) => void;
}) {
  const read = useBodyRead();
  const { open: openFile } = useOpenFile();
  const show = useActions()?.show;
  const { select } = useTaskActions();
  const workdir = useContext(WorkdirContext) ?? '';

  // Nodaic confirms copies from the page. UAM confirms a copy that first needed a read.
  const [copy, setCopy] = useState<{ tone: 'neutral' | 'danger'; text: string }>();
  useEffect(() => {
    if (copy?.tone !== 'neutral') return;
    const timer = window.setTimeout(() => setCopy(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [copy]);
  const copyNotice = copy && <NoticeLine line={{ ...copy, onClose: () => setCopy(undefined) }} />;

  /** Copies what the page has not: it reads the item first. */
  const copyOf = async (item: Item, of: (whole: Item) => string | undefined) => {
    try {
      const text = of((await read?.(item)) ?? item) ?? '';
      // The service answers with the shortened copy when it cannot read the record.
      if (text.endsWith(CUT)) throw new Error('The full message could not be read.');
      if (!(await copyText(text))) throw new Error('The browser did not permit the copy.');
      setCopy({ tone: 'neutral', text: 'Copied' });
    } catch (fault) {
      if (!(fault instanceof DOMException && fault.name === 'AbortError'))
        setCopy({ tone: 'danger', text: describeError(fault) });
    }
  };
  /** An action that copies: at once what the page has, else what it reads. */
  const copies = (
    item: Item,
    value: string,
    label: string,
    text: string | (() => string) | undefined,
    there: boolean,
  ): ItemAction => ({
    value,
    label,
    icon: <Copy />,
    ...(there ? (text && !item.clipped ? { copies: text } : {}) : { off: NOTHING }),
  });

  const actions = (entry: Entry): ItemAction[] => {
    const of = source(entry.id);
    switch (of?.kind) {
      case 'message': {
        const { item } = of;
        return [
          { ...copies(item, 'copy', 'Copy message', item.text, !!item.text), inRow: true } as ItemAction,
          ...(onEdit && entry.kind === 'user' && isRealUserTurn(item) && item.id.length <= 256
            ? [
                {
                  value: 'edit',
                  label: 'Edit message',
                  icon: <Pencil />,
                  inRow: true,
                  movesFocus: true,
                  off: editBlocked || undefined,
                },
              ]
            : []),
        ];
      }
      case 'turn':
      case 'part': {
        const { end, lastReply, edits, changed } = turnOf(of);
        const head = of.kind === 'part' && of.head?.kind === 'words' ? wordsActions(of.head) : [];
        // The changes that its own record has.
        const own = changesOf(changed);
        return [
          ...head,
          ...(lastReply?.text
            ? [{ ...copies(lastReply, 'copy', 'Copy message', lastReply.text, true), inRow: true } as ItemAction]
            : []),
          ...(own
            ? [{ value: 'changes', label: "This turn's changes", icon: <FileDiff />, movesFocus: true, group: true }]
            : []),
          // The files in the line of a block open by themselves; in the step of one turn they are only words.
          ...(edits?.onOpen
            ? [{ value: 'edits', label: 'Show these files in Changes', icon: <FileDiff />, movesFocus: true }]
            : []),
          ...(end?.userItemId && onBranch
            ? [{ value: 'branch', label: 'Branch from here', icon: <GitBranch />, movesFocus: true }]
            : []),
          ...(end?.userItemId && onRewind
            ? [{ value: 'rewind', label: 'Rewind to before this prompt…', icon: <RotateCcw />, movesFocus: true }]
            : []),
        ];
      }
      case 'call': {
        const { item } = of;
        const t = item.tool;
        const files = openFile ? filesOf(item, workdir) : [];
        const tails = nameTails(files);
        const input = t?.input && readableInput(t.name, t.input).text;
        return [
          ...files.map((path) => ({
            value: `file:${path}`,
            label: `Open ${tailOf(tails, path) ?? (path.split('/').pop() || path)}`,
            icon: <FileText />,
            movesFocus: true,
          })),
          {
            ...copies(
              item,
              'input',
              toolKind(t?.name ?? '') === 'command' ? 'Copy command' : 'Copy input',
              input || undefined,
              !!t?.input || !!t?.has_input,
            ),
            group: true,
          } as ItemAction,
          copies(item, 'output', 'Copy output', t?.output, !!t?.output || !!t?.has_output),
        ];
      }
      case 'reply': {
        const live = entry.kind === 'answer' && typeof entry.text !== 'string' ? entry.text : null;
        return [copies(of.item, 'copy', 'Copy message', live ? live.read : of.item.text, !!live || !!of.item.text)];
      }
      case 'thought':
        return [copies(of.item, 'copy', 'Copy thinking', of.item.partial ? undefined : of.item.text, true)];
      case 'words':
        return wordsActions(of);
      case 'asked':
        if (entry.kind === 'asked')
          return [
            ...wordsActions({ kind: 'words', text: '', agent: of.agent }),
            {
              value: 'copy',
              label: 'Copy text',
              icon: <Copy />,
              copies: [entry.question, entry.answer].join('\n'),
            },
          ];
        return [];
      default:
        if (entry.kind === 'line') return [{ value: 'copy', label: 'Copy text', icon: <Copy />, copies: entry.text }];
        return [];
    }
  };

  const openOf = ({ thread, agent }: Extract<EntrySource, { kind: 'words' }>, action: string) => {
    if (action === 'thread' && thread) select(thread);
    if (action === 'agent' && agent) show?.(agent);
  };
  const onAction = (action: string, entry: Entry, from: HTMLElement | null) => {
    const { id } = entry;
    const of = source(id);
    const target = from ?? elementOf(id);
    if (action === 'subject') {
      if (of?.kind === 'agent') return show?.(of.agent.id);
      const agent = of?.kind === 'call' && agentIdOf(of.item.tool);
      if (agent) return show?.(agent);
      const file = of?.kind === 'words' ? of.file : of?.kind === 'call' && namedFile(of.item, workdir);
      if (file) openFile?.(file, target ?? undefined);
      return;
    }
    switch (of?.kind) {
      case 'message':
        if (action === 'copy') void copyOf(of.item, (item) => item.text);
        if (action === 'edit' && entry.kind === 'user' && isRealUserTurn(of.item)) onEdit?.(id, target);
        return;
      case 'turn':
      case 'part': {
        const { end, lastReply, edits, changed } = turnOf(of);
        const openEdits = () => edits?.onOpen?.({ files: edits.files, latest: edits.latest });
        if (action === SHOW_FILES)
          if (changed && changesOf(changed)?.status === 'available') onTurnChanges(changed, target);
          else openEdits();
        if (action === 'changes' && changed) onTurnChanges(changed, target);
        if (action === 'edits') openEdits();
        if (action === 'copy' && lastReply) void copyOf(lastReply, (item) => item.text);
        if (end && (action === 'branch' || action === 'rewind')) {
          // The menu goes away. The button of its turn is still there when the person cancels.
          const button = elementOf(id)?.querySelector('button') ?? target;
          const ask = action === 'branch' ? onBranch : onRewind;
          ask?.(end.userItemId, button);
        }
        if (of.kind === 'part' && of.head?.kind === 'words') openOf(of.head, action);
        return;
      }
      case 'call':
        if (action.startsWith('file:')) openFile?.(action.slice('file:'.length), target ?? undefined);
        if (action === 'input')
          void copyOf(of.item, ({ tool }) => tool && readableInput(tool.name, tool.input ?? '').text);
        if (action === 'output') void copyOf(of.item, ({ tool }) => tool?.output);
        return;
      case 'reply':
      case 'thought':
        if (action === 'copy') void copyOf(of.item, (item) => item.text);
        return;
      case 'asked':
        if (action === 'agent' && of.agent) show?.(of.agent);
        return;
      case 'words':
        openOf(of, action);
    }
  };
  return { actions, onAction, copyNotice };
}
