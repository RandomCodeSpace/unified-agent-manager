import type { AnswerHead, AnswerText } from '@nodaic/table/answer';
import { Prose, ProseTable, Text } from '@nodaic/ui';
import {
  Children,
  Component,
  createContext,
  createRef,
  isValidElement,
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { sourceIds, type RowSelection } from '../lib/chart-selection';
import {
  barColumns,
  cellStatus,
  isIdentifier,
  missing,
  magnitude,
  statusColumns,
  type CellStatus,
} from '../lib/table-visual';
import { useLateCode } from '../lib/useLateCode';
import { VisualBoundary } from './VisualBoundary';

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
/** Every filled cell of the column is a figure. */
const figureColumn = (rows: readonly { values: readonly Value[] }[], index: number) => {
  const values = rows.map((row) => row.values[index]).filter((value) => !missing(value));
  return values.length > 0 && values.every((value) => magnitude(value) !== null);
};
/** A path as plain text: one word with a folder separator and a letter, such as `src/review-1201/README.md`. */
const PATH_VALUE = /^(?=\S*[A-Za-z])\S*[/\\]\S*$/;
/**
 * A path cell's plain text with a break point after each separator. The break point shows on a phone only, so a
 * desktop table keeps its paths on one line, and a copied path stays the path.
 */
export const breakPaths = (cell: ReactNode): ReactNode =>
  Children.map(cell, (child) =>
    typeof child === 'string'
      ? child.split(/(?<=[/\\])/).flatMap((part, i) =>
          i
            ? [
                <span key={i} className="path-break sm:hidden">
                  <wbr />
                </span>,
                part,
              ]
            : [part],
        )
      : child,
  );
const SHORT_TABLE = 12;
/** From this many rows, Nodaic's table shows 50 at a time; the plain one in its place shows the same. */
const PAGED_ROWS = 100;
const PAGE_ROWS = 50;
const align = (value: CSSProperties['textAlign']) =>
  value === 'right' ? ('end' as const) : value === 'center' ? ('center' as const) : undefined;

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

const STATES = {
  ok: ['passed', 'Passed'],
  fail: ['failed', 'Failed'],
  warn: ['warning', 'Warning'],
  skip: ['skipped', 'Skipped'],
} as const satisfies Record<CellStatus, readonly [string, string]>;

interface Place {
  left: number;
  top: number;
  focused: boolean;
}

/**
 * The box of the plain table gives way to the box of the sortable one: when `swap` changes, the reader's scroll place
 * and the focus go to the new box. A class, because only it reads the page before the change.
 */
class KeepPlace extends Component<{ swap: number; place: (el: HTMLDivElement | null) => void; children: ReactNode }> {
  private readonly own = createRef<HTMLDivElement>();
  private box = () => this.own.current?.querySelector('table')?.parentElement;
  private attach = (element: HTMLDivElement | null) => {
    this.own.current = element;
    this.props.place(element);
  };
  getSnapshotBeforeUpdate({ swap }: { swap: number }): Place | null {
    const box = swap === this.props.swap ? null : this.box();
    return box ? { left: box.scrollLeft, top: box.scrollTop, focused: box === document.activeElement } : null;
  }
  componentDidUpdate(_props: unknown, _state: unknown, place: Place | null) {
    const box = place && this.box();
    if (!box) return;
    if (place.focused) {
      box.tabIndex = 0;
      box.focus({ preventScroll: true });
    }
    box.scrollLeft = place.left;
    box.scrollTop = place.top;
  }
  render() {
    return (
      <div ref={this.attach} className="min-w-0 max-w-full">
        {this.props.children}
      </div>
    );
  }
}

const loadTable = () => import('./answerTable');

/**
 * A table of an answer: Nodaic's `AnswerTable` once its code is here, the plain `ProseTable` until then and while the
 * text streams (`plain`, the parser's own rows). No data fetch, transcript update or model call.
 */
export const DataTable = memo(function DataTable({
  columns,
  rows,
  label,
  visual = false,
  plain,
  inText = false,
  rowIds,
  selectedId,
  onSelect,
}: Readonly<
  RowSelection & {
    columns: readonly TableColumn[];
    rows: readonly TableRow[];
    label?: string;
    /** Mark comparable values and status words. */
    visual?: boolean;
    /** The rows as they arrive; the table has no controls then. */
    plain?: ReactNode;
    /** The table stands in an answer's text, which styles it. */
    inText?: boolean;
  }
>) {
  // Without that code there are no pages, so all rows are drawn.
  const [lost, setLost] = useState(false);
  const late = useLateCode(!plain && loadTable, () => setLost(true));
  const ids = useMemo(() => sourceIds(rowIds, rows.length), [rowIds, rows.length]);
  const [heading, setHeading] = useState('');
  const named = useCallback((element: HTMLDivElement | null) => {
    if (element) setHeading(headingBefore(element));
  }, []);
  const name =
    label ??
    `Table: ${
      heading ||
      columns
        .slice(0, 3)
        .map((column) => column.name)
        .join(', ')
    }`;
  const table = useMemo(() => {
    const bars = visual ? barColumns(columns, rows) : null;
    // A short table has one comparison to read: the first right-aligned measure.
    const comparison =
      rows.length <= SHORT_TABLE && columns.length <= 4
        ? (bars?.findIndex((max, i) => !!max && columns[i].align === 'right') ?? -1)
        : -1;
    const statuses = visual ? statusColumns(columns, rows) : null;
    // Columns of paths as plain text: on a phone they wrap after a separator, so the figures beside them stay on screen.
    const paths = columns.map((_, index) => rows.some((row) => PATH_VALUE.test(String(row.values[index] ?? ''))));
    const heads = columns.map((column, index): AnswerHead => {
      const head = {
        header: { text: column.name, node: <>{column.heading ?? column.name}</> },
        align: align(column.align),
      };
      if (bars?.[index] && (comparison < 0 || comparison === index)) return { ...head, show: 'bar' };
      // A number with a leading zero is a label ("002"): it sorts and filters as text.
      const label = column.category || rows.some((row) => /^0\d+$/.test(String(row.values[index] ?? '')));
      return label ? { ...head, kind: 'text' } : head;
    });
    const body = rows.map((row) =>
      columns.map((column, index): AnswerText => {
        const value = row.values[index];
        const cell = row.cells[index];
        // Only replace plain words. Preserve links, code and other structured content. The settled Markdown pass wraps
        // outcome words in a tone span.
        const status =
          late &&
          !column.category &&
          statuses?.[index] &&
          (typeof cell === 'string' ||
            (isValidElement<ElementProps>(cell) && cell.type === 'span' && typeof cell.props.children === 'string'))
            ? cellStatus(value)
            : null;
        let node = paths[index] ? breakPaths(cell) : cell;
        if (late && status) {
          const [state, word] = STATES[status];
          // A bare mark ("✓") gets its word.
          const written = /\p{L}/u.test(String(value)) ? String(value).trim() : word;
          node = <late.StateCell state={state}>{written[0].toUpperCase() + written.slice(1)}</late.StateCell>;
        }
        return { text: String(value ?? ''), node: <>{node}</> };
      }),
    );
    return { heads, body };
  }, [columns, rows, visual, late]);
  const current = ids && selectedId ? rows.findIndex((row) => ids[row.id] === selectedId) : -1;
  const select =
    ids && onSelect
      ? {
          current: current < 0 ? null : current,
          // A second press keeps the row chosen.
          onCurrentChange: (key: number | null) => key !== null && onSelect(ids[rows[key].id]),
        }
      : {};

  let content: ReactElement;
  if (plain) {
    content = (
      <ProseTable boxed aria-label="Table">
        {plain}
      </ProseTable>
    );
  } else if (late) {
    content = <late.AnswerTable caption={name} columns={table.heads} rows={table.body} {...select} />;
  } else {
    const shown = lost || rows.length < PAGED_ROWS ? table.body : table.body.slice(0, PAGE_ROWS);
    const side = (index: number) => ({ textAlign: columns[index].align });
    content = (
      <ProseTable boxed aria-label={name}>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index} scope="col" style={side(index)}>
                {column.heading ?? column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((cells, at) => (
            <tr key={at}>
              {cells.map((cell, index) => (
                <td key={index} style={side(index)}>
                  {typeof cell === 'string' ? cell : cell.node}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </ProseTable>
    );
    // Outside an answer's text (a chart's rows), the plain table needs the text's styles.
    if (!inText) content = <Prose compact>{content}</Prose>;
  }
  return (
    <KeepPlace swap={plain ? 0 : late ? 2 : 1} place={named}>
      {content}
      {!plain && rows.length === 0 && (
        <Text as="div" caption tone="neutral">
          No rows
        </Text>
      )}
    </KeepPlace>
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

const NOTHING = { columns: [], rows: [] };

/** Set inside a reply's table: a file there is a path in code, not a chip, so a column of paths reads alike. */
export const InTableContext = createContext(false);

/** Use the parser's React cells unchanged; only row order and visibility change. */
export function MarkdownTable({ children, streaming }: Readonly<{ children?: ReactNode; streaming: boolean }>) {
  const data = useMemo(() => {
    // A table that still streams stays the parser's own, so a delta costs no reading of its cells.
    if (streaming) return null;
    const sections = elements(children);
    const head = sections.find((section) => section.type === 'thead');
    const body = sections.find((section) => section.type === 'tbody');
    const headers = elements(elements(head?.props.children)[0]?.props.children);
    if (!headers.length) return null;
    const rows = elements(body?.props.children).map((row, id) => {
      const cells = elements(row.props.children).map((cell) => cell.props.children);
      return { id, cells, values: cells.map((cell) => cellText(cell).trim()) };
    });
    return {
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
  // Streaming tables and tables without a header keep the parser markup.
  const shown = { ...(data ?? NOTHING), plain: data ? undefined : children, inText: true };
  // The bars are drawn inside a boundary: a throw while working them out shows today's plain table.
  return (
    <InTableContext.Provider value>
      <VisualBoundary fallback={<DataTable {...shown} />}>
        <DataTable {...shown} visual />
      </VisualBoundary>
    </InTableContext.Provider>
  );
}
