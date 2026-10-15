import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LearningStore, type Draft, type Source } from '../src/storage';

const opened: { store: LearningStore; directory: string }[] = [];
const initial = Date.UTC(2026, 9, 12);
function fixture() {
  let now = initial, monotonic = 0;
  const directory = mkdtempSync(join(tmpdir(), 'learning-storage-'));
  const store = new LearningStore(directory, { now: () => now, monotonic: () => monotonic });
  opened.push({ store, directory });
  return { store, directory, advance: (ms: number) => { now += ms; }, tick: () => ++monotonic };
}
afterEach(() => { for (const { store, directory } of opened.splice(0)) { store.close(); rmSync(directory, { recursive: true, force: true }); } });
const draft = (patch: Partial<Draft> = {}): Draft => ({ kind: 'memory', title: 'Tea preference', content: 'The owner drinks jasmine tea.', confidence: 'verified', ...patch });
const source = (chatId = 'chat-a', through = 5, extra: Partial<Source> = {}): Source => ({ chatId, through, from: 1, capturedAt: initial, runId: `run-${chatId}-${through}`, ...extra });
const create = (store: LearningStore, patch: Partial<Draft> = {}, provenance?: Source) => store.mutate('global', { operation: 'create', ...draft(patch) }, provenance).entry!;
const auto = (store: LearningStore, patch: Partial<Draft>, provenance: Source, scope = 'global') => store.mutate(scope, { operation: 'create', ...draft(patch) }, provenance, { automatic: true });

describe('scoped revisioned storage', () => {
  test('owner validation is strict and revisions conflict instead of overwriting', () => {
    const { store } = fixture();
    expect(() => store.mutate('global', { operation: 'create', kind: 'memory', content: 'fact' })).toThrow();
    expect(() => store.mutate('global', { operation: 'create', ...draft(), trust: 'trusted' })).toThrow();
    const entry = create(store);
    expect(() => store.mutate('global', { operation: 'update', id: entry.id, content: 'Changed' })).toThrow();
    const updated = store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: 1, content: 'The owner drinks black tea.' }).entry!;
    expect(updated.revision).toBe(2);
    expect(() => store.mutate('global', { operation: 'forget', id: entry.id, expectedRevision: 1 })).toThrow('Knowledge changed');
    expect(store.revisions(entry.id, 'global').map(item => item.revision)).toEqual([2, 1]);
    expect(store.events('global')).toHaveLength(2);
    expect(() => store.mutate('global', { operation: 'update', id: entry.id, expectedRevision: 2, profileKind: 'goal' })).toThrow();
  });

  test('automatic formatting and stale revisions repair; wrong project cannot repair', () => {
    const { store } = fixture();
    const result = store.mutate('project:one', { operation: 'create', kind: 'profile', content: 'The owner enjoys jasmine tea.', title: '\n  Jasmine\t tea ', confidence: 'certain', tags: ' tea , drink, tea ', ignored: 'model extras' }, source(), { automatic: true });
    expect(result.entry).toMatchObject({ title: 'Jasmine tea', confidence: 'tentative', profileKind: 'personal-detail', tags: ['tea', 'drink'] });
    const entry = result.entry!;
    expect(store.mutate('project:one', { operation: 'update', id: entry.id, expectedRevision: 0, content: 'The owner enjoys green tea.' }, source('chat-a', 6), { automatic: true }).entry?.revision).toBe(2);
    expect(() => store.mutate('project:two', { operation: 'update', id: entry.id, content: 'Another fact' }, source('chat-b'), { automatic: true })).toThrow('another project');
    expect(store.list('project:two')).toEqual([]);
    expect(store.mutate('project:one', { operation: 'update', id: 'missing-id', content: 'A fresh fact' }, source('chat-a', 7), { automatic: true }).entry).toMatchObject({ title: 'A fresh fact', kind: 'memory', confidence: 'tentative' });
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
    const first = create(store), second = create(store);
    expect(first.id).not.toBe(second.id);
  });

  test('automatic dedup reuses Memory/profile across kinds without changing either', () => {
    const { store } = fixture();
    const existing = create(store);
    store.setSettings({ selfImprovement: false });
    const before = store.events().length;
    const reused = auto(store, { kind: 'profile', profileKind: 'preference', title: 'Jasmine tea', content: 'The owner  drinks\n jasmine tea.' }, source('chat-b'));
    expect(reused.status).toBe('unchanged');
    expect(reused.entry?.id).toBe(existing.id);
    expect(store.get(existing.id)).toMatchObject({ kind: 'memory', revision: 1, sources: [] });
    expect(store.events()).toHaveLength(before);
    expect(auto(store, { kind: 'memory', content: 'Different fact' }, source())).toMatchObject({ status: 'suppressed', reason: 'capability_disabled' });
    store.setSettings({ selfImprovement: true });
    expect(store.mutate('global', { operation: 'update', id: existing.id, content: existing.content }, source(), { automatic: true }).status).toBe('unchanged');
    expect(() => store.mutate('global', { operation: 'update', id: existing.id, kind: 'profile', profileKind: 'goal' }, source(), { automatic: true })).toThrow('own kind');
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

  test('superseded facts retire reversibly without Forget and cannot cross kind/scope', () => {
    const { store } = fixture();
    const memory = create(store, {}, source());
    const profile = create(store, { kind: 'profile', profileKind: 'goal', content: 'Learn to make tea.' });
    expect(() => store.retire('global', [memory.id, profile.id], 'memory', source('chat-b'))).toThrow('same-kind');
    expect(store.get(memory.id)?.state).toBe('active');
    const retired = store.retire('global', [memory.id], 'memory', source('chat-b'))[0]!;
    expect(retired.state).toBe('deleted');
    expect(store.suppression('global', 'chat-a')).toBe(-1);
    expect(store.mutate('global', { operation: 'undo', id: memory.id, expectedRevision: retired.revision }).entry?.state).toBe('active');
    store.setSettings({ selfImprovement: false });
    expect(store.retire('global', [memory.id], 'memory', source('chat-b'))).toEqual([]);
  });
});

describe('lessons and recall', () => {
  test('lessons require two chats or host verified fix, merge topics and limit new lessons', () => {
    const { store } = fixture();
    const lesson = { kind: 'lesson' as const, title: 'Database transaction retries', content: 'Retry the whole database transaction after a lock conflict.' };
    expect(auto(store, lesson, source()).status).toBe('candidate');
    expect(auto(store, lesson, source('chat-a', 6)).status).toBe('candidate');
    expect(store.pendingLessons('global')).toEqual([{ title: lesson.title, chatIds: ['chat-a'] }]);
    const formed = auto(store, lesson, source('chat-b')).entry!;
    expect(formed.sources.map(item => item.chatId)).toEqual(['chat-a', 'chat-b']);
    const merged = auto(store, { ...lesson, title: 'Database transaction retries!', content: 'Retry the entire transaction, including reads.' }, source('chat-c')).entry!;
    expect(merged.id).toBe(formed.id);
    expect(merged.revision).toBe(2);
    expect(auto(store, { ...lesson, title: 'Filesystem write checks' }, source('chat-b', 9, { verifiedFix: { failureMessageId: 'failure', fixMessageId: 'fix' } }))).toMatchObject({ status: 'candidate', reason: 'lesson_limit' });
    expect(auto(store, { ...lesson, title: 'Filesystem atomic writes' }, source('chat-d', 9, { verifiedFix: { failureMessageId: 'failure', fixMessageId: 'fix' } })).status).toBe('applied');
  });

  test('forgotten lessons discard same-topic candidates and suppress their history', () => {
    const { store } = fixture();
    const lesson = { kind: 'lesson' as const, title: 'Database lock retries' };
    auto(store, lesson, source('chat-a'));
    const entry = auto(store, lesson, source('chat-b')).entry!;
    store.observe('global', 'chat-a', 20);
    store.mutate('global', { operation: 'forget', id: entry.id, expectedRevision: 1 });
    expect(store.pendingLessons('global')).toEqual([]);
    expect(auto(store, lesson, source('chat-a', 10)).status).toBe('suppressed');
    expect(auto(store, lesson, source('chat-a', 30, { from: 21 })).status).toBe('candidate');
  });

  test('lessons recall only titles and fade after 60 days without use; Undo restores', () => {
    const { store, advance } = fixture();
    const entry = create(store, { kind: 'lesson', title: 'Database lock retries', content: 'PRIVATE BODY: retry the whole transaction.' });
    const titles = store.lessons(['global'], 'database transaction');
    expect(titles).toEqual([{ id: entry.id, scope: 'global', title: entry.title, revision: 1 }]);
    expect(store.lessons(['global'], 'private body')).toEqual([]);
    expect(store.search(['global'], 'database lock')).toEqual([]);
    advance(59 * 24 * 60 * 60_000);
    expect(store.readLesson(entry.id, ['global'])?.lastUsedAt).toBe(initial + 59 * 24 * 60 * 60_000);
    advance(59 * 24 * 60 * 60_000);
    expect(store.list()).toHaveLength(1);
    advance(24 * 60 * 60_000);
    expect(store.list()).toEqual([]);
    const faded = store.get(entry.id)!;
    expect(faded.state).toBe('faded');
    expect(faded.revision).toBe(2);
    expect(store.mutate('global', { operation: 'undo', id: entry.id, expectedRevision: 2 }).entry).toMatchObject({ state: 'active', revision: 3 });
  });

  test('Memory needs two distinct meaningful whole words; profile defaults respect turn cutoff', () => {
    const { store, advance } = fixture();
    const memory = create(store, { content: 'The owner drinks jasmine tea in Sydney.' });
    create(store, { kind: 'profile', profileKind: 'personal-detail', content: 'The owner lives in Sydney Australia.' });
    const existingDefault = create(store, { kind: 'profile', profileKind: 'habit', content: 'The owner takes a morning walk.' });
    advance(1_000);
    const newer = create(store, { kind: 'profile', profileKind: 'goal', content: 'The owner is learning Spanish conversation.' });
    store.mutate('project:other', { operation: 'create', ...draft({ content: 'The owner likes jasmine tea elsewhere.' }) });
    expect(store.search(['global'], 'please help tea', { defaultsThrough: initial }).map(item => item.id)).toEqual([existingDefault.id]);
    expect(store.search(['global'], 'jasmine teas', { defaultsThrough: initial }).some(item => item.id === memory.id)).toBe(false);
    expect(store.search(['global'], 'jasmine tea', { defaultsThrough: initial }).map(item => item.id)).toEqual([existingDefault.id, memory.id]);
    expect(store.search(['global'], 'Spanish conversation', { defaultsThrough: initial }).some(item => item.id === newer.id)).toBe(true);
    store.setSettings({ personalization: false });
    expect(store.search(['global'], 'jasmine tea').map(item => item.id)).toEqual([memory.id]);
    expect(store.search(['global'], '', { personalization: true }).map(item => item.id)).toEqual([newer.id, existingDefault.id]);
  });

  test('untrusted preferences are relevant observations instead of blanket defaults', () => {
    const { store } = fixture();
    const entry = create(store, { kind: 'profile', profileKind: 'preference' }, source('chat-a', 5, { trust: 'untrusted' }));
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
