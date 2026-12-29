import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LearningStore, type Draft, type Source } from '../src/storage';

const opened: { store: LearningStore; directory: string }[] = [];
const initial = Date.UTC(2026, 9, 12);
const DAY = 24 * 60 * 60_000;
function fixture() {
  let now = initial, monotonic = 0;
  const directory = mkdtempSync(join(tmpdir(), 'learning-storage-'));
  const store = new LearningStore(directory, { now: () => now, monotonic: () => monotonic });
  opened.push({ store, directory });
  return { store, directory, advance: (ms: number) => { now += ms; }, tick: () => ++monotonic };
}
afterEach(() => { for (const { store, directory } of opened.splice(0)) { store.close(); rmSync(directory, { recursive: true, force: true }); } });
const draft = (patch: Partial<Draft> = {}): Draft => ({ kind: 'profile', profileKind: 'preference', title: 'Tea preference', content: 'The owner drinks jasmine tea.', confidence: 'verified', ...patch });
const fact = { kind: 'learning', learningKind: 'fact', profileKind: undefined } as const;
const mistake = { kind: 'learning', learningKind: 'mistake', profileKind: undefined } as const;
const source = (chatId = 'chat-a', through = 5, extra: Partial<Source> = {}): Source => ({ chatId, through, from: 1, capturedAt: initial, runId: `run-${chatId}-${through}`, ...extra });
const create = (store: LearningStore, patch: Partial<Draft> = {}, provenance?: Source) => store.mutate('global', { operation: 'create', ...draft(patch) }, provenance).entry!;
const auto = (store: LearningStore, patch: Partial<Draft>, provenance: Source, scope = 'global') => store.mutate(scope, { operation: 'create', ...draft(patch) }, provenance, { automatic: true });

describe('scoped revisioned storage', () => {
  test('owner validation is strict and revisions conflict instead of overwriting', () => {
    const { store, directory } = fixture();
    expect(existsSync(join(directory, 'learning-v3.sqlite'))).toBe(true);
    expect(existsSync(join(directory, 'learning.sqlite'))).toBe(false);
    expect(() => store.mutate('global', { operation: 'create', kind: 'learning', learningKind: 'fact', content: 'fact' })).toThrow();
    expect(() => store.mutate('global', { operation: 'create', ...draft(), trust: 'trusted' })).toThrow();
    for (const invalid of [{ kind: 'memory' }, { kind: 'lesson' }, { kind: 'learning', profileKind: undefined }, { ...fact, learningKind: 'note' }, { profileKind: 'personal-detail' }, { learningKind: 'fact' }])
      expect(() => store.mutate('global', { operation: 'create', ...draft(invalid as Partial<Draft>) })).toThrow();
    const entry = create(store, fact);
    expect(entry).toMatchObject({ kind: 'learning', learningKind: 'fact', lastUsedAt: initial });
    expect(entry.profileKind).toBeUndefined();
    expect(() => store.mutate('global', { operation: 'update', id: entry.id, content: 'Changed' })).toThrow();
    const updated = store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: 1, content: 'The owner drinks black tea.' }).entry!;
    expect(updated.revision).toBe(2);
    expect(() => store.mutate('global', { operation: 'forget', id: entry.id, expectedRevision: 1 })).toThrow('Knowledge changed');
    expect(store.revisions(entry.id, 'global').map(item => item.revision)).toEqual([2, 1]);
    expect(store.events('global')).toHaveLength(2);
    expect(() => store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: 2, profileKind: 'goal' })).toThrow();
    expect(() => store.mutate('global', { operation: 'update', id: create(store).id, expectedRevision: 1, learningKind: 'fact' })).toThrow('Learning kind');
  });

  test('automatic formatting and stale revisions repair; invalid profile kinds and wrong project cannot repair', () => {
    const { store } = fixture();
    const result = store.mutate('project:one', { operation: 'create', kind: 'profile', profileKind: 'preference', content: 'The owner enjoys jasmine tea.', title: '\n  Jasmine\t tea ', confidence: 'certain', tags: ' tea , drink, tea ', ignored: 'model extras' }, source(), { automatic: true });
    expect(result.entry).toMatchObject({ title: 'Jasmine tea', confidence: 'tentative', profileKind: 'preference', tags: ['tea', 'drink'] });
    for (const profileKind of [undefined, 'personal-detail'])
      expect(() => store.mutate('project:one', { operation: 'create', kind: 'profile', profileKind, content: 'The owner lives in Sydney.' }, source('chat-a', 6), { automatic: true })).toThrow('Profile kind');
    const entry = result.entry!;
    expect(store.mutate('project:one', { operation: 'update', id: entry.id, expectedRevision: 0, content: 'The owner enjoys green tea.' }, source('chat-a', 6), { automatic: true }).entry?.revision).toBe(2);
    expect(() => store.mutate('project:two', { operation: 'update', id: entry.id, content: 'Another fact' }, source('chat-b'), { automatic: true })).toThrow('another project');
    expect(store.list('project:two')).toEqual([]);
    const fixed = source('chat-a', 7, { verifiedFix: { failureMessageId: 'failure', fixMessageId: 'fix' } });
    expect(store.mutate('project:one', { operation: 'update', id: 'missing-id', content: 'Retry after a lock conflict' }, fixed, { automatic: true }).entry).toMatchObject({ title: 'Retry after a lock conflict', kind: 'learning', learningKind: 'mistake', confidence: 'tentative' });
  });

  test('action replay is idempotent and promotion copies with owner CAS', () => {
    const { store } = fixture();
    const input = { operation: 'create' as const, ...draft(), actionId: 'owner-create' };
    const entry = store.mutate('project:one', input).entry!;
    expect(store.mutate('project:one', input).entry?.id).toBe(entry.id);
    expect(() => store.mutate('project:one', { ...input, content: 'Other' })).toThrow('Action ID');
    const promoted = store.mutate('project:one', { operation: 'promote', id: entry.id, expectedRevision: 1 }).entry!;
    expect(promoted).toMatchObject({ scope: 'global', revision: 1, promotedFrom: { id: entry.id, scope: 'project:one' } });
    expect(promoted.id).not.toBe(entry.id);
    expect(store.get(entry.id, 'project:one')?.revision).toBe(1);
    expect(() => store.mutate('project:one', { operation: 'promote', id: entry.id }, source(), { automatic: true })).toThrow('cannot manage');
  });
});

describe('forget and automatic authority', () => {
  test('Forget takes maximum revision and known-history cutoffs; Undo never erases them', () => {
    const { store } = fixture();
    const entry = create(store, {}, source());
    const updated = store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: 1, title: 'Tea standing preference' }, source('chat-b', 10)).entry!;
    store.observe('global', 'chat-a', 99);
    store.observe('global', 'chat-b', 120);
    const forgotten = store.mutate('global', { operation: 'forget', id: entry.id, expectedRevision: updated.revision }).entry!;
    expect(store.list()).toEqual([]);
    expect(store.suppression('global', 'chat-a')).toBe(99);
    expect(store.suppression('project:one', 'chat-b')).toBe(120);
    const restored = store.mutate('global', { operation: 'undo', id: entry.id, expectedRevision: forgotten.revision, targetRevision: 1 }).entry!;
    expect(restored.state).toBe('active');
    expect(store.suppression('global', 'chat-b')).toBe(120);
    expect(auto(store, { content: 'Historical tea detail.' }, source('chat-a', 50))).toMatchObject({ status: 'suppressed', reason: 'forgotten_evidence' });
    expect(auto(store, { content: 'Mixed old and new.' }, source('chat-a', 130, { from: 90 }))).toMatchObject({ status: 'suppressed' });
    expect(auto(store, { content: 'Fresh tea detail.' }, source('chat-a', 130, { from: 100 })).status).toBe('applied');
    expect(create(store, { content: 'Owner explicitly remembers old history again.' }, source('chat-a', 10)).state).toBe('active');
  });

  test('Forget remains per scope and future explicit duplicates are allowed', () => {
    const { store } = fixture();
    const project = auto(store, {}, source(), 'project:one').entry!;
    store.mutate('project:one', { operation: 'forget', id: project.id, expectedRevision: 1 });
    expect(auto(store, {}, source('chat-a', 5), 'project:two').status).toBe('applied');
    expect(auto(store, {}, source('chat-a', 5), 'project:one').status).toBe('suppressed');
    const first = create(store, fact), second = create(store, fact);
    expect(first.id).not.toBe(second.id);
  });

  test('automatic dedup reuses profiles without changing them and never crosses kinds', () => {
    const { store } = fixture();
    const existing = create(store);
    store.setSettings({ selfImprovement: false });
    const before = store.events().length;
    const reused = auto(store, { profileKind: 'habit', title: 'Jasmine tea', content: 'The owner  drinks\n jasmine tea.' }, source('chat-b'));
    expect(reused.status).toBe('unchanged');
    expect(reused.entry?.id).toBe(existing.id);
    expect(store.get(existing.id)).toMatchObject({ kind: 'profile', profileKind: 'preference', revision: 1, sources: [] });
    expect(store.events()).toHaveLength(before);
    expect(auto(store, { ...mistake, content: 'Different mistake' }, source())).toMatchObject({ status: 'suppressed', reason: 'capability_disabled' });
    store.setSettings({ selfImprovement: true });
    expect(store.mutate('global', { operation: 'update', id: existing.id, content: existing.content }, source(), { automatic: true }).status).toBe('unchanged');
    expect(() => store.mutate('global', { operation: 'update', id: existing.id, kind: 'learning', learningKind: 'mistake' }, source(), { automatic: true })).toThrow('own kind');
    expect(() => store.mutate('global', { operation: 'forget', id: existing.id }, source(), { automatic: true })).toThrow('cannot manage');
  });

  test('untrusted provenance survives owner edits and Undo', () => {
    const { store } = fixture();
    const entry = create(store);
    const observed = store.mutate('global', { operation: 'update', id: entry.id, content: 'The owner may like jasmine tea.' }, source('chat-a', 5, { trust: 'untrusted' }), { automatic: true }).entry!;
    expect(observed.trust).toBe('untrusted');
    const restored = store.mutate('global', { operation: 'undo', id: entry.id, expectedRevision: observed.revision }).entry!;
    expect(restored.trust).toBe('untrusted');
    expect(store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: restored.revision, title: 'Corrected title' }).entry?.trust).toBe('untrusted');
  });

  test('superseded entries retire reversibly without Forget and cannot cross kind/scope', () => {
    const { store } = fixture();
    const learning = create(store, fact, source());
    const profile = create(store, { profileKind: 'goal', content: 'Learn to make tea.' });
    expect(() => store.retire('global', [learning.id, profile.id], 'learning', source('chat-b'))).toThrow('same-kind');
    expect(store.get(learning.id)?.state).toBe('active');
    const retired = store.retire('global', [learning.id], 'learning', source('chat-b'))[0]!;
    expect(retired.state).toBe('deleted');
    expect(store.suppression('global', 'chat-a')).toBe(-1);
    expect(store.mutate('global', { operation: 'undo', id: learning.id, expectedRevision: retired.revision }).entry?.state).toBe('active');
    store.setSettings({ selfImprovement: false });
    expect(store.retire('global', [learning.id], 'learning', source('chat-b'))).toEqual([]);
  });
});

describe('learnings and recall', () => {
  test('automatic mistakes require two chats or a host verified fix, merge topics and limit new learnings; facts are explicit only', () => {
    const { store } = fixture();
    const lesson = { ...mistake, title: 'Database transaction retries', content: 'Retry the whole database transaction after a lock conflict.' };
    expect(auto(store, lesson, source())).toMatchObject({ status: 'candidate', reason: 'learning_evidence' });
    expect(auto(store, lesson, source('chat-a', 6)).status).toBe('candidate');
    expect(store.pendingLearnings('global')).toEqual([{ title: lesson.title, chatIds: ['chat-a'] }]);
    const formed = auto(store, lesson, source('chat-b')).entry!;
    expect(formed).toMatchObject({ kind: 'learning', learningKind: 'mistake' });
    expect(formed.sources.map(item => item.chatId)).toEqual(['chat-a', 'chat-b']);
    const merged = auto(store, { ...lesson, title: 'Database transaction retries!', content: 'Retry the entire transaction, including reads.' }, source('chat-c')).entry!;
    expect(merged.id).toBe(formed.id);
    expect(merged.revision).toBe(2);
    const fixed = (chatId: string) => source(chatId, 9, { verifiedFix: { failureMessageId: 'failure', fixMessageId: 'fix' } });
    expect(auto(store, { ...lesson, title: 'Filesystem write checks' }, fixed('chat-b'))).toMatchObject({ status: 'candidate', reason: 'learning_limit' });
    expect(auto(store, { ...lesson, title: 'Filesystem atomic writes' }, fixed('chat-d')).status).toBe('applied');
    // Automatic writes never create, update or convert facts, even with strong evidence.
    expect(() => auto(store, { ...fact, title: 'Office address' }, fixed('chat-e'))).toThrow('explicit owner request');
    expect(() => store.mutate('global', { operation: 'update', id: formed.id, learningKind: 'fact' }, fixed('chat-e'), { automatic: true })).toThrow('explicit owner request');
    const owned = create(store, { ...fact, title: 'Office address', content: 'The office is at 1 Example Street.' });
    expect(() => store.mutate('global', { operation: 'update', id: owned.id, content: 'The office moved.' }, fixed('chat-e'), { automatic: true })).toThrow('explicit owner request');
    expect(store.get(owned.id)?.revision).toBe(1);
    expect(store.mutate('global', { operation: 'create', kind: 'learning', title: 'Default kind', content: 'An automatic create without a kind is a mistake.' }, fixed('chat-e'), { automatic: true }).entry?.learningKind).toBe('mistake');
  });

  test('forgotten learnings discard same-topic candidates and suppress their history', () => {
    const { store } = fixture();
    const lesson = { ...mistake, title: 'Database lock retries' };
    auto(store, lesson, source('chat-a'));
    const entry = auto(store, lesson, source('chat-b')).entry!;
    store.observe('global', 'chat-a', 20);
    store.mutate('global', { operation: 'forget', id: entry.id, expectedRevision: 1 });
    expect(store.pendingLearnings('global')).toEqual([]);
    expect(auto(store, lesson, source('chat-a', 10)).status).toBe('suppressed');
    expect(auto(store, lesson, source('chat-a', 30, { from: 21 })).status).toBe('candidate');
  });

  test('titles recall without use; mistakes fade after 60 idle days, facts never, and a full read splays back to active', () => {
    const { store, advance } = fixture();
    const entry = create(store, { ...mistake, title: 'Database lock retries', content: 'PRIVATE BODY: retry the whole transaction.' });
    const owned = create(store, { ...fact, title: 'Database host name', content: 'The database host is db.internal.' });
    expect(store.learnings(['global'], 'database lock')).toEqual([
      { id: entry.id, scope: 'global', title: entry.title, revision: 1, state: 'active', learningKind: 'mistake' },
      { id: owned.id, scope: 'global', title: owned.title, revision: 1, state: 'active', learningKind: 'fact' },
    ]);
    expect(store.learnings(['global'], 'private body')).toEqual([]);
    expect(store.learnings(['global'], '')).toEqual([]);
    expect(store.search(['global'], 'database lock')).toEqual([]);
    advance(30 * DAY);
    store.learnings(['global'], 'database lock', { browse: true, limit: 40 });
    expect(store.get(entry.id)?.lastUsedAt).toBe(initial);
    advance(29 * DAY);
    expect(store.readLearning(entry.id, ['global'])).toMatchObject({ revision: 1, lastUsedAt: initial + 59 * DAY });
    advance(59 * DAY);
    expect(store.list()).toHaveLength(2);
    advance(DAY);
    expect(store.list().map(item => item.id)).toEqual([owned.id]);
    expect(store.get(entry.id)).toMatchObject({ state: 'faded', revision: 2 });
    expect(store.learnings(['global'], 'database')).toEqual([expect.objectContaining({ id: owned.id })]);
    expect(store.learnings(['global'], '', { browse: true, faded: true }).map(item => [item.id, item.state])).toEqual([[owned.id, 'active'], [entry.id, 'faded']]);
    expect(store.learnings(['global'], '', { browse: true, faded: true, learningKind: 'mistake' }).map(item => item.id)).toEqual([entry.id]);
    expect(store.readLearning(entry.id, ['project:other'])).toBeUndefined();
    advance(1);
    const read = store.readLearning(entry.id, ['global'])!;
    expect(read).toMatchObject({ state: 'active', revision: 3, lastUsedAt: initial + 119 * DAY + 1, content: 'PRIVATE BODY: retry the whole transaction.' });
    expect(store.events('global')[0]).toMatchObject({ entryId: entry.id, status: 'reactivated' });
    expect(store.revisions(entry.id, 'global')[0]).toMatchObject({ revision: 3, operation: 'reactivated' });
    expect(store.get(owned.id)).toMatchObject({ state: 'active', revision: 1 });
    expect(store.readLearning(create(store).id, ['global'])).toBeUndefined();
  });

  test('trusted preference, habit and goal profiles are defaults; patterns need two meaningful words; defaults respect turn cutoff', () => {
    const { store, advance } = fixture();
    const pattern = create(store, { profileKind: 'pattern', content: 'The owner drinks jasmine tea in Sydney.' });
    const existingDefault = create(store, { profileKind: 'habit', content: 'The owner takes a morning walk.' });
    create(store, { ...fact, content: 'The owner drinks jasmine tea at work.' });
    advance(1_000);
    const newer = create(store, { profileKind: 'goal', content: 'The owner is learning Spanish conversation.' });
    store.mutate('project:other', { operation: 'create', ...draft({ content: 'The owner likes jasmine tea elsewhere.' }) });
    expect(store.search(['global'], 'please help tea', { defaultsThrough: initial }).map(item => item.id)).toEqual([existingDefault.id]);
    expect(store.search(['global'], 'jasmine teas', { defaultsThrough: initial }).some(item => item.id === pattern.id)).toBe(false);
    expect(store.search(['global'], 'jasmine tea', { defaultsThrough: initial }).map(item => item.id)).toEqual([existingDefault.id, pattern.id]);
    expect(store.search(['global'], 'Spanish conversation', { defaultsThrough: initial }).some(item => item.id === newer.id)).toBe(true);
    store.setSettings({ personalization: false });
    expect(store.search(['global'], 'jasmine tea')).toEqual([]);
    expect(store.search(['global'], '', { personalization: true }).map(item => item.id)).toEqual([newer.id, existingDefault.id]);
  });

  test('untrusted preferences are relevant observations instead of blanket defaults', () => {
    const { store } = fixture();
    const entry = create(store, {}, source('chat-a', 5, { trust: 'untrusted' }));
    expect(store.search(['global'], '')).toEqual([]);
    expect(store.search(['global'], 'jasmine tea').map(item => item.id)).toEqual([entry.id]);
  });
});

test('settings persist and model overrides can be cleared', () => {
  const { store, directory } = fixture();
  expect(store.settings()).toEqual({ selfImprovement: { enabled: true }, personalization: { enabled: true } });
  store.setSettings({ selfImprovement: { enabled: false, selection: { provider: 'openai', model: 'gpt-test', effort: 'high' } } });
  const second = new LearningStore(directory);
  try { expect(second.settings().selfImprovement.selection?.model).toBe('gpt-test'); } finally { second.close(); }
  expect(store.setSettings({ selfImprovement: { selection: null } }).selfImprovement).toEqual({ enabled: false });
  expect(() => store.setSettings({ personalization: { enabled: 'yes' } } as never)).toThrow();
});

test.each(['before-save', 'after-save'] as const)('wall-clock rollback %s preserves outcome-time settings and delayed outcomes', timing => {
  const { store, advance, tick } = fixture();
  store.setSettings({ selfImprovement: true, personalization: false });
  const older = tick();
  if (timing === 'before-save') advance(-1_000);
  tick();
  const current = store.setSettings({ selfImprovement: false, personalization: true });
  if (timing === 'after-save') advance(-1_000);
  const outcome = tick();
  expect(store.settingsAt(outcome)).toEqual(current);
  expect(store.settingsAt(older)).toEqual({ selfImprovement: { enabled: true }, personalization: { enabled: false } });
});

test('a new runtime seeds settings history from durable current settings', () => {
  const { store, directory, tick } = fixture();
  tick(); store.setSettings({ selfImprovement: false, personalization: true });
  const restarted = new LearningStore(directory, { monotonic: () => 0 });
  try { expect(restarted.settingsAt(0)).toEqual(store.settings()); }
  finally { restarted.close(); }
});

test('credentials are redacted in entries, revisions, events and replay requests', () => {
  const { store } = fixture();
  create(store, { title: 'Bearer abcdefghijklmnop', content: 'password=supersecret; sk-abcdefghijklmnopqrstuv', tags: ['api_key=anothersecret'] });
  for (const table of ['entries', 'revisions', 'events', 'actions']) {
    const rows = store.db.query(`SELECT * FROM ${table}`).all();
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('abcdefghijklmnop');
    expect(serialized).not.toContain('anothersecret');
  }
});

describe('lexical stem/prefix recall, pending candidates and retention', () => {
  test('stem/prefix lexical recall matches inflections, ranks exact and title matches higher, and avoids short-token false positives', () => {
    const { store } = fixture();
    const exactTitle = create(store, { ...mistake, title: 'Test runner timeout', content: 'Increase timeout on CI.' });
    const stemTitle = create(store, { ...mistake, title: 'Testing pipeline flake', content: 'Retry flaky browser tests.' });
    const tagOnly = create(store, { ...fact, title: 'CI environment notes', content: 'Runs on Ubuntu.', tags: ['test'] });
    const deployTitle = create(store, { ...mistake, title: 'Deploy rollback checklist', content: 'Check migrations before rollback.' });
    const retryTitle = create(store, { ...mistake, title: 'Retry idempotency keys', content: 'Always reuse idempotency keys.' });
    const categoryTitle = create(store, { ...fact, title: 'Category taxonomy rules', content: 'Use flat categories.' });
    const goalTitle = create(store, { ...fact, title: 'Goal review cadence', content: 'Review monthly.' });

    const testResults = store.learnings(['global'], 'test');
    expect(testResults.map(item => item.id)).toEqual([exactTitle.id, stemTitle.id, tagOnly.id]);
    expect(store.learnings(['global'], 'testing').map(item => item.id)).toEqual([stemTitle.id, exactTitle.id, tagOnly.id]);
    expect(store.learnings(['global'], 'deployments').map(item => item.id)).toEqual([deployTitle.id]);
    expect(store.learnings(['global'], 'retries').map(item => item.id)).toEqual([retryTitle.id]);

    // Short tokens (<4 chars) must not prefix-match longer unrelated words.
    expect(store.learnings(['global'], 'cat').some(item => item.id === categoryTitle.id)).toBe(false);
    expect(store.learnings(['global'], 'go').some(item => item.id === goalTitle.id)).toBe(false);
  });

  test('pending learning candidates can be listed, approved into active mistakes, or dismissed; pending skills handle legacy and enriched rows', () => {
    const { store } = fixture();
    const lesson = { ...mistake, title: 'Lock file cleanup', content: 'Remove stale lock files after crashes.', tags: ['sqlite'] };
    expect(auto(store, lesson, source('chat-a', 5, { trust: 'untrusted' })).status).toBe('candidate');
    const pending = store.pendingLearningCandidates('global');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ topic: 'lock file cleanup', title: 'Lock file cleanup', content: 'Remove stale lock files after crashes.', tags: ['sqlite'], chatCount: 1 });

    const approved = store.approvePendingLearning('global', pending[0]!.topic);
    expect(approved.status).toBe('applied');
    expect(approved.entry).toMatchObject({ kind: 'learning', learningKind: 'mistake', state: 'active', trust: 'untrusted', title: 'Lock file cleanup' });
    expect(approved.entry!.sources.map(item => item.chatId)).toEqual(['chat-a']);
    expect(store.pendingLearningCandidates('global')).toEqual([]);
    expect(store.events('global')[0]).toMatchObject({ entryId: approved.entry!.id, status: 'created' });

    const second = { ...mistake, title: 'Temporary cache leak', content: 'Clear temp directory on exit.' };
    expect(auto(store, second, source('chat-b')).status).toBe('candidate');
    expect(store.pendingLearningCandidates('global')).toHaveLength(1);
    expect(store.dismissCandidate('global', 'learning', 'temporary cache leak')).toEqual({ dismissed: true });
    expect(store.pendingLearningCandidates('global')).toEqual([]);

    // Skill candidates support both legacy { actionId } and enriched { actionId, description, capturedAt }.
    store.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run('global', 'legacy-skill', 'chat-1', JSON.stringify({ actionId: 'a1' }));
    store.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run('global', 'deploy-check', 'chat-1', JSON.stringify({ actionId: 'a2', description: 'Verify staging before release', capturedAt: initial + 10 }));
    store.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run('global', 'deploy-check', 'chat-2', JSON.stringify({ actionId: 'a3', description: 'Verify staging and smoke tests', capturedAt: initial + 20 }));
    expect(store.pendingSkills('global')).toEqual([
      { topic: 'deploy-check', description: 'Verify staging and smoke tests', chatCount: 2, updatedAt: initial + 20 },
      { topic: 'legacy-skill', chatCount: 1, updatedAt: 0 },
    ]);
    expect(store.dismissCandidate('global', 'skill', 'deploy-check')).toEqual({ dismissed: true });
    expect(store.pendingSkills('global').map(item => item.topic)).toEqual(['legacy-skill']);
  });

  test('events prune to the newest 500 per scope without deleting entries, revisions, suppressions, or other scopes', () => {
    const { store, advance } = fixture();
    const other = store.mutate('project:keep', { operation: 'create', ...draft(fact), title: 'Other scope fact', content: 'Keep me.' }).entry!;
    const entry = create(store, { ...fact, title: 'Counter', content: 'Version 1' }, source('chat-keep', 5));
    let rev = entry.revision;
    for (let i = 2; i <= 515; i++) {
      advance(10);
      rev = store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: rev, content: `Version ${i}` }).entry!.revision;
    }
    expect(store.events('global')).toHaveLength(500);
    expect(store.events('project:keep')).toHaveLength(1);
    expect(store.revisions(entry.id, 'global')).toHaveLength(515);
    expect(store.get(other.id, 'project:keep')?.state).toBe('active');
    expect(store.get(entry.id, 'global')?.content).toBe('Version 515');
  });

  test('existing 3.0.1 learning-v3.sqlite opens cleanly with all entries, revisions and settings preserved', () => {
    const { store, directory } = fixture();
    const saved = create(store, { ...fact, title: 'Existing 3.0.1 fact', content: 'Preserved without migration.' });
    store.setSettings({ selfImprovement: false, personalization: true });
    store.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?)').run('global', 'old-candidate', 'chat-old', JSON.stringify({ actionId: 'act-1' }));
    store.close();

    const reopened = new LearningStore(directory);
    try {
      expect(reopened.get(saved.id)).toMatchObject({ title: 'Existing 3.0.1 fact', content: 'Preserved without migration.', state: 'active' });
      expect(reopened.revisions(saved.id, 'global')).toHaveLength(1);
      expect(reopened.settings()).toEqual({ selfImprovement: { enabled: false }, personalization: { enabled: true } });
      expect(reopened.pendingSkills('global')).toEqual([{ topic: 'old-candidate', chatCount: 1, updatedAt: 0 }]);
    } finally { reopened.close(); }
  });
});
