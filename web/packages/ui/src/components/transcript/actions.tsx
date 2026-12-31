// What the owner can do with an entry or a step of the conversation. It is asked for when somebody opens its menu.
import type { StepEntry } from '@nodaic/chat/next';
import { toast, type ItemAction } from '@nodaic/ui';
import { ArrowUpRight, Copy, ExternalLink, FileDiff, FileText, GitBranch, Pencil, RotateCcw } from 'lucide-react';
import { useContext } from 'react';
import { describeError, type Item } from '../../api';
import { copyText } from '../../lib/clipboard';
import { nameTails, tailOf } from '../../lib/filePaths';
import { filesOf, namedFile } from '../../lib/fileReferences';
import { CUT } from '../../lib/heldText';
import { readableInput, toolKind } from '../../lib/transcript';
import type { BranchReply } from '../../lib/transcript/turns';
import { SHOW_FILES, blockFiles, type ConversationEntry } from '../../state/entries';
import type { EntrySource } from '../../state/entryNews';
import { WorkdirContext, useOpenFile } from '../common';
import { useBodyRead } from '../Details';
import { useActions } from '../Subagents';
import { useTaskActions } from '../taskActions';

type Entry = ConversationEntry | StepEntry;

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

/** The changes of a turn that its own record has, when that is the turn whose menu this is. */
const ownChanges = ({ block, views, said }: Extract<EntrySource, { kind: 'turn' }>) => {
  const { changed } = blockFiles(block, views);
  return changed?.changes && changed === said.turn.end?.timing ? changed : undefined;
};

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
  onTurnChanges: (of: Extract<EntrySource, { kind: 'turn' }>, id: string) => void;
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
      await copyText(text);
    } catch (fault) {
      if (!(fault instanceof DOMException && fault.name === 'AbortError')) toast({ title: describeError(fault) });
    }
  };
  /** An action that copies: at once what the page has, else what it reads. */
  const copies = (item: Item, value: string, label: string, text: string | undefined, there: boolean): ItemAction => ({
    value,
    label,
    icon: <Copy />,
    ...(there ? (text && !item.clipped ? { copies: text } : {}) : { off: 'There is nothing to copy.' }),
  });

  const actions = (entry: Entry): ItemAction[] => {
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
      case 'turn': {
        const { end, lastReply } = of.said.turn;
        if (!end) return [];
        const own = ownChanges(of);
        const { edits } = blockFiles(of.block, of.views);
        return [
          ...(lastReply?.text
            ? [{ ...copies(lastReply, 'copy', 'Copy message', lastReply.text, true), inRow: true } as ItemAction]
            : []),
          ...(own
            ? [{ value: 'changes', label: "This turn's changes", icon: <FileDiff />, movesFocus: true, group: true }]
            : []),
          ...(own && edits?.onOpen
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
        return [
          ...(of.thread
            ? [{ value: 'thread', label: 'Open the thread', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
            : []),
          ...(of.agent
            ? [{ value: 'agent', label: 'Open the subagent', icon: <ArrowUpRight />, inRow: true, movesFocus: true }]
            : []),
          ...(of.url
            ? [{ value: 'url', label: 'Open in GitLab', icon: <ExternalLink />, inRow: true, href: of.url }]
            : []),
          ...(of.text ? [{ value: 'copy', label: 'Copy text', icon: <Copy />, copies: of.text }] : []),
        ];
      default:
        return [];
    }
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
      case 'turn': {
        const { edits, changed } = blockFiles(of.block, of.views);
        const { end, lastReply } = of.said.turn;
        const openEdits = () => edits?.onOpen?.({ files: edits.files, latest: edits.latest });
        if (action === SHOW_FILES)
          if (changed?.changes?.status === 'available') onTurnChanges(of, id);
          else openEdits();
        if (action === 'changes') onTurnChanges(of, id);
        if (action === 'edits') openEdits();
        if (action === 'copy' && lastReply) void copyOf(lastReply, (item) => item.text);
        if (action === 'branch' && end) onBranch?.(end.userItemId, elementOf(id));
        if (action === 'rewind' && end) onRewind?.(end.userItemId, elementOf(id));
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
        if (action === 'thread' && of.thread) select(of.thread);
        if (action === 'agent' && of.agent) show?.(of.agent);
    }
  };
  return { actions, onAction };
}
