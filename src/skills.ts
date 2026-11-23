import { randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { ShardSkill, ShardSkillMutation, ShardSkillMutationResult } from '@geode/shard-sdk/server';

type Scope = NonNullable<ShardSkill['scope']>;
export interface LearnSkillInput {
  operation?: 'create' | 'edit';
  name?: string;
  description?: string;
  instructions?: string;
  skillMd?: string;
  files?: Record<string, string>;
  sourceId?: string;
  tier: 'chat' | 'global';
  scope: 'global' | { kind: 'global' } | { kind: 'project'; projectId: string };
  chatId: string;
  inspectedSkillMd?: string;
  /** Trusted core inspection only; the model never supplies filesystem authority. */
  importFrom?: { directory: string; skillMd: string; scope: Scope };
  beforeCommit: () => void;
  signal?: AbortSignal;
}
export interface LearnedSkillView extends ShardSkill {
  sourceId: string;
  description: string;
  instructions: string;
  skillMd: string;
  files: string[];
}
export interface LearnedSkillResult { operation: 'created' | 'edited'; sourceId: string; skill: ShardSkill; localizedFrom?: string }
interface RecordEntry {
  key: string;
  name: string;
  scope: Scope;
  snapshot: string;
  writtenMd?: string;
  actionId?: string;
  operation?: 'created' | 'edited';
  backup?: { id: string; existed: boolean; previousWrittenMd?: string };
}
const MAX_TEXT = 1024 * 1024;
const sourceId = (key: string) => `shard:learning:${encodeURIComponent(key)}`;

export function redactSkillText(value: string): string {
  return value.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{24,})\b/g, '[redacted credential]')
    .replace(/((?:api[_-]?key|client[_-]?secret|password|passwd|access[_-]?token|refresh[_-]?token|authorization|credential|secret)\s*[:=]\s*)(["']?)[^\s,;"'`]+\2/gi, '$1[redacted]')
    .replace(/([?&](?:access_token|token|key|secret|password|signature)=)[^&#\s]+/gi, '$1[redacted]');
}

function text(value: unknown, label: string, max = MAX_TEXT): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > max || value.includes('\0')) throw new Error(`Invalid ${label}`);
  return value;
}
function parse(skillMd: string) {
  text(skillMd, 'SKILL.md');
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(skillMd);
  if (!match) throw new Error('SKILL.md requires YAML frontmatter');
  const fields = Bun.YAML.parse(match[1]!);
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Skill frontmatter must be a mapping');
  const metadata = fields as Record<string, unknown>;
  const name = text(metadata.name, 'skill name', 64).normalize('NFC');
  if (!/^[\p{Ll}\p{N}]+(?:-[\p{Ll}\p{N}]+)*$/u.test(name)) throw new Error('Invalid skill name');
  const description = text(metadata.description, 'skill description', 1024);
  const instructions = text(skillMd.slice(match[0].length), 'skill instructions');
  return { name, description, instructions, metadata };
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify(value.map(item => JSON.parse(stable(item))));
  if (value && typeof value === 'object') return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, JSON.parse(stable(item))])));
  return JSON.stringify(value);
}
function resourcePath(value: string): string {
  if (!value || value.includes('\0') || value.includes('\\') || isAbsolute(value) || /^[A-Za-z]:/.test(value)
    || value.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid skill resource path');
  if (value.split('/').some(part => /^(?:\.ssh|\.aws|\.azure|\.gnupg|\.config|credentials|secrets|\.netrc|\.npmrc|\.pypirc|\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|(?:credentials?|service-account)\.(?:json|ya?ml|toml))$/i.test(part)
    || /\.(?:pem|key|p12|pfx|keystore)$/i.test(part))) throw new Error('Credential files cannot be learned');
  return value;
}
function walk(directory: string, visit: (path: string, directory: boolean) => void, boundary = directory): void {
  const info = lstatSync(directory);
  if (info.isSymbolicLink() || !info.isDirectory() && !info.isFile()) throw new Error('Skill packages cannot contain links or special files');
  if (directory !== boundary) resourcePath(directory.slice(boundary.length + 1).replaceAll('\\', '/'));
  if (info.isDirectory()) for (const name of readdirSync(directory)) walk(join(directory, name), visit, boundary);
  visit(directory, info.isDirectory());
}
function syncPath(path: string, directory: boolean): void {
  let fd: number | undefined;
  try {
    try { fd = openSync(path, directory ? 'r' : 'r+'); }
    catch (error) {
      if (directory || (error as NodeJS.ErrnoException).code !== 'EACCES') throw error;
      fd = openSync(path, 'r');
    }
    fsyncSync(fd);
  }
  catch (error) { if (!directory || !['EINVAL', 'ENOTSUP', 'EPERM', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
  finally { if (fd !== undefined) closeSync(fd); }
}
function redactCopiedText(directory: string): void {
  walk(directory, (path, isDirectory) => {
    if (isDirectory) return;
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)); }
    catch { return; }
    if (content.includes('\0')) return;
    const redacted = redactSkillText(content);
    if (redacted !== content) writeFileSync(path, redacted);
  });
}

/** One atomic catalog points at complete ordinary packages and their latest folder backups. */
export class LearnedSkills {
  private readonly root: string;
  constructor(storagePath: string) {
    mkdirSync(storagePath, { recursive: true });
    this.root = join(realpathSync(storagePath), 'learned-skills');
    mkdirSync(this.root, { recursive: true });
    this.assertPath(this.root);
    mkdirSync(join(this.root, 'snapshots'), { recursive: true });
    this.assertPath(join(this.root, 'snapshots'));
    // An interrupted pre-commit snapshot was never visible; the catalog is the commit boundary.
    this.cleanup(this.read());
  }
  private assertPath(path: string): void {
    const parts = resolve(path).slice(this.root.length).split(/[\\/]/).filter(Boolean);
    let current = this.root;
    for (const part of ['', ...parts]) {
      if (part) current = join(current, part);
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('Skill storage cannot contain links');
    }
  }
  private read(): Record<string, RecordEntry> {
    const path = join(this.root, 'catalog.json');
    this.assertPath(path);
    if (!existsSync(path)) return {};
    const entries = JSON.parse(readFileSync(path, 'utf8')) as Record<string, RecordEntry>;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('Invalid learned skill catalog');
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.key !== key || !/^[0-9a-f-]{36}$/.test(entry.snapshot) || !/^[\p{Ll}\p{N}]+(?:-[\p{Ll}\p{N}]+)*$/u.test(entry.name)) throw new Error('Invalid learned skill catalog entry');
    }
    return entries;
  }
  private directory(entry: RecordEntry, backup = false): string {
    const path = join(this.root, 'snapshots', entry.snapshot, backup ? 'backup' : 'package', entry.name);
    this.assertPath(path);
    return path;
  }
  private item(entry: RecordEntry): ShardSkill {
    const directory = this.directory(entry);
    this.assertPath(join(directory, 'SKILL.md'));
    const selfWritten = !!entry.writtenMd && readFileSync(join(directory, 'SKILL.md'), 'utf8') === entry.writtenMd;
    return { key: entry.key, name: entry.name, directory, scope: entry.scope,
      ...(selfWritten ? { selfWritten: true, ...(entry.backup ? { backupId: entry.backup.id } : {}) } : {}) };
  }
  list(): ShardSkill[] { return Object.values(this.read()).map(entry => this.item(entry)); }
  private find(id: string, entries = this.read()): RecordEntry {
    const entry = Object.values(entries).find(entry => sourceId(entry.key) === id);
    if (!entry) throw new Error('Skill is not owned by Learning');
    return entry;
  }
  inspect(id: string): LearnedSkillView {
    const entry = this.find(id), item = this.item(entry);
    const skillMd = readFileSync(join(item.directory, 'SKILL.md'), 'utf8');
    const parsed = parse(skillMd), files: string[] = [];
    walk(item.directory, (path, directory) => { if (!directory) files.push(path.slice(item.directory.length + 1).replaceAll('\\', '/')); });
    return { ...item, sourceId: id, description: parsed.description, instructions: parsed.instructions, skillMd, files };
  }
  private cleanup(entries: Record<string, RecordEntry>): void {
    const retained = new Set(Object.values(entries).map(entry => entry.snapshot));
    for (const name of readdirSync(join(this.root, 'snapshots'))) if (!retained.has(name)) rmSync(join(this.root, 'snapshots', name), { recursive: true, force: true });
  }
  private commit(entries: Record<string, RecordEntry>, guard: () => void): void {
    const temporary = join(this.root, `.catalog-${randomUUID()}`);
    try {
      writeFileSync(temporary, JSON.stringify(entries), { mode: 0o600 });
      syncPath(temporary, false);
      guard();
      renameSync(temporary, join(this.root, 'catalog.json'));
      syncPath(this.root, true);
    } finally { rmSync(temporary, { force: true }); }
    this.cleanup(entries);
  }
  learn(input: LearnSkillInput, actionId: string): LearnedSkillResult {
    text(actionId, 'skill action ID', 200);
    if (typeof input.beforeCommit !== 'function') throw new Error('Learning requires a final commit guard');
    if (input.tier !== 'chat' && input.tier !== 'global') throw new Error('Skill tier must be chat or global');
    if (input.operation !== undefined && input.operation !== 'create' && input.operation !== 'edit') throw new Error('Learning only creates or edits skills');
    if (input.files !== undefined && (!input.files || typeof input.files !== 'object' || Array.isArray(input.files))) throw new Error('Skill resources must be a path-to-text mapping');
    text(input.chatId, 'chat ID', 160);
    const scope: Scope = input.tier === 'chat' ? { kind: 'chat', chatId: input.chatId }
      : input.scope === 'global' || input.scope?.kind === 'global' ? { kind: 'global' }
      : input.scope?.kind === 'project' ? { kind: 'project', projectId: text(input.scope.projectId, 'project ID', 160) }
      : (() => { throw new Error('Invalid skill scope'); })();
    const imported = input.importFrom;
    if (imported) {
      if (!input.sourceId || input.sourceId.startsWith('shard:learning:') || input.operation !== 'edit') throw new Error('Imports require a trusted foreign skill edit');
      if (!isAbsolute(imported.directory)) throw new Error('Imported skills require an absolute inspected folder');
      if (imported.scope.kind !== 'global' && stable(imported.scope) !== stable(scope)) throw new Error('Imported skills cannot leave their scope or tier');
      if (imported.scope.kind === 'global' && scope.kind === 'chat') throw new Error('Imported skills cannot change tier');
    }
    const sourceDirectory = imported?.directory;
    const assertImported = () => {
      if (!imported) return;
      walk(imported.directory, () => {});
      if (readFileSync(join(imported.directory, 'SKILL.md'), 'utf8') !== imported.skillMd) throw new Error('Imported skill instructions changed after inspection');
      if (input.inspectedSkillMd !== redactSkillText(imported.skillMd)) throw new Error('Imported edits require complete redacted inspected instructions');
    };
    const guard = () => { input.signal?.throwIfAborted(); input.beforeCommit(); };
    const entries = this.read();
    const existing = input.sourceId && !imported ? this.find(input.sourceId, entries) : undefined;
    if (input.operation === 'edit' && !existing && !imported || input.operation === 'create' && existing) throw new Error('Invalid skill operation');
    const localized = existing?.scope.kind === 'global' && scope.kind === 'project';
    if (existing && !localized && stable(existing.scope) !== stable(scope)) throw new Error('Learning cannot change skill scope or tier');
    if (existing) this.assertPath(join(this.directory(existing), 'SKILL.md'));
    let skillMd = input.skillMd;
    if (skillMd === undefined) {
      const metadata = existing ? parse(readFileSync(join(this.directory(existing), 'SKILL.md'), 'utf8')).metadata
        : imported ? parse(redactSkillText(imported.skillMd)).metadata : { name: input.name };
      skillMd = `---\n${Bun.YAML.stringify({ ...metadata, description: text(input.description, 'skill description', 1024) })}\n---\n\n${text(input.instructions, 'skill instructions')}\n`;
    }
    skillMd = redactSkillText(text(skillMd, 'SKILL.md'));
    const parsed = parse(skillMd);
    const target = localized ? undefined : existing;
    const key = target?.key ?? `${scope.kind}:${scope.kind === 'chat' ? scope.chatId : scope.kind === 'project' ? scope.projectId : ''}:${parsed.name}`;
    const previous = target ?? entries[key];
    const attribution = localized || imported ? { localizedFrom: input.sourceId! } : {};
    if (previous?.actionId === actionId) { guard(); return { operation: previous.operation!, sourceId: sourceId(key), skill: this.item(previous), ...attribution }; }
    assertImported();
    if (!target && previous) throw new Error('A skill with this name already exists');
    if (existing || imported) {
      const current = existing ? readFileSync(join(this.directory(existing), 'SKILL.md'), 'utf8') : redactSkillText(imported!.skillMd);
      if (input.inspectedSkillMd !== current) throw new Error('Skill edits require complete current inspected instructions');
      const before = parse(current);
      for (const field of new Set([...Object.keys(before.metadata), ...Object.keys(parsed.metadata)].filter(field => field !== 'description'))) {
        if (stable(before.metadata[field]) !== stable(parsed.metadata[field])) throw new Error(`Automatic skill edits must preserve frontmatter (${field})`);
      }
    }
    const snapshot = randomUUID(), staging = join(this.root, 'snapshots', snapshot);
    const packagePath = join(staging, 'package', parsed.name);
    try {
      mkdirSync(packagePath, { recursive: true });
      if (existing || sourceDirectory) {
        const source = existing ? this.directory(existing) : sourceDirectory!;
        walk(source, () => {});
        cpSync(source, packagePath, { recursive: true, preserveTimestamps: true });
        if (imported) redactCopiedText(packagePath);
        if (target) {
          const backup = join(staging, 'backup', target.name);
          mkdirSync(dirname(backup), { recursive: true });
          cpSync(this.directory(target), backup, { recursive: true, preserveTimestamps: true });
        }
      }
      writeFileSync(join(packagePath, 'SKILL.md'), skillMd, { mode: 0o600 });
      for (const [path, content] of Object.entries(input.files ?? {})) {
        resourcePath(path);
        if (path === 'SKILL.md') throw new Error('Use skillMd for package instructions');
        if (typeof content !== 'string' || content.includes('\0') || Buffer.byteLength(content) > MAX_TEXT) throw new Error('Skill resources must be UTF-8 text');
        const destination = join(packagePath, path);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, redactSkillText(content), { mode: 0o600 });
      }
      walk(staging, syncPath);
      syncPath(join(this.root, 'snapshots'), true);
      const entry: RecordEntry = { key, name: parsed.name, scope, snapshot, writtenMd: skillMd, actionId, operation: target ? 'edited' : 'created',
        backup: { id: actionId, existed: !!target, ...(target?.writtenMd ? { previousWrittenMd: target.writtenMd } : {}) } };
      this.commit({ ...entries, [key]: entry }, () => {
        guard();
        assertImported();
        if (existing && readFileSync(join(this.directory(existing), 'SKILL.md'), 'utf8') !== input.inspectedSkillMd) throw new Error('Skill instructions changed before commit');
      });
      return { operation: entry.operation!, sourceId: sourceId(key), skill: this.item(entry), ...attribution };
    } catch (error) {
      if (!Object.values(this.read()).some(entry => entry.snapshot === snapshot)) rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }
  mutate(input: { chatId?: string; mutation: ShardSkillMutation }, signal?: AbortSignal): ShardSkillMutationResult {
    const entries = this.read(), entry = this.find(input.mutation.sourceId, entries);
    if (entry.scope.kind === 'chat' && entry.scope.chatId !== input.chatId) throw new Error('Skill belongs to another chat');
    signal?.throwIfAborted();
    if (input.mutation.operation === 'delete') {
      delete entries[entry.key];
      this.commit(entries, () => signal?.throwIfAborted());
      return { operation: 'deleted' };
    }
    if (input.mutation.operation !== 'revert' || !entry.backup || input.mutation.backupId !== entry.backup.id || !this.item(entry).selfWritten) throw new Error('This automatic skill backup is no longer available');
    if (!entry.backup.existed) {
      delete entries[entry.key];
      this.commit(entries, () => signal?.throwIfAborted());
      return { operation: 'reverted', deleted: true };
    }
    const snapshot = randomUUID(), directory = join(this.root, 'snapshots', snapshot);
    const restored: RecordEntry = { key: entry.key, name: entry.name, scope: entry.scope, snapshot,
      ...(entry.backup.previousWrittenMd ? { writtenMd: entry.backup.previousWrittenMd } : {}) };
    try {
      mkdirSync(join(directory, 'package'), { recursive: true });
      walk(this.directory(entry, true), () => {});
      cpSync(this.directory(entry, true), join(directory, 'package', entry.name), { recursive: true, preserveTimestamps: true });
      walk(directory, syncPath);
      syncPath(join(this.root, 'snapshots'), true);
      this.commit({ ...entries, [entry.key]: restored }, () => signal?.throwIfAborted());
      return { operation: 'reverted', deleted: false };
    } catch (error) {
      if (!Object.values(this.read()).some(entry => entry.snapshot === snapshot)) rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }
  deleteChatData(chatId: string): void {
    const entries = this.read();
    for (const entry of Object.values(entries)) if (entry.scope.kind === 'chat' && entry.scope.chatId === chatId) delete entries[entry.key];
    this.commit(entries, () => {});
  }
}
