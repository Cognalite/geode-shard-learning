import { Database } from 'bun:sqlite';
import { monotonicNow } from '@geode/shard-sdk/server';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Draft, Entry, EntryKind, EventStatus, LearningEvent, LearningKind, LearningSettings, LearningTitle, MutationInput, MutationResult, Revision, SettingsPatch, Source } from './types';

export * from './types';

const FADE_AFTER = 60 * 24 * 60 * 60_000;
const kinds = ['learning', 'profile'];
const learningKinds = ['mistake', 'fact'];
const profileKinds = ['preference', 'habit', 'goal', 'pattern'];
const operations = ['create', 'update', 'delete', 'forget', 'undo', 'promote'];
const draftKeys = ['kind', 'learningKind', 'title', 'content', 'confidence', 'profileKind', 'tags'] as const;
const inputKeys = [...draftKeys, 'operation', 'id', 'expectedRevision', 'targetRevision', 'actionId'];
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const normalize = (value: string) => value.trim().replace(/\s+/gu, ' ');
const topic = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (value: string) => [...new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
const stopWords = new Set('the and for with that this from what when how you your can please help have has are was will would could should not into use using need want work task about all now get make our but its they them then than just also some any yes hello hi is to of in on it as be by do an at my me we or'.split(' '));
const terms = (value: string) => words(value).filter(word => !stopWords.has(word)).slice(0, 32);

export class LearningError extends Error {
  constructor(message: string, public status = 400, public code = 'invalid_knowledge_input') { super(message); }
}
function invalid(message: string): never { throw new LearningError(message); }
function scopeId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) invalid('Knowledge scope is invalid');
}
function id(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value)) invalid('Knowledge ID is invalid');
}
function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) invalid(`${label} is invalid`);
  return value.trim();
}
function revision(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) invalid('Expected revision must be a positive integer');
}

export function redactText(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{24,})\b/g, '[redacted credential]')
    .replace(/((?:api[_-]?key|client[_-]?secret|password|passwd|access[_-]?token|refresh[_-]?token|authorization|credential|secret)\s*[:=]\s*)(["']?)[^\s,;"'`]+\2/gi, '$1[redacted]')
    .replace(/([?&](?:access_token|token|key|secret|password|signature)=)[^&#\s]+/gi, '$1[redacted]');
}

export function validateMutation(value: unknown): MutationInput {
  if (!object(value) || Object.keys(value).some(key => !inputKeys.includes(key))) invalid('Knowledge mutation has invalid fields');
  if (!operations.includes(String(value.operation))) invalid('Knowledge operation is invalid');
  const input = { ...value } as unknown as MutationInput;
  if (input.id !== undefined) id(input.id);
  if (input.expectedRevision !== undefined) revision(input.expectedRevision);
  if (input.targetRevision !== undefined) revision(input.targetRevision);
  if (input.actionId !== undefined) input.actionId = text(input.actionId, 'Action ID', 200);
  if (input.kind !== undefined && !kinds.includes(input.kind)) invalid('Knowledge kind is invalid');
  if (input.title !== undefined) input.title = text(input.title, 'Title', 200);
  if (input.content !== undefined) input.content = text(input.content, 'Content', 16_000);
  if (input.confidence !== undefined && !['verified', 'tentative'].includes(input.confidence)) invalid('Confidence is invalid');
  if (input.profileKind !== undefined && !profileKinds.includes(input.profileKind)) invalid('Profile kind is invalid');
  if (input.learningKind !== undefined && !learningKinds.includes(input.learningKind)) invalid('Learning kind is invalid');
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > 24) invalid('Tags must contain at most 24 strings');
    input.tags = [...new Set(input.tags.map(tag => text(tag, 'Tag', 64)))];
  }
  const hasDraft = draftKeys.some(key => input[key] !== undefined);
  if (input.operation === 'create') {
    if (input.id || input.expectedRevision !== undefined || input.targetRevision !== undefined || !input.kind || !input.title || !input.content || !input.confidence) invalid('Create needs kind, title, content and confidence');
    if ((input.kind === 'profile') !== (input.profileKind !== undefined)) invalid('Profile kind must match the entry kind');
    if ((input.kind === 'learning') !== (input.learningKind !== undefined)) invalid('Learning kind must match the entry kind');
  } else {
    if (!input.id || input.expectedRevision === undefined) invalid('Mutation needs id and expectedRevision');
    if (input.operation === 'update' ? !hasDraft || input.targetRevision !== undefined : hasDraft) invalid('Mutation fields do not match the operation');
    if (input.operation !== 'undo' && input.targetRevision !== undefined) invalid('Only undo accepts targetRevision');
    if (input.kind !== undefined && input.kind !== 'profile' && input.profileKind !== undefined) invalid('Profile kind must match the entry kind');
    if (input.kind !== undefined && input.kind !== 'learning' && input.learningKind !== undefined) invalid('Learning kind must match the entry kind');
  }
  return input;
}

type DataRow = { data: string };
type Candidate = { draft: Draft; source: Source };

export class LearningStore {
  readonly db: Database;
  readonly #now: () => number;
  readonly #monotonic: () => number;

  constructor(directory: string, options: { now?: () => number; monotonic?: () => number } = {}) {
    mkdirSync(directory, { recursive: true });
    // Clean break: the pre-refocus learning.sqlite is never read, so legacy rows and jobs cannot reach this code.
    this.db = new Database(join(directory, 'learning-v3.sqlite'), { create: true, strict: true });
    this.#now = options.now ?? Date.now;
    this.#monotonic = options.monotonic ?? monotonicNow;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, scope TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS entry_scope ON entries(scope,state);
      CREATE TABLE IF NOT EXISTS revisions (entry_id TEXT NOT NULL, scope TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(entry_id,revision));
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, scope TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS suppressions (scope TEXT NOT NULL, chat_id TEXT NOT NULL, through_seq INTEGER NOT NULL, PRIMARY KEY(scope,chat_id));
      CREATE TABLE IF NOT EXISTS observations (chat_id TEXT PRIMARY KEY, through_seq INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_candidates (scope TEXT NOT NULL, topic TEXT NOT NULL, chat_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scope,topic,chat_id));
      CREATE TABLE IF NOT EXISTS learning_chats (chat_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS skill_candidates (scope TEXT NOT NULL, topic TEXT NOT NULL, chat_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scope,topic,chat_id));
      CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, request TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS learning_settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
      DROP TABLE IF EXISTS learning_settings_history;
      CREATE TEMP TABLE learning_settings_history (at REAL NOT NULL, data TEXT NOT NULL);`);
    // Lifecycle events are live: only this runtime's settings changes need a monotonic history.
    this.db.query('INSERT INTO learning_settings_history(at,data) VALUES(0,?)').run(JSON.stringify(this.settings()));
  }

  settingsAt(at:number):LearningSettings {
    const row=this.db.query('SELECT data FROM learning_settings_history WHERE at<=? ORDER BY at DESC,rowid DESC LIMIT 1').get(at) as DataRow|null;
    return row?JSON.parse(row.data):{selfImprovement:{enabled:true},personalization:{enabled:true}};
  }

  close(): void { this.db.close(); }

  settings(): LearningSettings {
    const row = this.db.query('SELECT data FROM learning_settings WHERE id=1').get() as DataRow | null;
    return row ? JSON.parse(row.data) : { selfImprovement: { enabled: true }, personalization: { enabled: true } };
  }

  setSettings(patch: SettingsPatch): LearningSettings {
    if (!object(patch) || Object.keys(patch).some(key => !['selfImprovement', 'personalization'].includes(key))) invalid('Learning settings are invalid');
    return this.db.transaction(() => {
      const settings = this.settings();
      for (const key of ['selfImprovement', 'personalization'] as const) {
        const value = patch[key];
        if (value === undefined) continue;
        if (typeof value === 'boolean') settings[key].enabled = value;
        else {
          if (!object(value) || Object.keys(value).some(field => !['enabled', 'selection'].includes(field)) || (value.enabled !== undefined && typeof value.enabled !== 'boolean')) invalid('Learning feature settings are invalid');
          if (value.selection !== undefined && value.selection !== null) {
            const selection = value.selection;
            if (!object(selection) || typeof selection.provider !== 'string' || !selection.provider.trim() || typeof selection.model !== 'string' || !selection.model.trim() || (selection.effort !== undefined && typeof selection.effort !== 'string') || (selection.options !== undefined && !object(selection.options))) invalid('Learning model selection is invalid');
          }
          if (value.enabled !== undefined) settings[key].enabled = value.enabled;
          if (value.selection) settings[key].selection = value.selection;
          else if (Object.hasOwn(value, 'selection')) delete settings[key].selection;
        }
      }
      this.db.query('INSERT INTO learning_settings(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(settings));
      this.db.query('INSERT INTO learning_settings_history(at,data) VALUES(?,?)').run(this.#monotonic(),JSON.stringify(settings));
      return settings;
    }).immediate();
  }

  list(scope?: string, includeInactive = false): Entry[] {
    if (scope !== undefined) scopeId(scope);
    this.#fade();
    const rows = (scope === undefined
      ? this.db.query('SELECT data FROM entries').all()
      : this.db.query('SELECT data FROM entries WHERE scope=?').all(scope)) as DataRow[];
    return rows.map(row => JSON.parse(row.data) as Entry).filter(entry => includeInactive || entry.state === 'active').sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  get(entryId: string, scope?: string): Entry | undefined {
    id(entryId);
    if (scope !== undefined) scopeId(scope);
    this.#fade();
    const entry = this.#entry(entryId);
    return entry && (scope === undefined || entry.scope === scope) ? entry : undefined;
  }

  /** A full-body read is use: it refreshes recency and splays a faded learning back to active. */
  readLearning(entryId: string, scopes: string[]): Entry | undefined {
    const entry = this.get(entryId);
    if (!entry || entry.kind !== 'learning' || !scopes.includes(entry.scope) || !['active', 'faded'].includes(entry.state)) return undefined;
    if (entry.state === 'active') { this.#touch(entry); return entry; }
    const now = this.#now(), next: Entry = { ...entry, state: 'active', revision: entry.revision + 1, updatedAt: now, lastUsedAt: now };
    this.db.transaction(() => this.#save(next, 'reactivated')).immediate();
    return next;
  }

  revisions(entryId: string, scope: string): Revision[] {
    id(entryId); scopeId(scope);
    return (this.db.query('SELECT data FROM revisions WHERE entry_id=? AND scope=? ORDER BY revision DESC').all(entryId, scope) as DataRow[]).map(row => JSON.parse(row.data));
  }

  events(scope?: string): LearningEvent[] {
    if (scope !== undefined) scopeId(scope);
    const rows = (scope === undefined ? this.db.query('SELECT data FROM events').all() : this.db.query('SELECT data FROM events WHERE scope=?').all(scope)) as DataRow[];
    return rows.map(row => JSON.parse(row.data) as LearningEvent).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  }

  observe(scope: string, chatId: string, through: number): void {
    scopeId(scope); id(chatId);
    if (!Number.isSafeInteger(through) || through < 0) invalid('History watermark is invalid');
    this.db.query('INSERT INTO observations(chat_id,through_seq) VALUES(?,?) ON CONFLICT(chat_id) DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)').run(chatId, through);
  }

  /** Global Forget boundaries also apply when a project reads global history. */
  suppression(scope: string, chatId: string): number {
    scopeId(scope); id(chatId);
    const row = this.db.query("SELECT MAX(through_seq) AS through_seq FROM suppressions WHERE chat_id=? AND scope IN ('global',?)").get(chatId, scope) as { through_seq: number | null };
    return row.through_seq ?? -1;
  }

  pendingLearnings(scope: string): { title: string; chatIds: string[] }[] {
    scopeId(scope);
    const candidates = (this.db.query('SELECT data FROM learning_candidates WHERE scope=?').all(scope) as DataRow[]).map(row => JSON.parse(row.data) as Candidate).filter(item => !this.#suppressed(scope, item.source));
    const grouped = new Map<string, { title: string; chatIds: string[] }>();
    for (const candidate of candidates) {
      const key = topic(candidate.draft.title);
      const item = grouped.get(key) ?? { title: candidate.draft.title, chatIds: [] };
      item.chatIds.push(candidate.source.chatId); grouped.set(key, item);
    }
    return [...grouped.values()].slice(-40);
  }

  mutate(scope: string, rawInput: unknown, source?: Source, options: { automatic?: boolean } = {}): MutationResult {
    scopeId(scope);
    if (source) this.#validateSource(source);
    const automatic = options.automatic === true;
    this.#fade();
    return this.db.transaction(() => {
      const input = automatic ? this.#repair(scope, rawInput) : validateMutation(rawInput);
      const actionId = input.actionId ?? (automatic && source?.runId ? createHash('sha256').update(JSON.stringify({ scope, rawInput, source })).digest('hex') : randomUUID());
      const request = redactText(JSON.stringify({ scope, rawInput, source, automatic }));
      const prior = this.db.query('SELECT request,data FROM actions WHERE id=?').get(actionId) as { request: string; data: string } | null;
      if (prior) {
        if (prior.request !== request) throw new LearningError('Action ID was reused for different work', 409, 'knowledge_action_conflict');
        if (automatic) {
          if (!source) invalid('Automatic learning needs host provenance');
          const currentKind = input.id ? this.#entry(input.id)?.kind : undefined;
          const blocked = this.#automaticBlocked(scope, input.kind ?? currentKind, currentKind, source);
          if (blocked) return blocked;
        }
        const result = JSON.parse(prior.data) as MutationResult;
        if (result.entry) result.entry = this.#entry(result.entry.id) ?? result.entry;
        return result;
      }
      const result = this.#mutate(scope, input, source, automatic);
      if (result.status !== 'suppressed') this.db.query('INSERT INTO actions(id,request,data) VALUES(?,?,?)').run(actionId, request, JSON.stringify(result));
      return result;
    }).immediate();
  }

  /** Retiring a superseded fact is reversible and does not mean its evidence was forgotten. */
  retire(scope: string, entryIds: string[], kind: EntryKind, source: Source): Entry[] {
    scopeId(scope); this.#validateSource(source);
    if (!Array.isArray(entryIds) || !kinds.includes(kind)) invalid('Superseded entries are invalid');
    entryIds.forEach(id);
    return this.db.transaction(() => {
      const settings = this.settings();
      if (!(kind === 'profile' ? settings.personalization.enabled : settings.selfImprovement.enabled) || this.#suppressed(scope, source)) return [];
      const entries = [...new Set(entryIds)].map(entryId => this.#entry(entryId)).filter((entry): entry is Entry => !!entry);
      if (entries.some(entry => entry.scope !== scope || entry.kind !== kind)) throw new LearningError('Only same-scope, same-kind facts may be retired', 403, 'knowledge_scope_violation');
      return entries.filter(entry => entry.state === 'active').map(entry => {
        const next: Entry = { ...entry, state: 'deleted', revision: entry.revision + 1, updatedAt: this.#now() };
        this.#save(next, 'deleted', source);
        return next;
      });
    }).immediate();
  }

  search(scopes: string[], query: string, options: { personalization?: boolean; defaultsThrough?: number } = {}): Entry[] {
    scopes.forEach(scopeId);
    const queryTerms = terms(query);
    if (!(options.personalization ?? this.settings().personalization.enabled)) return [];
    const scored = this.list().filter(entry => scopes.includes(entry.scope) && entry.kind === 'profile')
      .map(entry => ({ entry, score: this.#score(`${entry.title} ${entry.content} ${(entry.tags ?? []).join(' ')}`, queryTerms) }));
    const isDefault = (entry: Entry) => ['preference', 'habit', 'goal'].includes(entry.profileKind ?? '') && entry.trust !== 'untrusted';
    const compare = (a: typeof scored[number], b: typeof scored[number]) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt;
    const defaults = scored.filter(({ entry, score }) => isDefault(entry) && (entry.updatedAt <= (options.defaultsThrough ?? Infinity) || score >= 2)).sort(compare).slice(0, 8);
    const relevant = scored.filter(({ entry, score }) => !isDefault(entry) && score >= 2).sort(compare);
    const result: Entry[] = [];
    let used = 0;
    for (const { entry } of [...defaults, ...relevant]) {
      if (result.length >= 24 || used >= 2_400) break;
      const content = entry.content.slice(0, Math.min(700, 2_400 - used));
      result.push({ ...entry, content, truncated: content.length < entry.content.length, sources: entry.sources.slice(-3) });
      used += content.length;
    }
    return result;
  }

  /** Titles only and never a use: listing does not refresh lastUsedAt. An empty query lists all titles only with `browse`. */
  learnings(scopes: string[], query: string, options: { learningKind?: LearningKind; faded?: boolean; browse?: boolean; limit?: number } = {}): LearningTitle[] {
    scopes.forEach(scopeId);
    const queryTerms = terms(query);
    if (!queryTerms.length && !options.browse) return [];
    const recency = (entry: Entry) => entry.lastUsedAt ?? entry.updatedAt;
    return this.list(undefined, true).filter(entry => entry.kind === 'learning' && scopes.includes(entry.scope) && (entry.state === 'active' || (options.faded && entry.state === 'faded')) && (!options.learningKind || entry.learningKind === options.learningKind))
      .map(entry => ({ entry, score: this.#score(`${entry.title} ${(entry.tags ?? []).join(' ')}`, queryTerms) }))
      .filter(item => !queryTerms.length || item.score > 0)
      .sort((a, b) => Number(b.entry.state === 'active') - Number(a.entry.state === 'active') || b.score - a.score || recency(b.entry) - recency(a.entry))
      .slice(0, options.limit ?? 8)
      .map(({ entry }) => ({ id: entry.id, scope: entry.scope, title: entry.title, revision: entry.revision, state: entry.state, learningKind: entry.learningKind!, ...(entry.trust ? { trust: entry.trust } : {}) }));
  }

  #entry(entryId: string): Entry | undefined {
    const row = this.db.query('SELECT data FROM entries WHERE id=?').get(entryId) as DataRow | null;
    return row ? JSON.parse(row.data) : undefined;
  }

  #repair(scope: string, value: unknown): MutationInput {
    if (!object(value)) invalid('Automatic mutation must be an object');
    if (!['create', 'update'].includes(String(value.operation))) throw new LearningError('Automatic learning cannot manage or promote saved knowledge', 403, 'knowledge_operation_denied');
    const input: Record<string, unknown> = {};
    for (const key of inputKeys) if (value[key] !== undefined) input[key] = value[key];
    let existing = typeof input.id === 'string' ? this.#entry(input.id) : undefined;
    if (existing && existing.scope !== scope) throw new LearningError('Knowledge entry belongs to another project', 403, 'knowledge_scope_violation');
    if (input.operation === 'update' && existing && ['active', 'faded'].includes(existing.state)) input.expectedRevision = existing.revision;
    else if (input.operation === 'update') {
      input.operation = 'create';
      for (const key of draftKeys) if (input[key] === undefined && existing?.[key] !== undefined) input[key] = existing[key];
      delete input.id; delete input.expectedRevision; existing = undefined;
    }
    if (input.operation === 'create') {
      delete input.id; delete input.expectedRevision;
      input.kind ??= 'learning';
      if (input.kind === 'learning') input.learningKind ??= 'mistake';
      if (!['verified', 'tentative'].includes(String(input.confidence))) input.confidence = 'tentative';
    }
    if (input.title !== undefined || input.operation === 'create') {
      const title = typeof input.title === 'string' ? normalize(input.title.replace(/[\u0000-\u001f]/g, ' ')).slice(0, 200) : '';
      input.title = title || (typeof input.content === 'string' ? normalize(input.content.replace(/[\u0000-\u001f]/g, ' ')).slice(0, 200) : '') || existing?.title;
    }
    if (input.confidence !== undefined && !['verified', 'tentative'].includes(String(input.confidence))) delete input.confidence;
    if (input.tags !== undefined) {
      const tags = typeof input.tags === 'string' ? input.tags.split(/[,\n]/) : input.tags;
      input.tags = Array.isArray(tags) ? [...new Set(tags.filter((tag): tag is string => typeof tag === 'string').map(tag => tag.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 64)).filter(Boolean))].slice(0, 24) : [];
    }
    if ((input.kind ?? existing?.kind) !== 'profile') delete input.profileKind;
    else if (!profileKinds.includes(String(input.profileKind ?? existing?.profileKind))) invalid('Profile kind is invalid');
    if ((input.kind ?? existing?.kind) !== 'learning') delete input.learningKind;
    delete input.targetRevision;
    return validateMutation(input);
  }

  #draft(input: MutationInput, prior?: Entry): Draft {
    const draft = {} as Draft;
    for (const key of draftKeys) {
      const value = input[key] ?? prior?.[key];
      if (value !== undefined) (draft as unknown as Record<string, unknown>)[key] = value;
    }
    if (draft.kind === 'profile' && !draft.profileKind) invalid('Profile entries need a profile kind');
    if (draft.kind !== 'profile' && input.profileKind !== undefined) invalid('Profile kind must match the entry kind');
    if (draft.kind !== 'profile') delete draft.profileKind;
    if (draft.kind === 'learning' && !draft.learningKind) invalid('Learnings need a learning kind');
    if (draft.kind !== 'learning' && input.learningKind !== undefined) invalid('Learning kind must match the entry kind');
    if (draft.kind !== 'learning') delete draft.learningKind;
    draft.title = redactText(draft.title); draft.content = redactText(draft.content);
    if (draft.tags) draft.tags = draft.tags.map(redactText);
    return draft;
  }

  #mutate(scope: string, input: MutationInput, source: Source | undefined, automatic: boolean): MutationResult {
    const current = input.id ? this.#entry(input.id) : undefined;
    if (current && current.scope !== scope) throw new LearningError('Knowledge entry belongs to another project', 403, 'knowledge_scope_violation');
    if (input.operation !== 'create' && !current) throw new LearningError('Knowledge entry not found', 404, 'knowledge_not_found');
    if (current && current.revision !== input.expectedRevision) throw new LearningError('Knowledge changed. Review the latest entry before saving.', 409, 'knowledge_revision_conflict');
    if (source) this.observe(scope, source.chatId, source.through);
    const draft = ['create', 'update'].includes(input.operation) ? this.#draft(input, current) : undefined;
    if (automatic) {
      if (!source) invalid('Automatic learning needs host provenance');
      const blocked = this.#automaticBlocked(scope, draft?.kind, current?.kind, source);
      if (blocked) return blocked;
      if (current && current.kind !== draft!.kind) throw new LearningError('Automatic learning may update only its own kind', 403, 'knowledge_operation_denied');
      if ([draft!, current].some(entry => entry?.kind === 'learning' && entry.learningKind !== 'mistake')) throw new LearningError('Facts are saved only on an explicit owner request', 403, 'knowledge_operation_denied');
      if (draft!.kind === 'profile') {
        const duplicate = this.list(scope).find(entry => entry.id !== current?.id && entry.kind === 'profile' && normalize(entry.content) === normalize(draft!.content));
        if (duplicate) return { status: 'unchanged', entry: duplicate };
      } else if (input.operation === 'create') {
        const sameTopic = this.list(scope, true).find(entry => entry.kind === 'learning' && entry.learningKind === 'mistake' && ['active', 'faded'].includes(entry.state) && topic(entry.title) === topic(draft!.title));
        if (sameTopic) return this.#mutate(scope, { ...input, operation: 'update', id: sameTopic.id, expectedRevision: sameTopic.revision }, source, automatic);
      }
    }
    const now = this.#now();
    let sources = current?.sources ?? [];
    if (source && !sources.some(item => JSON.stringify(item) === JSON.stringify(source))) sources = [...sources, structuredClone(source)];
    if (automatic && draft?.kind === 'learning' && input.operation === 'create') {
      const learningTopic = topic(draft.title);
      const prior = (this.db.query('SELECT data FROM learning_candidates WHERE scope=? AND topic=?').all(scope, learningTopic) as DataRow[]).map(row => JSON.parse(row.data) as Candidate).filter(item => !this.#suppressed(scope, item.source));
      this.db.query('INSERT INTO learning_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?) ON CONFLICT(scope,topic,chat_id) DO UPDATE SET data=excluded.data').run(scope, learningTopic, source!.chatId, JSON.stringify({ draft, source }));
      if (!prior.some(item => item.source.chatId !== source!.chatId) && !source!.verifiedFix) return { status: 'candidate', reason: 'learning_evidence' };
      if (this.db.query('SELECT 1 FROM learning_chats WHERE chat_id=?').get(source!.chatId)) return { status: 'candidate', reason: 'learning_limit' };
      this.db.query('INSERT INTO learning_chats(chat_id) VALUES(?)').run(source!.chatId);
      sources = [...prior.map(item => item.source).filter(item => item.chatId !== source!.chatId), source!];
      this.db.query('DELETE FROM learning_candidates WHERE scope=? AND topic=?').run(scope, learningTopic);
    }
    let next: Entry;
    let status: EventStatus;
    if (input.operation === 'create') {
      next = { ...draft!, id: randomUUID(), scope, revision: 1, state: 'active', createdAt: now, updatedAt: now, sources };
      status = 'created';
    } else if (input.operation === 'promote') {
      if (scope === 'global') invalid('Global knowledge is already global');
      if (current!.state !== 'active') throw new LearningError('Restore the entry before promoting it', 409, 'knowledge_inactive');
      next = { ...current!, id: randomUUID(), scope: 'global', revision: 1, createdAt: now, updatedAt: now, sources, promotedFrom: { id: current!.id, scope } };
      status = 'promoted';
    } else if (input.operation === 'update') {
      const same = current!.state === 'active' && draftKeys.every(key => key === 'content' ? normalize(current!.content) === normalize(draft!.content) : JSON.stringify(current![key]) === JSON.stringify(draft![key]));
      if (automatic && same && (!source?.trust || current!.trust === 'untrusted')) return { status: 'unchanged', entry: current };
      next = { ...current!, ...draft!, sources, state: 'active', revision: current!.revision + 1, updatedAt: now };
      if (draft!.kind !== 'profile') delete next.profileKind;
      if (draft!.kind !== 'learning') delete next.learningKind;
      status = 'updated';
    } else if (input.operation === 'forget' || input.operation === 'delete') {
      this.#forget(current!);
      next = { ...current!, state: input.operation === 'forget' ? 'forgotten' : 'deleted', revision: current!.revision + 1, updatedAt: now };
      status = input.operation === 'forget' ? 'forgotten' : 'deleted';
    } else {
      const target = input.targetRevision ?? current!.revision - 1;
      const prior = this.revisions(current!.id, scope).find(item => item.revision === target);
      if (!prior || target >= current!.revision) throw new LearningError('There is no earlier revision to restore', 409, 'knowledge_revision_unavailable');
      next = { ...prior.snapshot, revision: current!.revision + 1, updatedAt: now };
      status = 'restored';
    }
    if (current?.trust === 'untrusted' || next.sources.some(item => item.trust === 'untrusted')) next.trust = 'untrusted';
    if (next.kind === 'learning' && next.state === 'active') next.lastUsedAt = now;
    const event = this.#save(next, status, source);
    return { status: 'applied', entry: next, event };
  }

  #validateSource(source: Source): void {
    if (!object(source)) invalid('Source metadata is invalid');
    id(source.chatId);
    if (source.runId !== undefined) id(source.runId);
    if (!Number.isSafeInteger(source.through) || source.through < 0 || !Number.isSafeInteger(source.capturedAt) || source.capturedAt < 0 || (source.from !== undefined && (!Number.isSafeInteger(source.from) || source.from < 0 || source.from > source.through))) invalid('Source range is invalid');
    if (source.messageIds !== undefined) {
      if (!Array.isArray(source.messageIds)) invalid('Source message IDs are invalid');
      source.messageIds.forEach(id);
    }
    if (source.trust !== undefined && source.trust !== 'untrusted') invalid('Source trust is invalid');
    if (source.verifiedFix !== undefined && typeof source.verifiedFix !== 'boolean') {
      if (!object(source.verifiedFix)) invalid('Verified fix metadata is invalid');
      id(source.verifiedFix.failureMessageId); id(source.verifiedFix.fixMessageId);
    }
    if (source.successfulTools !== undefined && typeof source.successfulTools !== 'boolean') invalid('Tool success metadata is invalid');
    if (source.outcome !== undefined && !['completed', 'failed', 'interrupted', 'stopped', 'checkpoint'].includes(source.outcome)) invalid('Run outcome is invalid');
  }

  #suppressed(scope: string, source: Source): boolean {
    const cutoff = this.suppression(scope, source.chatId);
    return source.through <= cutoff || (source.from !== undefined && source.from <= cutoff);
  }

  #automaticBlocked(scope: string, kind: EntryKind | undefined, currentKind: EntryKind | undefined, source: Source): MutationResult | undefined {
    const settings = this.settings();
    if ([kind, currentKind].filter(Boolean).some(value => !(value === 'profile' ? settings.personalization.enabled : settings.selfImprovement.enabled))) return { status: 'suppressed', reason: 'capability_disabled' };
    if (this.#suppressed(scope, source)) return { status: 'suppressed', reason: 'forgotten_evidence' };
  }

  #forget(entry: Entry): void {
    const sources = [...entry.sources, ...this.revisions(entry.id, entry.scope).flatMap(item => item.snapshot.sources)];
    if (entry.kind === 'learning') {
      const learningTopic = topic(entry.title);
      const candidates = this.db.query('SELECT data FROM learning_candidates WHERE scope=? AND topic=?').all(entry.scope, learningTopic) as DataRow[];
      sources.push(...candidates.map(row => (JSON.parse(row.data) as Candidate).source));
      this.db.query('DELETE FROM learning_candidates WHERE scope=? AND topic=?').run(entry.scope, learningTopic);
    }
    const cutoffs = new Map<string, number>();
    for (const source of sources) cutoffs.set(source.chatId, Math.max(cutoffs.get(source.chatId) ?? -1, source.through));
    for (const [chatId, seq] of cutoffs) {
      const known = this.db.query('SELECT through_seq FROM observations WHERE chat_id=?').get(chatId) as { through_seq: number } | null;
      this.db.query('INSERT INTO suppressions(scope,chat_id,through_seq) VALUES(?,?,?) ON CONFLICT(scope,chat_id) DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)').run(entry.scope, chatId, Math.max(seq, known?.through_seq ?? -1));
    }
  }

  #save(entry: Entry, status: EventStatus, source?: Source): LearningEvent {
    this.db.query('INSERT INTO entries(id,scope,state,data) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data').run(entry.id, entry.scope, entry.state, JSON.stringify(entry));
    const revision: Revision = { entryId: entry.id, scope: entry.scope, revision: entry.revision, operation: status, at: entry.updatedAt, snapshot: entry };
    this.db.query('INSERT INTO revisions(entry_id,scope,revision,data) VALUES(?,?,?,?)').run(entry.id, entry.scope, entry.revision, JSON.stringify(revision));
    const event: LearningEvent = { id: randomUUID(), scope: entry.scope, entryId: entry.id, kind: entry.kind, status, title: entry.title, summary: `${status[0]!.toUpperCase()}${status.slice(1)} ${entry.kind}: ${entry.title}`, createdAt: entry.updatedAt, ...(source ? { source: structuredClone(source) } : {}) };
    this.db.query('INSERT INTO events(id,scope,data) VALUES(?,?,?)').run(event.id, event.scope, JSON.stringify(event));
    return event;
  }

  #fade(): void {
    const now = this.#now();
    this.db.transaction(() => {
      const rows = this.db.query("SELECT data FROM entries WHERE state='active'").all() as DataRow[];
      for (const row of rows) {
        const entry = JSON.parse(row.data) as Entry;
        if (entry.kind !== 'learning' || entry.learningKind !== 'mistake' || (entry.lastUsedAt ?? entry.updatedAt) > now - FADE_AFTER) continue;
        this.#save({ ...entry, state: 'faded', revision: entry.revision + 1, updatedAt: now }, 'faded');
      }
    }).immediate();
  }

  #touch(entry: Entry): void {
    entry.lastUsedAt = this.#now();
    this.db.query("UPDATE entries SET data=json_set(data,'$.lastUsedAt',?) WHERE id=? AND state IN ('active','faded')").run(entry.lastUsedAt, entry.id);
  }

  #score(value: string, queryTerms: string[]): number {
    const haystack = new Set(words(value));
    return queryTerms.filter(term => haystack.has(term)).length;
  }
}
