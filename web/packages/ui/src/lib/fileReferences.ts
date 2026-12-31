import type { Item, ResolvedFile } from '../api';
import { looksLikePath, hintPath } from './filePaths.ts';
import { isFileDeclaration } from './transcript.ts';

/** Room for each file a long conversation names, as an answer that is dropped would turn its link back into code. */
export const FILE_CACHE_ENTRIES = 4096;
export const FILE_CACHE_BYTES = 1024 * 1024;
export const FILE_BATCH_PATHS = 64;
export const FILE_BODY_BYTES = 512 * 1024;
const encoder = new TextEncoder();
const localTools = new Set(['view', 'create', 'edit', 'apply_patch', 'uam_show_file']);
const changingTools = new Set(['create', 'edit', 'apply_patch']);
const EXISTS_MS = 30_000;
const MISSING_MS = 5_000;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 30_000;
const SCROLL_COALESCE_MS = 100;

export function localHints(item: Item, workdir: string): string[] {
  if (!item.tool || !localTools.has(item.tool.name)) return [];
  if (item.tool.name === 'uam_show_file' && !isFileDeclaration(item)) return [];
  const paths =
    item.tool.name === 'uam_show_file'
      ? (item.tool.file_paths ?? []).filter((path) => path === item.tool?.declaration?.path)
      : (item.tool.file_paths ?? []);
  return paths.flatMap((path) => {
    const normalized = hintPath(path, workdir);
    return normalized ? [normalized] : [];
  });
}

/** The files that a call read or wrote and that open in the preview: those a file tool names, then each recorded edit. */
export function filesOf(item: Item, workdir: string): string[] {
  const edited = (item.tool?.file_edits ?? []).flatMap((edit) => hintPath(edit.path, workdir) ?? []);
  return [...new Set([...localHints(item, workdir).slice(0, 5), ...edited])];
}
/** The one file that a finished file tool names. A command says its words, whatever it changed. */
export function namedFile(item: Item, workdir: string): string | undefined {
  if (item.tool?.status !== 'completed' || !localHints(item, workdir).length) return undefined;
  const files = filesOf(item, workdir);
  return files.length === 1 ? files[0] : undefined;
}

/** What a path that names something is: a file or folder, by its own path or another (`target`), or one of several files. */
export type FileAnswer = Omit<ResolvedFile, 'path' | 'exists'>;
const A_FILE: FileAnswer = { kind: 'file' };

/**
 * Only resolver answers enter this cache. Errors remain unknown. Once a link, always a link: an "exists" answer
 * stays readable past its time, until another file answers for the path, and a later "missing" does not replace it;
 * the click says that the file is gone. An expired "missing" answer reads as unknown.
 * A name that is not itself a file but means exactly one (`gen.py` for `tools/gen.py`)
 * exists with that file as its answer's target, and a folder (`src/`) exists as a folder.
 */
export class FileCache {
  private readonly entries = new Map<
    string,
    {
      exists: boolean;
      until: number;
      bytes: number;
      stale?: boolean;
      answer?: FileAnswer;
    }
  >();
  /**
   * The paths that tools named, by the source of their items (the Thread, a subagent). They stay for the Thread's
   * lifetime on this page, so a link that relies on one does not go back to code while the page has no items: during a
   * disconnect, or of a subagent that was closed.
   */
  private readonly hints = new Map<string, ReadonlySet<string>>();
  /** Paths that are no file themselves, for the mentions that no search is made for, until when. */
  private readonly noExact = new Map<string, number>();
  expired?: (path: string) => void;
  constructor(expired?: (path: string) => void) {
    this.expired = expired;
  }
  hinted(path: string): boolean {
    return [...this.hints.values()].some((paths) => paths.has(path));
  }
  setHints(source: string, paths: ReadonlySet<string>) {
    this.hints.delete(source);
    this.hints.set(source, paths);
    while (this.hints.size > MAX_HINT_SOURCES) this.hints.delete(this.hints.keys().next().value!);
  }
  bytes = 0;
  get size() {
    return this.entries.size;
  }
  get(path: string, now = Date.now()): boolean | undefined {
    const entry = this.entries.get(path);
    if (!entry) return undefined;
    if (entry.until <= now) {
      if (!entry.exists) {
        this.delete(path);
        this.expired?.(path);
        return undefined;
      }
      if (!entry.stale) {
        entry.stale = true;
        this.expired?.(path);
      }
    }
    this.entries.delete(path);
    this.entries.set(path, entry);
    return entry.exists;
  }
  /** What `path` was last answered to be; the same object until it is answered otherwise. */
  answer(path: string): FileAnswer | undefined {
    const entry = this.entries.get(path);
    return entry?.exists ? (entry.answer ?? A_FILE) : undefined;
  }
  /** Like `answer`, for a mention that only the exact file at `path` may link: null when there is none. */
  exact(path: string, now = Date.now()): FileAnswer | null | undefined {
    if ((this.noExact.get(path) ?? 0) > now) return null;
    const exists = this.get(path, now);
    if (exists === undefined) return undefined;
    const answer = this.answer(path);
    return answer?.kind === 'file' && (!answer.target || answer.project) ? answer : null;
  }
  setNoExact(path: string, now = Date.now()) {
    if (this.noExact.size >= FILE_CACHE_ENTRIES) this.noExact.clear();
    this.noExact.set(path, now + MISSING_MS);
  }
  /** Whether the answer for `path` needs no recheck yet. */
  fresh(path: string, now = Date.now()): boolean {
    const entry = this.entries.get(path);
    return !!entry && entry.until > now;
  }
  set(path: string, exists: boolean, now = Date.now(), answer?: FileAnswer) {
    const known = this.entries.get(path);
    if (!exists && known?.exists) {
      known.until = now + EXISTS_MS;
      known.stale = false;
      return;
    }
    this.delete(path);
    // Count UTF-16 retained strings as well as fixed entry data, conservatively.
    const said = answer && JSON.stringify(answer);
    const bytes = (path.length + (said?.length ?? 0)) * 2 + 64;
    if (bytes > FILE_CACHE_BYTES) return;
    this.entries.set(path, {
      exists,
      until: now + (exists ? EXISTS_MS : MISSING_MS),
      bytes,
      ...(answer ? { answer: said === JSON.stringify(known?.answer) ? known?.answer : answer } : {}),
    });
    this.bytes += bytes;
    while (this.size > FILE_CACHE_ENTRIES || this.bytes > FILE_CACHE_BYTES)
      this.delete(this.entries.keys().next().value!);
  }
  /**
   * A tool changed `path`, so it and the names that end it (`gen.py` for `tools/gen.py`) are to be asked again: a missing
   * one reads as unknown, and a link stays one.
   */
  recheck(path: string) {
    this.noExact.delete(path);
    for (const [known, entry] of this.entries) {
      if (known !== path && !path.endsWith(`/${known}`)) continue;
      if (entry.exists) entry.until = 0;
      else this.delete(known);
    }
  }
  delete(path: string) {
    this.bytes -= this.entries.get(path)?.bytes ?? 0;
    this.entries.delete(path);
  }
  clear() {
    this.hints.clear();
    this.noExact.clear();
    this.entries.clear();
    this.bytes = 0;
  }
}

export function fitsFileBatch(paths: string[], path: string): boolean {
  return (
    paths.length < FILE_BATCH_PATHS &&
    !!path &&
    !path.includes('\0') &&
    encoder.encode(path).length <= 4096 &&
    encoder.encode(JSON.stringify({ paths: [...paths, path] })).length <= FILE_BODY_BYTES
  );
}

/** Asks for the exact paths, or with `search` for the files that names without their folder mean. */
type Resolve = (paths: string[], signal: AbortSignal, search: boolean) => Promise<{ files: ResolvedFile[] }>;
interface Root {
  visible: boolean;
}

const MAX_TASK_CACHES = 32;
const MAX_HINT_SOURCES = 256;
const taskCaches = new WeakMap<object, Map<string, FileCache>>();

/**
 * The answers for one Task folder, kept across lookup lifetimes (Thread switches, history
 * reloads) of the same API client, so an opened Thread shows its known links at once.
 */
export function taskFileCache(client: object, sessionId: string, workdir: string): FileCache {
  let caches = taskCaches.get(client);
  if (!caches) taskCaches.set(client, (caches = new Map()));
  const key = `${sessionId}\n${workdir}`;
  const cache = caches.get(key) ?? new FileCache();
  caches.delete(key);
  caches.set(key, cache);
  while (caches.size > MAX_TASK_CACHES) caches.delete(caches.keys().next().value!);
  return cache;
}

/** One selected task. Candidate text stays in the rendered DOM, never an unbounded request queue. */
export class FileReferences {
  readonly cache: FileCache;
  private readonly sources = new Map<string, { items: readonly Item[]; hints: Set<string> }>();
  private readonly roots = new Map<Element, Root>();
  private attempted = new WeakSet<Element>();
  private nearby = new WeakSet<Element>();
  private visibilityChanged = false;
  private readonly listeners = new Set<() => void>();
  /** How often each path was changed by a completed tool while this lookup lived, for open views to reload. */
  private readonly changes = new Map<string, number>();
  private readonly changeListeners = new Set<() => void>();
  private observer?: IntersectionObserver;
  private controller?: AbortController;
  /** The names to search the folder for, in a request of its own: exact paths do not wait for it. */
  private readonly names = new Set<string>();
  private searching?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private demandFrame?: number;
  private retry?: ReturnType<typeof setTimeout>;
  private scrollTimer?: ReturnType<typeof setTimeout>;
  private firstScan = true;
  private retryDelay = RETRY_MS;
  private epoch = 0;
  private revision = 0;
  private active = false;
  readonly workdir: string;
  private readonly resolve: Resolve;
  constructor(workdir: string, resolve: Resolve, cache = new FileCache()) {
    this.workdir = workdir;
    this.resolve = resolve;
    this.cache = cache;
  }
  private readonly expired = (path: string) => {
    // Expiry permits a fresh lookup of this path, without retrying evictions or errors.
    for (const element of this.roots.keys())
      this.forCandidates(element, (candidate) => {
        if (candidate.dataset.fileReference === path) this.attempted.delete(candidate);
      });
    this.demand();
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.revision;
  subscribeChanges = (listener: () => void) => {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  };
  changeCount = (path: string) => this.changes.get(path) ?? 0;
  /** The changes to every file under folder `dir` ('' is the Thread's folder): an open page reloads when its assets change. */
  folderChangeCount = (dir: string) => {
    let count = 0;
    for (const [path, n] of this.changes) if (!dir || path.startsWith(`${dir}/`)) count += n;
    return count;
  };
  private emit() {
    this.revision++;
    this.listeners.forEach((listener) => listener());
  }
  /**
   * A code span is looked up when it looks like a path; a bare name without an extension (`Makefile`) or a bare dotfile
   * name (`.env`, which prose uses for a kind of file) only when a tool named it.
   */
  eligible(text: string, path: string) {
    return text.includes('/') || (looksLikePath(text) && !/^\.[^.]+$/.test(text)) || this.cache.hinted(path);
  }
  start() {
    this.active = true;
    this.firstScan = true;
    this.cache.expired = this.expired;
    this.observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const root = this.roots.get(entry.target);
          if (root && root.visible !== entry.isIntersecting) {
            root.visible = entry.isIntersecting;
            if (root.visible) this.forCandidates(entry.target, (element) => this.attempted.delete(element));
            changed = true;
          }
        }
        if (changed) this.demand();
      },
      { rootMargin: '200px' },
    );
    for (const element of this.roots.keys()) this.observer.observe(element);
    this.demand();
  }
  stop() {
    this.active = false;
    this.epoch++;
    this.controller?.abort();
    this.searching?.abort();
    this.names.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.demandFrame !== undefined) cancelAnimationFrame(this.demandFrame);
    this.demandFrame = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    if (this.cache.expired === this.expired) this.cache.expired = undefined;
    if (this.scrollTimer !== undefined) clearTimeout(this.scrollTimer);
    this.scrollTimer = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.sources.clear();
    this.attempted = new WeakSet();
    this.nearby = new WeakSet();
    this.emit();
  }
  observe(element: Element) {
    this.roots.set(element, { visible: false });
    this.observer?.observe(element);
    return () => {
      this.observer?.unobserve(element);
      this.roots.delete(element);
      this.demand();
    };
  }
  setItems(source: string, items: readonly Item[]) {
    const previous = this.sources.get(source);
    const oldById = new Map((previous?.items ?? []).map((item) => [item.id, item]));
    const hints = new Set<string>();
    let changed = false;
    let invalidated = false;
    const edited: string[] = [];
    for (const item of items) {
      const before = oldById.get(item.id);
      const paths = localHints(item, this.workdir);
      paths.forEach((path) => hints.add(path));
      if (before?.tool === item.tool) continue;
      const pathsChanged = JSON.stringify(paths) !== JSON.stringify(before ? localHints(before, this.workdir) : []);
      if (pathsChanged) changed = true;
      if (
        item.tool?.status === 'completed' &&
        changingTools.has(item.tool.name) &&
        (before?.tool?.status !== 'completed' || pathsChanged)
      ) {
        for (const path of paths) this.cache.recheck(path);
        if (paths.length) invalidated = true;
        // A source's first items are its history, not edits made while a view is open.
        if (previous) edited.push(...paths);
      }
    }
    if (previous && (previous.hints.size !== hints.size || [...previous.hints].some((path) => !hints.has(path))))
      changed = true;
    this.sources.set(source, { items, hints });
    // A page that waits for its items says nothing of them.
    if (items.length) this.cache.setHints(source, hints);
    if (invalidated) {
      this.epoch++;
      this.controller?.abort();
    }
    if (edited.length) {
      for (const path of edited) this.changes.set(path, this.changeCount(path) + 1);
      this.changeListeners.forEach((listener) => listener());
    }
    if (changed || invalidated) {
      this.attempted = new WeakSet();
      this.emit();
      this.demand();
    }
  }
  /** A closed source's hints stay (`FileCache`), so links that rely on them never drop back to code. */
  removeItems(source: string) {
    const previous = this.sources.get(source);
    if (previous?.items.length) this.sources.set(source, { items: [], hints: previous.hints });
  }
  focus = () => {
    this.attempted = new WeakSet();
    this.emit();
    this.demand();
  };
  scrolled = () => {
    // Coalesce scroll events without changing scrolling or anchoring behavior.
    if (!this.active || this.scrollTimer !== undefined) return;
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = undefined;
      this.visibilityChanged = true;
      this.demand();
    }, SCROLL_COALESCE_MS);
  };
  demand = () => {
    if (!this.active || this.timer !== undefined || this.demandFrame !== undefined) return;
    const schedule = () => {
      this.demandFrame = undefined;
      this.firstScan = false;
      if (!this.active || this.timer !== undefined) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.scan();
      }, 0);
    };
    // Yield the initial mount scan past first paint so thread switches never block paint on layout reads.
    if (this.firstScan && typeof requestAnimationFrame === 'function')
      this.demandFrame = requestAnimationFrame(schedule);
    else schedule();
  };
  private forCandidates(root: Element, visit: (element: HTMLElement) => void) {
    // The candidates are the transcript's own spans and divs (common.tsx), so `dataset` is there.
    root.querySelectorAll<HTMLElement>('[data-file-reference]').forEach(visit);
  }
  private near(candidate: Element, replyNear?: Map<Element, boolean>): boolean {
    if (replyNear) {
      const block =
        typeof candidate.closest === 'function' ? candidate.closest('[data-reply], [data-history-anchor]') : null;
      if (block) {
        let ok = replyNear.get(block);
        if (ok === undefined) {
          const r = block.getBoundingClientRect();
          ok = r.bottom >= -200 && r.top <= window.innerHeight + 200;
          replyNear.set(block, ok);
        }
        if (!ok) return false;
      }
    }
    const rect = candidate.getBoundingClientRect();
    return rect.bottom >= -200 && rect.top <= window.innerHeight + 200 && !!candidate.getClientRects().length;
  }
  private async scan() {
    if (!this.active) return;
    const replyNear = new Map<Element, boolean>();
    if (this.visibilityChanged) {
      this.visibilityChanged = false;
      for (const [element, root] of this.roots) {
        if (!root.visible) continue;
        this.forCandidates(element, (candidate) => {
          const near = this.near(candidate, replyNear);
          if (near && !this.nearby.has(candidate)) this.attempted.delete(candidate);
          if (near) this.nearby.add(candidate);
          else this.nearby.delete(candidate);
        });
      }
    }
    // One request for exact paths at a time. It is short, and its answers keep, so scrolling on does not stop it.
    if (this.controller) return;
    const paths: string[] = [];
    const included = new Set<string>();
    // Those that a mention other than one in plain text asks for: only for these is the folder searched.
    const searched = new Set<string>();
    for (const [element, root] of this.roots) {
      if (!root.visible) continue;
      this.forCandidates(element, (candidate) => {
        const path = candidate.dataset.fileReference;
        if (path && candidate.dataset.exact === undefined) searched.add(path);
        if (!path || this.attempted.has(candidate)) return;
        // Keep marking duplicates after a full batch so a failed answer cannot retry
        // through another spelling of the same visible candidate. No layout reads then.
        if (included.has(path)) {
          this.attempted.add(candidate);
          return;
        }
        if (!fitsFileBatch(paths, path)) return;
        if (!this.near(candidate, replyNear)) return;
        this.nearby.add(candidate);
        if (this.cache.fresh(path) || this.names.has(path)) {
          this.attempted.add(candidate);
          return;
        }
        paths.push(path);
        included.add(path);
        this.attempted.add(candidate);
      });
    }
    if (!paths.length) return;
    const epoch = this.epoch;
    const controller = new AbortController();
    this.controller = controller;
    // Stop showing expired answers before the request returns.
    this.emit();
    try {
      const result = await this.resolve(paths, controller.signal, false);
      if (!this.active || controller.signal.aborted || epoch !== this.epoch) return;
      for (const file of result.files) {
        if (!included.has(file.path)) continue;
        if (!file.search) this.keep(file);
        else {
          this.cache.setNoExact(file.path);
          if (searched.has(file.path)) this.names.add(file.path);
        }
      }
      this.retryDelay = RETRY_MS;
      this.emit();
      void this.searchNames();
    } catch (error) {
      this.failed(error, controller.signal, paths);
    } finally {
      if (this.controller === controller) this.controller = undefined;
      this.demand();
    }
  }
  /** Searches the folder for the names that wait, one request at a time, also when their mentions are out of view by now. */
  private async searchNames() {
    if (!this.active || this.searching) return;
    const paths: string[] = [];
    for (const name of this.names) if (fitsFileBatch(paths, name)) paths.push(name);
    if (!paths.length) return;
    const epoch = this.epoch;
    const controller = new AbortController();
    this.searching = controller;
    try {
      const result = await this.resolve(paths, controller.signal, true);
      if (!this.active || controller.signal.aborted) return;
      this.retryDelay = RETRY_MS;
      // A tool changed a file meanwhile: what this says is from before, so the names are searched for again.
      if (epoch !== this.epoch) return;
      for (const path of paths) this.names.delete(path);
      for (const file of result.files) this.keep(file);
      this.emit();
    } catch (error) {
      for (const path of paths) this.names.delete(path);
      this.failed(error, controller.signal, paths);
    } finally {
      if (this.searching === controller) this.searching = undefined;
      void this.searchNames();
    }
  }
  private keep(file: ResolvedFile) {
    const { path, exists, ...answer } = file;
    const one = exists ? file.kind === 'file' : file.kind === 'directory' || (file.kind === 'file' && file.target);
    if (one || file.matches?.length) this.cache.set(path, true, undefined, answer);
    else if (exists === false && file.kind === 'unavailable') this.cache.set(path, false);
  }
  /**
   * Never cache transport or auth failures. Retry the visible candidates with backoff, as a slow or briefly unreachable
   * instance must not leave them unlinked for good. A refusal (an instance without file lookups) is an answer: they are
   * code, and a new mention asks again.
   */
  private failed(error: unknown, signal: AbortSignal, paths: readonly string[]) {
    if (!this.active || signal.aborted) return;
    const status = (error as { status?: unknown }).status;
    const transient = typeof status !== 'number' || status === 0 || status === 429 || status >= 500;
    if (!transient) {
      // A lost sign-in clears the cache by itself.
      if (status === 401) return;
      for (const path of paths) {
        this.cache.set(path, false);
        this.cache.setNoExact(path);
      }
      this.emit();
      return;
    }
    if (this.retry !== undefined) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.attempted = new WeakSet();
      this.demand();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
  }
}
