// Helpers for the activity specs: multi-step scripts, subagent requests and the mode menu.
import type { ChatCompletionRequest, FixtureMatch, FixtureOpts } from '@copilotkit/aimock';
import { expect, lastUserText, request, rowName, type Model } from './harness';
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
/** The launch card of the model's uam_create_task call: what would start, and its answers. */
export const launchCard = (page: Page) => request(page, 'The agent asks: Start a new thread');

/** Starts the Thread the model's uam_create_task call asks for, on its launch card. */
export async function startLaunched(page: Page) {
  const launch = launchCard(page);
  await launch.getByRole('button', { name: 'Start thread' }).click();
  await expect(launch).toBeHidden();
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

/** One of the work column's sections of work: a row per subagent, started thread or background command, running first, ended ones folded. */
const workSection = (page: Page, name: string) =>
  page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name });
export const agentsSection = (page: Page) => workSection(page, 'Agents');
export const threadsSection = (page: Page) => workSection(page, 'Threads');
export const commandsSection = (page: Page) => workSection(page, 'Commands');

/** The head of the section Agents or Commands, which opens its page; `count` is what it says, such as "1 running". */
export const agentsHead = (page: Page, count = '\\d.*') =>
  agentsSection(page).getByRole('button', { name: new RegExp(`^Agents ${count} ?\\. Show every agent$`) });
export const commandsHead = (page: Page, count = '\\d.*') =>
  commandsSection(page).getByRole('button', { name: new RegExp(`^Commands ${count} ?\\. Show every command$`) });

/** The page Agents of the work column. */
export const agentsPage = (page: Page) =>
  page.getByRole('region', { name: 'Agents', exact: true }).and(page.locator('.nd-pane-page'));

/** A subagent's row in the Agents section; `status` is a word or a pattern ("running", /^(finished|stopped)$/). */
export const agentRow = (page: Page, name: string, status: string | RegExp = /\w+/) =>
  agentsSection(page).getByRole('button', {
    name: new RegExp(
      `^${name} ?(?: .*)?, ${typeof status === 'string' ? status : `(?:${status.source.replace(/^\^|\$$/g, '')})`}$`,
    ),
  });

/** Opens a subagent in its row, and from there its conversation in the middle. */
export async function openAgent(page: Page, name: string, status?: string | RegExp) {
  const row = agentRow(page, name, status);
  // One that was opened before is open still.
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await agentsSection(page).getByRole('button', { name: 'Open the conversation' }).click();
}

/** A background command's row in the section Commands. */
export const commandRow = (page: Page, name: string, status = 'running') =>
  commandsSection(page).getByRole('button', { name: new RegExp(`^${name} .*background command, (?:${status})$`) });

/** Opens a background command in its row, and its output in Terminal. */
export async function openOutput(page: Page, name: string) {
  await commandRow(page, name).click();
  await commandsSection(page).getByRole('button', { name: 'Show the output' }).click();
}
