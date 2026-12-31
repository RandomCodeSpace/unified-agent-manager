// A trial of the conversation as data (`?entries`): the entries of state/entries.ts in Nodaic's new Conversation, with the
// details and the actions of the present parts. Only the development build and the demo have it.
import { TurnLine } from '@nodaic/chat';
import { Conversation, type Entry } from '@nodaic/chat/next';
import { MarkdownProvider, markdown, markdownWith, type MarkdownRules } from '@nodaic/chat/markdown';
import type { ItemAction } from '@nodaic/ui';
import {
  BookOpen,
  Brain,
  Copy,
  FileDiff,
  FilePen,
  FilePlus,
  FileText,
  Files,
  FolderSearch,
  Gauge,
  GitBranch,
  GitPullRequest,
  Globe,
  Image as ImageIcon,
  ListChecks,
  ListTree,
  MessageCircleQuestion,
  MessageSquare,
  Pencil,
  Plug,
  Reply,
  RotateCcw,
  RotateCw,
  Search,
  Shield,
  ShieldQuestionMark,
  ShieldX,
  Ship,
  Signpost,
  Terminal,
  Timer,
  TriangleAlert,
  Workflow,
} from 'lucide-react';
import {
  Suspense,
  createContext,
  use,
  useEffect,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '../ApiContext';
import type { TurnReceipts } from '../api';
import { AsideChip, useTaskAsides } from '../components/AskAside';
import { CodeBlock, Markdown, SessionContext, WorkdirContext, useOpenFile } from '../components/common';
import { BodyNotice, useItemBody } from '../components/Details';
import { TurnStrip } from '../components/GitLabStrip';
import { LiveOutput } from '../components/LiveOutput';
import { PlanNotice } from '../components/Plan';
import { NoRecord, Receipts } from '../components/Receipts';
import { SubagentChip } from '../components/Subagents';
import { TaskList } from '../components/taskActions';
import { ChildCard } from '../components/transcript/childThread';
import {
  LiveDetail,
  LiveDoing,
  LiveStep,
  LiveTime,
  useLiveState,
  type LiveNow,
} from '../components/transcript/liveLine';
import { ThoughtText, UserBubble } from '../components/transcript/messages';
import { QuestionDetail } from '../components/transcript/question';
import { CallProduct, NativeEdits, ToolDetails, ToolImages, toolProgress } from '../components/transcript/tools';
import { TurnFacts } from '../components/transcript/turnFacts';
import type { Transcript } from '../components/Transcript';
import { UamMark } from '../components/ui/uam';
import { codeFile, taskFile } from '../lib/filePaths';
import { GrowingTexts } from '../lib/growing';
import { askReceipts } from '../lib/receipts';
import { openCall } from '../lib/turnState';
import { lazyAgain } from '../lib/lazyAgain';
import { textId } from '../state/pageStore';
import {
  SHOW_FILES,
  SHOW_WHOLE,
  conversationEntries,
  type AppEntry,
  type ConversationEntry,
  type Entries,
} from '../state/entries';
import type { EntryIcon, EntrySource, Icons } from '../state/entryNews';

const ICONS: Record<EntryIcon, ComponentType<{ className?: string }>> = {
  thought: Brain,
  skill: BookOpen,
  read: FileText,
  image: ImageIcon,
  search: Search,
  find: FolderSearch,
  fetch: Globe,
  tool: Plug,
  edit: FilePen,
  create: FilePlus,
  files: Files,
  intent: Signpost,
  command: Terminal,
  question: MessageCircleQuestion,
  subagent: Workflow,
  allowed: ShieldQuestionMark,
  denied: ShieldX,
  lapsed: Shield,
  message: MessageSquare,
  reply: Reply,
  warning: TriangleAlert,
  check: ListChecks,
  uam: (props) => <UamMark mono {...props} />,
  again: RotateCw,
  budget: Gauge,
  ship: Ship,
  spec: ListTree,
  request: GitPullRequest,
  cache: Timer,
};
/** An icon that is not of Nodaic has no size in its lines. */
const icons = Object.fromEntries(
  Object.entries(ICONS).map(([name, Icon]) => [name, <Icon key={name} className="size-3.5 shrink-0" />]),
) as Icons;

const userFormat = markdownWith({ lineBreaks: true });
const DiagramCard = lazyAgain(() => import('../components/Diagram').then((m) => ({ default: m.DiagramCard })));
const blocks: MarkdownRules['blocks'] = {
  mermaid: ({ text, language, growing }) => (
    <Suspense fallback={<CodeBlock language={language} code={text} />}>
      <DiagramCard source={text} ready={!growing} />
    </Suspense>
  ),
};
const NONE: ReadonlyMap<string, never> = new Map<string, never>();

/** What the entry with this name was made of, for the content that it opens. */
const SourceOf = createContext<Entries['source']>(() => undefined);

function Detail({ id }: Readonly<{ id: string }>) {
  const source = use(SourceOf)(id);
  return source && <DetailOf source={source} />;
}
function DetailOf({ source }: Readonly<{ source: EntrySource }>): ReactNode {
  const sessionId = use(SessionContext) ?? '';
  switch (source.kind) {
    case 'thought':
    case 'call':
      return <ItemDetail source={source} />;
    case 'asked':
      return <QuestionDetail asked={source.asked} />;
    case 'words':
      return source.code ? <CodeBlock title={source.code} code={source.text} /> : <Markdown uam text={source.text} />;
    case 'thread':
      return <ChildCard thread={source.thread} />;
    case 'agent':
      return <SubagentChip subagents={[source.agent]} calls={1} reply={source.agent.id} />;
    case 'turn':
    case 'part': {
      const view = source.kind === 'turn' ? source.views.at(-1)! : source.view;
      const { summary, turn, steps, working, gitlab } = view;
      const timing = source.kind === 'turn' ? source.block.timing : turn.timing;
      return (
        <div className="flex flex-col gap-2 text-caption text-muted">
          {source.kind === 'turn' && source.ending?.detail && <p>{source.ending.detail}</p>}
          <TurnFacts
            summary={summary}
            timing={working ? undefined : timing}
            at={working ? undefined : (turn.timing?.ended_at ?? turn.end?.at)}
            entries={turn.entries}
            agent={!!steps.agent}
          />
          <div className="flex flex-wrap items-center gap-1 empty:hidden">
            {turn.spawned.length > 0 && (
              <SubagentChip subagents={turn.spawned} calls={turn.calls ?? turn.spawned.length} reply={turn.key} />
            )}
            {gitlab && <TurnStrip items={gitlab} />}
            {turn.end && <AsideChip task={sessionId} turn={turn.end.turn} sep={false} />}
          </div>
          <Claims reply={turn.lastReply?.id} />
        </div>
      );
    }
    default:
      return null;
  }
}
const ClaimsOf = createContext<ReadonlyMap<string, TurnReceipts>>(NONE);
function Claims({ reply = '' }: Readonly<{ reply?: string }>) {
  const claims = use(ClaimsOf).get(reply);
  return (
    claims && (
      <>
        <Receipts stamps={claims.contradicted} />
        {claims.unrecorded.length > 0 && <NoRecord stamps={claims.unrecorded} />}
      </>
    )
  );
}

/** The body of a call or of a thought. It is read when the entry opens. */
function ItemDetail({ source }: Readonly<{ source: Extract<EntrySource, { kind: 'call' | 'thought' }> }>) {
  const { item } = source;
  const sessionId = use(SessionContext);
  const { item: full, body, attach, retry } = useItemBody(item, true);
  const running = source.kind === 'call' && source.live && openCall(item.tool?.status);
  return (
    <div ref={attach} className="flex flex-col gap-2">
      <BodyNotice body={body} retry={retry} />
      {source.kind === 'thought' ? (
        full && <ThoughtText item={full} own={!!body} streaming={source.streaming} />
      ) : (
        <>
          {running && !!item.tool?.tail?.length && <LiveOutput lines={item.tool.tail.slice(-1)} />}
          {running && toolProgress(item.tool)}
          {item.tool?.edit_event_id && <NativeEdits item={item} />}
          {(item.images?.length || item.images_note) && <ToolImages item={item} sessionId={sessionId} />}
          {full && <ToolDetails item={full} />}
        </>
      )}
    </div>
  );
}

function own({ what, item }: AppEntry): ReactElement {
  return <Own what={what} item={item} />;
}
function Own({ what, item }: Readonly<Pick<AppEntry, 'what' | 'item'>>) {
  const sessionId = use(SessionContext);
  if (what === 'message') return <UserBubble item={item} sessionId={sessionId} />;
  if (what === 'plan') return <PlanNotice item={item} sessionId={sessionId} />;
  return <CallProduct item={item} sessionId={sessionId} />;
}

/** The live line of the running turn, over the message field. It opens the steps above it. */
function RunningLine({ open, onOpenChange }: Readonly<{ open: boolean; onOpenChange: (open: boolean) => void }>) {
  const state = useLiveState();
  return (
    <TurnLine
      data-live-line=""
      {...state}
      doing={<LiveDoing />}
      time={<LiveTime />}
      pressLabel={`${open ? 'Hide' : 'Show'} the steps so far`}
      open={open}
      onOpenChange={onOpenChange}
      detailPlace="elsewhere"
    >
      {state.state === 'waiting' && <LiveDetail />}
    </TurnLine>
  );
}

const reads = (text: string | undefined): Pick<ItemAction, 'copies' | 'off'> =>
  text ? { copies: text } : { off: 'There is nothing to copy.' };

type Props = ComponentProps<typeof Transcript> & { step: LiveNow | null; place: HTMLElement; dock: ReactNode } & Pick<
    ComponentProps<typeof Conversation>,
    'older' | 'newer'
  >;

type OpenFile = ReturnType<typeof useOpenFile>;
/** The rules of each Thread are one object for the life of the page: with a new one, all blocks of its texts are made again. */
const rulesOf = new Map<string, { file: { now: OpenFile }; rules: MarkdownRules }>();

/** The rules of the Markdown of a Thread: files of its folder open in the preview. */
function threadRules(sessionId: string, workdir: string, now: OpenFile) {
  const held = rulesOf.get(sessionId);
  if (held) return held.rules;
  const file = { now };
  const link = (named: { path: string; hash: string } | null, label?: string) =>
    named
      ? {
          kind: 'file' as const,
          label: label ?? named.path.split('/').pop(),
          onOpen: () => file.now.open?.(named.path, document.body, named.hash),
        }
      : undefined;
  const rules: MarkdownRules = {
    code: (words) => link(codeFile(words, workdir, true)),
    link: (address, words) => (/^[a-z]+:/i.test(address) ? undefined : link(taskFile(address, workdir), words)),
    image: (address) => {
      const named = taskFile(address, workdir);
      return named ? file.now.url(named.path) : undefined;
    },
    blocks,
  };
  rulesOf.set(sessionId, { file, rules });
  return rules;
}
/** A press on a file opens it with the parts of the page as it is now. */
function openWith(sessionId: string, now: OpenFile) {
  rulesOf.get(sessionId)!.file.now = now;
}

export function EntriesTrial(props: Readonly<Props>) {
  return (
    <SessionContext value={props.sessionId}>
      <WorkdirContext value={props.workdir}>
        <Trial key={props.sessionId} {...props} />
      </WorkdirContext>
    </SessionContext>
  );
}

function Trial({ step, place, dock, items, older, newer, ...given }: Readonly<Props>) {
  const {
    sessionId,
    workdir,
    working,
    onOpenChanges,
    changedLine = true,
    onBranch,
    onRewind,
    onEdit,
    editBlocked,
  } = given;
  const api = useApi();
  const texts = use(GrowingTexts);
  const { sessions } = use(TaskList);
  const { kept } = useTaskAsides(sessionId);
  const asides = new Map(
    kept.flatMap(({ turn }) => (turn ? [[turn, kept.filter((one) => one.turn === turn).length] as const] : [])),
  );
  const openFile = useOpenFile();
  const [rules] = useState(() => threadRules(sessionId, workdir, openFile));
  useEffect(() => openWith(sessionId, openFile));
  const [entriesOf] = useState(conversationEntries);
  const [atEnd, setAtEnd] = useState(true);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [whole, setWhole] = useState<ReadonlyMap<string, string>>(NONE);
  const [claims, setClaims] = useState<ReadonlyMap<string, TurnReceipts>>(NONE);
  const [fixed] = useState(() => ({
    icons,
    replyActions: { active: true, generation: '' },
    textOf: texts ? (item: { id: string; agent_id?: string }) => texts.of(textId(item.id, item.agent_id)) : undefined,
    fileUrl: (id: string) => api.attachmentUrl(sessionId, id),
  }));
  const { entries, running, source } = entriesOf(items, {
    ...given,
    ...fixed,
    sessions,
    changedLine,
    atEnd,
    whole,
    claims,
    asides,
  });

  const replies = entries.flatMap((entry) => {
    const of = entry.kind === 'turn' ? source(entry.id) : undefined;
    return of?.kind === 'turn' ? of.views.flatMap(({ turn }) => (turn.end && turn.lastReply?.id) || []) : [];
  });
  const unread = replies.filter((id) => !claims.has(id)).join('\n');
  useEffect(() => {
    if (!unread) return;
    let current = true;
    const ids = unread.split('\n');
    void Promise.all(ids.map((id) => askReceipts(api, sessionId, id))).then((all) => {
      if (!current) return;
      setClaims((now) => {
        const next = new Map(now);
        ids.forEach((id, i) => next.set(id, all[i] ?? { contradicted: [], unrecorded: [] }));
        return next;
      });
    });
    return () => {
      current = false;
    };
  }, [api, sessionId, unread]);

  const onAction = (action: string, entry: Entry) => {
    const of = source(entry.id);
    const id = entry.id.replace(/^whole:/, '');
    if (action === SHOW_WHOLE || action === 'showAll')
      void api.itemBody(sessionId, id, '').then(({ item }) => setWhole((now) => new Map(now).set(id, item.text ?? '')));
    if (of?.kind === 'turn') {
      const { edits, turn } = of.said;
      if (action === SHOW_FILES) edits?.onOpen?.({ files: edits.files, latest: edits.latest });
      if (action === 'branch' && turn.end) onBranch?.(turn.end.userItemId, null);
      if (action === 'rewind' && turn.end) onRewind?.(turn.end.userItemId, null);
    }
    if (action === 'edit') onEdit?.(id, null);
    if (of?.kind === 'message' && of.item.attachments?.some((file) => file.id === action))
      window.open(api.attachmentUrl(sessionId, action), '_blank', 'noopener');
  };
  const actions = (entry: Entry): ItemAction[] => {
    const of = source(entry.id);
    switch (of?.kind) {
      case 'message':
        return [
          { value: 'copy', label: 'Copy message', icon: <Copy />, ...reads(of.item.text) },
          { value: 'edit', label: 'Edit message', icon: <Pencil />, off: editBlocked || undefined },
        ];
      case 'turn': {
        const { end, lastReply } = of.said.turn;
        return [
          ...(end && lastReply?.text
            ? [{ value: 'copy', label: 'Copy message', icon: <Copy />, copies: lastReply.text }]
            : []),
          ...(of.said.edits && onOpenChanges
            ? [{ value: SHOW_FILES, label: 'Show these files in Changes', icon: <FileDiff /> }]
            : []),
          ...(end?.userItemId && onBranch ? [{ value: 'branch', label: 'Branch from here', icon: <GitBranch /> }] : []),
          ...(end?.userItemId && onRewind
            ? [{ value: 'rewind', label: 'Rewind to before this prompt…', icon: <RotateCcw /> }]
            : []),
        ];
      }
      case 'call':
        return [
          { value: 'input', label: 'Copy input', ...reads(of.item.tool?.input) },
          { value: 'output', label: 'Copy output', ...reads(of.item.tool?.output) },
        ];
      default:
        return [];
    }
  };

  const list = {
    width: 'full',
    format: markdown,
    detail: (entry: Entry) => <Detail id={entry.id} />,
    actions,
    onAction,
  } as const;
  return (
    <SourceOf value={source}>
      <ClaimsOf value={claims}>
        <MarkdownProvider rules={rules}>
          <div role="log" aria-live="off" className="flex min-h-0 flex-1 flex-col">
            <Conversation<ConversationEntry>
              {...list}
              label="Conversation"
              entries={entries}
              userFormat={userFormat}
              own={own}
              onAtEndChange={setAtEnd}
              memory={`entries:${sessionId}`}
              older={older}
              newer={newer}
              dock={dock}
            />
          </div>
          {step && working && (
            <LiveStep now={step} place={place}>
              {createPortal(
                <>
                  {stepsOpen && running && (
                    <div className="flex h-80 max-h-[40dvh] flex-col">
                      <Conversation<Entry> {...list} label="Steps so far" entries={running.steps()} />
                    </div>
                  )}
                  <RunningLine open={stepsOpen} onOpenChange={setStepsOpen} />
                </>,
                place,
              )}
            </LiveStep>
          )}
        </MarkdownProvider>
      </ClaimsOf>
    </SourceOf>
  );
}
