// UAM's own tools as words, and a line that names a call of one. Apart, since the UAM mark in the sidebar reads it too.
import type { ToolCall } from '../../api';

/** UAM's own tools and the plain word their call rows show after the Direction mark; every other tool keeps its name. */
export const UAM_TOOL_WORDS: Readonly<Record<string, string>> = {
  uam: 'UAM',
  uam_publish: 'Publish',
  uam_chart: 'Chart',
  uam_form: 'Form',
  uam_surface: 'Card',
  uam_show_file: 'Show file',
  uam_repo: 'Repo check',
  uam_send: 'Message thread',
  uam_report: 'Message main agent',
  uam_create_task: 'New thread',
  uam_add_project: 'Add project',
  uam_request_approval: 'Request approval',
  uam_run_with_secret: 'Run with a secret',
};

/** The word a call of UAM's own tool shows after the Direction mark ("Publish" for `uam_publish`, "UAM guide" for a load of the `uam` skill), else ''. `arg`: the row's argument (`toolLabel`). */
export function uamToolWord(name: string, arg = ''): string {
  if (name === 'skill') return arg.trim() === 'uam' ? 'UAM guide' : '';
  return Object.hasOwn(UAM_TOOL_WORDS, name) ? UAM_TOOL_WORDS[name] : '';
}

/** Only a call's recorded tool identity can claim the brand, never its title or output. */
export function isUamCall(tool: ToolCall | undefined): boolean {
  const name = tool?.name?.trim();
  return !!name && Object.hasOwn(UAM_TOOL_WORDS, name);
}

/** A line that names a UAM tool's call after its lead ("Running: uam_publish x", "Needs permission: uam_send", "Run tool uam_form"), split for drawing it with the mark; null for any other line. */
const UAM_CALL = /^(Running:? |Needs permission: |Run tool )(skill uam|uam_[a-z_]+|uam)(?![\w-])(.*)$/s;
export function uamCallParts(text: string): { lead: string; name: string; word: string; rest: string } | null {
  const m = UAM_CALL.exec(text);
  if (!m) return null;
  const name = m[2] === 'skill uam' ? 'skill' : m[2];
  const word = uamToolWord(name, name === 'skill' ? 'uam' : '');
  return word ? { lead: m[1], name, word, rest: m[3] } : null;
}

/** The line as a screen reader hears it: a UAM tool after its lead as "UAM Publish" (`uamCallParts`), any other line as it is. */
export function uamCallText(text: string): string {
  const p = uamCallParts(text);
  return p ? `${p.lead}${p.word.startsWith('UAM') ? '' : 'UAM '}${p.word}${p.rest}` : text;
}
