import { useEffect, useEffectEvent, useState } from 'react';

/** The code that came, for the next one that asks. */
const here = new Map<unknown, unknown>();

/**
 * Code that a part of the page needs, read once the part shows (`load`, else false): null until it is here. One that does
 * not come is asked for once more, then `onLost` is told, and the part asks again the next time that it shows. `lazy`
 * would keep the failure for as long as the page is open, and throw it at everything around the part.
 */
export function useLateCode<T extends object>(load: (() => Promise<T>) | false, onLost = () => {}): T | null {
  const [came, setCame] = useState<{ load: unknown; code: T } | null>(null);
  const lost = useEffectEvent(onLost);
  useEffect(() => {
    if (!load || here.has(load)) return;
    let over = false;
    load()
      .catch(load)
      .then(
        (code) => {
          here.set(load, code);
          if (!over) setCame({ load, code });
        },
        () => over || lost(),
      );
    return () => {
      over = true;
    };
  }, [load]);
  if (!load) return null;
  return came?.load === load ? came.code : ((here.get(load) as T | undefined) ?? null);
}
