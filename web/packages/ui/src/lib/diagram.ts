/**
 * Diagram rendering (docs/reference/web-design-notes.md, "Diagrams in a sandboxed frame"). Mermaid runs only inside one
 * hidden `<iframe sandbox="allow-scripts">` served from `/diagram-frame.html` with its own CSP.
 * The first part is the message protocol both sides share; the rest is the page side, which
 * never inlines what comes back: the SVG string is shown as a `data:` image.
 *
 * The frame has an opaque origin, so the page must post to `'*'` and check `event.source`; the
 * frame answers to the origin the request came from. Each side validates what it receives.
 */

import { SERIES_TOKENS } from './chart.ts';
import { currentPalette } from './theme.ts';

/**
 * A diagram's header, one of `types`, after any front matter, directives and comments. Whitespace is read in one place
 * only between two parts, so a source that has no header is refused in one pass over it.
 */
export const diagramHeader = (types: string) =>
  new RegExp(String.raw`^\s*(?:---\n[\s\S]*?\n---[^\S\n]*\n\s*)?(?:%%[^\n]*\n\s*)*(?:${types})\b`);

export interface DiagramRender {
  id: string;
  source: string;
  /** Mermaid theme variables, resolved from the page's tokens. */
  theme: Record<string, string>;
}

export type DiagramRequest = DiagramRender;

export interface DiagramRendered {
  id: string;
  svg: string;
  /** Intrinsic size from the SVG's viewBox, so the page can size the image before it loads. */
  width: number;
  height: number;
}

export interface DiagramFailed {
  id: string;
  error: string;
}

export type DiagramReply = DiagramRendered | DiagramFailed;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function parseRequest(data: unknown): DiagramRequest | null {
  if (!isRecord(data) || typeof data.id !== 'string') return null;
  if (typeof data.source !== 'string' || !isRecord(data.theme)) return null;
  const theme: Record<string, string> = {};
  for (const [k, v] of Object.entries(data.theme)) if (typeof v === 'string') theme[k] = v;
  return { id: data.id, source: data.source, theme };
}

export function parseReply(data: unknown): DiagramReply | null {
  if (!isRecord(data) || typeof data.id !== 'string') return null;
  if (typeof data.error === 'string') return { id: data.id, error: data.error };
  if (typeof data.svg === 'string' && typeof data.width === 'number' && typeof data.height === 'number') {
    return { id: data.id, svg: data.svg, width: data.width, height: data.height };
  }
  return null;
}

/**
 * The SVG with an intrinsic size: Mermaid's root says `width="100%"`, which as an image means
 * the browser's 300×150 default, so the viewBox's size (or, without one, the root's own pixel
 * width and height) is written onto the root. Null when the markup states no size.
 */
export function intrinsicSize(svg: string): { svg: string; width: number; height: number } | null {
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open) return null;
  const tag = open[0];
  // Two steps, the attribute then its four numbers, so neither pattern is too complex.
  const boxValue = /\bviewBox\s*=\s*["']([^"']*)["']/.exec(tag)?.[1] ?? '';
  const box = /^\s*-?[\d.]+[\s,]+-?[\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*$/.exec(boxValue);
  const px = (name: string) => (/^[\d.]+(?:px)?$/.test(attr(tag, name)) ? Number.parseFloat(attr(tag, name)) : 0);
  const width = Math.ceil(box ? Number(box[1]) : px('width'));
  const height = Math.ceil(box ? Number(box[2]) : px('height'));
  if (!(width > 0 && height > 0)) return null;
  const sized = tag
    .replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, '')
    .replace(/^<svg/, `<svg width="${width}" height="${height}"`);
  return { svg: sized + svg.slice(open.index + tag.length), width, height };
}

const attr = (tag: string, name: string): string =>
  new RegExp(String.raw`\s${name}\s*=\s*["']([^"']*)["']`).exec(tag)?.[1]?.trim() ?? '';

export const FRAME_PATH = '/diagram-frame.html';
const RENDER_TIMEOUT = 10_000;

export interface Rendered {
  svg: string;
  width: number;
  height: number;
}

export class DiagramError extends Error {
  /** True when a retry could succeed (the frame stalled); parse errors are not transient. */
  readonly transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.transient = transient;
  }
}

/** The longest reason the note under a block that did not render shows. */
const REASON_MAX = 200;

/**
 * Why a block did not render, in one line for its note. A Mermaid parse error's first line is
 * only its header ("Parse error on line 1:", then the source with a caret under it), so its last
 * line, what was expected and what came instead, follows it. A long list of expected tokens is
 * cut in the middle, so the end stays.
 */
export function errorReason(message: string): string {
  const lines = message
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  let reason = lines[0] ?? '';
  if (reason.endsWith(':') && lines.length > 1) reason += ` ${lines.at(-1)}`;
  if (reason.length <= REASON_MAX) return reason;
  const half = (REASON_MAX - 1) / 2;
  return `${reason.slice(0, Math.ceil(half))}…${reason.slice(-Math.floor(half))}`;
}

interface Pending {
  id: string;
  request: Omit<DiagramRender, 'id'>;
  resolve: (r: Rendered) => void;
  reject: (e: DiagramError) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * One request in flight at a time, each with a deadline. Transport-agnostic: `send` posts a
 * request; `receive` takes whatever arrived on the message channel and says whether it was the
 * awaited reply. A missed deadline rejects the request and calls `onStall`, so the owner can
 * replace the frame.
 */
export class DiagramQueue {
  private readonly waiting: Pending[] = [];
  private current: Pending | null = null;
  private seq = 0;
  private readonly send: (req: DiagramRequest) => void;
  private readonly timeoutMs: number;
  private readonly onStall: () => void;

  constructor(send: (req: DiagramRequest) => void, timeoutMs = RENDER_TIMEOUT, onStall: () => void = () => {}) {
    this.send = send;
    this.timeoutMs = timeoutMs;
    this.onStall = onStall;
  }

  render(source: string, theme: Record<string, string>): Promise<Rendered> {
    return new Promise((resolve, reject) => {
      // Mermaid uses the id as a DOM id: it must start with a letter.
      this.waiting.push({ id: `d${++this.seq}`, request: { source, theme }, resolve, reject });
      this.next();
    });
  }

  receive(data: unknown): boolean {
    const reply = parseReply(data);
    const p = this.current;
    if (!reply || !p || reply.id !== p.id) return false;
    clearTimeout(p.timer);
    this.current = null;
    if ('error' in reply) p.reject(new DiagramError(reply.error, false));
    else p.resolve({ svg: reply.svg, width: reply.width, height: reply.height });
    this.next();
    return true;
  }

  /** A discarded frame cannot serve any requests already assigned to it. */
  fail(error: DiagramError) {
    if (this.current) {
      clearTimeout(this.current.timer);
      this.current.reject(error);
      this.current = null;
    }
    for (const pending of this.waiting.splice(0)) pending.reject(error);
  }

  private next() {
    if (this.current || this.waiting.length === 0) return;
    const p = this.waiting.shift()!;
    this.current = p;
    p.timer = setTimeout(() => {
      if (this.current !== p) return;
      this.current = null;
      p.reject(new DiagramError('The diagram took too long to render', true));
      this.onStall();
      this.next();
    }, this.timeoutMs);
    this.send({ id: p.id, ...p.request });
  }
}

export { fenceClosed } from './markdown.ts';

export const svgDataUrl = (svg: string): string => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

/** Mermaid `base` theme variables, each a DESIGN.md colour token. */
const THEME_TOKENS: Record<string, string> = {
  background: 'canvas',
  primaryColor: 'raised',
  primaryTextColor: 'ink',
  primaryBorderColor: 'hairline-strong',
  secondaryColor: 'accent-wash',
  secondaryTextColor: 'ink',
  secondaryBorderColor: 'hairline-strong',
  tertiaryColor: 'surface',
  tertiaryTextColor: 'ink',
  tertiaryBorderColor: 'hairline',
  lineColor: 'muted',
  textColor: 'body',
  titleColor: 'ink',
  edgeLabelBackground: 'canvas',
  clusterBkg: 'surface',
  clusterBorder: 'hairline',
  noteBkgColor: 'warning-wash',
  noteTextColor: 'ink',
  noteBorderColor: 'hairline-strong',
  actorLineColor: 'hairline-strong',
  signalColor: 'body',
  signalTextColor: 'body',
  activationBkgColor: 'accent-wash',
  activationBorderColor: 'accent',
  errorBkgColor: 'error-wash',
  errorTextColor: 'error',
  // A gantt's bars in the washes, as a sequence diagram's activations are; Mermaid's own are white and lightgrey in either scheme.
  taskBkgColor: 'accent-wash',
  taskBorderColor: 'accent',
  activeTaskBkgColor: 'warning-wash',
  activeTaskBorderColor: 'warning',
  doneTaskBkgColor: 'surface',
  doneTaskBorderColor: 'hairline-strong',
  critBkgColor: 'error-wash',
  critBorderColor: 'error',
  todayLineColor: 'error',
  gridColor: 'hairline',
  sectionBkgColor: 'surface',
  sectionBkgColor2: 'surface',
  altSectionBkgColor: 'canvas',
  // A pie's slices are parted by the conversation canvas, and its text sits on the series tones.
  pieStrokeColor: 'canvas',
  pieSectionTextColor: 'raised',
};

/**
 * The page's sans. The frame cannot fetch the page's fonts (font fetches need CORS, which an
 * opaque origin never passes) and an SVG shown as an image cannot either, so the frame bundles
 * Figtree, measures with it and embeds it in each SVG; the system stack is the fallback.
 */
export const DIAGRAM_FONT = "'Figtree Variable', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

let theme: { palette: string; variables: Record<string, string> } | null = null;

/** Theme variables from the live tokens in the current look and scheme; a token that is not emitted is left to Mermaid's default. */
export function diagramTheme(): Record<string, string> {
  const palette = currentPalette();
  if (theme?.palette === palette) return theme.variables;
  const style = getComputedStyle(document.documentElement);
  // 14px, matched by the sequence sizes in the frame: Mermaid measures with the theme size and
  // draws sequence text with its own, and a mismatch overflows the boxes.
  const out: Record<string, string> = {
    fontFamily: DIAGRAM_FONT,
    fontSize: '14px',
    pieTitleTextSize: '16px',
    pieSectionTextSize: '13px',
    pieLegendTextSize: '13px',
    pieOuterStrokeWidth: '0px',
    pieOpacity: '1',
  };
  for (const [variable, token] of Object.entries(THEME_TOKENS)) {
    const value = style.getPropertyValue(`--color-${token}`).trim();
    if (value) out[variable] = value;
  }
  // Mermaid derives its series colours by turning the primary's hue, and ours is white or near-black, so
  // every slice, section and branch came out the same grey. They take the chart series tones instead
  // (DESIGN.md), which carry `raised` text at 4.5:1 or more.
  const series = SERIES_TOKENS.map((token) => style.getPropertyValue(`--color-${token}`).trim());
  const raised = style.getPropertyValue('--color-raised').trim();
  if (raised && series.every(Boolean)) {
    for (let i = 0; i < 12; i++) {
      const tone = series[i % series.length];
      out[`pie${i + 1}`] = out[`cScale${i}`] = tone;
      out[`cScaleLabel${i}`] = raised;
      if (i < 8) {
        out[`git${i}`] = tone;
        out[`gitBranchLabel${i}`] = raised;
      }
    }
  }
  // Mermaid lightens what it derives unless told the scheme is dark; any string is true to it, so light sends none.
  if (document.documentElement.dataset.theme === 'dark') out.darkMode = 'true';
  theme = { palette, variables: out };
  return out;
}

let frame: HTMLIFrameElement | null = null;
let queue: DiagramQueue | null = null;
let loaded: Promise<void> | null = null;
let removeFrameListeners: (() => void) | null = null;
/** How many rendered diagrams stay in memory: each SVG carries its font, about 30 KB. */
export const KEPT_DIAGRAMS = 50;
const cache = new Map<string, Promise<Rendered>>();

function dropFrame() {
  removeFrameListeners?.();
  removeFrameListeners = null;
  queue?.fail(new DiagramError('The diagram renderer stopped responding', true));
  frame?.remove();
  frame = null;
  queue = null;
  loaded = null;
}

/**
 * The shared frame, created on the first diagram. Invisible but laid out at a real size:
 * Mermaid measures text, and some diagrams (gantt, charts) take their width from the page.
 */
function ensureFrame(): { queue: DiagramQueue; loaded: Promise<void> } {
  if (frame && queue && loaded) return { queue, loaded };
  const el = document.createElement('iframe');
  el.setAttribute('sandbox', 'allow-scripts');
  el.setAttribute('aria-hidden', 'true');
  el.tabIndex = -1;
  el.title = 'Diagram renderer';
  el.className = 'pointer-events-none fixed top-0 left-0 -z-10 h-150 w-200 opacity-0';
  el.src = FRAME_PATH;
  const q = new DiagramQueue((req) => el.contentWindow?.postMessage(req, '*'), RENDER_TIMEOUT, dropFrame);
  const onMessage = (e: MessageEvent) => {
    // The sandboxed frame has an opaque origin, so its messages carry "null".
    if (e.source !== el.contentWindow || e.origin !== 'null') return;
    q.receive(e.data);
  };
  window.addEventListener('message', onMessage);
  removeFrameListeners = () => window.removeEventListener('message', onMessage);
  frame = el;
  queue = q;
  // The local promise is returned: a frame that fails on append (an environment without frames) drops the module's copy at once.
  const ready = new Promise<void>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      el.removeEventListener('load', onLoad);
      el.removeEventListener('error', onError);
    };
    const onLoad = () => {
      clear();
      resolve();
    };
    const onError = () => {
      clear();
      dropFrame();
      reject(new DiagramError('The diagram renderer could not load', true));
    };
    const timer = setTimeout(onError, RENDER_TIMEOUT);
    el.addEventListener('load', onLoad, { once: true });
    el.addEventListener('error', onError, { once: true });
  });
  loaded = ready;
  document.body.append(el);
  return { queue: q, loaded: ready };
}

/** How long scrolling must pause before a diagram renders. */
const SCROLL_PAUSE = 150;
let lastScroll = -Infinity;
let watchingScroll = false;

/**
 * Resolves once no scroll has happened for SCROLL_PAUSE. The frame runs Mermaid on the page's main
 * thread, and one render takes tens of milliseconds, so a render while the reader scrolls drops frames.
 */
function scrollPaused(): Promise<void> {
  if (!watchingScroll) {
    watchingScroll = true;
    document.addEventListener(
      'scroll',
      () => {
        lastScroll = Date.now();
      },
      { capture: true, passive: true },
    );
  }
  return new Promise((resolve) => {
    const check = () => {
      const wait = lastScroll + SCROLL_PAUSE - Date.now();
      if (wait > 0) setTimeout(check, wait);
      else resolve();
    };
    check();
  });
}

async function renderWhenReady(source: string, variables: Record<string, string>): Promise<Rendered> {
  // A different request can stall and discard the frame while this one waits for scrolling to stop.
  for (;;) {
    const target = ensureFrame();
    await target.loaded;
    await scrollPaused();
    if (target.queue === queue) return target.queue.render(source, variables);
  }
}

/** Renders Mermaid source to an SVG string; the same source renders once per page and scheme while among the last `KEPT_DIAGRAMS` used. */
export function renderDiagram(source: string): Promise<Rendered> {
  const key = `${document.documentElement.dataset.theme ?? ''}\n${source}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const p = renderWhenReady(source, diagramTheme());
  cache.set(key, p);
  for (const old of cache.keys()) {
    if (cache.size <= KEPT_DIAGRAMS) break;
    cache.delete(old);
  }
  p.catch((err: unknown) => {
    if (err instanceof DiagramError && err.transient && cache.get(key) === p) cache.delete(key);
  });
  return p;
}
