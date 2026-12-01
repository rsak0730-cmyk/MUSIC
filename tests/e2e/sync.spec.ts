import { test, expect, type Browser, type Page } from '@playwright/test';

/**
 * Two real browser contexts against one room server. This is the test that
 * proves the product claim: a host action reaches a member's device in time.
 */

async function hostRoom(browser: Browser, name = 'Ada'): Promise<{ page: Page; code: string }> {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await page.goto('/');
  await page.getByLabel(/your name/i).fill(name);
  await page.getByRole('button', { name: /host a room/i }).click();
  const codeEl = page.locator('.room-code');
  await expect(codeEl).toBeVisible();
  const code = (await codeEl.textContent())!.trim().slice(-6).toUpperCase();
  return { page, code };
}

async function joinRoom(browser: Browser, code: string, name = 'Bo'): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/?room=${code}`);
  await expect(page.locator('.room-code')).toContainText(code);
  await expect(page.locator('.peer__name', { hasText: name })).toBeVisible({ timeout: 10_000 });
  return page;
}

test.describe('room lifecycle', () => {
  test('host creates a room and a member joins by deep link', async ({ browser }) => {
    const { page: host, code } = await hostRoom(browser);
    const member = await joinRoom(browser, code);

    await expect(host.locator('.peer')).toHaveCount(2);
    await expect(member.locator('.peer')).toHaveCount(2);
    // Member is not the host, so playback controls are inert.
    await expect(member.getByRole('button', { name: /pause for everyone/i })).toBeDisabled();
  });

  test('invite sheet exposes a shareable link that carries the room code', async ({ browser }) => {
    const { page: host, code } = await hostRoom(browser);
    await host.getByRole('button', { name: /copy invite link/i }).click();
    const link = await host.locator('.sheet .mono').textContent();
    expect(link).toContain(`room=${code}`);
  });

  test('rejects an unknown room code with a toast, not an alert', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const dialogs: string[] = [];
    page.on('dialog', (d) => {
      dialogs.push(d.message());
      void d.dismiss();
    });
    await page.goto('/?room=ZZZZZZ');
    await expect(page.locator('.toast')).toContainText(/does not exist/i);
    expect(dialogs).toHaveLength(0);
  });
});

test.describe('synchronised playback', () => {
  test('a shared link queues a track and chat reaches both devices', async ({ browser }) => {
    const { page: host, code } = await hostRoom(browser);
    const member = await joinRoom(browser, code);

    // Add via direct link: no YouTube API key needed, and no network dependency.
    await member.getByRole('button', { name: /add track/i }).click();
    await member.getByLabel(/search or paste a link/i).fill('https://youtu.be/dQw4w9WgXcQ');
    await member.getByRole('button', { name: /add link/i }).click();

    await expect(host.locator('.queue__item')).toHaveCount(1, { timeout: 10_000 });
    await expect(member.locator('.queue__item')).toHaveCount(1);

    await member.getByLabel('Message').fill('hello from Bo');
    await member.getByRole('button', { name: /send message/i }).click();
    await expect(host.locator('.chat__log')).toContainText('hello from Bo');
  });

  test('member reaction floats on the host screen', async ({ browser }) => {
    const { page: host, code } = await hostRoom(browser);
    const member = await joinRoom(browser, code);
    await member.getByRole('button', { name: 'Fire' }).click();
    await expect(host.locator('.reaction-float')).toHaveCount(1, { timeout: 5_000 });
  });

  test('host migration keeps the room alive when the host leaves', async ({ browser }) => {
    const { page: host, code } = await hostRoom(browser);
    const member = await joinRoom(browser, code);
    await host.close();
    await expect(member.locator('.chip', { hasText: 'Host' })).toBeVisible({ timeout: 15_000 });
    await expect(member.getByRole('button', { name: /pause for everyone/i })).toBeEnabled();
  });
});

test.describe('appearance', () => {
  test('home screen renders the aurora stage and glass materials', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.stage')).toBeVisible();
    const blurs = await page.locator('.glass').evaluateAll((els) =>
      els.map((el) => getComputedStyle(el).backdropFilter || getComputedStyle(el).webkitBackdropFilter),
    );
    expect(blurs.some((b) => b && b.includes('blur'))).toBe(true);
  });

  test('lite glass mode removes backdrop blur', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /settings/i }).click();
    await page.getByText('lite', { exact: true }).click();
    await page.getByRole('button', { name: /save changes/i }).click();
    await expect(page.locator('html')).toHaveAttribute('data-glass', 'lite');
    const filter = await page.locator('.ticket').evaluate((el) => getComputedStyle(el).backdropFilter);
    expect(filter).not.toContain('28px');
  });

  test('taking screenshots of both views', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /listen together/i })).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/home.png', fullPage: true });
    await page.getByLabel(/your name/i).fill('Ada');
    await page.getByRole('button', { name: /host a room/i }).click();
    await expect(page.locator('.room-code')).toBeVisible();
    await page.screenshot({ path: 'docs/screenshots/room.png', fullPage: true });
  });
});
