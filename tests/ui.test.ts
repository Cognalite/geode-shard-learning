import { expect, test } from 'bun:test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync } from 'node:fs';

/** One broad owner journey exercises the real UI, routes, storage and Settings drafts. */
test('Learning page edits, forgets and restores entries and saves independent settings at responsive sizes', async () => {
  const checkout = process.env.GEODE_CHECKOUT;
  if (!checkout) throw new Error('Set GEODE_CHECKOUT to the built Geode checkout.');
  const output = process.env.GEODE_TEST_RESULTS ?? tmpdir();
  mkdirSync(output, { recursive: true });
  const { startGeode } = await import(pathToFileURL(join(checkout, 'sdk/testing.ts')).href);
  const fixture = await startGeode({ checkout, shards: [join(import.meta.dir, '..')] });
  const post = async (path: string, input: unknown) => {
    const response = await fixture.route('learning', path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    expect(response.ok).toBe(true); return response.json();
  };
  try {
    await post('/settings', { selfImprovement: { enabled: false }, personalization: { enabled: true } });
    for (const [kind, title] of [['fact', 'Owner fact'], ['mistake', 'Verified repair'], ['profile', 'Preferred explanation style']] as const) {
      await post('/mutate', { operation: 'create', scope: 'global', title, content: `${title} content`, confidence: 'verified', ...(kind === 'profile' ? { kind, profileKind: 'preference' } : { kind: 'learning', learningKind: kind }) });
    }
    const page = await fixture.render({ viewport: { width: 1440, height: 900 } });
    await page.getByRole('button', { name: 'Learning', exact: true }).click();
    await page.getByRole('heading', { name: 'Learning', exact: true }).waitFor();
    await page.locator('.learning-node').first().waitFor();
    expect(await page.locator('.learning-lane-label').allTextContents()).toEqual(['Profile', 'Learnings', 'Activity']);
    expect(await page.locator('.learning-node').filter({ hasText: 'Verified repair' }).getByText('Mistake', { exact: true }).count()).toBe(1);
    await page.getByRole('button', { name: 'Save learning', exact: true }).click();
    const form = page.locator('.learning-detail');
    await form.getByRole('heading', { name: 'Save learning', exact: true }).waitFor();
    const kind = form.getByLabel('Kind', { exact: true });
    expect(await kind.inputValue()).toBe('fact');
    expect(await kind.locator('option').allTextContents()).toEqual(['Learning — Mistake', 'Learning — Fact', 'Profile']);
    await kind.selectOption('profile');
    expect(await form.getByLabel('Profile kind', { exact: true }).locator('option').allTextContents()).toEqual(['preference', 'habit', 'goal', 'pattern']);
    await kind.selectOption('mistake');
    expect(await form.getByLabel('Profile kind', { exact: true }).count()).toBe(0);
    await form.getByLabel('Title', { exact: true }).fill('Saved from the page');
    await form.getByLabel('Content', { exact: true }).fill('Owner-saved mistake');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.learning-node').filter({ hasText: 'Saved from the page' }).getByText('Mistake', { exact: true }).waitFor();
    const created = (await (await fixture.route('learning', '/state')).json()).entries.find((entry: { title: string }) => entry.title === 'Saved from the page');
    expect(created).toMatchObject({ kind: 'learning', learningKind: 'mistake', state: 'active' });
    await page.locator('.learning-node').filter({ hasText: 'Owner fact' }).first().click();
    const detail = page.locator('.learning-detail');
    await detail.getByRole('button', { name: 'Edit', exact: true }).click();
    await detail.getByLabel('Content', { exact: true }).fill('Stale local draft');
    const before = await (await fixture.route('learning', '/state')).json();
    const fact = before.entries.find((entry: { title: string }) => entry.title === 'Owner fact');
    await post('/mutate', { operation: 'update', scope: 'global', id: fact.id, expectedRevision: fact.revision, content: 'Concurrent owner edit' });
    await detail.getByRole('button', { name: 'Save', exact: true }).click();
    await detail.getByRole('alert').first().waitFor();
    expect(await detail.getByLabel('Content', { exact: true }).inputValue()).toBe('Stale local draft');
    await detail.getByRole('button', { name: 'Cancel', exact: true }).click();
    await detail.getByText('Concurrent owner edit', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'Edit', exact: true }).click();
    await detail.getByLabel('Content', { exact: true }).fill('Edited owner fact');
    await detail.getByRole('button', { name: 'Save', exact: true }).click();
    await detail.getByText('Edited owner fact', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'Forget', exact: true }).click();
    await detail.locator('.learning-kicker').getByText('forgotten', { exact: true }).waitFor();
    expect(await detail.locator('.learning-kicker').getByText('Fact', { exact: true }).count()).toBe(1);
    await detail.getByRole('button', { name: 'Undo last change', exact: true }).click();
    await detail.getByRole('button', { name: 'Edit', exact: true }).waitFor();
    // No route can age an entry, so the page is shown a cold copy of the real mistake; Reactivate is a real update.
    const stateRoute = '**/api/modules/learning/route/state**';
    await page.route(stateRoute, async (route: any) => {
      const response = await route.fetch(), state = await response.json();
      for (const entry of state.entries) if (entry.title === 'Verified repair') entry.state = 'faded';
      await route.fulfill({ response, json: state });
    });
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    const cold = page.getByRole('button', { name: 'Verified repair, Mistake · Cold', exact: true });
    await cold.getByText('Cold', { exact: true }).waitFor();
    await cold.click();
    await detail.getByText('Cold: kept and searchable, but no longer recalled automatically.', { exact: true }).waitFor();
    expect(await detail.locator('.learning-kicker').getByText('Cold', { exact: true }).count()).toBe(1);
    await page.screenshot({ path: join(output, 'learning-page-cold.png'), animations: 'disabled' });
    await page.unroute(stateRoute);
    await detail.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await detail.getByText('Reactivated. It will be recalled again.', { exact: true }).waitFor();
    expect(await detail.getByRole('button', { name: 'Reactivate', exact: true }).count()).toBe(0);
    expect((await (await fixture.route('learning', '/state')).json()).entries.find((entry: { title: string }) => entry.title === 'Verified repair')).toMatchObject({ state: 'active', revision: 2 });
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      expect(await page.locator('.learning-page').evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      const save = page.getByRole('button', { name: 'Save learning', exact: true });
      expect(await save.isVisible()).toBe(true);
      await page.screenshot({ path: join(output, `learning-page-${width}.png`), animations: 'disabled' });
      const body = page.locator('.learning-page-body');
      expect(await body.evaluate((element: HTMLElement) => element.scrollHeight >= element.clientHeight)).toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-nav="shards"]').click();
    await page.getByRole('tab', { name: 'Installed', exact: true }).click();
    await page.getByRole('region', { name: 'Installed Shards' }).getByRole('button', { name: 'Learning Loop', exact: true }).click();
    const panel = page.locator('[data-shard-detail="learning"]');
    await panel.getByRole('tab', { name: 'Settings', exact: true }).click();
    const settings = panel.locator('[data-shard-section="settings"]');
    const improvement = settings.getByRole('switch', { name: 'Self-improvement', exact: true });
    await improvement.waitFor();
    expect(await improvement.isChecked()).toBe(false);
    expect(await settings.getByRole('switch', { name: 'Personalization', exact: true }).isChecked()).toBe(true);
    await improvement.check();
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const stored = await (await fixture.route('learning', '/state')).json();
      if (stored.settings.selfImprovement.enabled) break;
      await Bun.sleep(50);
    }
    const state = await (await fixture.route('learning', '/state')).json();
    expect(state.settings.selfImprovement.enabled).toBe(true);
    expect(state.settings.personalization.enabled).toBe(true);
    expect(state.entries.find((entry: { title: string }) => entry.title === 'Owner fact')).toMatchObject({ content: 'Edited owner fact', state: 'active' });
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      expect(await settings.evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: join(output, `learning-settings-${width}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    const bootstrap = await fixture.owner.json('/api/bootstrap');
    await fixture.owner.action({ type: 'settings', settings: { ...bootstrap.settings, theme: 'light', fontSize: 24 } });
    // The Shard detail is a modal popup; its scrim covers the navigation until it closes.
    await panel.press('Escape');
    await page.getByRole('button', { name: 'Learning', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      expect(await page.locator('.learning-page').evaluate((element: HTMLElement) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: join(output, `learning-page-light-24-${width}.png`), animations: 'disabled' });
    }
    const latest = await fixture.owner.json('/api/bootstrap');
    await fixture.owner.action({ type: 'settings', settings: { ...latest.settings, theme: 'dark', fontSize: 12 } });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: join(output, 'learning-page-dark-12.png'), animations: 'disabled' });
  } finally { await fixture.stop(); }
}, 180_000);
