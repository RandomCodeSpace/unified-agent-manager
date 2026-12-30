// MCP servers: what a Thread's conversation sees of them. The servers come from Copilot's own user file.
import fs from 'node:fs';
import path from 'node:path';
import { type Page } from '@playwright/test';
import { openTool } from './composer-helpers';
import {
  switchTarget,
  conversation,
  expect,
  newThread,
  openHome,
  searchableTools,
  send,
  test,
  threadState,
} from './harness';
import { mockMcpServer } from './settings-helpers';
import { ownService } from './shell-helpers';

// MCP tools are loaded on demand: a request names the tool for the model to search for, and carries no definition of it.
const TOOL = '"pack_echo"';

/** Opens the open Thread's MCP servers dialog from the composer's Tools and returns the row of `name`. */
async function openMcp(page: Page) {
  await (await openTool(page, 'Agent')).getByRole('button', { name: 'MCP servers…' }).click();
  const dialog = page.getByRole('dialog', { name: 'MCP servers' });
  const row = (name: string) =>
    dialog
      .getByRole('list', { name: "This thread's MCP servers" })
      .getByRole('listitem')
      .filter({ has: page.getByRole('switch', { name: `Use ${name} in this thread` }) });
  const toggle = (name: string) => switchTarget(row(name).getByRole('switch')).click();
  return { dialog, row, toggle };
}

test("a Thread's MCP servers: a connected one lists its tools, a failed one says why, and its switch takes a server's tools from the next turn; the built-in GitHub server starts off and its switch turns it on for the Thread", async ({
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
    const { page } = own;
    const turn = async (name: string) => {
      await send(page, `mcp turn ${name}`);
      await expect(conversation(page).getByText(`Reply ${name}.`)).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
    };

    await openHome(page);
    await newThread(page, own.project);
    await turn('one');
    expect(tools('one')).toContain(TOOL);

    const { dialog, row, toggle } = await openMcp(page);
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

    await expect(row('github-mcp-server')).toContainText('Off for this thread');
    await expect(row('github-mcp-server').getByRole('switch')).not.toBeChecked();

    // Off for this thread: the next turn has no tool of the server, and the row folds its tools away.
    await toggle('packtools');
    await expect(row('packtools')).toContainText('Off for this thread');
    await expect(listed).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await turn('two');
    expect(tools('two')).not.toContain(TOOL);

    await openMcp(page);
    await toggle('packtools');
    await expect(row('packtools')).toContainText('Connected');
    await dialog.getByRole('button', { name: 'Refresh' }).click();
    await expect(row('packtools')).toContainText('Connected');
    await page.keyboard.press('Escape');
    await turn('three');
    expect(tools('three')).toContain(TOOL);

    // Signed out, Copilot cannot start the GitHub server, and lists none in its place.
    await openMcp(page);
    await toggle('github-mcp-server');
    await expect(row('github-mcp-server').filter({ hasText: 'Off for this thread' })).toHaveCount(0);
  } finally {
    await own.stop();
    await mcp.close();
  }
});
