// The diffs of the changed files: each is read when the reader comes near it, and again when its file changed.
import type { ChangeFile, FileDiff } from '../../api';
import { describeError } from '../../api';
import { fileDigest } from '../../lib/review';

/** Reads at one time: each is a git command of the service. */
const AT_ONCE = 3;

export interface ReadDiff {
  /** What the file was as this was read (fileDigest). */
  digest: string;
  /** Null when the first read failed. */
  file: FileDiff | null;
  error: string | null;
}

export class DiffReader {
  #read: ReadonlyMap<string, ReadDiff>;
  /** The files of the list as they are now. */
  #now = new Map<string, string>();
  /** The paths that were asked for, the first one first. */
  #wanted = new Set<string>();
  readonly #running = new Map<string, AbortController>();
  readonly #tell = new Set<() => void>();
  readonly #load: (path: string, signal: AbortSignal) => Promise<FileDiff>;

  /** `read`: what an earlier reader read. */
  constructor(
    load: (path: string, signal: AbortSignal) => Promise<FileDiff>,
    read: ReadonlyMap<string, ReadDiff> = new Map(),
  ) {
    this.#load = load;
    this.#read = read;
  }

  /** What was read. It is a new map when something in it changed. */
  get read(): ReadonlyMap<string, ReadDiff> {
    return this.#read;
  }

  subscribe(tell: () => void): () => void {
    this.#tell.add(tell);
    return () => this.#tell.delete(tell);
  }

  /** The list changed: what is read and changed since is read again, with its last lines there until then. */
  list(files: readonly ChangeFile[]): void {
    this.#now = new Map(files.map((f) => [f.path, fileDigest(f)]));
    for (const [path, controller] of this.#running)
      if (!this.#now.has(path)) {
        controller.abort();
        this.#running.delete(path);
      }
    if ([...this.#read.keys()].some((path) => !this.#now.has(path)))
      this.#set(new Map([...this.#read].filter(([path]) => this.#now.has(path))));
    this.#more();
  }

  need(paths: Iterable<string>): void {
    for (const path of paths) this.#wanted.add(path);
    this.#more();
  }

  /** After a failure, on the press of a person. */
  again(path: string): void {
    const was = this.#read.get(path);
    if (was) this.#set(new Map(this.#read).set(path, { ...was, digest: '' }));
    this.need([path]);
  }

  stop(): void {
    for (const controller of this.#running.values()) controller.abort();
    this.#running.clear();
  }

  #set(read: ReadonlyMap<string, ReadDiff>): void {
    this.#read = read;
    for (const tell of this.#tell) tell();
  }

  #more(): void {
    for (const path of this.#wanted) {
      if (this.#running.size >= AT_ONCE) return;
      const digest = this.#now.get(path);
      if (digest === undefined || this.#running.has(path) || this.#read.get(path)?.digest === digest) continue;
      const controller = new AbortController();
      this.#running.set(path, controller);
      void this.#load(path, controller.signal)
        .then(
          (file): ReadDiff => ({ digest, file, error: null }),
          (e: unknown): ReadDiff => ({ digest, file: this.#read.get(path)?.file ?? null, error: describeError(e) }),
        )
        .then((came) => {
          if (this.#running.get(path) !== controller) return;
          this.#running.delete(path);
          this.#set(new Map(this.#read).set(path, came));
          this.#more();
        });
    }
  }
}
