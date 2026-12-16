import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { LearnedSkills, redactSkillText, type LearnSkillInput } from '../src/skills';

const testOn = (os: 'posix' | 'windows', name: string, fn: () => unknown) => ((os === 'windows' ? process.platform === 'win32' : process.platform !== 'win32') ? test : test.skip)(name, fn as () => void | Promise<unknown>);
const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'learning-skills-'));
  homes.push(home);
  return { home, skills: new LearnedSkills(home) };
}
function draft(overrides: Partial<LearnSkillInput> = {}): LearnSkillInput {
  return { name: 'repeatable-procedure', description: 'A reusable procedure', instructions: 'Run the established check and inspect the result.',
    tier: 'global', scope: 'global', chatId: 'chat-a', beforeCommit: () => {}, ...overrides };
}
function edit(skills: LearnedSkills, id: string, overrides: Partial<LearnSkillInput> = {}) {
  const inspected = skills.inspect(id);
  return draft({ operation: 'edit', sourceId: id, inspectedSkillMd: inspected.skillMd, ...overrides });
}

describe('Shard-owned learned skills', () => {
  test('ordinary folders and host source identities remain durable and scoped', () => {
    const { home, skills } = setup();
    const global = skills.learn(draft(), 'action-global');
    const project = skills.learn(draft({ scope: { kind: 'project', projectId: 'project-a' } }), 'action-project');
    const chat = skills.learn(draft({ tier: 'chat' }), 'action-chat');
    expect(global.sourceId).toBe(`shard:learning:${encodeURIComponent(global.skill.key)}`);
    expect(basename(global.skill.directory)).toBe('repeatable-procedure');
    expect(global.skill.directory.startsWith(home)).toBe(true);
    expect(skills.inspect(global.sourceId).skillMd).toContain('name: repeatable-procedure');
    expect(new LearnedSkills(home).list()).toHaveLength(3);
    expect(project.skill.scope).toEqual({ kind: 'project', projectId: 'project-a' });
    expect(chat.skill.scope).toEqual({ kind: 'chat', chatId: 'chat-a' });
    expect(() => skills.mutate({ mutation: { operation: 'delete', sourceId: chat.sourceId } })).toThrow('another chat');
    skills.deleteChatData('chat-a');
    expect(skills.list()).toHaveLength(2);
  });

  test('create revert removes the package; latest backup IDs are required', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft(), 'create-a');
    expect(created.skill.selfWritten).toBe(true);
    expect(created.skill.backupId).toBe('create-a');
    const restarted = new LearnedSkills(home);
    expect(() => restarted.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId } })).toThrow('no longer available');
    expect(restarted.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'create-a' } })).toEqual({ operation: 'reverted', deleted: true });
    expect(skills.list()).toEqual([]);
    expect(() => restarted.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'create-a' } })).toThrow();
  });

  test('edits preserve all resources, empty directories and previous authoring metadata', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft({ files: { 'scripts/check.sh': '#!/bin/sh\necho okay\n' } }), 'create-a');
    const original = skills.inspect(created.sourceId);
    mkdirSync(join(original.directory, 'empty'));
    writeFileSync(join(original.directory, 'image.bin'), new Uint8Array([0, 255, 42]));
    const edited = skills.learn(edit(skills, created.sourceId, { instructions: 'Improved complete instructions.', files: { 'references/new.md': 'New support text' } }), 'edit-a');
    expect(edited.operation).toBe('edited');
    expect(readFileSync(join(edited.skill.directory, 'image.bin'))).toEqual(Buffer.from([0, 255, 42]));
    expect(readFileSync(join(edited.skill.directory, 'scripts/check.sh'), 'utf8')).toBe('#!/bin/sh\necho okay\n');
    expect(readdirSync(join(edited.skill.directory, 'empty'))).toEqual([]);
    const editedAgain = skills.learn(edit(skills, created.sourceId, { instructions: 'Second complete improvement.' }), 'edit-b');
    expect(() => skills.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'edit-a' } })).toThrow('no longer available');
    expect(new LearnedSkills(home).mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'edit-b' } })).toEqual({ operation: 'reverted', deleted: false });
    const restored = skills.inspect(created.sourceId);
    expect(restored.instructions.trim()).toBe('Improved complete instructions.');
    expect(restored.files).toContain('references/new.md');
    expect(restored.selfWritten).toBe(true);
    expect(restored.backupId).toBeUndefined();
    expect(existsSync(editedAgain.skill.directory)).toBe(false);
    expect(readdirSync(join(home, 'learned-skills/snapshots'))).toHaveLength(1);
  });

  test('foreign authoring and intentional frontmatter survive edits and Revert', () => {
    const { skills } = setup();
    const originalMd = '---\nname: repeatable-procedure\ndescription: Initial\nlicense: MIT\nmanual-only: true\nmetadata:\n  team: owner\n---\n\nComplete initial instructions.\n';
    const created = skills.learn(draft({ skillMd: originalMd }), 'create-a');
    const ownerMd = originalMd.replace('Complete initial', 'Owner authored');
    writeFileSync(join(created.skill.directory, 'SKILL.md'), ownerMd);
    expect(skills.list()[0]!.selfWritten).toBeUndefined();
    expect(() => skills.learn(edit(skills, created.sourceId, { skillMd: ownerMd.replace('license: MIT', 'license: BSD') }), 'bad')).toThrow('frontmatter');
    const modified = skills.learn(edit(skills, created.sourceId, { skillMd: ownerMd.replace('Owner authored', 'Improved owner authored') }), 'edit-a');
    expect(modified.skill.backupId).toBe('edit-a');
    skills.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'edit-a' } });
    expect(skills.inspect(created.sourceId).skillMd).toBe(ownerMd);
    expect(skills.list()[0]!.selfWritten).toBeUndefined();
  });

  test('final guard and cancellation leave the latest package and backup untouched', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft(), 'create-a');
    let checks = 0;
    expect(() => skills.learn(edit(skills, created.sourceId, { beforeCommit: () => { checks++; throw new Error('Forgotten source'); } }), 'edit-a')).toThrow('Forgotten source');
    expect(checks).toBe(1);
    expect(skills.list()[0]!.backupId).toBe('create-a');
    const controller = new AbortController();
    controller.abort();
    expect(() => skills.learn(edit(skills, created.sourceId, { signal: controller.signal }), 'edit-b')).toThrow();
    expect(readdirSync(join(home, 'learned-skills/snapshots'))).toHaveLength(1);
    expect(new LearnedSkills(home).inspect(created.sourceId).instructions.trim()).toBe(draft().instructions!);
  });

  test('stable action replay preserves its original create backup and forbids stale inspected edits', () => {
    const { skills } = setup();
    const created = skills.learn(draft(), 'create-a');
    const replay = skills.learn(draft(), 'create-a');
    expect(replay).toEqual(created);
    expect(() => skills.learn(draft(), 'create-b')).toThrow('already exists');
    const snapshot = edit(skills, created.sourceId);
    writeFileSync(join(created.skill.directory, 'SKILL.md'), skills.inspect(created.sourceId).skillMd + '\nOwner addition.');
    expect(() => skills.learn(snapshot, 'edit-a')).toThrow('inspected instructions');
    expect(() => skills.learn(edit(skills, created.sourceId, { tier: 'chat' }), 'edit-b')).toThrow('scope or tier');
    expect(() => skills.learn(draft({ sourceId: 'shard:other:key' }), 'edit-c')).toThrow('not owned');
  });

  test('a project improves a global skill through its own reversible complete package copy', () => {
    const { skills } = setup();
    const global = skills.learn(draft({ files: { 'references/check.md': 'Shared procedure' } }), 'create-global');
    const input = edit(skills, global.sourceId, { scope: { kind: 'project', projectId: 'project-a' }, instructions: 'Project-specific improved procedure.' });
    const project = skills.learn(input, 'localize-a');
    expect(project.operation).toBe('created');
    expect(project.localizedFrom).toBe(global.sourceId);
    expect(project.skill.scope).toEqual({ kind: 'project', projectId: 'project-a' });
    expect(skills.inspect(project.sourceId).files).toContain('references/check.md');
    expect(skills.inspect(global.sourceId).instructions.trim()).toBe(draft().instructions!);
    expect(skills.learn(input, 'localize-a')).toEqual(project);
    expect(() => skills.learn(input, 'localize-b')).toThrow('already exists');
    expect(skills.mutate({ mutation: { operation: 'revert', sourceId: project.sourceId, backupId: 'localize-a' } })).toEqual({ operation: 'reverted', deleted: true });
    expect(skills.list()).toHaveLength(1);
    expect(skills.list()[0]!.key).toBe(global.skill.key);
  });

  test('trusted imported edits create reversible copies with full resources and redacted text', () => {
    const { home, skills } = setup();
    const directory = join(home, 'owner-skills/repeatable-procedure');
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    mkdirSync(join(directory, 'empty'));
    const original = '---\nname: repeatable-procedure\ndescription: Owner procedure\nlicense: MIT\n---\n\nComplete owner instructions.\n';
    writeFileSync(join(directory, 'SKILL.md'), original);
    writeFileSync(join(directory, 'scripts/check.sh'), '#!/bin/sh\npassword=hunter2\n', { mode: 0o755 });
    writeFileSync(join(directory, 'image.bin'), new Uint8Array([0, 255, 42]));
    const input = draft({ operation: 'edit', sourceId: 'global:global:repeatable-procedure', scope: { kind: 'project', projectId: 'project-a' },
      inspectedSkillMd: redactSkillText(original), importFrom: { directory, skillMd: original, scope: { kind: 'global' } },
      skillMd: original.replace('Complete owner instructions.', 'Improved complete instructions.') });
    const created = skills.learn(input, 'import-a');
    expect(created.operation).toBe('created');
    expect(created.localizedFrom).toBe(input.sourceId);
    expect(readFileSync(join(directory, 'SKILL.md'), 'utf8')).toBe(original);
    expect(readFileSync(join(directory, 'scripts/check.sh'), 'utf8')).toContain('hunter2');
    expect(readFileSync(join(created.skill.directory, 'scripts/check.sh'), 'utf8')).not.toContain('hunter2');
    expect(readdirSync(join(created.skill.directory, 'empty'))).toEqual([]);
    expect(readFileSync(join(created.skill.directory, 'image.bin'))).toEqual(Buffer.from([0, 255, 42]));
    expect(() => skills.learn({ ...input, importFrom: { ...input.importFrom!, scope: { kind: 'project', projectId: 'other' } } }, 'scope-b')).toThrow('scope or tier');
    writeFileSync(join(directory, 'SKILL.md'), original + '\nLater owner edit.');
    expect(() => skills.learn(input, 'stale-b')).toThrow('changed after inspection');
    expect(skills.learn(input, 'import-a')).toEqual(created);
    expect(skills.mutate({ mutation: { operation: 'revert', sourceId: created.sourceId, backupId: 'import-a' } })).toEqual({ operation: 'reverted', deleted: true });
    expect(existsSync(directory)).toBe(true);
    writeFileSync(join(directory, 'SKILL.md'), original);
    expect(() => skills.learn({ ...input, beforeCommit: () => writeFileSync(join(directory, 'SKILL.md'), original + '\nChanged before commit.') }, 'racing-import')).toThrow('changed after inspection');
    expect(skills.list()).toEqual([]);
  });

  test('credential text is redacted and unsafe resource names never commit', () => {
    const { skills } = setup();
    const key = 'sk-abcdefghijklmnopqrstuv';
    const created = skills.learn(draft({ instructions: `Use token ${key}. Authorization: Bearer abcdefghijklmnop`, files: { 'references/auth.md': 'password=hunter2\nhttps://example.test?token=secret-value' } }), 'create-a');
    expect(skills.inspect(created.sourceId).skillMd).not.toContain(key);
    const resource = readFileSync(join(created.skill.directory, 'references/auth.md'), 'utf8');
    expect(resource).not.toContain('hunter2');
    expect(resource).not.toContain('secret-value');
    for (const path of ['../escape', '/absolute', 'nested\\windows', '.env', 'secrets/api', 'private.key', 'SKILL.md']) {
      expect(() => skills.learn(edit(skills, created.sourceId, { files: { [path]: 'unsafe' } }), `bad:${path}`)).toThrow();
    }
    expect(skills.list()[0]!.backupId).toBe('create-a');
    expect(() => skills.learn(draft({ name: '../escape' }), 'bad-name')).toThrow();
    expect(() => skills.learn(draft({ instructions: '' }), 'bad-content')).toThrow();
  });

  test('links never read or overwrite files outside the package', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft(), 'create-a');
    const externalDir = join(home, 'outside-dir');
    mkdirSync(externalDir, { recursive: true });
    const external = join(externalDir, 'outside');
    writeFileSync(external, 'Private bytes');
    const referencesLink = join(created.skill.directory, 'references');
    let fileSymlinksSupported = true;
    try {
      symlinkSync(external, referencesLink);
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        fileSymlinksSupported = false;
        symlinkSync(externalDir, referencesLink, 'junction');
      } else {
        throw error;
      }
    }
    expect(() => skills.inspect(created.sourceId)).toThrow('links');
    expect(() => skills.learn(draft({ sourceId: created.sourceId, inspectedSkillMd: readFileSync(join(created.skill.directory, 'SKILL.md'), 'utf8') }), 'edit-a')).toThrow('links');
    expect(readFileSync(external, 'utf8')).toBe('Private bytes');
    if (fileSymlinksSupported) {
      rmSync(join(created.skill.directory, 'SKILL.md'));
      symlinkSync(external, join(created.skill.directory, 'SKILL.md'));
      expect(() => skills.list()).toThrow('links');
    }
  });

  testOn('posix', 'edits and trusted imports preserve POSIX executable mode bits', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft({ files: { 'scripts/check.sh': '#!/bin/sh\necho okay\n' } }), 'create-mode');
    chmodSync(join(created.skill.directory, 'scripts/check.sh'), 0o755);
    const edited = skills.learn(edit(skills, created.sourceId, { instructions: 'Preserve mode bits.' }), 'edit-mode');
    expect(statSync(join(edited.skill.directory, 'scripts/check.sh')).mode & 0o777).toBe(0o755);

    const directory = join(home, 'owner-skills/mode-procedure');
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    const original = '---\nname: mode-procedure\ndescription: Owner procedure\n---\n\nComplete owner instructions.\n';
    writeFileSync(join(directory, 'SKILL.md'), original);
    writeFileSync(join(directory, 'scripts/check.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 });
    const imported = skills.learn(draft({
      operation: 'edit', sourceId: 'global:global:mode-procedure', scope: { kind: 'project', projectId: 'project-a' },
      inspectedSkillMd: redactSkillText(original), importFrom: { directory, skillMd: original, scope: { kind: 'global' } },
      skillMd: original.replace('Complete owner instructions.', 'Improved instructions.'),
    }), 'import-mode');
    expect(statSync(join(imported.skill.directory, 'scripts/check.sh')).mode & 0o777).toBe(0o755);
  });

  testOn('windows', 'edits and trusted imports commit durably through writable fsync and preserve script bytes on Windows', () => {
    const { home, skills } = setup();
    const created = skills.learn(draft({ files: { 'scripts/check.cmd': '@echo off\r\necho okay\r\n' } }), 'create-win');
    const edited = skills.learn(edit(skills, created.sourceId, { instructions: 'Durable Windows commit.' }), 'edit-win');
    expect(readFileSync(join(edited.skill.directory, 'scripts/check.cmd'), 'utf8')).toBe('@echo off\r\necho okay\r\n');
    expect(statSync(join(edited.skill.directory, 'scripts/check.cmd')).isFile()).toBe(true);

    const directory = join(home, 'owner-skills/win-procedure');
    mkdirSync(join(directory, 'scripts'), { recursive: true });
    const original = '---\nname: win-procedure\ndescription: Owner procedure\n---\n\nComplete owner instructions.\n';
    writeFileSync(join(directory, 'SKILL.md'), original);
    writeFileSync(join(directory, 'scripts/check.cmd'), '@echo off\r\nset password=hunter2\r\n');
    const imported = skills.learn(draft({
      operation: 'edit', sourceId: 'global:global:win-procedure', scope: { kind: 'project', projectId: 'project-a' },
      inspectedSkillMd: redactSkillText(original), importFrom: { directory, skillMd: original, scope: { kind: 'global' } },
      skillMd: original.replace('Complete owner instructions.', 'Improved Windows instructions.'),
    }), 'import-win');
    expect(readFileSync(join(imported.skill.directory, 'scripts/check.cmd'), 'utf8')).not.toContain('hunter2');
    expect(statSync(join(imported.skill.directory, 'scripts/check.cmd')).isFile()).toBe(true);
  });
});
