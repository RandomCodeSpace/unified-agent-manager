import type { Project, Settings, SpecKitChoice } from '../api';

/** The start of what the service adds to the message (internal/web/speckit, `added`); TestSpecKitWordsInTheBrowser compares the two. */
const ADDED = 'Build this with the Spec Kit skills of this project: ';

/** A message with the part that the service added: the owner's own text, and which part it was. Null for any other message. */
export function splitSpecKit(text: string): { own: string; added: string; choice: SpecKitChoice } | null {
  const at = text.lastIndexOf(ADDED);
  if (at < 0 || (at > 0 && !text.startsWith('\n\n', at - 2))) return null;
  const added = text.slice(at);
  return { own: text.slice(0, at).trimEnd(), added, choice: added.includes('Then stop') ? 'plan' : 'all' };
}

/** UAM's own message, which waits before the first feature of a project (internal/web/speckit, `Constitution`). */
export const isConstitution = (text: string): boolean =>
  text.startsWith('/speckit-constitution Read this repository: its README');

/** Whether a message in the project can be built with Spec Kit. */
export const specKitFor = (settings: Settings, project?: Project): boolean =>
  !!settings.spec_kit && !!project && !project.no_git && !project.scratch;

export const SPEC_KIT_CHOICES = [
  { value: 'all', label: 'All steps' },
  { value: 'plan', label: 'Stop after the tasks' },
] as const;

/** What happens after Send, in one sentence. */
export const SPEC_KIT_SENTENCE: Record<SpecKitChoice, string> = {
  all: 'The agent writes the specification, the plan and the tasks, then builds them, in one turn.',
  plan: 'The agent writes the specification, the plan and the tasks, then stops, so that you can read them before the code.',
};

/** What Build it sends once the tasks are written. */
export const BUILD_IT =
  'Go on with analyze, implement and converge, one after another in this turn. Do the tasks that converge adds.';

/** How to get the program that puts Spec Kit in a project. */
export const INSTALL_SPECIFY = 'uv tool install specify-cli --from git+https://github.com/github/spec-kit.git';
