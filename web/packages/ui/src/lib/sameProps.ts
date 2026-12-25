/** How props that are built anew on every render compare; the rules of a memo name only these. */
export type SameRules<P> = { [K in keyof P]?: (a: P[K], b: P[K]) => boolean };

/** Whether two renders have the same props: each one by its rule, or else by identity, so a prop that nobody thought of draws again rather than shows its old value. */
export const sameProps = <P extends object>(a: P, b: P, rules: SameRules<P>) =>
  (Object.keys({ ...a, ...b }) as (keyof P)[]).every(
    (key) => rules[key]?.(a[key], b[key]) ?? Object.is(a[key], b[key]),
  );

/** A group of facts that is built anew on every render: the same when each fact is. */
export const sameFacts = <T extends object>(a: T, b: T) => sameProps(a, b, {});

/** Whether two values of plain data say the same (a missing field is an undefined one). What is one object on both sides is not read. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return Object.keys({ ...x, ...y }).every((key) => sameData(x[key], y[key]));
}
