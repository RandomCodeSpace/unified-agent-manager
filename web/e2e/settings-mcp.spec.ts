// MCP servers: what a Thread's conversation sees of them and the built-in GitHub server's saved setting. The servers
// come from Copilot's own user file.
import fs from 'node:fs';
import path from 'node:path';
import { type Page } from '@playwright/test';
import { conversation, expect, newThread, searchableTools, send, test, threadState } from './harness';
import { mockMcpServer } from './settings-helpers';
import { ownService } from './shell-helpers';

// MCP tools are loaded on demand: a request names the tool for the model to search for, and carries no definition of it.
const TOOL = '"pack_echo"';

/** Opens the open Thread's MCP servers dialog and returns the row of `name`. */
async function openMcp(page: Page) {
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: 'MCP servers…' }).click();
  const dialog = page.getByRole('dialog', { name: 'MCP servers' });
  const row = (name: string) =>
    dialog
      .getByRole('list', { name: "This thread's MCP servers" })
      .getByRole('listitem')
      .filter({ has: page.getByRole('switch', { name: `Use ${name} in this thread` }) });
  return { dialog, row };
}

test("a Thread's MCP servers: a connected one lists its tools, a failed one says why, and its switch takes a server's tools from the next turn; the built-in GitHub server is off until its saved setting turns it on", async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const mcp = await mockMcpServer([{ name: 'pack_echo', description: 'Echoes the pack.' }]);
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    // Copilot's user-wide MCP configuration, as the copilot command writes it.
    const copilotHome = path.join(own.root, 'home', '.copilot');
    fs.mkdirSync(copilotHome, { recursive: true });
    fs.writeFileSync(
      path.join(copilotHome, 'mcp-config.json'),
      JSON.stringify({
        mcpServers: {
          packtools: { type: 'http', url: mcp.url, tools: ['*'] },
          packdead: { type: 'http', url: 'http://127.0.0.1:1/mcp', tools: ['*'] },
        },
      }),
    );
    for (const turn of ['one', 'two', 'three']) model.reply(`mcp turn ${turn}`, `Reply ${turn}.`);
    const tools = (turn: string) =>
      searchableTools(model.served().find((s) => s.fixture === `reply mcp turn ${turn}`)!.request);
    const api = async (method: string, route: string, data?: unknown) =>
      (await own.context.request.fetch(own.url + route, { method, data })).json() as Promise<Record<string, unknown>>;
    const { page } = own;
    const turn = async (name: string) => {
      await send(page, `mcp turn ${name}`);
      await expect(conversation(page).getByText(`Reply ${name}.`)).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
    };

    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
    await newThread(page, own.project);
    await turn('one');
    expect(tools('one')).toContain(TOOL);

    const { dialog, row } = await openMcp(page);
    await expect(row('packtools')).toContainText('Connected');
    await row('packtools').getByRole('button', { name: 'Show tools' }).click();
    const listed = row('packtools').getByRole('list', { name: 'packtools tools' });
    await expect(listed.getByRole('listitem')).toHaveText(['pack_echoEchoes the pack.']);
    await expect(row('packtools').getByRole('button', { name: '1 tool', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    await expect(row('packdead')).toContainText('Failed');
    await expect(row('packdead')).toContainText('http://127.0.0.1:1/mcp');
    await row('packdead').getByRole('button', { name: 'Restart' }).click();
    await expect(row('packdead').getByRole('button', { name: 'Restart' })).toBeEnabled();
    await expect(row('packdead')).toContainText('Failed');
    await expect(row('packtools').getByRole('button', { name: 'Restart' })).toHaveCount(0);

    // Off by default, on an install that never saved the setting.
    expect(await api('GET', '/api/settings')).not.toHaveProperty('github_mcp');
    await expect(row('github-mcp-server')).toContainText('Off for this thread');
    await expect(row('github-mcp-server').getByRole('switch')).not.toBeChecked();

    // Off for this Thread: the next turn has no tool of the server, and the row folds its tools away.
    await row('packtools').getByRole('switch').click();
    await expect(row('packtools')).toContainText('Off for this thread');
    await expect(listed).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await turn('two');
    expect(tools('two')).not.toContain(TOOL);

    await openMcp(page);
    await row('packtools').getByRole('switch').click();
    await expect(row('packtools')).toContainText('Connected');
    await dialog.getByRole('button', { name: 'Refresh' }).click();
    await expect(row('packtools')).toContainText('Connected');
    await page.keyboard.press('Escape');
    await turn('three');
    expect(tools('three')).toContain(TOOL);
    const thread = page.url();

    // UAM's own saved setting turns the GitHub server on.
    await api('PATCH', '/api/settings', { github_mcp: true });
    await expect.poll(async () => (await api('GET', '/api/settings')).github_mcp).toBe(true);

    // The change reaches the open Thread at once: its conversation no longer holds the server turned off. Signed out,
    // Copilot cannot start it, and lists none in its place.
    await page.goto(thread);
    await openMcp(page);
    await expect(row('packtools')).toContainText('Connected');
    await expect(row('github-mcp-server')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await api('PATCH', '/api/settings', { github_mcp: false });
    await expect.poll(async () => (await api('GET', '/api/settings')).github_mcp ?? false).toBe(false);
    await page.goto(thread);
    await openMcp(page);
    await expect(row('github-mcp-server')).toContainText('Off for this thread');
  } finally {
    await own.stop();
    await mcp.close();
  }
});
