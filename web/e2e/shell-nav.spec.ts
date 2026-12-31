import { conversation, expect, newThread, openHome, send, startThread, test, rowName } from './harness';

test('Settings survives a reload over its Thread; reload, deep link, Back and Forward move between Threads; an unknown fragment lands on Home', async ({
  page,
  context,
  project,
  model,
}) => {
  model.reply('history thread one', 'Reply in history one.').title('history thread one', 'History one');
  model.reply('history thread two', 'Reply in history two.').title('history thread two', 'History two');
  const one = await startThread(page, project, 'history thread one');
  await expect(conversation(page).getByText('Reply in history one.')).toBeVisible();
  await newThread(page, project);
  await send(page, 'history thread two');
  await expect(conversation(page).getByText('Reply in history two.')).toBeVisible();
  const two = page.url();
  expect(two).not.toBe(one);
  const heading = (name: string) => page.getByRole('heading', { level: 1, name });
  await expect(heading('History two')).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(two);
  await expect(conversation(page).getByText('Reply in history two.')).toBeVisible();
  await expect(heading('History two')).toBeVisible();

  const other = await context.newPage();
  await other.goto(one);
  await expect(conversation(other).getByText('Reply in history one.')).toBeVisible();
  await expect(other.getByRole('heading', { level: 1, name: 'History one' })).toBeVisible();
  await expect(conversation(other).getByText('Reply in history two.')).toHaveCount(0);
  await expect(
    other
      .getByRole('list', { name: 'Unsettled threads', exact: true })
      .getByRole('listitem')
      .filter({ hasText: 'History one' }),
  ).toContainText(project.name);
  await other.close();

  await page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await expect(page).toHaveURL(/#settings$/);
  await page.reload();
  await expect(page).toHaveURL(/#settings$/);
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
  // After a reload Settings has no Thread beneath it: the fragment names only Settings.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeHidden();

  const rows = page.getByRole('list', { name: 'Unsettled threads' });
  await rows.getByRole('button', { name: rowName({ title: 'History two' }) }).click();
  await expect(page).toHaveURL(two);
  await rows.getByRole('button', { name: rowName({ title: 'History one' }) }).click();
  await expect(page).toHaveURL(one);
  await expect(heading('History one')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(two);
  await expect(heading('History two')).toBeVisible();
  await expect(conversation(page).getByText('Reply in history two.')).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(one);
  await expect(conversation(page).getByText('Reply in history one.')).toBeVisible();

  await page.goto('/#nope');
  await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
  await expect(page).not.toHaveURL(/#nope/);
});

test('on a phone the sidebar is a drawer: Esc closes it every time and a tap opens a Thread', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
}) => {
  model.reply('drawer alpha prompt', 'Drawer alpha reply.').title('drawer alpha prompt', 'Drawer alpha');
  model.reply('drawer beta prompt', 'Drawer beta reply.').title('drawer beta prompt', 'Drawer beta');
  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    // The Threads are made at desktop size; the phone opens on Home with both.
    const alpha = await startThread(desktop, project, 'drawer alpha prompt');
    await expect(conversation(desktop).getByText('Drawer alpha reply.')).toBeVisible();
    await newThread(desktop, project);
    await send(desktop, 'drawer beta prompt');
    await expect(conversation(desktop).getByText('Drawer beta reply.')).toBeVisible();

    const page = await context.newPage();
    await openHome(page);
    const toggle = page.getByRole('button', { name: /^Show sidebar/ });
    const sheet = page.getByRole('dialog', { name: 'Threads' });
    const drawer = sheet.getByRole('navigation', { name: 'Threads' });
    const rows = drawer.getByRole('list', { name: 'Unsettled threads' });
    for (let i = 0; i < 3; i++) {
      await toggle.tap();
      await expect(drawer).toBeVisible();
      await expect(rows.getByRole('button', { name: rowName({ title: 'Drawer alpha' }) })).toBeVisible();
      await expect(rows.getByRole('button', { name: rowName({ title: 'Drawer beta' }) })).toBeVisible();
      await expect(sheet).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(toggle).toBeFocused();
    }

    // Search opens over the drawer; picking a match opens it and closes both.
    await toggle.tap();
    await drawer.getByRole('button', { name: 'Search threads' }).tap();
    const search = page.getByRole('dialog', { name: 'Search threads' });
    await search.getByRole('searchbox', { name: 'Search threads' }).fill('Drawer');
    await search.getByRole('button', { name: rowName({ title: 'Drawer alpha' }) }).tap();
    await expect(search).toBeHidden();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(alpha);
    await expect(conversation(page).getByText('Drawer alpha reply.')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('on a phone, lifting the finger that long-pressed a Thread row neither opens it nor runs a menu item under it; a new tap does', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
}) => {
  model.reply('long press prompt', 'Long press reply.').title('long press prompt', 'Long press');
  const context = await browser.newContext({ baseURL: uam.url, viewport: { width: 390, height: 700 }, hasTouch: true });
  try {
    expect((await context.request.post('/api/login', { data: { token: uam.token } })).status()).toBe(204);
    const thread = (await startThread(desktop, project, 'long press prompt')).split('#task=')[1];
    await expect(conversation(desktop).getByText('Long press reply.')).toBeVisible();

    const page = await context.newPage();
    await openHome(page);
    await page.getByRole('button', { name: /^Show sidebar/ }).tap();
    const drawer = page.getByRole('dialog', { name: 'Threads' }).getByRole('navigation', { name: 'Threads' });
    const row = drawer
      .getByRole('list', { name: 'Unsettled threads' })
      .getByRole('button', { name: rowName({ title: 'Long press' }) });
    // The drawer slides in: measure the row once it stops moving.
    await row.tap({ trial: true });
    const box = (await row.boundingBox())!;
    // Near the row's end the window's edge moves the menu in, so that it can sit under the finger.
    const finger = { x: Math.round(box.x + box.width - 40), y: Math.round(box.y + box.height / 2) };
    const cdp = await context.newCDPSession(page);
    const menu = page.getByRole('menu');
    const pin = menu.getByRole('menuitem', { name: 'Pin', exact: true });
    const press = async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
      // A trial click still sends mouse events while the finger is down. Wait for the menu
      // to finish moving without introducing a second pointer.
      await expect(pin).toBeVisible();
      await pin.evaluate(async (el) => {
        const moving = [];
        for (let parent: Element | null = el; parent; parent = parent.parentElement) {
          moving.push(...parent.getAnimations().map((animation) => animation.finished));
        }
        await Promise.allSettled(moving);
      });
      return (await pin.boundingBox())!;
    };
    const lift = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // Beside the finger: the lift is no press of the row, so nothing opens and no rename starts, and the menu has the keys.
    expect((await press()).y).toBeGreaterThan(finger.y);
    await lift();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(row).toBeVisible();
    await expect(page).not.toHaveURL(/#task=/);

    // A window this low has room for the menu on neither side of the finger, so it is drawn over it, on the window's
    // foot. In one this much higher or lower, Pin, its first item, is under the finger.
    const low = 340;
    await page.setViewportSize({ width: 390, height: low });
    const first = await press();
    await lift();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.setViewportSize({ width: 390, height: Math.round(low + finger.y - first.y - first.height / 2) });
    await press();
    await expect
      .poll(() =>
        page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="menuitem"]')?.textContent ?? '',
          finger,
        ),
      )
      .toBe('Pin');
    await lift();

    // The menu stays open; a new tap on Pin pins the Thread once.
    await expect(pin).toBeVisible();
    await expect(row).toBeVisible();
    await expect(page).not.toHaveURL(/#task=/);
    await pin.tap();
    await expect(menu).toBeHidden();
    const pinned = drawer.getByRole('list', { name: 'Pinned', exact: true });
    await expect(pinned.getByRole('button', { name: rowName({ title: 'Long press' }) })).toBeVisible();
    // The worker's next cases share this service and its Pinned section.
    await uam.api('POST', `/api/sessions/${thread}/unpin`, {});
  } finally {
    await context.close();
  }
});

test('a narrow header shrinks the parent Thread crumb instead of drawing it over the title', async ({
  page,
  project,
  model,
  uam,
}) => {
  model.toolRound(
    'start a helper thread',
    [
      {
        id: 'call_spawn',
        name: 'uam_create_task',
        arguments: { project: project.id, prompt: 'helper thread task', name: 'Helper', worktree: false },
      },
    ],
    'Helper started.',
  );
  model.reply('helper thread task', 'Helper reply.');
  const url = await startThread(page, project, 'start a helper thread');
  await page.getByRole('radio', { name: 'Start thread' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Helper started.')).toBeVisible();
  // A long parent name, set by hand so the background title cannot replace it.
  const parent = 'Investigate the flaky arm64 runners and the export retries together';
  await uam.api('PATCH', `/api/sessions/${url.split('#task=')[1]}`, { name: parent });
  await expect(page.getByRole('heading', { level: 1, name: parent })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Threads' })
    .getByRole('button', { name: rowName({ title: 'Helper.*', state: 'Finished', child: true }) })
    .click();
  const title = page.getByRole('heading', { level: 1, name: 'Helper' });
  await expect(title).toBeVisible();
  // Just above the phone breakpoint, where the header has least room.
  await page.setViewportSize({ width: 490, height: 800 });
  const crumb = page.getByRole('button', { name: parent, exact: true });
  await expect(crumb).toBeVisible();
  // The crumb stands over the title, in one line with the Project, whose name keeps room beside it.
  const own = page.getByRole('main').locator('header').getByText(project.name, { exact: true });
  await expect
    .poll(async () => {
      const [c, t, p] = [await crumb.boundingBox(), await title.boundingBox(), await own.boundingBox()];
      return c!.y + c!.height / 2 < t!.y && c!.x + c!.width <= p!.x + 1;
    })
    .toBe(true);
});
