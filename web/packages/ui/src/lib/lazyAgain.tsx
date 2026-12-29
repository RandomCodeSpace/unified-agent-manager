import { lazy, type ComponentType } from 'react';

/** What asks for the code again, by the error that its load ended with. */
const failed = new WeakMap<object, () => void>();

/** A boundary shows this error in the place of its part: the code that did not come is asked for again the next time. */
export const askAgain = (error: unknown) => failed.get(error as object)?.();

/**
 * `lazy`, but not with its memory of a failure, which lasts as long as the page is open: a part whose code did not come
 * is loaded anew the next time that it shows, once a VisualBoundary has said that it failed.
 */
export const lazyAgain = ((load: () => Promise<{ default: ComponentType<object> }>) => {
  const read = () =>
    lazy(() =>
      load().catch((error: object) => {
        failed.set(error, () => (Part = read()));
        throw error;
      }),
    );
  let Part = read();
  return (props: object) => <Part {...props} />;
}) as unknown as typeof lazy;
