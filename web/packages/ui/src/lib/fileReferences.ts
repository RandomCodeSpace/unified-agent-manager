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
/** How many texts on screen name a path, and how many of them take a file that the name only ends. */
interface Wanted {
  all: number;
  search: number;
}

const MAX_TASK_FILES = 32;
const MAX_HINT_SOURCES = 256;
const taskFiles = new WeakMap<object, Map<string, FileReferences>>();

/**
 * The files of one Thread's folder, the same for the life of the page: after a change of the Thread and back, its known
 * links show at once, and its texts need not be drawn again.
 */
export function filesOfTask(client: object, sessionId: string, workdir: string, resolve: Resolve): FileReferences {
  let all = taskFiles.get(client);
  if (!all) taskFiles.set(client, (all = new Map()));
  const key = `${sessionId}\n${workdir}`;
  const files = all.get(key) ?? new FileReferences(workdir, resolve);
  all.delete(key);
  all.set(key, files);
  while (all.size > MAX_TASK_FILES) all.delete(all.keys().next().value!);
  return files;
}

/** Looks up the paths that the texts on screen name (`want`). */
export class FileReferences {
  readonly cache: FileCache;
  private readonly sources = new Map<string, { items: readonly Item[]; hints: Set<string> }>();
  private readonly wanted = new Map<string, Wanted>();
  /** The wanted paths that need no request now: they were asked for, or their answer is fresh. */
  private readonly attempted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  /** How often each path was changed by a completed tool, for open views to reload. */
  private readonly changes = new Map<string, number>();
  private readonly changeListeners = new Set<() => void>();
  private controller?: AbortController;
  /** The names to search the folder for, in a request of its own: exact paths do not wait for it. */
  private readonly names = new Set<string>();
  private searching?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private retryDelay = RETRY_MS;
  private epoch = 0;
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
    this.attempted.delete(path);
    this.demand();
  };
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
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
    this.cache.expired = this.expired;
    this.attempted.clear();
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
    clearTimeout(this.retry);
    this.retry = undefined;
    if (this.cache.expired === this.expired) this.cache.expired = undefined;
    this.sources.clear();
    this.emit();
  }
  /**
   * A text on screen names `path`: it is asked for, unless the answer is known. `changed` is called after each answer to
   * anything. With `exact`, only the file at `path` itself is an answer, so nothing is searched for it.
   */
  want(path: string, changed: () => void, exact = false) {
    const held = this.wanted.get(path) ?? { all: 0, search: 0 };
    if (!held.all || (!exact && !held.search)) this.attempted.delete(path);
    held.all++;
    if (!exact) held.search++;
    this.wanted.set(path, held);
    const stop = this.subscribe(changed);
    this.demand();
    return () => {
      stop();
      held.all--;
      if (!exact) held.search--;
      if (!held.all && this.wanted.get(path) === held) this.wanted.delete(path);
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
      this.attempted.clear();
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
    this.attempted.clear();
    this.demand();
  };
  /** Asks after this task, so that all paths of a text go in one request. */
  private demand() {
    if (!this.active || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.ask();
    }, 0);
  }
  private async ask() {
    // One request for exact paths at a time. It is short, and its answers keep, so scrolling on does not stop it.
    if (!this.active || this.controller) return;
    const paths: string[] = [];
    for (const [path, { search }] of this.wanted) {
      if (this.attempted.has(path)) continue;
      const isNoFile = !search && this.cache.exact(path) === null;
      if (isNoFile || this.cache.fresh(path) || this.names.has(path)) {
        this.attempted.add(path);
        continue;
      }
      if (!fitsFileBatch(paths, path)) continue;
      paths.push(path);
      this.attempted.add(path);
    }
    if (!paths.length) return;
    const included = new Set(paths);
    const epoch = this.epoch;
    const controller = new AbortController();
    this.controller = controller;
    try {
      const result = await this.resolve(paths, controller.signal, false);
      if (!this.active || controller.signal.aborted || epoch !== this.epoch) return;
      for (const file of result.files) {
        if (!included.has(file.path)) continue;
        if (!file.search) this.keep(file);
        else {
          this.cache.setNoExact(file.path);
          if (this.wanted.get(file.path)?.search) this.names.add(file.path);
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
   * Never cache transport or auth failures. Retry the wanted paths with backoff, as a slow or briefly unreachable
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
      this.attempted.clear();
      this.demand();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
  }
}
