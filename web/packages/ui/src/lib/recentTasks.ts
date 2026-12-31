import type { SessionDetail, SnapshotData, UpdateData } from '../api';
import type { State } from '../state';

/** How many threads the page keeps ready: their state here, and what they drew (components/ThreadPanes.tsx). */
export const MAX_TASKS = 5;
const MAX_BYTES = 16 * 1024 * 1024;

/** A thread as the page left it. */
export interface KeptThread {
  detail: SessionDetail;
  /** The number that its record had (State.detailGeneration); none when it was never on screen. */
  generation?: number;
  agentSteps?: State['agentSteps'];
}

/** In-memory presentation only. A hit never confirms status or permits an action. */
export class RecentTasks {
  private readonly entries = new Map<string, { kept: KeptThread; bytes: number }>();
  private epoch = '';
  private retained = 0;

  get size() {
    return this.entries.size;
  }
  /** UTF-16 strings plus fixed object charges, not a total heap measurement. */
  get bytes() {
    return this.retained;
  }

  /** Only a negotiated snapshot establishes the current service instance. */
  confirm(snapshot: SnapshotData) {
    if (snapshot.representation !== 'compact-v1' || !snapshot.epoch || !snapshot.detail_stream) {
      this.clear();
      return;
    }
    this.setEpoch(snapshot.epoch);
    this.retain(new Set(snapshot.sessions.map((session) => session.id)));
    if (snapshot.session) this.remember(snapshot.session);
  }

  remember(detail: SessionDetail, shown: Omit<KeptThread, 'detail'> = {}) {
    const { epoch } = detail;
    if (detail.representation !== 'compact-v1' || !epoch) return;
    // A delayed task reference cannot roll the cache back to an old instance.
    if (this.epoch && this.epoch !== epoch) return;
    this.setEpoch(epoch);
    this.remove(detail.id);
    const bytes = charge(detail);
    if (bytes > MAX_BYTES) return;
    while (this.entries.size >= MAX_TASKS || this.retained + bytes > MAX_BYTES) {
      this.remove(this.entries.keys().next().value!);
    }
    this.entries.set(detail.id, { kept: { detail, ...shown }, bytes });
    this.retained += bytes;
  }

  private setEpoch(epoch: string) {
    if (this.epoch !== epoch) {
      this.clear();
      this.epoch = epoch;
    }
  }

  get(id: string, epoch = this.epoch) {
    if (!epoch || epoch !== this.epoch) return undefined;
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry.kept;
  }

  has = (id: string) => this.entries.has(id);

  remove(id: string) {
    const old = this.entries.get(id);
    if (!old) return;
    this.entries.delete(id);
    this.retained -= old.bytes;
  }

  retain(ids: ReadonlySet<string>) {
    for (const id of this.entries.keys()) if (!ids.has(id)) this.remove(id);
  }

  invalidate(update: UpdateData) {
    if (update.name === 'history' || update.name === 'session_removed' || update.name === 'items_trimmed')
      this.remove(update.session_id);
    if (update.name === 'project_removed') this.removeProject(update.project_id);
  }

  removeProject(projectId: string) {
    for (const [id, entry] of this.entries) if (entry.kept.detail.project_id === projectId) this.remove(id);
  }

  clear() {
    this.entries.clear();
    this.retained = 0;
    this.epoch = '';
  }
}

// String lengths are constant-time, so accounting a large chat does not copy
// its text. Object/property charges leave room for the small compact records.
function charge(value: unknown): number {
  if (typeof value === 'string') return value.length * 2 + 16;
  if (typeof value === 'number') return 8;
  if (typeof value === 'boolean') return 4;
  if (value == null) return 4;
  if (Array.isArray(value)) return value.reduce((bytes, entry) => bytes + 8 + charge(entry), 24);
  if (typeof value === 'object')
    return Object.entries(value).reduce((bytes, [key, entry]) => bytes + 16 + key.length * 2 + charge(entry), 32);
  return 0;
}
