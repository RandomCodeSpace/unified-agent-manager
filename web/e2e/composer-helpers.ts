// Helpers of the composer cases (composer-*.spec.ts).
import type { ChatCompletionRequest, Fixture } from '@copilotkit/aimock';
import { expect, type Locator, type Page } from '@playwright/test';
import { lastUserText, MOCK_MODEL, switchTarget, type ServedRequest } from './harness';

/** The parts of the harness's worker service these helpers use. */
type Service = {
  api: (method: string, route: string, body?: unknown) => Promise<unknown>;
  scripts: Fixture[];
  served: ServedRequest[];
  apply: () => void;
  mock: { url: string };
};

/** The provider custom models run under, and the mock model's id there (name/model id). */
const PROVIDER = 'copilot';
const MOCK_MODEL_ID = `${MOCK_MODEL.name}/${MOCK_MODEL.modelId}`;

/** The composer's one button for the model, its effort and the permissions: "Mock Low, Permissions: Safe, Autopilot". */
export const modelButton = (root: Page | Locator) => root.locator('#composer-model');
/** What it says of the model and its effort. */
export const works = (words: string) => new RegExp(`^${words.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)} ?, `);
/** What it says of the permissions, and of the mode when it is another one than Interactive. */
export const permits = (words: string) => new RegExp(`, Permissions: ${words}$`);

/** The menu behind it: the models, the effort and the context of the chosen one, the permissions and Autopilot. */
export const modelMenu = (page: Page) => page.getByRole('dialog', { name: 'Model and permissions' });
/** A model by its exact name, of `provider` when given; its price stands beside it. */
export const modelOption = (page: Page, name: string, provider?: string) =>
  (provider ? modelMenu(page).getByRole('group', { name: provider }) : modelMenu(page))
    .getByRole('option')
    .filter({ has: page.getByText(name, { exact: true }) });
export const autopilotSwitch = (page: Page) => modelMenu(page).getByRole('switch', { name: /^Autopilot\b/ });

export async function openModels(page: Page) {
  await modelButton(page).click();
  await expect(modelMenu(page)).toBeVisible();
}
export async function closeModels(page: Page) {
  await page.keyboard.press('Escape');
  await expect(modelMenu(page)).toBeHidden();
}

/** Chooses a model and closes the menu. */
export async function pickModel(page: Page, name: string, provider?: string) {
  await openModels(page);
  await modelOption(page, name, provider).click();
  await expect(modelButton(page)).toHaveAccessibleName(works(name));
  await closeModels(page);
}

/** Chooses a permission ("Allow all", ...), or presses the Autopilot switch, and closes the menu. */
export async function pickMode(page: Page, item: string) {
  await openModels(page);
  if (item === 'Autopilot') await switchTarget(autopilotSwitch(page)).click();
  else await modelMenu(page).getByRole('radio', { name: item, exact: true }).click();
  await closeModels(page);
}

export const systemText = (req: ChatCompletionRequest) =>
  req.messages
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');

/**
 * uam's suggested-reply call (internal/web/assist.go): a background Utility
 * call whose system prompt starts "You predict how the user of a coding
 * agent will answer" and whose user message quotes the last
 * prompt as <user_message>…</user_message>.
 */
export const isSuggestion = (req: ChatCompletionRequest) =>
  systemText(req).includes('You predict how the user of a coding agent');

/** Answers the suggested-reply call for the Thread whose last prompt contains `prompt` with `reply`. */
export function suggest(uam: Service, prompt: string, reply: string) {
  uam.scripts.push({
    match: { predicate: (req) => isSuggestion(req) && lastUserText(req).includes(`<user_message>\n${prompt}`) },
    response: (req) => {
      uam.served.push({ fixture: `suggest ${prompt}`, request: req });
      return { content: JSON.stringify({ reply }) };
    },
  });
  uam.apply();
}

/**
 * Points the Utility model at the mock, so suggested replies run, until the
 * returned function undoes it. Settings belong to the worker's service, so a
 * case restores them before the next case of the worker runs.
 */
export async function useMockUtility(uam: Service): Promise<() => Promise<void>> {
  await uam.api('PATCH', '/api/settings', { title_model: { [PROVIDER]: MOCK_MODEL_ID } });
  return async () => {
    await uam.api('PATCH', '/api/settings', { title_model: { [PROVIDER]: '' } });
  };
}

/** Marks the mock model as taking images until the returned function undoes it. */
export async function useVisionMock(uam: Service): Promise<() => Promise<void>> {
  const set = (vision: boolean) =>
    uam.api('PATCH', '/api/settings', {
      custom_models: [
        {
          name: MOCK_MODEL.name,
          display_name: MOCK_MODEL.displayName,
          base_url: `${uam.mock.url}/v1`,
          model_id: MOCK_MODEL.modelId,
          api_key: 'mock-key',
          api_key_env: '',
          vision,
        },
      ],
    });
  await set(true);
  return async () => {
    await set(false);
  };
}

/** A file as the browser's chooser, a paste or a drop hands it over. */
export type Upload = { name: string; mimeType: string; buffer: Buffer };

/** A 2×2 PNG. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
  'base64',
);

/** Chooses `files` with the composer's Attach files button. */
export async function attach(page: Page, files: Upload[]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /^Attach files/ }).click();
  await (await chooser).setFiles(files);
}

/** The chosen files are stored: Enter sends nothing while one uploads. Their chips show first. */
export const uploadsDone = (page: Page) => expect(page.getByText(/^Uploading…/)).toHaveCount(0);

/** The sidebar row of the unsettled Thread titled `title`. */
export const sidebarRow = (page: Page, title: string) =>
  page.getByRole('list', { name: 'Unsettled threads' }).getByRole('button').filter({ hasText: title });

/** A second model of the mock's provider, served by the same aimock under its own model id. */
export const SECOND_MODEL = { displayName: 'Claude Two', modelId: 'claude-mock-2' };

/** Offers SECOND_MODEL beside the mock until the returned function undoes it. */
export async function useSecondModel(uam: Service): Promise<() => Promise<void>> {
  const mock = {
    name: MOCK_MODEL.name,
    display_name: MOCK_MODEL.displayName,
    base_url: uam.mock.url + '/v1',
    model_id: MOCK_MODEL.modelId,
    api_key: 'mock-key',
    api_key_env: '',
  };
  await uam.api('PATCH', '/api/settings', {
    custom_models: [mock, { ...mock, display_name: SECOND_MODEL.displayName, model_id: SECOND_MODEL.modelId }],
  });
  return async () => {
    await uam.api('PATCH', '/api/settings', { custom_models: [mock] });
  };
}

/**
 * Answers the `/btw` aside asking `question` with `answer`. The Thread's model answers an aside without tools
 * (the CLI's system prompt starts "You are answering a quick side question"), so no script of `model` matches it.
 */
export function aside(uam: Service, question: string, answer: string) {
  uam.scripts.push({
    match: {
      predicate: (req) => systemText(req).includes('quick side question') && lastUserText(req).includes(question),
    },
    response: (req) => {
      uam.served.push({ fixture: `aside ${question}`, request: req });
      return { content: answer };
    },
  });
  uam.apply();
}

/**
 * The form on the message field for a question that the owner started on one of their messages: its name says which
 * ("Rewind: to before …", "Edit: …", "Branch: after …").
 */
export const ownForm = (page: Page, kind: 'Rewind' | 'Edit' | 'Branch' | 'Ask aside') =>
  page.getByRole('form', { name: new RegExp(`^${kind}: `) });

/** Presses an answer of a form on the message field. One that has just come takes no press for half a second, and says so. */
export async function pressForm(form: Locator, name: string | RegExp, role: 'button' | 'radio' = 'button') {
  const early = form.getByText('This question is new. Press again to answer it.');
  const control = form.getByRole(role, { name, exact: true });
  // Sending a guide takes its button away. The question and its earlier notice can both stay.
  let again = true;
  while (again) {
    await control.click();
    again = await Promise.race([
      early.waitFor({ timeout: 1000 }).then(
        () => control.isVisible(),
        () => false,
      ),
      // The form is gone: the press was taken.
      control.waitFor({ state: 'hidden', timeout: 1000 }).then(
        () => false,
        () => false,
      ),
    ]);
  }
}

/** What a rewind did, above the message field. */
export const rewindResult = (page: Page) =>
  page.locator('#composer-form').getByRole('status').filter({ hasText: 'Rewound.' });

/** The two buttons of the message field that open a page of the work column: the context ring and "…". */
export const contextRing = (page: Page) => page.locator('#composer-context');
export const setupButton = (page: Page) => page.locator('#composer-setup');
/** The one of the two that a phone shows: "…" until the context has figures. */
export const pagesButton = (page: Page) => contextRing(page).or(setupButton(page)).filter({ visible: true });

/** The pages that they open. */
export const usagePage = (page: Page) => page.getByRole('region', { name: 'Context and usage' });
export const setupPage = (page: Page) => page.getByRole('region', { name: 'Agent and MCP servers' });

/** Opens "Context and usage" from the ring. */
export async function openUsage(page: Page) {
  await contextRing(page).click();
  await expect(usagePage(page).getByRole('region', { name: 'This thread' })).toBeVisible();
  return usagePage(page);
}

/** Opens "Agent and MCP servers" from "…", or on a phone, where the ring has its room, from the thread's menu. */
export async function openSetup(page: Page) {
  if (await setupButton(page).isVisible()) await setupButton(page).click();
  else {
    await page.getByRole('button', { name: 'Thread actions' }).click();
    await page.getByRole('menuitem', { name: 'Agent and MCP servers' }).click();
  }
  await expect(setupPage(page)).toBeVisible();
  return setupPage(page);
}

/** Escape goes back from a page of the work column. */
export async function closePage(page: Page) {
  await page.keyboard.press('Escape');
  await expect(usagePage(page)).toHaveCount(0);
  await expect(setupPage(page)).toHaveCount(0);
}

/** While a turn runs, sends what is typed by one of the two ways in Send's menu. */
export async function sendBy(page: Page, way: 'Send now' | 'After this turn') {
  await page.getByRole('button', { name: 'More send options' }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${way}`) }).click();
}
