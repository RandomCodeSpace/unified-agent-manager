// The conversation of a Thread or of a subagent. state/entries.ts makes its entries from the items, Nodaic draws them, and
// here is what UAM adds: the content that an entry opens, what a press does, and the parts that stand over the conversation.
import {
  Conversation,
  type ConversationControl,
  type ConversationProps as Drawn,
  type InnerEntry,
  type ConversationRail,
  type ActionPlace,
  type HistoryReason,
} from '@nodaic/chat/next';
import { markdown } from '@nodaic/chat/markdown';
import {
  Suspense,
  createContext,
  use,
  useContext,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '../ApiContext';
import type { Item, TurnTiming } from '../api';
import { cn } from '../lib/cn';
import { GrowingTexts } from '../lib/growing';
import { CUT } from '../lib/heldText';
import { lazyAgain } from '../lib/lazyAgain';
import { TempRootContext } from '../lib/previewContext';
import { onReferencePick } from '../lib/replyReferences';
import type { Conversation as Facts } from '../lib/transcript/conversation';
import {
  SHOW_ASIDES,
  SHOW_WHOLE,
  conversationEntries,
  type ConversationEntry,
  type EntryFacts,
  type Whole,
} from '../state/entries';
import { itemAt, placeOfEnd, placeOfItem, placeOfReply } from '../state/entryPlaces';
import { textId } from '../state/pageStore';
import { useAsideCounts } from './AskAside';
import { useOpenAttachment } from './Attachments';
import { Loading, SessionContext, WorkdirContext } from './common';
import { separatePictures } from './common/rules';
import { useStableHandlers } from './composer/stable';
import { useBodyRead } from './Details';
import { GitLabItemsContext } from './GitLabStrip';
import { useReceipts } from './Receipts';
import { useCitedItems } from './References';
import { useSubagentReplies, useActions } from './Subagents';
import { TaskList } from './taskActions';
import { useEntryActions, type OwnerActions } from './transcript/actions';
import { Detail, TalkContext } from './transcript/details';
import { icons } from './transcript/icons';
import { LivePlace } from './transcript/liveLine';
import { LiveSteps } from './transcript/liveSteps';
import { withCut } from './transcript/cutLine';
import { PlanContext, ownContent } from './transcript/own';
import { openMessage, ownFormat } from './transcript/twoLines';

const TurnChangesReader = lazyAgain(() => import('./TurnChanges').then((m) => ({ default: m.TurnChangesReader })));

/** How the parts around a conversation go to a place in it. Each answers `false` when the conversation does not have it. */
export interface TranscriptControl {
  toEnd: () => void;
  toStart: () => void;
  /** Goes to where an item stands: itself, the step that shows it, or the line of its turn. `open`: with its content. */
  show: (item: string, how?: { to?: 'start' | 'middle'; light?: boolean; open?: boolean }) => boolean;
  /** Goes to the start of the reply to a message. */
  showReply: (key: string) => boolean;
  /** Search goes directly to a step or incoming message, and to the start of a reply for the rest. */
  searchAtItem: (item: string) => boolean;
  /** The message that the reader is at; none at the end of the conversation. */
  place: () => string | undefined;
}

interface Props
  extends
    Omit<Facts, 'replies' | 'atEnd'>,
    OwnerActions,
    Pick<Drawn, 'label' | 'memory' | 'older' | 'newer' | 'start' | 'end' | 'dock' | 'over' | 'onAtEndChange'> {
  /** The Thread, for the attachment routes. */
  sessionId: string;
  planVersion?: number;
  planAvailable?: boolean;
  /** Opens the Changes sheet on a turn's edits; `latest` when it is the Thread's latest turn. */
  onOpenChanges?: EntryFacts['onOpenChanges'];
  /** Whether a turn tells of its files; off where the Thread's folder has no Changes view (no Git). */
  changedLine?: boolean;
  /** The full current workspace Changes view, separate from what a turn changed. */
  onOpenThreadChanges?: () => void;
  readersActive?: boolean;
  readerGeneration?: string;
  control?: Ref<TranscriptControl>;
  /** The box that scrolls. */
  scroller?: Ref<HTMLElement>;
  /** Goes to the newest item in place of the list, for example because it is not loaded. */
  onLatest?: () => void;
  /** The marks of the owner's messages, beside the conversation. */
  rail?: ConversationRail;
  cut?: string;
  /** What the reader waits for, while the conversation goes to a place that is not loaded yet. */
  seeking?: string;
}

type Slot = 'start' | 'end';
const Slots = createContext<Partial<Record<Slot, ReactNode>>>({});
const Slotted = ({ of }: Readonly<{ of: Slot }>) => use(Slots)[of];
/** The parts before and after the entries change with each frame. For the list they stay the same, so it is not made again. */
const START = <Slotted of="start" />;
const END = <Slotted of="end" />;

/** Puts a part into the element around the conversation: Nodaic has no place for it. It stands beside the conversation. */
function Beside({ children }: Readonly<{ children: ReactNode }>) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  if (root) return createPortal(children, root);
  const find = (mark: HTMLElement | null) => {
    if (mark) setRoot(mark.parentElement!.querySelector('section')!.parentElement);
  };
  return <span hidden ref={find} />;
}

const NO_WHOLE: ReadonlyMap<string, Whole> = new Map<string, Whole>();
const NOT_READ = 'The full message could not be read.';

// Many folded calls can take only one line. Do not keep filling a short view at the expense of the newest message.
// A read that ends without moving that edge (for example on Cancel) comes again only when the reader asks for it.
function usePages({ older, newer, items }: Pick<Props, 'older' | 'newer' | 'items'>) {
  const filled = useRef<Partial<Record<'older' | 'newer', string>>>({});
  const [away] = useState(!!newer);
  function side<T extends NonNullable<Drawn['newer']>>(end: 'older' | 'newer', page?: T) {
    if (!page || page.state !== 'more') return page;
    const edge = (end === 'older' ? items[0] : items.at(-1))?.id;
    return {
      ...page,
      onLoad(reason: HistoryReason) {
        if (reason === 'fill') {
          if (away || (end === 'older' && items.length >= 100) || filled.current[end] === edge) return;
          filled.current[end] = edge;
        }
        page.onLoad(reason);
      },
    };
  }
  return { older: side('older', older), newer: side('newer', newer) };
}

/** The whole texts of shortened messages that the owner asked for. */
function useWhole(items: Item[]) {
  const read = useBodyRead();
  const [whole, setWhole] = useState(NO_WHOLE);
  const show = async (id: string) => {
    const item = items.find((one) => one.id === id);
    if (!item) return;
    const say = (next: Whole) => setWhole((now) => new Map(now).set(id, next));
    say({});
    try {
      const { text = '' } = (await read?.(item)) ?? item;
      // The service answers with the shortened copy when it cannot read the record.
      say(!text || text.endsWith(CUT) ? { error: NOT_READ } : { text });
    } catch {
      say({ error: NOT_READ });
    }
  };
  return { whole, show };
}

/** The replies that ended a turn: the record judges their claims, and knows the items that they cite. */
function useEnded(all: ReturnType<ReturnType<typeof conversationEntries>>, agentId?: string) {
  return useMemo(() => {
    if (agentId) return [];
    return all.entries.flatMap(({ id }) => {
      const of = all.source(id);
      if (of?.kind !== 'turn') return [];
      return of.views.flatMap(({ turn: { end, lastReply: item, entries, spawned } }) =>
        end && item
          ? [
              {
                id: item.id,
                item,
                end: end.at,
                version: [end.at, entries.length, ...spawned.map(({ status }) => status)].join(' '),
              },
            ]
          : [],
      );
    });
  }, [all, agentId]);
}

/**
 * The owner's messages, the answers, and between two messages one line for all that ran: it opens the steps of thinking and
 * of tools. The steps of the turn that runs open over the message field.
 */
export function Transcript({
  sessionId,
  label,
  planVersion,
  planAvailable,
  onOpenChanges,
  changedLine = true,
  onOpenThreadChanges,
  readersActive = true,
  readerGeneration = '',
  onBranch,
  onRewind,
  onEdit,
  editBlocked,
  control,
  scroller,
  memory,
  older,
  newer,
  start,
  end,
  dock,
  over,
  onAtEndChange,
  onLatest,
  rail,
  cut,
  seeking,
  items,
  agentId,
  workdir,
  ...given
}: Readonly<Props>) {
  const api = useApi();
  const wrapper = useRef<HTMLDivElement>(null);
  const list = useRef<ConversationControl>(null);
  const scrollBox = () => wrapper.current?.querySelector('section') ?? null;
  const pages = usePages({ older, newer, items });
  // One time: with each new render it would be empty for a moment, while what is beside the conversation asks for it.
  useImperativeHandle(scroller, () => wrapper.current!.querySelector('section')!, []);

  const [atEnd, setAtEnd] = useState(true);
  const { whole, show: showWhole } = useWhole(items);
  const texts = use(GrowingTexts);
  const tempRoots = use(TempRootContext);
  const { sessions } = use(TaskList);
  const origin = use(GitLabItemsContext)?.origin;
  const replies = useSubagentReplies();
  const asides = useAsideCounts(agentId ? '' : sessionId);
  // Functions that stay the same: a new one would say that each entry changed.
  const told = useMemo(
    () => ({
      drawn: (text: string) => separatePictures(text, workdir, tempRoots),
      textOf: texts ? (item: Item) => texts.of(textId(item.id, item.agent_id)) : undefined,
      fileUrl: (id: string) => api.attachmentUrl(sessionId, id),
      fileHref: (path: string) => api.viewFileUrl(sessionId, path),
    }),
    [texts, workdir, tempRoots, api, sessionId],
  );
  const [judged, setJudged] = useState<Pick<EntryFacts, 'claims' | 'cited'>>({});
  const [entriesOf] = useState(conversationEntries);
  const all = entriesOf(items, {
    ...given,
    ...told,
    ...judged,
    agentId,
    workdir,
    sessionId,
    icons,
    changedLine,
    onOpenChanges,
    sessions,
    origin,
    replies,
    asides,
    whole,
    atEnd,
  });
  const { entries, running, source } = all;
  const ended = useEnded(all, agentId);
  const claims = useReceipts(sessionId, ended);
  const facts = useMemo(() => ({ source, claims }), [source, claims]);
  const cited = useCitedItems(sessionId, ended);
  if (
    (judged.claims !== claims && (claims.size || judged.claims?.size)) ||
    (judged.cited !== cited && (cited.size || judged.cited?.size))
  )
    setJudged({ claims, cited });

  /** An entry or a step in the page, or a part of it that a person can press. */
  const elementOf = (id: string) => {
    const name = `[data-id="${CSS.escape(id)}"]`;
    return wrapper.current?.querySelector<HTMLElement>(name) ?? null;
  };
  const [changes, setChanges] = useState<{
    timing: TurnTiming;
    generation: string;
    open: boolean;
    anchor: HTMLElement | null;
  } | null>(null);
  if (changes && (!readersActive || changes.generation !== readerGeneration)) setChanges(null);
  const openPage = useActions()?.open;
  const openAttachment = useOpenAttachment(sessionId);
  const { actions, onAction, copyNotice } = useEntryActions({
    source,
    elementOf,
    onBranch: agentId ? undefined : onBranch,
    onRewind: agentId ? undefined : onRewind,
    onEdit: agentId ? undefined : onEdit,
    editBlocked,
    onTurnChanges: (timing, anchor) => setChanges({ timing, generation: readerGeneration, open: true, anchor }),
  });
  const press = (action: string, entry: ConversationEntry | InnerEntry, { target }: ActionPlace) => {
    const { id } = entry;
    const of = source(id);
    if (action === SHOW_WHOLE || action === 'showAll') {
      // The loaded message can itself be long. The reader already asked to see it all.
      if (entry.kind === 'user') {
        list.current?.open(id);
        openMessage(id);
      }
      return void showWhole(id.replace(/^whole:/, ''));
    }
    if (of?.kind === 'message') {
      const anchor = target;
      if (action === SHOW_ASIDES && of.asideTurn) return openPage?.({ kind: 'asides', turn: of.asideTurn });
      const file = of.item.attachments?.find((one) => one.id === action);
      if (file) return openAttachment(file, anchor ?? undefined);
    }
    onAction(action, entry, target);
  };
  const tools = useStableHandlers({ actions, onAction: press });

  const live = useContext(LivePlace);
  const [wanted, setWanted] = useState<{ id: string } | null>(null);
  /** Goes to a place that state/entryPlaces.ts found. */
  const goTo = (
    place: { id: string; running?: boolean } | undefined,
    { to = 'start', light = true, open = false }: Parameters<TranscriptControl['show']>[1] = {},
  ) => {
    if (!place) return false;
    if (place.running) {
      setWanted({ id: place.id });
      live?.openSteps(true);
      return true;
    }
    if (!list.current?.goTo(place.id, { to, light })) return false;
    // The control of the list is a new one now, which knows what `goTo` opened.
    if (open) {
      list.current.open(place.id, true);
      openMessage(place.id);
    }
    return true;
  };
  useImperativeHandle(control, () => ({
    toEnd: () => list.current?.toEnd(),
    toStart: () => {
      if (entries[0]) goTo({ id: entries[0].id }, { light: false });
      // What stands before the first entry shows too.
      if (scrollBox()) scrollBox()!.scrollTop = 0;
    },
    show: (item, how) => goTo(placeOfItem(all, item), how),
    showReply: (key) => {
      const id = placeOfReply(all, key);
      return goTo(id ? { id } : undefined);
    },
    searchAtItem: (item) => {
      const place = placeOfItem(all, item);
      if (!place) return false;
      const entry = entries.find(({ id }) => id === place.id);
      return !entry || (entry.kind === 'own' && entry.what === 'incoming');
    },
    place: () => {
      const place = list.current?.place();
      return place && place !== 'end' ? itemAt(entries, place.id) : undefined;
    },
  }));
  // A press on a number that a reply cites opens the details of its turn: the list of the items is there.
  const showCited = useEffectEvent((session: string, reply: string) => {
    const id = session === sessionId && !agentId && placeOfEnd(all, reply);
    if (id) goTo({ id }, { light: false, open: true });
  });
  useEffect(() => onReferencePick(showCited), []);

  const plan = useMemo(() => ({ version: planVersion, available: planAvailable }), [planVersion, planAvailable]);
  return (
    <SessionContext value={sessionId}>
      <WorkdirContext value={workdir}>
        <TalkContext value={facts}>
          <PlanContext value={plan}>
            <Slots value={{ start, end }}>
              <div
                ref={wrapper}
                className={cn(
                  'contents',
                  // The buttons for the rest of a very long message come after its two lines are open.
                  '[&_.nd-talk-card:has([data-cut])>.nd-talk-fix]:hidden',
                  seeking && 'invisible',
                  cut &&
                    "[&_[data-id='cut:here']]:sticky [&_[data-id='cut:here']]:top-0 [&_[data-id='cut:here']]:z-10 [&_[data-id='cut:here']]:bg-canvas [&_[data-id='cut:here']~*]:opacity-42",
                )}
              >
                <Conversation<ConversationEntry>
                  entries={cut ? withCut(all, cut, !!given.liveCard) : entries}
                  filesAt="end"
                  rail={rail}
                  onLatest={onLatest}
                  format={markdown}
                  userFormat={ownFormat}
                  own={ownContent}
                  detail={(entry) => <Detail id={entry.id} />}
                  actions={actions}
                  onAction={press}
                  older={pages.older}
                  newer={pages.newer}
                  memory={memory}
                  start={start ? START : undefined}
                  end={end ? END : undefined}
                  dock={
                    (dock || copyNotice) && (
                      <div className="visible">
                        {copyNotice}
                        {dock}
                      </div>
                    )
                  }
                  over={over}
                  width="full"
                  label={label}
                  control={list}
                  onAtEndChange={(next) => {
                    setAtEnd(next);
                    onAtEndChange?.(next);
                  }}
                />
                {seeking && (
                  <Beside>
                    <Loading label={seeking} className="visible absolute inset-x-0 top-0 px-4 pt-1" />
                  </Beside>
                )}
              </div>
              {running && live && (
                <LiveSteps
                  key={running.id}
                  running={running}
                  agentId={agentId}
                  dock={live}
                  tools={tools}
                  wanted={wanted}
                  onClose={() => setWanted(null)}
                />
              )}
              {changes && (
                <Suspense fallback={null}>
                  <TurnChangesReader
                    timing={changes.timing}
                    anchor={changes.anchor}
                    open={changes.open}
                    onClose={() => setChanges((now) => now && { ...now, open: false })}
                    onClosed={() => setChanges(null)}
                    onThreadChanges={onOpenThreadChanges}
                  />
                </Suspense>
              )}
            </Slots>
          </PlanContext>
        </TalkContext>
      </WorkdirContext>
    </SessionContext>
  );
}
