import { sameJSON } from '../state/same.ts';

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((one) => typeof one === 'string');
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * `now` after a change that was made as `from` became `to`. Some settings are one list or one object of several rows, as
 * the hidden models: only what the change is about moves, and what another row changed since then stays.
 */
export function moved(now: unknown, from: unknown, to: unknown): unknown {
  if (sameJSON(now, from)) return to;
  const kind = to ?? from;
  if (isList(kind)) {
    const [has, had, gets] = [now ?? [], from ?? [], to ?? []];
    if (isList(has) && isList(had) && isList(gets))
      return [
        ...has.filter((one) => gets.includes(one) || !had.includes(one)),
        ...gets.filter((one) => !had.includes(one) && !has.includes(one)),
      ];
  }
  if (isMap(kind)) {
    const [has, had, gets] = [now ?? {}, from ?? {}, to ?? {}];
    if (isMap(has) && isMap(had) && isMap(gets)) {
      const out = { ...has };
      for (const key of new Set([...Object.keys(had), ...Object.keys(gets)])) {
        if (sameJSON(had[key], gets[key])) continue;
        const next = moved(has[key], had[key], gets[key]);
        if (key in gets || (isMap(next) && Object.keys(next).length)) out[key] = next;
        else delete out[key];
      }
      return out;
    }
  }
  return to;
}
