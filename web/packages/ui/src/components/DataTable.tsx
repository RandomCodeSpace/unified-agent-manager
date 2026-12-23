import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleX,
  Filter,
  ListTree,
  SkipForward,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import {
  Children,
  createContext,
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn';
import { sourceIds, type RowSelection } from '../lib/chart-selection';
import {
  barColumns,
  cellStatus,
  isIdentifier,
  missing,
  magnitude,
  rowsBelow,
  statusColumns,
  type CellStatus,
} from '../lib/table-visual';
import { VisualBoundary } from './VisualBoundary';
import { Button, corner } from './ui/button';
import { Input } from './ui/input';
import { Popover } from './ui/popover';

type Value = string | number | null;
export interface TableColumn {
  name: string;
  heading?: ReactNode;
  align?: CSSProperties['textAlign'];
  /** Categorical dimensions, even if their labels look numeric. */
  category?: boolean;
  /** A numeric series, including small values that look like row numbers in Markdown. */
  measure?: boolean;
}
export interface TableRow {
  id: number;
  values: readonly Value[];
  cells: readonly ReactNode[];
}
/** The rows that share one value of the grouped column. */
interface RowGroup {
  key: string;
  rows: TableRow[];
}
/** Every filled cell of the column is a figure. */
const figureColumn = (rows: readonly { values: readonly Value[] }[], index: number) => {
  const values = rows.map((row) => row.values[index]).filter((value) => !missing(value));
  return values.length > 0 && values.every((value) => magnitude(value) !== null);
};
/** A path as plain text: one word with a folder separator and a letter, such as `src/review-1201/README.md`. */
const PATH_VALUE = /^(?=\S*[A-Za-z])\S*[/\\]\S*$/;
/**
 * A path cell's plain text with a break point after each separator. The break point shows on a phone only (index.css
 * `.path-break`), so a desktop table keeps its paths on one line, and a copied path stays the path.
 */
export const breakPaths = (cell: ReactNode): ReactNode =>
  Children.map(cell, (child) =>
    typeof child === 'string'
      ? child.split(/(?<=[/\\])/).flatMap((part, i) =>
          i
            ? [
                <span key={i} className="path-break">
                  <wbr />
                </span>,
                part,
              ]
            : [part],
        )
      : child,
  );
const groupKey = (row: TableRow, column: number) => String(row.values[column] ?? '').trim();
const PAGE_SIZE = 100;
const SHORT_TABLE = 12;
// Text sorts naturally: "item 9" before "item 10".
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
const alignment = (align: CSSProperties['textAlign']) =>
  align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left';

/** One tab stop for a row of controls: Tab returns to the last one used; arrow keys, Home and End move along. */
export function useRovingFocus(count: number) {
  const [current, setCurrent] = useState(0);
  const active = Math.min(current, count - 1);
  return {
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-roving]')];
      const index = items.indexOf(event.target as HTMLElement);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : event.key === 'ArrowLeft'
              ? index - 1
              : event.key === 'ArrowRight'
                ? index + 1
                : -1;
      // Keys typed in a control's popup (portalled, so not among these items) are left alone.
      if (index < 0 || next < 0 || next >= items.length) return;
      event.preventDefault();
      items[next].focus();
    },
    item: (index: number) => ({
      'data-roving': '',
      tabIndex: index === active ? 0 : -1,
      onFocus: () => setCurrent(index),
    }),
  };
}

/** A heading, or a paragraph of bold text alone, directly above a table names it. */
function headingBefore(element: Element | null): string {
  const before = element?.previousElementSibling;
  if (!before) return '';
  const bold =
    before.tagName === 'P' &&
    before.childElementCount === 1 &&
    before.firstElementChild?.tagName === 'STRONG' &&
    before.textContent === before.firstElementChild.textContent;
  return /^H[1-6]$/.test(before.tagName) || bold ? (before.textContent?.trim() ?? '') : '';
}

const STATUS_LABEL: Record<CellStatus, { Icon: LucideIcon; tone: string; word: string }> = {
  ok: { Icon: CircleCheck, tone: 'text-success', word: 'pass' },
  fail: { Icon: CircleX, tone: 'text-error', word: 'fail' },
  warn: { Icon: TriangleAlert, tone: 'text-warning', word: 'warning' },
  skip: { Icon: SkipForward, tone: 'text-muted', word: 'skipped' },
};

/** A status cell as a toned label: its glyph and its word as written, or for a bare mark ("✓") the glyph with its word for screen readers. */
function StatusLabel({ status, text }: Readonly<{ status: CellStatus; text: string }>) {
  const { Icon, tone, word } = STATUS_LABEL[status];
  const words = /\p{L}/u.test(text);
  return (
    <span className={cn('inline-flex items-center gap-1.5 align-middle text-caption font-medium', tone)}>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {words ? (
        <span className="lowercase first-letter:uppercase">{text.trim()}</span>
      ) : (
        <span className="sr-only">{word}</span>
      )}
    </span>
  );
}

/** Local view over immutable rows. No data fetch, transcript update or model call. */
export const DataTable = memo(function DataTable({
  columns,
  rows,
  label,
  rowHeaders = false,
  visual = false,
  streaming = false,
  rowIds,
  selectedId,
  onSelect,
}: Readonly<
  RowSelection & {
    columns: readonly TableColumn[];
    rows: readonly TableRow[];
    label?: string;
    rowHeaders?: boolean;
    /** Mark comparable values and status words. */
    visual?: boolean;
    streaming?: boolean;
  }
>) {
  const ids = useMemo(() => sourceIds(rowIds, rows.length), [rowIds, rows.length]);
  const bars = useMemo(() => (visual ? barColumns(columns, rows) : null), [visual, columns, rows]);
  // Reserve a single comparison lane on short tables. Dense tables keep compact tracks.
  const comparison =
    rows.length <= SHORT_TABLE && columns.length <= 4
      ? (bars?.findIndex((max, i) => !!max && columns[i].align === 'right') ?? -1)
      : -1;
  const statuses = useMemo(() => (visual ? statusColumns(columns, rows) : null), [visual, columns, rows]);
  // Columns of sentences (a value of four words or more): on a phone they keep a readable width and the table scrolls.
  const prose = useMemo(
    () => columns.map((_, index) => rows.some((row) => String(row.values[index] ?? '').split(/\s+/).length >= 4)),
    [columns, rows],
  );
  // Columns of figures: on a phone they take only their content's width, so a path beside them keeps its line.
  const figures = useMemo(() => columns.map((_, index) => figureColumn(rows, index)), [columns, rows]);
  // Columns of paths as plain text: on a phone they wrap after a separator, so the figures beside them stay on screen.
  const paths = useMemo(
    () => columns.map((_, index) => rows.some((row) => PATH_VALUE.test(String(row.values[index] ?? '')))),
    [columns, rows],
  );
  const [sort, setSort] = useState<{ column: number; descending: boolean } | null>(null);
  const [filters, setFilters] = useState<Record<number, string>>({});
  const [page, setPage] = useState(0);
  // The column the rows are grouped by, and the groups folded shut (by value).
  const [group, setGroup] = useState<number | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<number | null>(null);
  const [heading, setHeading] = useState('');
  const named = useCallback((element: HTMLDivElement | null) => {
    if (element) setHeading(headingBefore(element));
  }, []);
  const roving = useRovingFocus(columns.length);
  const active = useMemo(
    () =>
      Object.entries(filters)
        .filter(([, text]) => text.trim())
        .map(([column, text]) => [Number(column), text.trim().toLocaleLowerCase()] as const),
    [filters],
  );
  const visible = useMemo(() => {
    const filtered = active.length
      ? rows.filter((row) =>
          active.every(([column, text]) =>
            String(row.values[column] ?? '')
              .toLocaleLowerCase()
              .includes(text),
          ),
        )
      : rows;
    if (!sort) return filtered;
    const { column, descending } = sort;
    const numbers = figures[column];
    return [...filtered].sort((a, b) => {
      const av = a.values[column],
        bv = b.values[column];
      // Missing values stay last in either direction.
      if (missing(av)) return missing(bv) ? 0 : 1;
      if (missing(bv)) return -1;
      return (
        (numbers ? magnitude(av)! - magnitude(bv)! : collator.compare(String(av), String(bv))) * (descending ? -1 : 1)
      );
    });
  }, [rows, sort, active, figures]);
  // Grouped, the rows gather under each value of the column in the order the value first appears, so a sort orders the groups too.
  const groups = useMemo(() => {
    if (group === null) return null;
    const byKey = new Map<string, RowGroup>();
    for (const row of visible) {
      const key = groupKey(row, group);
      const found = byKey.get(key);
      if (found) found.rows.push(row);
      else byKey.set(key, { key, rows: [row] });
    }
    return [...byKey.values()];
  }, [visible, group]);
  // What a page counts: each group's head, then its rows unless it is folded. Ungrouped, the rows alone.
  const lines = useMemo(
    () =>
      groups
        ? groups.flatMap((g): { group: RowGroup; row?: TableRow }[] => [
            { group: g },
            ...(folded.has(g.key) ? [] : g.rows.map((row) => ({ group: g, row }))),
          ])
        : visible.map((row) => ({ group: undefined, row })),
    [groups, folded, visible],
  );
  const start = Math.min(page, Math.max(0, Math.ceil(lines.length / PAGE_SIZE) - 1)) * PAGE_SIZE;
  const paginated = lines.length > PAGE_SIZE;
  const shownLines = lines.slice(start, start + PAGE_SIZE);
  const shown = shownLines.flatMap((line) => (line.row ? [line.row] : []));
  // A page's lines as bodies: one per group, each under its head; a group that began on the page before repeats its head.
  const sections = shownLines.reduce<{ group?: RowGroup; rows: TableRow[] }[]>((all, line) => {
    const last = all.at(-1);
    if (!last || last.group !== line.group || !line.row)
      all.push({ group: line.group, rows: line.row ? [line.row] : [] });
    else last.rows.push(line.row);
    return all;
  }, []);
  // A column groups only when some rows share a value and some do not: counted once its menu opens.
  const distinct = useMemo(
    () => (menu === null ? 0 : new Set(rows.map((row) => groupKey(row, menu))).size),
    [menu, rows],
  );
  const order = (next: typeof sort) => {
    setSort(next);
    setPage(0);
    setMenu(null);
  };
  const groupBy = (column: number | null) => {
    setGroup(column);
    setFolded(new Set());
    setPage(0);
    setMenu(null);
  };
  const fold = (key: string) =>
    setFolded((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const region = useRef<HTMLElement>(null);
  // A new page opens at its first row, not at the scroll offset of the page before.
  const turnPage = (next: number) => {
    setPage(next);
    if (region.current) region.current.scrollTop = 0;
  };
  const [more, setMore] = useState(0);
  const [overflowX, setOverflowX] = useState({ left: false, right: false });
  // Count the rows past the region's visible bottom and horizontal scroll cues on scroll/resize (sort, filter, page, fonts).
  useEffect(() => {
    const element = region.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bottom = element.getBoundingClientRect().top + element.clientTop + element.clientHeight;
      setMore(
        rowsBelow(
          element,
          bottom,
          [...element.querySelectorAll(':scope > table > tbody > tr:not([data-group])')].map(
            (row) => row.getBoundingClientRect().top,
          ),
        ),
      );
      const maxScrollLeft = element.scrollWidth - element.clientWidth;
      const left = element.scrollLeft > 2;
      const right = maxScrollLeft > 2 && element.scrollLeft < maxScrollLeft - 2;
      setOverflowX((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(measure);
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    // Layout is read only while the table is on screen: the tables of a long Thread above the view cost nothing on open.
    let live = false;
    const show = (on: boolean) => {
      if (on === live) return;
      live = on;
      if (on) {
        measure();
        element.addEventListener('scroll', schedule, { passive: true });
        for (const target of [element, element.firstElementChild]) if (target) observer?.observe(target);
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
        element.removeEventListener('scroll', schedule);
        observer?.disconnect();
      }
    };
    const seen =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => show(entries.at(-1)?.isIntersecting ?? live));
    if (seen) seen.observe(element);
    else show(true);
    return () => {
      seen?.disconnect();
      show(false);
    };
  }, []);
  return (
    <div ref={named} className="my-3 min-w-0 max-w-full">
      {/* Long cells wrap; a table wider than the message (its headings do not break inside a word) scrolls sideways in this box, never the page. */}
      <div
        className="table-scroll-wrap min-w-0 max-w-full rounded-md in-[.md]:bg-raised in-[.md]:shadow-raised"
        data-scroll-left={overflowX.left || undefined}
        data-scroll-right={overflowX.right || undefined}
      >
        <section
          aria-label={
            label ??
            `Table: ${
              heading ||
              columns
                .slice(0, 3)
                .map((column) => column.name)
                .join(', ')
            }`
          }
          ref={region}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The labelled scroll region accepts keyboard scrolling.
          tabIndex={0}
          // Only a table of more than 12 rows folds to a scrolling box; a shorter one shows every row.
          data-fold={rows.length > SHORT_TABLE || undefined}
          data-comparison={comparison >= 0 || undefined}
          className="max-w-full overflow-auto rounded-[inherit] [overflow-wrap:normal] data-fold:max-h-[32rem] pointer-coarse:data-fold:max-h-none"
        >
          <table className="data-table w-full">
            <thead>
              <tr onKeyDown={roving.onKeyDown}>
                {columns.map((column, index) => {
                  const selected = sort?.column === index;
                  const filter = filters[index]?.trim();
                  const Icon = selected ? (sort.descending ? ArrowDown : ArrowUp) : filter ? Filter : ArrowUpDown;
                  const grouped = group === index;
                  const state = [
                    selected ? `Sorted ${sort.descending ? 'descending' : 'ascending'}` : '',
                    filter ? `Contains: ${filter}` : '',
                    grouped ? 'Rows grouped' : '',
                  ]
                    .filter(Boolean)
                    .join(', ');
                  return (
                    <th
                      key={index}
                      scope="col"
                      aria-sort={selected ? (sort.descending ? 'descending' : 'ascending') : 'none'}
                      data-figures={figures[index] || undefined}
                      data-compare={index === comparison || undefined}
                      className={alignment(column.align)}
                      style={streaming ? { textAlign: column.align } : undefined}
                    >
                      <div
                        className={cn(
                          'group/head flex items-center gap-1.5',
                          column.align === 'right' && 'flex-row-reverse',
                          column.align === 'center' && 'justify-center',
                        )}
                      >
                        <span className="min-w-0">{column.heading ?? column.name}</span>
                        {/* One small control per column: 20px with the `icon-sm` hit area (32px, 44px on a coarse pointer) without taking width.
                            It keeps its place but shows only on the head's hover or its focus, while it holds a sort, filter or group or its menu is open, and on a touch screen. */}
                        {streaming ? (
                          <span aria-hidden="true" className="size-5 shrink-0" />
                        ) : (
                          <Popover.Root open={menu === index} onOpenChange={(open) => setMenu(open ? index : null)}>
                            <Popover.Trigger
                              render={
                                <Button
                                  size="icon-sm"
                                  {...roving.item(index)}
                                  aria-label={`Sort or filter ${column.name}`}
                                  title={state || 'Sort or filter'}
                                  className={cn(
                                    'size-5 after:-inset-1.5 pointer-coarse:after:-inset-3',
                                    corner.xs,
                                    selected || filter || grouped ? 'text-accent' : 'text-faint',
                                    filter && 'bg-accent-wash',
                                    !(selected || filter || grouped || menu === index) &&
                                      'opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
                                  )}
                                />
                              }
                            >
                              <Icon className="size-3.5" />
                            </Popover.Trigger>
                            <Popover.Content side="bottom" align="end" className="max-w-72">
                              <Popover.Title>{column.name}</Popover.Title>
                              <div className="flex flex-col">
                                <Button
                                  size="md"
                                  aria-pressed={selected && !sort.descending}
                                  className="justify-start px-2"
                                  onClick={() => order({ column: index, descending: false })}
                                >
                                  <ArrowUp />
                                  Sort ascending
                                </Button>
                                <Button
                                  size="md"
                                  aria-pressed={selected && sort.descending}
                                  className="justify-start px-2"
                                  onClick={() => order({ column: index, descending: true })}
                                >
                                  <ArrowDown />
                                  Sort descending
                                </Button>
                                <Button
                                  size="md"
                                  disabled={!selected}
                                  className="justify-start px-2"
                                  onClick={() => order(null)}
                                >
                                  <ArrowUpDown />
                                  Original order
                                </Button>
                                {grouped ? (
                                  <Button
                                    size="md"
                                    aria-pressed
                                    className="justify-start px-2"
                                    onClick={() => groupBy(null)}
                                  >
                                    <ListTree />
                                    Ungroup rows
                                  </Button>
                                ) : (
                                  <Button
                                    size="md"
                                    disabled={distinct < 2 || distinct >= rows.length}
                                    title={
                                      distinct < 2
                                        ? 'Every row has the same value here'
                                        : distinct >= rows.length
                                          ? 'No two rows share a value here'
                                          : undefined
                                    }
                                    className="justify-start px-2"
                                    onClick={() => groupBy(index)}
                                  >
                                    <ListTree />
                                    Group rows by this column
                                  </Button>
                                )}
                              </div>
                              <Input
                                size="md"
                                aria-label={`${column.name} contains`}
                                placeholder="Contains…"
                                value={filters[index] ?? ''}
                                onChange={(event) => {
                                  setFilters({ ...filters, [index]: event.target.value });
                                  setPage(0);
                                }}
                              />
                              <Button
                                size="sm"
                                disabled={!filters[index]}
                                onClick={() => {
                                  setFilters({ ...filters, [index]: '' });
                                  setPage(0);
                                }}
                              >
                                Clear this filter
                              </Button>
                            </Popover.Content>
                          </Popover.Root>
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            {sections.map((section, at) => {
              const closed = !!section.group && folded.has(section.group.key);
              const Fold = closed ? ChevronRight : ChevronDown;
              return (
                <tbody key={section.group ? `${at}:${section.group.key}` : 'rows'}>
                  {/* A group's head: the whole row folds it, and says how many rows it holds. */}
                  {section.group && (
                    <tr data-group="">
                      <th colSpan={columns.length} scope="rowgroup">
                        <button
                          type="button"
                          aria-expanded={!closed}
                          className="flex min-h-[27px] w-full items-center gap-1.5 px-2.5 text-left pointer-coarse:min-h-11"
                          onClick={() => fold(section.group!.key)}
                        >
                          <Fold aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
                          <span className="min-w-0 text-ink">{section.group.key || 'No value'}</span>
                          <span className="text-caption font-normal text-muted tabular-nums">
                            {section.group.rows.length} {section.group.rows.length === 1 ? 'row' : 'rows'}
                          </span>
                        </button>
                      </th>
                    </tr>
                  )}
                  {section.rows.map((row) => {
                    const id = ids?.[row.id];
                    const chosen = !!id && selectedId === id;
                    return (
                      <tr key={id ?? row.id} data-selected={chosen || undefined}>
                        {columns.map((column, index) => {
                          const Cell = rowHeaders && index === 0 ? 'th' : 'td';
                          const value = row.values[index];
                          // The settled Markdown pass wraps outcome words in a tone span.
                          // Only replace plain words. Preserve links, code and other structured content.
                          const cell = row.cells[index];
                          const status =
                            !column.category &&
                            statuses?.[index] &&
                            (typeof cell === 'string' ||
                              (isValidElement<ElementProps>(cell) &&
                                cell.type === 'span' &&
                                typeof cell.props.children === 'string'))
                              ? cellStatus(value)
                              : null;
                          const max = comparison >= 0 && comparison !== index ? null : bars?.[index];
                          const n = max ? magnitude(value) : null;
                          const content = status ? (
                            <StatusLabel status={status} text={String(value)} />
                          ) : paths[index] ? (
                            breakPaths(cell)
                          ) : (
                            cell
                          );
                          return (
                            <Cell
                              key={index}
                              scope={Cell === 'th' ? 'row' : undefined}
                              data-prose={prose[index] || undefined}
                              data-figures={figures[index] || undefined}
                              data-compare={index === comparison || undefined}
                              className={cn(
                                alignment(column.align),
                                column.align === 'right' && 'tabular-nums',
                                max && 'relative whitespace-nowrap',
                              )}
                            >
                              {index === 0 && id && onSelect ? (
                                <button
                                  type="button"
                                  className="table-select"
                                  aria-label={value == null || value === '' ? `Select row ${row.id + 1}` : undefined}
                                  aria-pressed={chosen}
                                  onClick={() => onSelect(id)}
                                >
                                  {content}
                                </button>
                              ) : (
                                content
                              )}
                              {max && n !== null && n > 0 ? (
                                <svg aria-hidden="true" className="table-track">
                                  <rect x="0%" y="0" width={`${(n / max) * 100}%`} height="100%" />
                                </svg>
                              ) : null}
                            </Cell>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
          {!streaming && visible.length === 0 && (
            <p className="px-2 py-4 text-center text-caption text-muted">
              {rows.length ? 'No matching rows' : 'No rows'}
            </p>
          )}
          {/* Pinned over the last visible row (its negative margin adds no scroll height); it stays put when a wide table scrolls sideways. */}
          {more > 0 && (
            <button
              type="button"
              className="sticky bottom-0 left-0 -mt-7 flex h-7 w-full items-center justify-center gap-1.5 border-t border-hairline-strong bg-surface text-caption"
              onClick={() => {
                // Focus stays in the table when the bar goes away at the end.
                region.current?.focus({ preventScroll: true });
                region.current?.scrollTo({ top: region.current.scrollHeight });
              }}
            >
              <span>
                <span className="sr-only">Scroll to the end: </span>
                <span className="text-ink">
                  {more} more {more === 1 ? 'row' : 'rows'}
                </span>
                <span className="text-muted">
                  {' '}
                  · {shown.length} {paginated ? 'on this page' : 'total'}
                </span>
              </span>
              <ArrowDown aria-hidden="true" className="size-3.5 text-accent" />
            </button>
          )}
        </section>
      </div>
      {(active.length > 0 || paginated || groups) && (
        <div className="flex items-center gap-2 pt-1 text-caption text-muted">
          <span role="status">
            {groups
              ? `${visible.length} ${visible.length === 1 ? 'row' : 'rows'} in ${groups.length} ${groups.length === 1 ? 'group' : 'groups'}${active.length > 0 ? ` (${rows.length} total)` : ''}${paginated ? `, page ${start / PAGE_SIZE + 1} of ${Math.ceil(lines.length / PAGE_SIZE)}` : ''}`
              : `${paginated ? `${start + 1}–${Math.min(start + PAGE_SIZE, visible.length)} of ${visible.length} rows` : `${visible.length} of ${rows.length} rows`}${paginated && active.length > 0 ? ` (${rows.length} total)` : ''}`}
          </span>
          {groups && (
            <Button
              size="sm"
              onClick={() => {
                setFolded(folded.size < groups.length ? new Set(groups.map((g) => g.key)) : new Set());
                setPage(0);
              }}
            >
              {folded.size < groups.length ? 'Fold all' : 'Unfold all'}
            </Button>
          )}
          {groups && (
            <Button size="sm" onClick={() => groupBy(null)}>
              Ungroup
            </Button>
          )}
          {active.length > 0 && (
            <Button
              size="sm"
              onClick={() => {
                setFilters({});
                setPage(0);
              }}
            >
              Clear filters
            </Button>
          )}
          {paginated && (
            <div className="ml-auto flex gap-1">
              <Button
                size="icon"
                aria-label="Previous rows"
                disabled={start === 0}
                onClick={() => turnPage(start / PAGE_SIZE - 1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                size="icon"
                aria-label="Next rows"
                disabled={start + PAGE_SIZE >= lines.length}
                onClick={() => turnPage(start / PAGE_SIZE + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

type ElementProps = { children?: ReactNode; style?: CSSProperties; alt?: string };
const elements = (children: ReactNode) =>
  Children.toArray(children).filter((child): child is ReactElement<ElementProps> =>
    isValidElement<ElementProps>(child),
  );
function cellText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      isValidElement<ElementProps>(child) ? (child.props.alt ?? cellText(child.props.children)) : String(child),
    )
    .join('');
}

/** Set inside a reply's table: a file there is a path in code, not a chip, so a column of paths reads alike. */
export const InTableContext = createContext(false);

/** Use the parser's React cells unchanged; only row order and visibility change. */
export function MarkdownTable({ children, streaming }: Readonly<{ children?: ReactNode; streaming: boolean }>) {
  const data = useMemo(() => {
    const sections = elements(children);
    const head = sections.find((section) => section.type === 'thead');
    const body = sections.find((section) => section.type === 'tbody');
    const headers = elements(elements(head?.props.children)[0]?.props.children);
    if (!headers.length) return null;
    // Bound per-delta work. Large streams keep the raw parser rows until complete.
    const childrenInBody = body?.props.children;
    // The parser can include a newline before and after each row.
    if (
      streaming &&
      (headers.length > 6 || (Array.isArray(childrenInBody) && childrenInBody.length > 2 * SHORT_TABLE + 1))
    )
      return null;
    const bodyRows = elements(childrenInBody);
    if (streaming && bodyRows.length > SHORT_TABLE) return null;
    const rows = bodyRows.map((row, id) => {
      const cells = elements(row.props.children).map((cell) => cell.props.children);
      return { id, cells, values: cells.map((cell) => cellText(cell).trim()) };
    });
    return {
      streaming,
      label: streaming ? 'Table' : undefined,
      columns: headers.map((cell, index) => ({
        name: cellText(cell.props.children).trim() || `Column ${index + 1}`,
        heading: cell.props.children,
        // A column of figures the author left unaligned is right-aligned, as a chart's table is: the digits line up.
        align:
          cell.props.style?.textAlign ??
          (!isIdentifier(cellText(cell.props.children)) && figureColumn(rows, index) ? ('right' as const) : undefined),
      })),
      rows,
    };
  }, [children, streaming]);
  // The bars are drawn inside a boundary: a throw while working them out shows today's plain table.
  if (data)
    return (
      <InTableContext.Provider value>
        <VisualBoundary fallback={<DataTable {...data} />}>
          <DataTable {...data} visual />
        </VisualBoundary>
      </InTableContext.Provider>
    );
  // Large streams and tables without a header keep the parser markup.
  return (
    <InTableContext.Provider value>
      <section
        aria-label="Table"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard-accessible overflow, as for completed tables.
        tabIndex={0}
        className="my-3 max-w-full overflow-auto rounded-md bg-raised shadow-raised"
      >
        <table className="data-table table-stream w-full">{children}</table>
      </section>
    </InTableContext.Provider>
  );
}
