import type { ApiClient } from '../api';

const targets = new WeakMap<ApiClient, EventTarget>();

/** Where one service's SSE event `backups` is re-sent for its open Backups page (useEventStream); `detail` is the event's data. */
export function backupEventsFor(api: ApiClient): EventTarget {
  let target = targets.get(api);
  if (!target) {
    target = new EventTarget();
    targets.set(api, target);
  }
  return target;
}
