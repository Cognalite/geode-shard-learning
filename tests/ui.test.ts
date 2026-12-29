import { expect, test } from 'bun:test';
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GeodeFixture } from '@geode/shard-sdk/testing';
import { LearnedSkills } from '../src/skills';
import { LearningStore } from '../src/storage';

async function assertCleanShardSettingsLayout(page: any, label: string) {
  const findings = await page.evaluate(() => {
    const issues: string[] = [];
    const settings = document.querySelector<HTMLElement>('[data-shard-section="settings"]');
    const isVisible = (el: HTMLElement | null): el is HTMLElement => {
      if (!el || el.hidden || el.closest('[hidden]')) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    if (!isVisible(settings)) return ['Shard settings section is not visible.'];
    if (settings.scrollWidth > settings.clientWidth + 2) {
      issues.push(`Horizontal overflow: ${Math.round(settings.scrollWidth)}px in ${Math.round(settings.clientWidth)}px.`);
    }
    for (const row of settings.querySelectorAll<HTMLElement>('.setting-row')) {
      if (!isVisible(row)) continue;
      const copy = row.querySelector<HTMLElement>(':scope > .setting-row-copy');
      const control = row.querySelector<HTMLElement>(':scope > .setting-row-control');
      if (!isVisible(copy) || !isVisible(control)) continue;
      const copyRect = copy.getBoundingClientRect(), controlRect = control.getBoundingClientRect();
      if (controlRect.left >= copyRect.right - 2 && Math.abs(controlRect.top - copyRect.top) < Math.max(copyRect.height, controlRect.height) && copyRect.width < 140) {
        const title = copy.querySelector('.setting-row-title')?.textContent?.trim() || 'SettingRow';
        issues.push(`Crushed SettingRow "${title}" (${Math.round(copyRect.width)}px).`);
      }
    }
    if ([...settings.querySelectorAll<HTMLElement>('[role="tablist"][aria-orientation="vertical"]')].some(isVisible)) {
      issues.push('Nested vertical tablist rendered inside Shard settings.');
    }
    const panel = settings.closest<HTMLElement>('.km-panel, .km-check-settings') ?? document.documentElement;
    const actions = panel.querySelector<HTMLElement>('[data-part="settings.actions"]');
    if (isVisible(actions)) {
      const actRect = actions.getBoundingClientRect();
      const bounds = panel === document.documentElement ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight } : panel.getBoundingClientRect();
      if (actRect.left < bounds.left - 2 || actRect.right > bounds.right + 2 || actRect.top < bounds.top - 2 || actRect.bottom > bounds.bottom + 2) {
        issues.push('Settings footer actions clipped outside panel bounds.');
      }
    }
    // Also verify no nested <form> elements exist in the document.
    if (document.querySelector('form form')) {
      issues.push('Nested <form> element detected in DOM.');
    }
    return issues;
  });
  expect(findings, `Layout findings for ${label}`).toEqual([]);
}

/** One broad owner journey exercises the Shard-hosted Knowledge, Activity and Settings panes across responsive sizes, themes and font scales. */
test('Shard-hosted Learning Loop UI: Knowledge, Activity, Settings auto-save, candidates, skills and responsive layout', async () => {
  const checkout = process.env.GEODE_CHECKOUT;
  if (!checkout) throw new Error('Set GEODE_CHECKOUT to the built Geode checkout.');
  const output = process.env.GEODE_TEST_RESULTS ?? tmpdir();
  mkdirSync(output, { recursive: true });
  const { startGeode } = await import(pathToFileURL(join(checkout, 'sdk/testing.ts')).href);
  const fixture: GeodeFixture = await startGeode({ checkout, shards: [join(import.meta.dir, '..')] });
  const post = async (path: string, input: unknown) => {
    const response = await fixture.route('learning', path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  const getState = async (scope = 'global') => {
    const response = await fixture.route('learning', `/state?scope=${encodeURIComponent(scope)}`);
    expect(response.ok).toBe(true);
    return response.json();
  };

  try {
    // Pause reflection while seeding the source chat so no unscripted background reflection runs.
    await post('/settings', { selfImprovement: { enabled: false }, personalization: { enabled: false } });

    // Seed a real source chat and a real project folder to verify source links, basename scope labels, and Promote to Global.
    const sourceChatId = await fixture.chats.create('Deploy troubleshooting');
    await fixture.model.script('Checked the deploy pipeline.');
    await fixture.chats.send(sourceChatId, 'Remember that staging deploys require a clean build.');
    await fixture.chats.wait(sourceChatId);

    const projectFolder = join(fixture.home, 'acme-api');
    mkdirSync(projectFolder, { recursive: true });
    const { chatId: projectChatId } = await fixture.owner.action<{ chatId: string }>({
      type: 'create',
      folder: projectFolder,
      title: 'API startup notes',
    });
    const { chat: { projectId } } = await fixture.owner.json<{ chat: { projectId: string } }>(`/api/chats/${projectChatId}`);
    const projectScope = `project:${projectId}`;

    // Start with Self-improvement paused and Personalization on so we verify paused banners and Settings auto-save.
    await post('/settings', { selfImprovement: { enabled: false }, personalization: { enabled: true } });

    // Create Global entries (fact, mistake, profile) and a Project-scoped entry.
    await post('/mutate', {
      operation: 'create',
      scope: 'global',
      kind: 'learning',
      learningKind: 'fact',
      title: 'Owner fact',
      content: 'Owner fact content about staging servers.',
      confidence: 'verified',
      tags: ['staging', 'ops'],
    });
    await post('/mutate', {
      operation: 'create',
      scope: 'global',
      kind: 'learning',
      learningKind: 'mistake',
      title: 'Verified repair',
      content: 'Retry the full SQLite transaction on SQLITE_BUSY.',
      confidence: 'verified',
      tags: ['sqlite', 'locks'],
    });
    await post('/mutate', {
      operation: 'create',
      scope: 'global',
      kind: 'profile',
      profileKind: 'preference',
      title: 'Preferred explanation style',
      content: 'Keep diffs concise and avoid unnecessary boilerplate.',
      confidence: 'verified',
    });
    await post('/mutate', {
      operation: 'create',
      scope: projectScope,
      kind: 'learning',
      learningKind: 'fact',
      title: 'API port convention',
      content: 'The acme-api dev server listens on port 4100.',
      confidence: 'verified',
      tags: ['ports'],
    });

    // Seed pending learning candidates, pending skill candidate, a self-written skill, a source-linked entry, and reflection jobs directly in Shard storage.
    const profileStorage = join(fixture.home, 'profiles', 'default', 'shard-data', 'learning', 'storage');
    const shardStorage = existsSync(profileStorage) ? profileStorage : join(fixture.home, 'shard-data', 'learning', 'storage');
    const seedStore = new LearningStore(shardStorage);
    try {
      const now = Date.now();
      seedStore.mutate('global', {
        operation: 'create',
        kind: 'learning',
        learningKind: 'fact',
        title: 'Staging clean build',
        content: 'Run a clean build before deploying staging.',
        confidence: 'verified',
      }, { chatId: sourceChatId, through: 2, from: 1, capturedAt: now, chatTitle: 'Deploy troubleshooting', sourceTarget: { kind: 'chat', chatId: sourceChatId } });
      seedStore.db.query('INSERT INTO learning_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run(
        'global',
        'stale lock cleanup',
        sourceChatId,
        JSON.stringify({
          draft: { kind: 'learning', learningKind: 'mistake', title: 'Stale lock cleanup', content: 'Remove orphaned .lock files before retrying migrations.', confidence: 'tentative', tags: ['migrations'] },
          source: { chatId: sourceChatId, through: 2, from: 1, capturedAt: now },
        }),
      );
      seedStore.db.query('INSERT INTO learning_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run(
        'global',
        'dismissable candidate',
        sourceChatId,
        JSON.stringify({
          draft: { kind: 'learning', learningKind: 'mistake', title: 'Dismissable candidate', content: 'Noise candidate to dismiss.', confidence: 'tentative' },
          source: { chatId: sourceChatId, through: 2, from: 1, capturedAt: now - 1000 },
        }),
      );
      seedStore.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run(
        'global',
        'release-preflight',
        sourceChatId,
        JSON.stringify({ actionId: 'act-skill-1', description: 'Verify changelog and tests before tagging', capturedAt: now }),
      );
      seedStore.db.query('CREATE TABLE IF NOT EXISTS reflection_jobs (id TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
      seedStore.db.query('INSERT INTO reflection_jobs(id,value) VALUES(?,?)').run(
        'job-ui-1',
        JSON.stringify({
          id: 'job-ui-1',
          feature: 'selfImprovement',
          scope: 'global',
          chatId: sourceChatId,
          rootChatId: sourceChatId,
          selection: { provider: 'test', model: 'test' },
          source: { chatId: sourceChatId, through: 2, capturedAt: now, chatTitle: 'Deploy troubleshooting', sourceTarget: { kind: 'chat', chatId: sourceChatId } },
          outcome: 'completed',
          status: 'completed',
          next: 1,
          applied: 1,
          skipped: ['Skill candidate recorded (1 of 3 chats)'],
          createdAt: now,
          updatedAt: now,
        }),
      );
    } finally {
      seedStore.close();
    }
    const seedSkills = new LearnedSkills(shardStorage);
    seedSkills.learn({
      name: 'db-migration-check',
      description: 'Verify SQLite migrations cleanly before release.',
      instructions: 'Run the migration test suite and confirm zero pending diffs.',
      tier: 'global',
      scope: 'global',
      chatId: sourceChatId,
      beforeCommit: () => {},
    }, 'seed-skill-action');

    const seeded = await getState('global');
    expect(seeded.entries.filter((e: { state: string }) => e.state === 'active')).toHaveLength(4);
    expect(seeded.pendingLearnings).toHaveLength(2);
    expect(seeded.pendingSkills).toHaveLength(1);
    expect(seeded.skills).toHaveLength(1);
    expect(seeded.jobs).toHaveLength(1);

    const page = await fixture.render({ viewport: { width: 1440, height: 900 } });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    // 1. Confirm NO Learning item exists in the left sidebar.
    await page.locator('#app-sidebar').waitFor({ state: 'visible' });
    expect(await page.locator('#app-sidebar').getByRole('button', { name: 'Learning', exact: true }).count()).toBe(0);

    // 2. Open Shards -> Learning Loop popup; lands directly on Knowledge (first Options rail section).
    await page.locator('[data-nav="shards"]').click();
    await page.getByRole('tab', { name: 'Installed', exact: true }).click();
    await page.getByRole('region', { name: 'Installed Shards' }).getByRole('button', { name: 'Learning Loop', exact: true }).click();

    const panel = page.locator('[data-shard-detail="learning"]');
    const pane = panel.locator('[data-shard-section="settings"]');
    const knowledge = pane.locator('[data-learning-pane="knowledge"]');
    const activity = pane.locator('[data-learning-pane="activity"]');
    await panel.waitFor({ state: 'visible' });

    // Verify the three Options rail tabs and live rail metadata.
    const knowledgeTab = panel.getByRole('tab', { name: 'Knowledge', exact: true });
    const activityTab = panel.getByRole('tab', { name: 'Activity', exact: true });
    const settingsTab = panel.getByRole('tab', { name: 'Settings', exact: true });
    expect(await knowledgeTab.getAttribute('aria-selected')).toBe('true');
    await panel.getByText('4 active', { exact: true }).waitFor();
    await panel.getByText('Personalization only', { exact: true }).waitFor();
    await assertCleanShardSettingsLayout(page, 'knowledge-initial-1440');

    // Verify feature-paused notice on Learnings when Self-improvement is off.
    await pane.getByText('Automatic learning is paused. Saved learnings remain searchable.').waitFor();

    // 3. Search & filter pills on Learnings.
    await pane.getByLabel('Search learnings', { exact: true }).fill('SQLITE_BUSY');
    await pane.getByRole('button', { name: /Verified repair/ }).waitFor();
    expect(await pane.getByRole('button', { name: /Owner fact/ }).count()).toBe(0);
    await pane.getByLabel('Search learnings', { exact: true }).fill('nonexistent-xyz');
    await pane.getByText('No matching learnings', { exact: true }).waitFor();
    await pane.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await pane.getByRole('button', { name: /Owner fact/ }).waitFor();

    // 4. Create via EntryDialog (contextual default: Fact on Learnings).
    await pane.getByRole('button', { name: 'Save learning', exact: true }).click();
    const createDialog = pane.getByRole('dialog', { name: 'Save learning' });
    await createDialog.waitFor({ state: 'visible' });
    expect(await createDialog.getByRole('radio', { name: 'Fact', exact: true }).getAttribute('aria-checked')).toBe('true');
    await createDialog.getByRole('radio', { name: 'Profile', exact: true }).click();
    await createDialog.getByLabel('Profile kind', { exact: true }).waitFor();
    await createDialog.getByRole('radio', { name: 'Mistake', exact: true }).click();
    expect(await createDialog.getByLabel('Profile kind', { exact: true }).count()).toBe(0);
    await createDialog.getByLabel('Title', { exact: true }).fill('Saved from dialog');
    await createDialog.getByLabel('Content', { exact: true }).fill('Owner-saved mistake via Shard popup.');
    await createDialog.getByLabel('Tags', { exact: true }).fill('dialog, ui');
    await createDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await createDialog.waitFor({ state: 'hidden' });
    await pane.getByRole('button', { name: /Saved from dialog/ }).waitFor();

    // 5. Pending candidates disclosure: Approve & Dismiss.
    await pane.getByRole('button', { name: /Pending candidates/ }).click();
    await pane.getByText('Stale lock cleanup', { exact: true }).waitFor();
    await pane.getByText('Dismissable candidate', { exact: true }).waitFor();
    await pane.locator('.ln-candidate-row', { hasText: 'Stale lock cleanup' }).getByRole('button', { name: 'Approve', exact: true }).click();
    await pane.getByText('Approved “Stale lock cleanup” into Learnings.').waitFor();
    await pane.locator('.ln-candidate-row', { hasText: 'Dismissable candidate' }).getByRole('button', { name: 'Dismiss', exact: true }).click();
    await pane.getByText('Dismissable candidate', { exact: true }).waitFor({ state: 'hidden' });

    // 6. Drill-in EntryDetail: Edit with 409 revision conflict preservation, then clean Edit, Forget confirm Dialog, Undo.
    await pane.getByRole('button', { name: /Owner fact/ }).first().click();
    const detail = pane.getByTestId('learning-entry-detail');
    await detail.waitFor({ state: 'visible' });
    await detail.getByRole('button', { name: 'Edit', exact: true }).click();
    const editDialog = detail.getByRole('dialog', { name: 'Edit item' });
    await editDialog.getByLabel('Content', { exact: true }).fill('Stale local draft');
    const beforeState = await getState('global');
    const fact = beforeState.entries.find((e: { title: string }) => e.title === 'Owner fact');
    await post('/mutate', { operation: 'update', scope: 'global', id: fact.id, expectedRevision: fact.revision, content: 'Concurrent owner edit' });
    await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await editDialog.getByRole('alert').waitFor();
    expect(await editDialog.getByLabel('Content', { exact: true }).inputValue()).toBe('Stale local draft');
    await editDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await editDialog.waitFor({ state: 'hidden' });
    await detail.getByText('Concurrent owner edit', { exact: true }).waitFor();

    await detail.getByRole('button', { name: 'Edit', exact: true }).click();
    await editDialog.getByLabel('Content', { exact: true }).fill('Edited owner fact');
    await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await editDialog.waitFor({ state: 'hidden' });
    await detail.getByText('Edited owner fact', { exact: true }).waitFor();

    // Forget opens confirmation dialog first.
    await detail.getByRole('button', { name: 'Forget', exact: true }).click();
    const forgetDialog = detail.getByRole('dialog', { name: 'Forget this item?' });
    await forgetDialog.waitFor({ state: 'visible' });
    await forgetDialog.getByRole('button', { name: 'Forget', exact: true }).click();
    await forgetDialog.waitFor({ state: 'hidden' });
    await detail.locator('.ln-detail-header').getByText('Forgotten', { exact: true }).waitFor();

    // Undo last change restores it.
    await detail.getByRole('button', { name: 'Undo last change', exact: true }).click();
    await detail.getByRole('button', { name: 'Edit', exact: true }).waitFor();
    await detail.getByRole('button', { name: '← Back to Learnings', exact: true }).click();

    // 7. Cold mistake presentation + Reactivate flow (intercept /state once to simulate 60-day cold state).
    const stateRoute = '**/api/modules/learning/route/state**';
    await page.route(stateRoute, async (route: any) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const item of body.entries) {
        if (item.title === 'Verified repair') item.state = 'faded';
      }
      await route.fulfill({ response, json: body });
    });
    // Trigger refresh by toggling scope or clicking Refresh in Activity, then back to Knowledge.
    await activityTab.click();
    await pane.getByRole('button', { name: 'Refresh', exact: true }).click();
    await knowledgeTab.click();
    await pane.getByRole('button', { name: /Verified repair/ }).getByText('Cold', { exact: true }).waitFor();
    await pane.getByRole('button', { name: /Verified repair/ }).click();
    await detail.getByText('Cold: kept and searchable on demand, but no longer recalled automatically.').waitFor();
    await page.unroute(stateRoute);
    await detail.getByRole('button', { name: 'Reactivate', exact: true }).first().click();
    await detail.getByText('Reactivated. It will be recalled again.').waitFor();
    expect(await detail.getByRole('button', { name: 'Reactivate', exact: true }).count()).toBe(0);
    await detail.getByRole('button', { name: '← Back to Learnings', exact: true }).click();

    // 8. Scope switching with clean folder basename ('acme-api') + Promote to Global + View in Global.
    const scopeSelect = knowledge.getByLabel('Scope', { exact: true });
    expect(await scopeSelect.locator('option').allTextContents()).toContain('acme-api');
    await scopeSelect.selectOption(projectScope);
    await pane.getByRole('button', { name: /API port convention/ }).waitFor();
    await pane.getByRole('button', { name: /API port convention/ }).click();
    await detail.getByRole('button', { name: 'Promote to Global', exact: true }).click();
    await detail.getByText('Promoted to Global.', { exact: true }).waitFor();
    await detail.getByRole('button', { name: 'View in Global', exact: true }).click();
    await detail.getByText('acme-api', { exact: true }).waitFor();
    await detail.getByRole('button', { name: '← Back to Learnings', exact: true }).click();

    // 9. Profile tab.
    await pane.getByRole('tab', { name: /Profile/ }).click();
    await pane.getByRole('button', { name: /Preferred explanation style/ }).waitFor();

    // 10. Skills tab: Meter (1 of 8), Pending skill candidates Dismiss, SkillDetail Markdown + Revert.
    await pane.getByRole('tab', { name: /Skills/ }).click();
    await pane.getByText('1 of 8', { exact: true }).waitFor();
    await pane.getByRole('button', { name: /Pending skill candidates/ }).click();
    await pane.getByText('release-preflight', { exact: true }).waitFor();
    await pane.locator('.ln-candidate-row', { hasText: 'release-preflight' }).getByRole('button', { name: 'Dismiss', exact: true }).click();
    await pane.getByText('release-preflight', { exact: true }).waitFor({ state: 'hidden' });

    await pane.getByRole('button', { name: /db-migration-check/ }).click();
    const skillDetail = pane.getByTestId('learning-skill-detail');
    await skillDetail.getByText('Run the migration test suite and confirm zero pending diffs.').waitFor();
    await skillDetail.getByRole('button', { name: 'Revert', exact: true }).click();
    // Reverting a newly created skill deletes it; return to Skills list cleanly.
    await pane.getByRole('button', { name: '← Back to Skills', exact: true }).click().catch(() => {});
    await pane.getByText('0 of 8', { exact: true }).waitFor();

    // 11. Activity pane: Changes + View item jump + Reflection runs + collapsed skipped disclosure.
    await activityTab.click();
    await assertCleanShardSettingsLayout(page, 'activity-changes-1440');
    await activity.getByRole('button', { name: 'View item', exact: true }).first().waitFor();
    await activity.getByRole('tab', { name: /Reflection runs/ }).click();
    await activity.getByText('Completed', { exact: true }).waitFor();
    await activity.getByRole('button', { name: /Skipped actions/ }).click();
    await activity.getByText('Skill candidate recorded (1 of 3 chats)', { exact: true }).waitFor();
    await assertCleanShardSettingsLayout(page, 'activity-runs-1440');

    // Jump from Changes -> View item -> Knowledge EntryDetail.
    await activity.getByRole('tab', { name: /Changes/ }).click();
    await activity.getByRole('button', { name: 'View item', exact: true }).first().click();
    expect(await knowledgeTab.getAttribute('aria-selected')).toBe('true');
    await detail.waitFor({ state: 'visible' });
    await detail.getByRole('button', { name: '← Back to Learnings', exact: true }).click().catch(async () => {
      await detail.getByRole('button', { name: '← Back to Profile', exact: true }).click();
    });

    // 12. Settings pane: muted override while off, 450ms auto-save WITHOUT clicking Save, live rail subtitle updates to 'Both on'.
    await settingsTab.click();
    const settingsRoot = pane.locator('[data-learning-settings]');
    await settingsRoot.waitFor({ state: 'visible' });
    expect(await settingsRoot.locator('.learning-settings-feature').count()).toBe(2);
    const selfSwitch = settingsRoot.getByRole('switch', { name: 'Self-improvement', exact: true });
    const persSwitch = settingsRoot.getByRole('switch', { name: 'Personalization', exact: true });
    expect(await selfSwitch.getAttribute('aria-checked')).toBe('false');
    expect(await persSwitch.getAttribute('aria-checked')).toBe('true');
    expect(await settingsRoot.locator('#learning-selfImprovement-model').isDisabled()).toBe(true);
    expect(await settingsRoot.locator('#learning-personalization-model').isDisabled()).toBe(false);

    // Toggle Self-improvement on and wait for Geode's 450ms auto-save (no Save button click).
    await selfSwitch.click();
    expect(await settingsRoot.locator('#learning-selfImprovement-model').isDisabled()).toBe(false);
    await panel.getByText('Both on', { exact: true }).waitFor();
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const current = await getState('global');
      if (current.settings.selfImprovement.enabled) break;
      await Bun.sleep(50);
    }
    expect((await getState('global')).settings.selfImprovement.enabled).toBe(true);

    // 13. Responsive + theme + font-size + reduced-motion checks with zero layout warnings.
    for (const width of [1440, 768, 390]) {
      const height = width === 390 ? 844 : 900;
      await page.setViewportSize({ width, height });
      await knowledgeTab.click();
      await assertCleanShardSettingsLayout(page, `knowledge-dark-${width}`);
      await page.screenshot({ path: join(output, `learning-knowledge-dark-${width}.png`), animations: 'disabled' });
      await activityTab.click();
      await assertCleanShardSettingsLayout(page, `activity-dark-${width}`);
      await settingsTab.click();
      await assertCleanShardSettingsLayout(page, `settings-dark-${width}`);
      await page.screenshot({ path: join(output, `learning-settings-dark-${width}.png`), animations: 'disabled' });
    }

    // Light theme + 24px font size.
    const bootstrap = await fixture.owner.json<{ settings: Record<string, unknown> }>('/api/bootstrap');
    await fixture.owner.action({ type: 'settings', settings: { ...bootstrap.settings, theme: 'light', fontSize: 24 } });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await knowledgeTab.click();
      await assertCleanShardSettingsLayout(page, `knowledge-light-24-${width}`);
      await page.screenshot({ path: join(output, `learning-knowledge-light-24-${width}.png`), animations: 'disabled' });
      await settingsTab.click();
      await assertCleanShardSettingsLayout(page, `settings-light-24-${width}`);
    }

    // Dark theme + 12px font size.
    const latest = await fixture.owner.json<{ settings: Record<string, unknown> }>('/api/bootstrap');
    await fixture.owner.action({ type: 'settings', settings: { ...latest.settings, theme: 'dark', fontSize: 12 } });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.setViewportSize({ width: 1440, height: 900 });
    await knowledgeTab.click();
    await assertCleanShardSettingsLayout(page, 'knowledge-dark-12-1440');
    await page.screenshot({ path: join(output, 'learning-knowledge-dark-12.png'), animations: 'disabled' });

    // 14. Source conversation link cleanly closes the Shard popup and opens the source chat.
    await pane.getByRole('button', { name: /Staging clean build/ }).click();
    await detail.getByRole('button', { name: 'Deploy troubleshooting', exact: true }).click();
    await panel.waitFor({ state: 'hidden' });
    await page.getByText('Remember that staging deploys require a clean build.').waitFor();
  } finally {
    await fixture.stop();
  }
}, 240_000);
