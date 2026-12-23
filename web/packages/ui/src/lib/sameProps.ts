/** How props that are built anew on every render compare; the rules of a memo name only these. */
type SameRules<P> = { [K in keyof P]?: (a: P[K], b: P[K]) => boolean };

/** Whether two renders have the same props: each one by its rule, or else by identity, so a prop that nobody thought of draws again rather than shows its old value. */
export const sameProps = <P extends object>(a: P, b: P, rules: SameRules<P>) =>
  (Object.keys({ ...a, ...b }) as (keyof P)[]).every(
    (key) => rules[key]?.(a[key], b[key]) ?? Object.is(a[key], b[key]),
  );

/** A group of facts that is built anew on every render: the same when each fact is. */
export const sameFacts = <T extends object>(a: T, b: T) => sameProps(a, b, {});
