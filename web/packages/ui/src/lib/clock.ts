// Clock times and dates in the locale and the time zone of the browser.

/**
 * One formatter per format, made on first use: the Date methods build one per call, about an eighth of the CPU time
 * of history scrolling on a phone. They keep the locale and time zone the page loaded with.
 */
const formats = new Map<string, Intl.DateTimeFormat>();
export function formatted(
  at: Date | string,
  name: string,
  options: Intl.DateTimeFormatOptions,
  locale?: string,
): string {
  const date = new Date(at);
  // As the Date methods: an unreadable time reads "Invalid Date" (a formatter would throw).
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  if (locale !== undefined) return date.toLocaleString(locale, options);
  let format = formats.get(name);
  if (!format) formats.set(name, (format = new Intl.DateTimeFormat(undefined, options)));
  return format.format(date);
}

/** A clock time in the browser's locale ("2:05 PM" or "14:05"). */
export const clockTime = (at: Date | string): string => formatted(at, 'clock', { hour: 'numeric', minute: '2-digit' });

/** The full date and time, for a tooltip; `seconds` for steps, some of which take less than a minute. */
export const dateTime = (at: Date | string, seconds = false): string =>
  formatted(at, seconds ? 'date-time-seconds' : 'date-time', {
    dateStyle: 'medium',
    timeStyle: seconds ? 'medium' : 'short',
  });
