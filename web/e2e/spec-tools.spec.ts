// Spec Kit in a Thread, against the built service: a Project folder set up with
// Spec Kit 1.x is offered on a new Thread, Use Spec Kit sends the first step as
// the tool's own skill command with the owner's words, the transcript shows the
// step as its badge, and the Settings switch turns the offer off. No specify CLI
// runs: the folder holds the files Spec Kit 1.5.1 writes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  binary,
  conversation,
  expect,
  lastUserText,
  newThread,
  openHome,
  send,
  startService,
  stopService,
  test,
  threadState,
  type Project,
} from './harness';
import { keepSettings, openSettings, threadId } from './settings-helpers';

/** The files of a Spec Kit 1.5.1 project set up for Copilot, with its constitution filled in. */
function specKitFolder(dir: string) {
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  write(
    '.specify/integrations/copilot.manifest.json',
    JSON.stringify({ integration: 'copilot', version: '1.5.1', files: {} }, null, 2),
  );
  write(
    '.github/skills/speckit-specify/SKILL.md',
    '---\nname: speckit-specify\ndescription: Create or update the feature specification from a description.\n---\n\nWrite specs/<feature>/spec.md from the description the user gives.\n',
  );
  write(
    '.specify/memory/constitution.md',
    '# Fixture Constitution\n\n## Core Principles\n\n### I. Small changes\n\nEvery change is small and tested.\n\n**Version**: 1.0.0 | **Ratified**: 2026-12-17\n',
  );
}

test('Features keeps the workflow choice across reloads and only offers the selected workflow', async ({
  page,
  uam,
  workdir,
  project,
}) => {
  specKitFolder(workdir);
  const restore = await keepSettings(uam, ['spec_tools', 'speckit_enabled', 'openspec_enabled']);
  try {
    const spec = () => uam.api('GET', `/api/projects/${project.id}/spec`);
    expect(await spec()).toMatchObject({ tool: 'speckit' });
    await openSettings(page, 'Features');
    const toggle = page.getByRole('switch', { name: 'Spec-driven development' });
    const picker = page.getByRole('radiogroup', { name: 'SDD workflows' });
    const openSpec = picker.getByRole('radio', { name: 'OpenSpec' });
    await expect(picker.getByRole('radio', { name: 'Both' })).toBeChecked();
    await openSpec.click();
    await expect(openSpec).toBeChecked();
    await toggle.click();
    await expect(picker).toBeHidden();
    await page.reload();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(openSpec).toBeChecked();
    await openHome(page);
    await newThread(page, project);
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    expect(await spec()).not.toMatchObject({ tool: 'speckit' });
    await expect(page.getByRole('button', { name: 'Use Spec Kit', exact: true })).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('a Spec Kit Project offers its steps on a new Thread; the first step shows as its badge; the switch turns it off', async ({
  page,
  uam,
  workdir,
  project,
  model,
}) => {
  specKitFolder(workdir);
  const words = 'Add CSV export to the monthly report';
  model.reply(words, 'Spec written for the CSV export.');

  try {
    await openHome(page);
    await newThread(page, project);
    const offer = page.getByRole('group', { name: 'Spec tools' });
    await expect(offer.getByText('This Project uses Spec Kit.')).toBeVisible();
    await offer.getByRole('button', { name: 'Use Spec Kit', exact: true }).click();
    await expect(
      page.getByRole('group', { name: 'Spec steps' }).getByRole('button', { name: 'Run Specify' }),
    ).toBeVisible();

    await send(page, words);
    await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
    await expect(conversation(page).getByText('Spec written for the CSV export.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    // The bubble shows the step's badge, then the owner's words; the command stays in the badge's hover only.
    const badge = conversation(page).getByTitle('/speckit-specify', { exact: true });
    await expect(badge).toHaveText('Spec Kit·, Specify');
    await expect(conversation(page).getByText(words, { exact: true })).toBeVisible();
    await expect(conversation(page).getByText(/\/speckit-specify/)).toHaveCount(0);
    // The turn was the skill command and the words, and the Thread keeps the answer to the offer.
    const sent = model.served().map((s) => lastUserText(s.request));
    expect(sent.some((t) => t.includes(words))).toBe(true);
    const state = (await uam.api('GET', `/api/sessions/${threadId(page)}/spec`)) as {
      thread?: { mode: string; tool: string };
    };
    expect(state.thread).toMatchObject({ mode: 'accepted', tool: 'speckit' });

    await openSettings(page, 'Features');
    const toggle = page.getByRole('switch', { name: 'Spec-driven development' });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect
      .poll(async () => (await uam.api('GET', '/api/settings')) as { spec_tools?: boolean })
      .toMatchObject({
        spec_tools: false,
      });
    await openHome(page);
    await newThread(page, project);
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await expect(page.getByRole('group', { name: /^Spec (tools|steps)$/ })).toHaveCount(0);
  } finally {
    await uam.api('PATCH', '/api/settings', { spec_tools: true });
  }
});

/**
 * A `specify` that stands in for Spec Kit 1.5.1's: its init writes what UAM's detection reads and, as the real one,
 * keeps a constitution the folder already has.
 */
const SPECIFY_STUB = `#!/bin/sh
[ "$1" = init ] || exit 0
mkdir -p .specify/integrations .specify/memory .github/skills/speckit-constitution
printf '{"integration":"copilot","version":"1.5.1","files":{}}' > .specify/integrations/copilot.manifest.json
printf -- '---\\nname: speckit-constitution\\ndescription: Write the constitution.\\n---\\n' > .github/skills/speckit-constitution/SKILL.md
[ -f .specify/memory/constitution.md ] || printf '# [PROJECT_NAME] Constitution\\n' > .specify/memory/constitution.md
`;

test('the SDD constitution from a local file is written into a Project that Set up and start sets up', async ({
  browser,
  uam,
}) => {
  // Its own service, whose PATH has the stub: UAM looks the CLI up when it starts.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uam-e2e-sdd-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'specify'), SPECIFY_STUB, { mode: 0o755 });
  const org = path.join(root, 'org-constitution.md');
  const constitution =
    '# Org Constitution\n\n## Core Principles\n\n### I. Reviewed changes\n\nEvery change is reviewed.\n';
  fs.writeFileSync(org, constitution);
  const { proc, url } = await startService(binary(), root, '127.0.0.1:0', {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  });
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1600, height: 1000 } });
  try {
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    expect((await context.request.post(`${url}/api/login`, { data: { token } })).status()).toBe(204);
    const dir = path.join(root, 'home', 'projects', 'ledger-app');
    fs.cpSync(uam.templateRepo, dir, { recursive: true });
    const res = await context.request.post(`${url}/api/projects`, { data: { dir } });
    expect(res.ok()).toBe(true);
    const project = (await res.json()) as Project;
    const page = await context.newPage();

    await openSettings(page, 'SDD');
    await expect(page.getByText('Found on this machine')).toBeVisible();
    const field = page.getByRole('textbox', { name: 'Constitution' });
    await field.fill(org);
    const form = page.locator('form').filter({ has: field });
    await expect(form.getByText('Local file')).toBeVisible();
    await form.getByRole('button', { name: 'Save Constitution' }).click();
    // Save is disabled while it saves too, so only the setting says that it is saved.
    await expect
      .poll(async () => (await (await context.request.get(`${url}/api/settings`)).json()) as object)
      .toMatchObject({ sdd_speckit_constitution: org });
    await expect(form.getByRole('button', { name: 'Save Constitution' })).toBeDisabled();

    await openHome(page);
    await newThread(page, project);
    const offer = page.getByRole('group', { name: 'Spec tools' });
    // The offer names OpenSpec too when this machine has its CLI.
    await offer.getByRole('button', { name: 'Set up Spec Kit…' }).click();
    const dialog = page.getByRole('dialog');
    const row = dialog.getByRole('listitem', { name: 'Constitution' });
    await expect(row.getByText(org)).toBeVisible();
    await expect(row.getByText('Local file')).toBeVisible();
    await dialog.getByRole('button', { name: 'Set up and start' }).click();
    // The init ran, then the constitution is the org file UAM wrote before it, which the init kept.
    await expect
      .poll(() => fs.existsSync(path.join(dir, '.specify', 'integrations', 'copilot.manifest.json')))
      .toBe(true);
    await expect
      .poll(() => fs.readFileSync(path.join(dir, '.specify', 'memory', 'constitution.md'), 'utf8'))
      .toBe(constitution);
  } finally {
    await context.close();
    await stopService(proc);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

/**
 * Stands in for the Python that runs Spec Kit 1.5.1's `specify`: asked for the folder of its bundled extensions
 * (`-I -c …`) it names `core`; otherwise it runs the script it is given, as the kernel passes `specify` to it.
 */
const interpreterStub = (core: string) => `#!/bin/sh
if [ "$1" = -I ]; then printf '%s\\n' '${core}'; exit 0; fi
exec /bin/sh "$@"
`;

/** A `specify` whose `extension add` and `remove` write what Spec Kit 1.5.1 records for an installed extension. */
const extensionSpecifyStub = (interpreter: string) => `#!${interpreter}
[ "$1" = extension ] || exit 0
case "$2" in
add)
  mkdir -p ".specify/extensions/$3"
  printf 'installed:\\n  - %s\\n' "$3" > .specify/extensions.yml
  printf 'extension:\\n  id: %s\\n  name: Git Branching Workflow\\n  version: "1.0.11"\\n' "$3" > ".specify/extensions/$3/extension.yml"
  ;;
remove)
  rm -rf ".specify/extensions/$3"
  printf 'installed: []\\n' > .specify/extensions.yml
  ;;
esac
`;

test('SDD lists the extensions built into specify, installs and removes one in a Project, and resets a first-step text', async ({
  browser,
  uam,
}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uam-e2e-sdd-ext-'));
  const bin = path.join(root, 'bin');
  const core = path.join(root, 'core-pack', 'extensions');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(core, 'git'), { recursive: true });
  fs.writeFileSync(
    path.join(core, 'git', 'extension.yml'),
    'extension:\n  id: git\n  name: Git Branching Workflow\n  version: "1.0.11"\n  description: Feature branch creation and Git remote detection.\n  author: spec-kit-core\n  category: core\n  effect: read-write\n',
  );
  const interpreter = path.join(bin, 'python-stub');
  fs.writeFileSync(interpreter, interpreterStub(core), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'specify'), extensionSpecifyStub(interpreter), { mode: 0o755 });
  const { proc, url } = await startService(binary(), root, '127.0.0.1:0', {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
  });
  const context = await browser.newContext({ baseURL: url, viewport: { width: 1600, height: 1000 } });
  try {
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    expect((await context.request.post(`${url}/api/login`, { data: { token } })).status()).toBe(204);
    const dir = path.join(root, 'home', 'projects', 'ledger-app');
    fs.cpSync(uam.templateRepo, dir, { recursive: true });
    specKitFolder(dir);
    expect((await context.request.post(`${url}/api/projects`, { data: { dir } })).ok()).toBe(true);
    const page = await context.newPage();
    const settings = async () =>
      (await (await context.request.get(`${url}/api/settings`)).json()) as Record<string, unknown>;

    await openSettings(page, 'SDD');
    // The first-step text saves, and Reset to default puts the service's default back.
    const speckit = page.getByRole('region', { name: /^Spec Kit setup defaults/ });
    const first = speckit.getByRole('textbox', { name: 'First step for existing code' });
    await expect(first).toHaveValue(/^Review the repository structure/);
    await first.fill('Keep the public API.');
    await speckit.getByRole('button', { name: 'Save Spec Kit first step for existing code' }).click();
    await expect.poll(async () => (await settings()).sdd_speckit_first_existing).toBe('Keep the public API.');
    await speckit.getByRole('button', { name: 'Reset Spec Kit first step for existing code to default' }).click();
    await expect.poll(async () => (await settings()).sdd_speckit_first_existing).toMatch(/^Review the repository/);
    await expect(first).toHaveValue(/^Review the repository structure/);

    // The built-in extension, installed in the Project after the confirmation.
    const list = page.getByRole('list', { name: 'Spec Kit extensions' });
    const git = list.getByRole('listitem', { name: 'Git Branching Workflow' });
    await expect(git.getByText('Built-in')).toBeVisible();
    await git.getByRole('button', { name: 'Install Git Branching Workflow in…' }).click();
    await page.getByRole('menuitem', { name: 'ledger-app' }).click();
    const install = page.getByRole('dialog', { name: /Install Git Branching Workflow in ledger-app/ });
    await expect(install.getByText('specify extension add git', { exact: true })).toBeVisible();
    await install.getByRole('button', { name: 'Install' }).click();
    await expect(install).toBeHidden();
    await expect(git.getByText('Installed in ledger-app')).toBeVisible();
    expect(fs.readFileSync(path.join(dir, '.specify', 'extensions.yml'), 'utf8')).toContain('- git');

    // With the Project picked, Remove asks first and the row offers Install again.
    await page.getByRole('button', { name: 'Project: All' }).click();
    await page.getByRole('menuitemradio', { name: /ledger-app/ }).click();
    await git.getByRole('button', { name: 'Remove Git Branching Workflow' }).click();
    const remove = page.getByRole('dialog', { name: /Remove Git Branching Workflow from ledger-app/ });
    await expect(remove.getByText('specify extension remove git --force --keep-config')).toBeVisible();
    await remove.getByRole('button', { name: 'Remove' }).click();
    await expect(remove).toBeHidden();
    await expect(git.getByRole('button', { name: 'Install Git Branching Workflow' })).toBeVisible();
    expect(fs.existsSync(path.join(dir, '.specify', 'extensions', 'git'))).toBe(false);
  } finally {
    await context.close();
    await stopService(proc);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
