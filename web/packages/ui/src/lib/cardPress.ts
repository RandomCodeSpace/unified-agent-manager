/**
 * Until 2026-12-24 an agent could draw a card with buttons (`uam_surface`). A press was sent as the owner's
 * message: `[uam_surface action] {…}`. Old Threads still have these messages.
 */
const PREFIX = '[uam_surface action] ';

export interface CardPress {
  /** The pressed button's text, or the action's name in a message from before uam wrote the text. */
  button: string;
  /** The card's title, '' when the message has none. */
  card: string;
  /** The values it sent, each under the label of its field, or its key. */
  values: { label: string; value: string }[];
}

const words = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function shown(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return v.map(shown).join(', ');
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

/** The press that an owner's message carries; null for any other text. */
export function parseCardPress(text: string): CardPress | null {
  if (!text.startsWith(PREFIX)) return null;
  let action: Record<string, unknown>;
  try {
    action = record(record(JSON.parse(text.slice(PREFIX.length))).action);
  } catch {
    return null;
  }
  const button = words(action.label) || words(action.name);
  if (!button) return null;
  const fields = record(action.fields);
  return {
    button,
    card: words(action.title),
    values: Object.entries(record(action.context)).map(([key, value]) => ({
      label: words(fields[key]) || key,
      value: shown(value),
    })),
  };
}
