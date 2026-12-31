// What a part of the page leaves when it cannot be drawn: its text, and a report that a person can copy.
import type { Item } from '../api';

/** What was thrown, and in which part of the page. */
export interface Fault {
  error: unknown;
  /** React's list of the components around it. */
  stack?: string;
}

/** The text of a value from the service, which can have a wrong form: this must never throw. */
export const textIn = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The words of the messages among these items, and of their steps, as they came. */
export function plainText(items: readonly unknown[]): string {
  return items
    .map((item) => textIn((item as Partial<Item> | null)?.text).trim())
    .filter(Boolean)
    .join('\n\n');
}

/** The address of the service is left out, and what the page showed too. */
export function reportOf(what: string, { error, stack = '' }: Fault): string {
  const { name, message, stack: trace = '' } = error instanceof Error ? error : new Error(String(error));
  const lines = (text: string) =>
    text.replaceAll(window.location.origin, '').trim().split('\n').slice(0, 12).join('\n');
  return [
    `UAM could not draw: ${what}`,
    `Time: ${new Date().toISOString()}`,
    `Browser: ${navigator.userAgent}`,
    `${name}: ${message}`,
    lines(trace),
    lines(stack),
  ]
    .filter(Boolean)
    .join('\n');
}
