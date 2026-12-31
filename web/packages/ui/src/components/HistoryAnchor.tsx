import { Component, createRef, type ReactNode, type RefObject } from 'react';
import { isBehind } from '../lib/behind';
import { bandHeight, retainBands, windowEdges, type HistoryBand } from '../lib/historyBands';

/** Without CSS scroll anchoring (WebKit), rows settling above the view after a commit push it. */
const NATIVE_ANCHORING = typeof CSS === 'undefined' || CSS.supports('overflow-anchor', 'auto');
const SETTLE_MS = 1000;

interface Props {
  scroller: RefObject<HTMLElement | null>;
  firstItem: string;
  lastItem?: string;
  itemIds?: string[];
  knownIds?: string[];
  resetKey?: string | number;
  className?: string;
  children: ReactNode;
}
interface Anchor {
  scroller: HTMLElement;
  node?: HTMLElement;
  key?: string;
  id?: string;
  offset?: number;
  height: number;
  top: number;
  edges?: ReturnType<typeof windowEdges>;
  firstOffset?: number;
  lastBottom?: number;
  contentHeight?: number;
  reset?: boolean;
  focused?: HTMLElement;
  groupItem?: string;
}

/** Each row's parsed `data-history-items`, kept while the attribute is unchanged. */
const parsedItems = new WeakMap<HTMLElement, { raw: string; ids: string[] }>();
/** The item IDs a grouped row stands for; none when its attribute is malformed. */
function groupIds(node: HTMLElement): string[] {
  const raw = node.dataset.historyItems ?? '[]';
  let held = parsedItems.get(node);
  if (held?.raw !== raw) {
    let ids: string[] = [];
    try {
      ids = JSON.parse(raw) as string[];
    } catch {
      /* A malformed group names no item. */
    }
    parsedItems.set(node, (held = { raw, ids }));
  }
  return held.ids;
}

function sameIds(a: string[], b: string[] | undefined): boolean {
  return a === b || (!!b && a.length === b.length && a.every((id, i) => id === b[i]));
}

/** `next` is `previous` with IDs added at its end. */
function grew(previous: string[] | undefined, next: string[] | undefined): boolean {
  return !!previous && !!next && next.length > previous.length && previous.every((id, i) => id === next[i]);
}

/** The anchor row as it stands after the commit: the same node when it survived, else the row with its key or id. */
function anchorNode(el: HTMLElement, anchor: Anchor): HTMLElement | null {
  if (anchor.node?.isConnected && el.contains(anchor.node)) return anchor.node;
  if (anchor.key) return el.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(anchor.key)}"]`);
  if (anchor.id) return el.querySelector<HTMLElement>(`#${CSS.escape(anchor.id)}`);
  return null;
}

/** The row that stands for `id` in `root`: its own, else the collapsed activity row that holds it with others at one position. */
export function historyRow(root: HTMLElement, id: string): HTMLElement | null {
  const itemId = CSS.escape(`item-${id}`);
  const exact = root.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(id)}"], #${itemId}`);
  return exact && !isBehind(exact) ? exact : groupRow(root, id);
}

/** The innermost one: in the open details of a block that is the head of the item's own turn. */
function groupRow(root: HTMLElement, id: string): HTMLElement | null {
  return (
    [...root.querySelectorAll<HTMLElement>('[data-history-items]')]
      .filter((node) => groupIds(node).includes(id) && !isBehind(node))
      .at(-1) ?? null
  );
}

/** The reader's place: the item of the first row in view (the last one of a line that stands for many, which is nearest to it) and how far below the view's top that row starts. */
export interface Place {
  id: string;
  offset: number;
}

/** The place `view` is at; the last row above it when no row starts or ends below its top, none without rows. */
export function placeOf(view: HTMLElement): Place | undefined {
  const { top } = view.getBoundingClientRect();
  let place: Place | undefined;
  for (const node of view.querySelectorAll<HTMLElement>('[data-history-anchor], [data-history-items], [id^="item-"]')) {
    const rect = node.getBoundingClientRect();
    const id =
      node.dataset.historyItems === undefined
        ? (node.dataset.historyAnchor ?? node.id.slice(5))
        : groupIds(node).at(-1);
    if (!id || !rect.height || isBehind(node)) continue;
    place = { id, offset: rect.top - top };
    if (rect.bottom > top) break;
  }
  return place;
}

/** Scrolls `view` once so `row` starts `offset` below its top, and holds it there while the rows around it settle. */
export function showPlace(view: HTMLElement, content: HTMLElement, row: HTMLElement, offset: number) {
  const top = offset + view.getBoundingClientRect().top;
  // A turn out of view stands at a guessed height (index.css, content-visibility): the row's turn and those below it
  // that fill the view take their own, or the view ends short of the place.
  const end = row.getBoundingClientRect().top - offset + view.clientHeight;
  let turn = row.closest<HTMLElement>('[data-reply]');
  while (turn && turn.getBoundingClientRect().top < end) {
    turn.style.contentVisibility = 'visible';
    turn = turn.nextElementSibling as HTMLElement | null;
  }
  view.scrollTop += row.getBoundingClientRect().top - top;
  if (!NATIVE_ANCHORING) holdRow(view, content, row, top);
}

/**
 * The turns that will stand in the `room` above `row` take their own height now. A turn that was never in view stands at
 * a guessed one (index.css, content-visibility), and one that takes its own a frame later pushes the row down.
 */
function measureAbove(view: HTMLElement, row: HTMLElement, room: number) {
  for (const turn of [...view.querySelectorAll<HTMLElement>('[data-reply]')].reverse()) {
    const top = row.getBoundingClientRect().top;
    const rect = turn.getBoundingClientRect();
    if (rect.top >= top) continue;
    if (rect.bottom <= top - room) return;
    turn.style.contentVisibility = 'visible';
  }
}

/** The row each scroller holds in place: holding another lets it go. */
const held = new WeakMap<HTMLElement, () => void>();

/** Keeps `node` at `offset` from the window's top while the rows of `content` settle, until the reader scrolls or a second passes; returns how to stop. */
function holdRow(el: HTMLElement, content: HTMLElement, node: HTMLElement, offset: number): () => void {
  held.get(el)?.();
  const input = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  const observer = new ResizeObserver(() => {
    const delta = node.isConnected ? node.getBoundingClientRect().top - offset : 0;
    if (Math.abs(delta) >= 1) el.scrollTop += delta;
  });
  const release = () => {
    observer.disconnect();
    window.clearTimeout(timer);
    for (const type of input) el.removeEventListener(type, release);
  };
  const timer = window.setTimeout(release, SETTLE_MS);
  for (const type of input) el.addEventListener(type, release, { passive: true });
  observer.observe(content);
  held.set(el, release);
  return release;
}

/** Capture at React's pre-commit boundary, so history rendering can yield. */
export class HistoryAnchor extends Component<Props, Record<string, never>, Anchor | null> {
  private readonly content = createRef<HTMLDivElement>();
  private readonly topSpacer = createRef<HTMLDivElement>();
  private readonly bottomSpacer = createRef<HTMLDivElement>();
  private before: HistoryBand[] = [];
  private after: HistoryBand[] = [];
  private release?: () => void;

  private row(id: string): HTMLElement | null {
    return this.content.current && historyRow(this.content.current, id);
  }

  private group(id: string): HTMLElement | null {
    return this.content.current && groupRow(this.content.current, id);
  }

  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    const el = this.props.scroller.current;
    const reset = previous.resetKey !== this.props.resetKey;
    const knownChanged =
      previous.knownIds !== this.props.knownIds &&
      (previous.knownIds?.length !== this.props.knownIds?.length ||
        previous.knownIds?.some((id, i) => id !== this.props.knownIds?.[i])) &&
      // Items that arrive past an unchanged window (the reader is scrolled up while a turn runs) move no row
      // and drop no band: no need to scan the rows.
      !(
        previous.itemIds &&
        sameIds(previous.itemIds, this.props.itemIds) &&
        grew(previous.knownIds, this.props.knownIds)
      );
    if (
      !el ||
      (!reset &&
        !knownChanged &&
        previous.firstItem === this.props.firstItem &&
        previous.lastItem === this.props.lastItem)
    )
      return null;
    const viewport = el.getBoundingClientRect();
    const active = this.props.itemIds && new Set(this.props.itemIds);
    const previousIds = new Set(previous.itemIds);
    const candidate = (row: HTMLElement) => {
      const rect = row.getBoundingClientRect();
      if (isBehind(row) || rect.bottom <= viewport.top || rect.top >= viewport.bottom) return false;
      if (!active) return true;
      if (row.dataset.historyItems === undefined) {
        const id = row.dataset.historyAnchor ?? row.id.slice(5);
        return !previousIds.has(id) || active.has(id);
      }
      return groupIds(row).some((id) => active.has(id));
    };
    // The first row in view that is not a group, else the first group: measuring stops there.
    let node: HTMLElement | undefined, group: HTMLElement | undefined;
    for (const row of el.querySelectorAll<HTMLElement>('[data-history-anchor], [data-history-items], [id^="item-"]')) {
      if (!candidate(row)) continue;
      if (row.dataset.historyItems === undefined) {
        node = row;
        break;
      }
      group ??= row;
    }
    node ??= group;
    const snapshot: Anchor = {
      scroller: el,
      node,
      key: node?.dataset.historyAnchor,
      id: node?.id,
      offset: node?.getBoundingClientRect().top,
      height: el.scrollHeight,
      top: el.scrollTop,
      reset,
    };
    // A missing group identity uses the ordinary height fallback.
    if (node?.dataset.historyItems) snapshot.groupItem = groupIds(node).find((id) => active?.has(id));
    const focused = el.ownerDocument.activeElement;
    if (this.props.itemIds && focused instanceof HTMLElement && this.content.current?.contains(focused))
      snapshot.focused = focused;
    if (previous.itemIds && this.props.itemIds && this.content.current) {
      const edges = windowEdges(previous.itemIds, this.props.itemIds);
      const rect = this.content.current.getBoundingClientRect();
      snapshot.edges = edges;
      snapshot.contentHeight = rect.height;
      const first = edges.first && this.row(edges.first),
        last = edges.last && this.row(edges.last);
      if (first) snapshot.firstOffset = first.getBoundingClientRect().top - rect.top;
      if (last) snapshot.lastBottom = last.getBoundingClientRect().bottom - rect.top;
      if (!edges.first && !reset) {
        const known = this.props.knownIds ?? [];
        const oldIndex = known.indexOf(previous.firstItem),
          nextIndex = known.indexOf(this.props.firstItem);
        if (oldIndex >= 0 && nextIndex >= 0) {
          if (nextIndex > oldIndex) edges.droppedBefore = previous.itemIds;
          else edges.droppedAfter = previous.itemIds;
        } else snapshot.reset = true;
      }
    }
    return snapshot;
  }

  componentDidUpdate(_previous: Props, _state: Record<string, never>, anchor: Anchor | null) {
    if (!anchor) return;
    const el = anchor.scroller;
    if (this.props.itemIds) {
      const active = new Set(this.props.itemIds),
        known = this.props.knownIds && new Set(this.props.knownIds);
      const keep = (id: string) => !active.has(id) && (!known || known.has(id));
      this.before = anchor.reset ? [] : retainBands(this.before, keep);
      this.after = anchor.reset ? [] : retainBands(this.after, keep);
      const edges = !anchor.reset && anchor.edges;
      const content = this.content.current;
      if (edges && content) {
        const rect = content.getBoundingClientRect();
        if (edges.droppedBefore.length) {
          const first = edges.first && this.row(edges.first);
          // A kept edge row that no longer renders on its own (folded into another) keeps its earlier measure.
          const height =
            first && anchor.firstOffset !== undefined
              ? anchor.firstOffset - (first.getBoundingClientRect().top - rect.top)
              : (anchor.firstOffset ?? anchor.contentHeight ?? 0);
          const ids = edges.droppedBefore.filter(keep);
          if (ids.length)
            this.before.push({ ids, height: (Math.max(0, height) * ids.length) / edges.droppedBefore.length });
        }
        if (edges.droppedAfter.length) {
          const last = edges.last && this.row(edges.last);
          const height =
            last && anchor.lastBottom !== undefined
              ? (anchor.contentHeight ?? 0) -
                anchor.lastBottom -
                (rect.height - (last.getBoundingClientRect().bottom - rect.top))
              : (anchor.contentHeight ?? 0) - (anchor.lastBottom ?? 0);
          const ids = edges.droppedAfter.filter(keep);
          if (ids.length)
            this.after.unshift({ ids, height: (Math.max(0, height) * ids.length) / edges.droppedAfter.length });
        }
      }
      if (this.topSpacer.current) this.topSpacer.current.style.height = `${bandHeight(this.before)}px`;
      if (this.bottomSpacer.current) this.bottomSpacer.current.style.height = `${bandHeight(this.after)}px`;
    } else {
      this.before = [];
      this.after = [];
    }
    const focused = anchor.focused;
    anchor.focused = undefined;
    if (focused && !focused.isConnected && el.ownerDocument.activeElement === el.ownerDocument.body) {
      if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
      el.focus({ preventScroll: true });
    }
    if (anchor.reset) {
      anchor.node = undefined;
      return;
    }
    const kept = anchorNode(el, anchor) ?? (anchor.groupItem ? this.group(anchor.groupItem) : null);
    anchor.node = undefined;
    if (kept && anchor.offset !== undefined) measureAbove(el, kept, anchor.offset - el.getBoundingClientRect().top);
    el.scrollTop =
      kept && anchor.offset !== undefined
        ? el.scrollTop + kept.getBoundingClientRect().top - anchor.offset
        : anchor.top + el.scrollHeight - anchor.height;
    if (!NATIVE_ANCHORING && kept && anchor.offset !== undefined) this.hold(el, kept, anchor.offset);
  }

  componentWillUnmount() {
    this.release?.();
  }

  /** Keeps the anchor row in place while the new rows settle. */
  private hold(el: HTMLElement, node: HTMLElement, offset: number) {
    if (this.content.current) this.release = holdRow(el, this.content.current, node, offset);
  }

  render() {
    if (!this.props.itemIds) return this.props.children;
    return (
      <div>
        <div
          ref={this.topSpacer}
          data-history-top-spacer=""
          aria-hidden="true"
          style={{ height: bandHeight(this.before) }}
        />
        <div
          ref={this.content}
          data-history-window=""
          data-history-content=""
          className={this.props.className ?? 'flex flex-col gap-4'}
        >
          {this.props.children}
        </div>
        <div
          ref={this.bottomSpacer}
          data-history-bottom-spacer=""
          aria-hidden="true"
          style={{ height: bandHeight(this.after) }}
        />
      </div>
    );
  }
}
