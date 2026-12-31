// Helpers for the activity specs: multi-step scripts, subagent requests and the mode menu.
import type { ChatCompletionRequest, FixtureMatch, FixtureOpts } from '@copilotkit/aimock';
import { expect, lastUserText, rowName, type Model } from './harness';
import type { Page } from '@playwright/test';

export type Call = { id: string; name: string; arguments: Record<string, unknown> };
/** One model answer: text, or tool calls. */
export type Step = string | Call[];

const answer = (step: Step) =>
  typeof step === 'string'
    ? { content: step }
    : { toolCalls: step.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) })) };

/**
 * True for the request right after the model's call `id`: the last assistant message made it. Unlike
 * aimock's toolCallId this still matches when the CLI adds a user message after the result (it does after `task`).
 */
export const after = (id: string) => (req: ChatCompletionRequest) =>
  !!req.messages.findLast((m) => m.role === 'assistant')?.tool_calls?.some((c) => c.id === id);

/**
 * Scripts a conversation of several model answers: `steps[0]` answers `match`, and each later step answers the
 * request after the previous step's last call. Later steps are registered first, since the first match still
 * matches every later request of the same turn.
 */
export function script(model: Model, match: FixtureMatch, steps: Step[], opts: FixtureOpts = {}, label = 'script') {
  for (let i = steps.length - 1; i > 0; i--) {
    const prev = steps[i - 1];
    if (typeof prev === 'string') throw new Error('only a tool-call step can be followed by another step');
    const own = after(prev[prev.length - 1].id);
    model.on({ predicate: own }, answer(steps[i]), {}, `${label} step ${i}`);
  }
  model.on(match, answer(steps[0]), opts, `${label} step 0`);
}

/** The model's uam_create_task call for a Thread in the Project's own folder. */
export const spawn = (
  id: string,
  projectId: string,
  prompt: string,
  name: string,
  more: Record<string, unknown> = {},
): Call[] => [
  { id, name: 'uam_create_task', arguments: { project: projectId, prompt, name, worktree: false, ...more } },
];
/** Starts the Thread the model's uam_create_task call asks for, on its launch card. */
export async function startLaunched(page: Page) {
  const launch = page.getByRole('radiogroup', { name: /^Start a new thread in project / });
  await launch.getByRole('radio', { name: 'Start thread' }).check();
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  await answer.click();
  await expect(answer).toBeHidden();
}

/** The sidebar row of the Thread named `name` in the test's own Project. */
export const row = (page: Page, projectName: string, name: string) =>
  page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: rowName({ title: name, project: projectName }) });

/** The sidebar row of a Thread in the card of the one that started it. */
export const childRow = (page: Page, name: string) =>
  page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: rowName({ title: name, child: true }) });

/** The prompt uam gives a subagent ends with the parent's `task` prompt. */
export const subagentAsked = (prompt: string): FixtureMatch => ({
  predicate: (req) => {
    const text = lastUserText(req);
    return text.includes('You are a subagent in a uam Thread') && text.trimEnd().endsWith(prompt);
  },
});

/**
 * Copilot's notice to the main agent that its background subagent `name` has ended, as the last user message: in
 * the turn Copilot wakes the agent with, or in one still running.
 */
export const subagentEnded = (name: string): FixtureMatch => ({ userMessage: `Agent "${name}" (` });

/**
 * Scripts a delegation. uam starts every subagent in the background, so its task call returns at once: `steps`
 * answer `match` and end with what the main agent says while the subagent `name` works, and `done` is its reply
 * once Copilot has told it that the subagent ended. `done` comes first: the subagent may end before the turn does.
 */
export function delegate(model: Model, match: FixtureMatch, steps: Step[], name: string, done: string, label = 'main') {
  model.on(subagentEnded(name), { content: done }, {}, `${label} woken`);
  script(model, match, steps, {}, label);
}

/** Picks a permission in the composer's permission menu ("Allow all", ...), or presses its Autopilot switch. */
export async function pickMode(page: Page, item: string) {
  await page.getByRole('button', { name: /^Permissions:/ }).click();
  const autopilot = item === 'Autopilot';
  await page.getByRole(autopilot ? 'menuitemcheckbox' : 'menuitemradio', { name: new RegExp(`^${item} `) }).click();
  // The switch leaves the menu open, so it is seen to move; a choice closes it, as the Model menu does.
  if (autopilot) await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: /^Permissions:/ })).toBeHidden();
}

/** One of the work column's sections of work: a row per subagent, started thread or background command, running first, ended ones folded. */
const workSection = (page: Page, name: string) =>
  page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name });
export const agentsSection = (page: Page) => workSection(page, 'Agents');
export const threadsSection = (page: Page) => workSection(page, 'Threads');
export const commandsSection = (page: Page) => workSection(page, 'Commands');

/** A subagent's row in the Agents section; `status` is a word or a pattern ("running", /^(finished|stopped)$/). */
export const agentRow = (page: Page, name: string, status: string | RegExp = /\w+/) =>
  agentsSection(page).getByRole('button', {
    name: new RegExp(
      `^${name} ?(?: .*)?, ${typeof status === 'string' ? status : `(?:${status.source.replace(/^\^|\$$/g, '')})`}\\. Show it$`,
    ),
  });
