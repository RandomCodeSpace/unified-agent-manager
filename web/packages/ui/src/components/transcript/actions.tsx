// What the owner can do with an entry or a step of the conversation. It is asked for when somebody opens its menu.
import type { StepEntry } from '@nodaic/chat/next';
import { toast, type ItemAction } from '@nodaic/ui';
import { ArrowUpRight, Copy, ExternalLink, FileDiff, FileText, GitBranch, Pencil, RotateCcw } from 'lucide-react';
import { useContext } from 'react';
import { describeError, type Item, type TurnTiming } from '../../api';
import { copyText } from '../../lib/clipboard';
import { nameTails, tailOf } from '../../lib/filePaths';
import { filesOf, namedFile } from '../../lib/fileReferences';
import { CUT } from '../../lib/heldText';
import { readableInput, toolKind } from '../../lib/transcript';
import type { BranchReply } from '../../lib/transcript/turns';
import { SHOW_FILES, blockFiles, changesOf, type ConversationEntry } from '../../state/entries';
import type { EntrySource } from '../../state/entryNews';
import { WorkdirContext, useOpenFile } from '../common';
import { useBodyRead } from '../Details';
import { useActions } from '../Subagents';
import { useTaskActions } from '../taskActions';

type Entry = ConversationEntry | StepEntry;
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
const wordsActions = ({ thread, agent, url, text }: Extract<EntrySource, { kind: 'words' }>): ItemAction[] => [
  ...(thread
    ? [{ value: 'thread', label: 'Open the thread', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
    : []),
  ...(agent
    ? [{ value: 'agent', label: 'Open the subagent', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
    : []),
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
  elementOf: (id: string, part?: string) => HTMLElement | null;
  /** Opens the changes that the turn's record has. */
  onTurnChanges: (of: TurnTiming, id: string) => void;
}) {
  const read = useBodyRead();
  const { open: openFile } = useOpenFile();
  const show = useActions()?.show;
  const { select } = useTaskActions();
  const workdir = useContext(WorkdirContext) ?? '';

  /** Copies what the page has not: it reads the item first. */
  const copyOf = async (item: Item, of: (whole: Item) => string | undefined) => {
    try {
      const text = of((await read?.(item)) ?? item) ?? '';
      // The service answers with the shortened copy when it cannot read the record.
      if (text.endsWith(CUT)) throw new Error('The full message could not be read.');
      if (!(await copyText(text))) throw new Error('The browser did not permit the copy.');
      toast({ title: 'Copied' });
    } catch (fault) {
      if (!(fault instanceof DOMException && fault.name === 'AbortError')) toast({ title: describeError(fault) });
    }
  };
  /** An action that copies: at once what the page has, else what it reads. */
  const copies = (item: Item, value: string, label: string, text: string | undefined, there: boolean): ItemAction => ({
    value,
    label,
    icon: <Copy />,
    ...(there ? (text && !item.clipped ? { copies: text } : {}) : { off: NOTHING }),
  });

  const actionsOf = (entry: Entry): ItemAction[] => {
    const of = source(entry.id);
    switch (of?.kind) {
      case 'message': {
        const { item } = of;
        return [
          { ...copies(item, 'copy', 'Copy message', item.text, !!item.text), inRow: true } as ItemAction,
          ...(onEdit && item.id.length <= 256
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
        if (!end) return head;
        // The changes that its own record has.
        const own = changesOf(changed) && changed === end.timing;
        return [
          ...head,
          ...(lastReply?.text
            ? [{ ...copies(lastReply, 'copy', 'Copy message', lastReply.text, true), inRow: true } as ItemAction]
            : []),
          ...(own
            ? [{ value: 'changes', label: "This turn's changes", icon: <FileDiff />, movesFocus: true, group: true }]
            : []),
          // The files in the line of a block open by themselves; in the step of one turn they are only words.
          ...((own || of.kind === 'part') && edits?.onOpen
            ? [{ value: 'edits', label: 'Show these files in Changes', icon: <FileDiff />, movesFocus: true }]
            : []),
          ...(end.userItemId && onBranch
            ? [{ value: 'branch', label: 'Branch from here', icon: <GitBranch />, movesFocus: true }]
            : []),
          ...(end.userItemId && onRewind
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
      case 'thought':
        return [copies(of.item, 'copy', 'Copy thinking', of.item.partial ? undefined : of.item.text, true)];
      case 'words':
        return wordsActions(of);
      default:
        return [];
    }
  };

  /** Nodaic opens the menu of each step and of each turn: one without actions of its own copies its words. */
  const actions = (entry: Entry): ItemAction[] => {
    const all = actionsOf(entry);
    if (all.length || (entry.kind !== 'step' && entry.kind !== 'turn')) return all;
    const words = entry.kind === 'step' && [entry.action, entry.subject, entry.result].filter(Boolean).join(' ');
    return [{ value: 'copy', label: 'Copy text', icon: <Copy />, ...(words ? { copies: words } : { off: NOTHING }) }];
  };

  const openOf = ({ thread, agent }: Extract<EntrySource, { kind: 'words' }>, action: string) => {
    if (action === 'thread' && thread) select(thread);
    if (action === 'agent' && agent) show?.(agent);
  };
  const onAction = (action: string, entry: Entry) => {
    const { id } = entry;
    const of = source(id);
    if (action === 'subject') {
      if (of?.kind === 'agent') show?.(of.agent.id);
      const file = of?.kind === 'call' && namedFile(of.item, workdir);
      if (file) openFile?.(file, elementOf(id, 'subject') ?? undefined);
      return;
    }
    switch (of?.kind) {
      case 'message':
        if (action === 'copy') void copyOf(of.item, (item) => item.text);
        if (action === 'edit') onEdit?.(id, elementOf(id));
        return;
      case 'turn':
      case 'part': {
        const { end, lastReply, edits, changed } = turnOf(of);
        const openEdits = () => edits?.onOpen?.({ files: edits.files, latest: edits.latest });
        if (action === SHOW_FILES)
          if (changed && changesOf(changed)?.status === 'available') onTurnChanges(changed, id);
          else openEdits();
        if (action === 'changes' && changed) onTurnChanges(changed, id);
        if (action === 'edits') openEdits();
        if (action === 'copy' && lastReply) void copyOf(lastReply, (item) => item.text);
        if (action === 'branch' && end) onBranch?.(end.userItemId, elementOf(id));
        if (action === 'rewind' && end) onRewind?.(end.userItemId, elementOf(id));
        if (of.kind === 'part' && of.head?.kind === 'words') openOf(of.head, action);
        return;
      }
      case 'call':
        if (action.startsWith('file:')) openFile?.(action.slice('file:'.length), elementOf(id) ?? undefined);
        if (action === 'input')
          void copyOf(of.item, ({ tool }) => tool && readableInput(tool.name, tool.input ?? '').text);
        if (action === 'output') void copyOf(of.item, ({ tool }) => tool?.output);
        return;
      case 'thought':
        if (action === 'copy') void copyOf(of.item, (item) => item.text);
        return;
      case 'words':
        openOf(of, action);
    }
  };
  return { actions, onAction };
}
