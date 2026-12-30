import { useEffect, useEffectEvent, useState } from 'react';

/** The code that came, for the next one that asks. */
const here = new Map<unknown, unknown>();

/** Reads the code before a part asks for it, so that the part shows at once. If it does not come, the part asks again. */
export const readAhead = (load: () => Promise<object>) =>
  void load().then(
    (code) => here.set(load, code),
    () => {},
  );

/**
 * Code that a part of the page needs, read once the part shows (`load`, else false): null until it is here. One that does
 * not come is asked for once more, then `onLost` is told, and the part asks again the next time that it shows. `lazy`
 * would keep the failure for as long as the page is open, and throw it at everything around the part.
 */
export function useLateCode<T extends object>(load: (() => Promise<T>) | false, onLost = () => {}): T | null {
  const [came, setCame] = useState<{ load: unknown; code: T } | null>(null);
  const lost = useEffectEvent(onLost);
  const code = load && ((came?.load === load && came.code) || (here.get(load) as T | undefined) || null);
  // As this was drawn: the code can come between that and the effect, and nothing else would draw it.
  const missing = !code;
  useEffect(() => {
    if (!load || !missing) return;
    let over = false;
    load()
      .catch(load)
      .then(
        (read) => {
          here.set(load, read);
          if (!over) setCame({ load, code: read });
        },
        () => over || lost(),
      );
    return () => {
      over = true;
    };
  }, [load, missing]);
  return code || null;
}
