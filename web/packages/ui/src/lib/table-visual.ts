// Which columns of a reply's table get in-cell bars. Pure: no DOM, no React, so the unit tests run
// in node. Any doubt returns null for that column, and the table reads as it does today.

type Value = string | number | null;

// Numbers as tables print them: a sign, a leading currency symbol, thousands separators and a
// trailing percent. Leading zeros (IDs), dates and other units remain text.
const formatted = /^([+-]?)(\p{Sc}?)((?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(%?)$/u;
export function numeric(v: Value): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const match = v == null ? null : formatted.exec(v);
  const n = match ? Number(match[1] + match[3].replaceAll(',', '')) : NaN;
  return Number.isFinite(n) ? n : null;
}

// A figure with one unit from a closed set (owner, 2026-10-28): times, sizes and counts, each scaled
// within its family so a column of "812 ms" and "41 s" compares. "B" is billions, as in token counts.
const UNITS: Record<string, { family: string; scale: number }> = {
  ms: { family: 'time', scale: 1e-3 },
  s: { family: 'time', scale: 1 },
  min: { family: 'time', scale: 60 },
  h: { family: 'time', scale: 3600 },
  KB: { family: 'bytes', scale: 1024 },
  MB: { family: 'bytes', scale: 1024 ** 2 },
  GB: { family: 'bytes', scale: 1024 ** 3 },
  TB: { family: 'bytes', scale: 1024 ** 4 },
  KiB: { family: 'bytes', scale: 1024 },
  MiB: { family: 'bytes', scale: 1024 ** 2 },
  GiB: { family: 'bytes', scale: 1024 ** 3 },
  K: { family: 'count', scale: 1e3 },
  M: { family: 'count', scale: 1e6 },
  B: { family: 'count', scale: 1e9 },
};
const withUnit = /^((?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?:\.\d+)?|0?\.\d+)\s?([a-zA-Z]{1,3})$/;

/** A figure with a known unit, scaled within its family ("812 ms" → 0.812, time), else null. */
function unitFigure(v: Value): { n: number; family: string } | null {
  const match = typeof v === 'string' ? withUnit.exec(v.trim()) : null;
  const u = match && UNITS[match[2]];
  if (!u) return null;
  const n = Number(match[1].replaceAll(',', '')) * u.scale;
  return Number.isFinite(n) ? { n, family: u.family } : null;
}

/** A cell's size for bars and sorting: its number, or its unit figure scaled within its family. */
export function magnitude(v: Value): number | null {
  return numeric(v) ?? unitFigure(v)?.n ?? null;
}

/** The unit a numeric cell prints with: its currency symbol and percent sign, if any. */
function unit(v: Value): string {
  const match = typeof v === 'string' ? formatted.exec(v) : null;
  return match ? match[2] + match[4] : '';
}

/** Headers that name a label rather than a quantity. */
const LABEL_HEADER =
  /(?:^|[^a-z])(?:ids?|uuid|code|zip|postal|port|pid|line|year|version|date|timestamp|serial|sku|ticket|rank|index)(?:$|[^a-z])|#/i;
export function isIdentifier(name: string): boolean {
  return /^run$/i.test(name.trim()) || LABEL_HEADER.test(name.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

export function missing(v: Value): boolean {
  return v == null || v === '' || v === '—' || v === '–' || v === '-' || v === 'N/A';
}
const MAX_ROWS = 500;
const MAX_COLUMNS = 12;
// A short comparison needs evidence that these are measurements, not arbitrary row labels.
const MEASURE_HEADER = /\b(?:duration|latency|elapsed|milliseconds?|seconds?|minutes?|hours?|ms|[KMGT]i?B|bytes?)\b/i;

/**
 * Each column's largest value when its cells read as one quantity, else null: every non-empty cell
 * numeric and ≥ 0, one unit (the same currency symbol and percent sign, or
 * none), not a label header, not all years (1900–2100 integers), not the row numbers 1..n, not all
 * plain whole numbers of one or two digits (small counts read as text), and a largest value above 0.
 * Chart measures and values with known units need two numbers. Unlabelled numbers need four.
 * Tables past 500 rows or 12 columns get no bars.
 */
export function barColumns(
  columns: readonly { name: string; category?: boolean; measure?: boolean }[],
  rows: readonly { values: readonly Value[] }[],
): (number | null)[] | null {
  if (rows.length > MAX_ROWS || columns.length > MAX_COLUMNS) return null;
  return columns.map((column, index) => {
    if (column.category || isIdentifier(column.name)) return null;
    const cells = rows.map((row) => row.values[index]).filter((v) => !missing(v));
    if (cells.length < 2) return null;
    // Every cell a figure of one unit family ("41 s", "812 ms"), or every cell a plain number in one unit.
    const figures = cells.map(unitFigure);
    if (figures.every((f) => f && f.family === figures[0]!.family)) {
      const max = Math.max(...figures.map((f) => f!.n));
      return max > 0 ? max : null;
    }
    const suffix = unit(cells[0]);
    if (cells.some((v) => unit(v) !== suffix)) return null;
    const measure =
      (column.measure && cells.every((value) => typeof value === 'number')) ||
      MEASURE_HEADER.test(column.name) ||
      !!suffix;
    if (!measure && cells.length < 4) return null;
    const values: number[] = [];
    for (const cell of cells) {
      const n = numeric(cell);
      if (n === null || n < 0) return null;
      values.push(n);
    }
    if (!suffix && values.every((n) => /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(String(n))))
      return null;
    if (values.every((n) => Number.isInteger(n) && n >= 1900 && n <= 2100)) return null;
    if (!measure && values.every((n, i) => n === i + 1)) return null;
    if (!measure && values.every((n) => Number.isInteger(n) && n < 100)) return null;
    const max = Math.max(...values);
    return max > 0 ? max : null;
  });
}

export type CellStatus = 'ok' | 'fail' | 'warn' | 'skip';
const STATUS_WORDS: Record<string, CellStatus> = {
  pass: 'ok',
  passed: 'ok',
  ok: 'ok',
  success: 'ok',
  succeeded: 'ok',
  '✓': 'ok',
  '✔': 'ok',
  '✅': 'ok',
  fail: 'fail',
  failed: 'fail',
  failure: 'fail',
  error: 'fail',
  '✗': 'fail',
  '✖': 'fail',
  '❌': 'fail',
  warn: 'warn',
  warning: 'warn',
  '⚠': 'warn',
  skip: 'skip',
  skipped: 'skip',
  '⏭': 'skip',
};

/** A cell's status when its whole text is a status word or mark ("pass", "Failed", "✓", "⚠️"), else null. */
export function cellStatus(v: Value): CellStatus | null {
  if (typeof v !== 'string') return null;
  const word = v.trim().toLowerCase().replaceAll('\uFE0F', '');
  return Object.hasOwn(STATUS_WORDS, word) ? STATUS_WORDS[word] : null;
}

const LEVEL_TONES: Record<string, string> = {
  critical: 'text-error',
  p0: 'text-error',
  high: 'text-error',
  p1: 'text-error',
  medium: 'text-warning',
  p2: 'text-warning',
  low: 'text-muted',
  p3: 'text-muted',
};
const STATUS_TONES = { ok: 'text-success', fail: 'text-error', warn: 'text-warning', skip: 'text-muted' } as const;

/** The color of a cell that names a level, in a column headed Severity, or an outcome, in one headed Status or Result. */
export function cellTone(column: string, v: Value): string | undefined {
  const text = String(v ?? '').trim();
  const head = column.trim().toLowerCase();
  if (head === 'severity') return LEVEL_TONES[text.toLowerCase()];
  if (head !== 'status' && head !== 'result') return undefined;
  // The word alone, or a mark with words after it ("✅ Fixed").
  const [mark = text] = /^[^\p{L}\p{N}\s]+(?=\s)/u.exec(text) ?? [];
  const status = /^(?:done|fixed)$/i.test(text) ? 'ok' : cellStatus(mark);
  return status ? STATUS_TONES[status] : undefined;
}

/** Each column whose every non-empty cell, two or more, is a status (`cellStatus`): drawn as toned labels. */
export function statusColumns(
  columns: readonly { name: string }[],
  rows: readonly { values: readonly Value[] }[],
): boolean[] | null {
  if (rows.length > MAX_ROWS || columns.length > MAX_COLUMNS) return null;
  return columns.map((_, index) => {
    const cells = rows.map((row) => row.values[index]).filter((v) => v != null && v !== '');
    return cells.length >= 2 && cells.every((v) => cellStatus(v) !== null);
  });
}
