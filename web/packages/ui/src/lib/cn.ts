/**
 * Class names in one text. Nothing here takes out a class that fights with another one (`size-4 size-5`): a part gives
 * the look that its caller can change as the default of `className`.
 */
export { clsx as cn } from 'clsx';

/** Beside `truncate`: a phone shows no tooltip with the rest of a cut name or path, so there it takes a second line. */
export const PHONE_LINES = 'max-sm:line-clamp-2 max-sm:whitespace-normal max-sm:[overflow-wrap:anywhere]';
