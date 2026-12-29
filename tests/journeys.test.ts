import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GeodeFixture, TestModelRequest } from '@geode/shard-sdk/testing';
import type { Entry, LearningSettings, MutationResult } from '../src/types';
import { excluded, guidance, onlyPleasantries } from '../src/policy';

const { startGeode } = await import(pathToFileURL(join(process.env.GEODE_CHECKOUT!, 'dist/sdk/testing.js')).href);
const repo = resolve(import.meta.dir, '..');
interface Job { chatId: string; feature: string; status: string; applied: number; skipped: string[]; error?: string; source: { runId: string; messageIds: string[]; from: number; through: number; successfulTools?: boolean } }
interface State {
  entries: Entry[];
  jobs: Job[];
  settings: LearningSettings;
  skills: { sourceId: string; backupId?: string }[];
  scopes: { scope: string; name: string; folder?: string; available?: boolean }[];
  pendingLearnings: { topic: string; title: string; content: string; chatCount: number }[];
  pendingSkills: { topic: string; description?: string; chatCount: number }[];
}
interface View { chat: { run?: { id: string; status: string } }; messages: { id: string; seq: number; text: string; role: string; status: string; calls?: { id: string }[]; results?: { callId: string; text: string; error?: boolean }[] }[] }

async function route<T>(geode: GeodeFixture, path: string, body?: unknown): Promise<T> {
  const response = await geode.route('learning', path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return response.json() as Promise<T>;
}
async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 20_000;
  let value: T;
  do { value = await read(); if (ready(value)) return value; await Bun.sleep(50); } while (Date.now() < deadline);
  throw new Error(`Journey did not settle: ${JSON.stringify(value!)}`);
}
async function reflected(geode: GeodeFixture, chatId: string, runId?: string): Promise<State> {
  runId ??= (await geode.owner.json<View>(`/api/chats/${chatId}`)).chat.run!.id;
  const state = await until(() => route<State>(geode, '/state'), state => {
    const jobs = state.jobs.filter(job => job.source.runId === runId);
    return jobs.length > 0 && jobs.every(job => ['completed', 'failed'].includes(job.status));
  });
  expect(state.jobs.filter(job => job.source.runId === runId).map(job => ({ status: job.status, error: job.error }))).toEqual([{ status: 'completed', error: undefined }]);
  return state;
}
function foreground(requests: TestModelRequest[]) { return requests.filter(request => !request.system.includes('You reflect on a completed work segment')); }
async function tool<T>(geode: GeodeFixture, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await geode.callTool(`shard_learning__${name}`, args);
  expect(result.error).toBeUndefined();
  return JSON.parse(result.text) as T;
}
async function toolIn<T>(geode: GeodeFixture, chatId: string, name: string, args: Record<string, unknown>, text = `Call ${name}.`): Promise<T> {
  const callId = crypto.randomUUID();
  await geode.model.script([{ id: callId, name: `shard_learning__${name}`, arguments: args }], 'Tool finished.');
  await geode.chats.send(chatId, text);
  const view = await geode.chats.wait(chatId);
  const result = view.messages.flatMap(message => message.results ?? []).find(result => result.callId === callId)!;
  expect(result).toBeDefined();
  expect(result.error).toBeUndefined();
  return JSON.parse(result.text) as T;
}

test('helper/check exclusions and pleasantries remain explicit Shard policy', () => {
  expect(excluded({ hidden: true })).toBe(true);
  expect(excluded({ checkChat: { module: 'learning' } })).toBe(true);
  expect(excluded({ hidden: false })).toBe(false);
  const message = { id: 'u', seq: 0, role: 'user' as const, text: 'Thank you! Okay.', attachments: [], createdAt: 0, status: 'complete' as const };
  expect(onlyPleasantries([message])).toBe(true);
  expect(onlyPleasantries([{ ...message, text: 'Thanks. My bicycle lives at Orchid Quay.' }])).toBe(false);
  expect(onlyPleasantries([{ ...message, results: [{ callId: 'tool', text: 'Completed', status: 'complete' }] }])).toBe(false);
});

test('real reflection, title recall, Forget/Undo, fresh evidence and moderated owner skill Revert', async () => {
  const geode: GeodeFixture = await startGeode({ shards: [{ path: repo, trust: 'native' }] });
  try {
    expect(await route<LearningSettings>(geode, '/settings')).toEqual({ selfImprovement: { enabled: true }, personalization: { enabled: true } });
    await route(geode, '/settings', { selfImprovement: false, personalization: false });
    const chat = await geode.chats.create('Bicycle storage');
    await geode.model.script('Ready.');
    await geode.chats.send(chat, 'Help me keep track of my bicycle storage arrangements.');
    await geode.chats.wait(chat);
    expect((await route<State>(geode, '/state')).jobs).toEqual([]);

    await route(geode, '/settings', { selfImprovement: true });
    await geode.model.script('Understood.', JSON.stringify({ actions: [
      { type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'fact', title: 'Bicycle storage', content: 'My bicycle is stored at Orchid Quay every winter.', confidence: 'verified' } },
      { type: 'entry', input: { operation: 'create', kind: 'profile', profileKind: 'preference', title: 'Concise answers', content: 'I prefer concise answers.', confidence: 'verified' } },
      { type: 'docs-gap', input: { title: 'Learning source links', content: 'Explain how learning entries link to the source conversation.' } },
    ] }));
    await geode.chats.send(chat, 'My bicycle is stored at Orchid Quay every winter.');
    await geode.chats.wait(chat);
    let state = await reflected(geode, chat);
    expect(state.entries).toEqual([]);
    expect(state.jobs[0]!.skipped).toEqual(['Self-improvement never saves facts', 'This learning feature does not own that kind']);
    expect((await geode.owner.json<{ entries: { title: string }[] }>('/api/docs-gaps')).entries.some(entry => entry.title === 'Learning source links')).toBe(true);
    const beforeRecall = foreground(await geode.model.requests())[0]!;
    expect(beforeRecall.system).toContain(guidance);

    // Facts come only from an explicit owner request.
    await route(geode, '/settings', { selfImprovement: false });
    const saved = await toolIn<MutationResult>(geode, chat, 'learning_manage', { input: { operation: 'create', kind: 'learning', learningKind: 'fact', title: 'Bicycle storage', content: 'My bicycle is stored at Orchid Quay every winter.', confidence: 'verified' } }, 'Remember that my bicycle is stored at Orchid Quay every winter.');
    const fact = saved.entry!;
    expect(fact).toMatchObject({ kind: 'learning', learningKind: 'fact', state: 'active', scope: 'global', revision: 1 });
    expect(fact.sources[0]?.chatId).toBe(chat);
    await geode.model.requests();

    await geode.model.script('Your bicycle is stored at Orchid Quay.');
    await geode.chats.send(chat, 'Where is my bicycle stored each winter?');
    await geode.chats.wait(chat);
    const recalled = foreground(await geode.model.requests())[0]!;
    expect(recalled.system).toBe(beforeRecall.system);
    expect(recalled.system).not.toContain('Orchid Quay');
    expect(recalled.messages.slice(0, beforeRecall.messages.length)).toEqual(beforeRecall.messages);
    const update = recalled.messages.find(message => message.text.startsWith('[Geode state update') && message.text.includes('[fact] Bicycle storage'))!;
    expect(update).toBeDefined();
    expect(update.text).toContain(`shard_learning__learning_search {"id":"${fact.id}"}`);
    expect(update.text).not.toContain('Orchid Quay');
    const titles = async (query: string) => (await tool<{ learnings: { id: string }[] }>(geode, 'learning_search', { query })).learnings.map(item => item.id);
    expect(await titles('bicycle winter')).toContain(fact.id);
    expect((await tool<Entry>(geode, 'learning_search', { id: fact.id })).content).toBe('My bicycle is stored at Orchid Quay every winter.');

    const forgotten = await route<MutationResult>(geode, '/mutate', { operation: 'forget', id: fact.id, expectedRevision: 1 });
    expect(forgotten.entry).toMatchObject({ state: 'forgotten', revision: 2 });
    expect(await titles('bicycle winter')).toEqual([]);
    const restored = await route<MutationResult>(geode, '/mutate', { operation: 'undo', id: fact.id, expectedRevision: 2 });
    expect(restored.entry).toMatchObject({ state: 'active', revision: 3 });
    expect(await titles('bicycle winter')).toContain(fact.id);

    // Forget suppresses the chat's old history; only evidence after it can teach again.
    await route(geode, '/settings', { personalization: true });
    await geode.model.script('Updated.', JSON.stringify({ actions: [{ type: 'entry', input: { operation: 'create', kind: 'profile', profileKind: 'habit', title: 'Winter bicycle storage', content: 'I put my bicycle into winter storage every year.', confidence: 'verified' } }] }));
    const previousRun = (await geode.owner.json<View>(`/api/chats/${chat}`)).chat.run!.id;
    const freshText = 'From now on, I put my bicycle into winter storage every year.';
    await geode.chats.send(chat, freshText);
    const admitted = await until(() => geode.owner.json<View>(`/api/chats/${chat}`), view => !!view.chat.run && view.chat.run.id !== previousRun);
    const freshRun = admitted.chat.run!.id;
    const freshUser = admitted.messages.findLast(message => message.role === 'user' && message.text === freshText)!;
    await geode.chats.wait(chat);
    state = await reflected(geode, chat, freshRun);
    const freshJob = state.jobs.find(job => job.source.runId === freshRun)!;
    if (freshJob.applied !== 1 || freshJob.skipped.length) throw new Error(`Fresh evidence was not applied: ${JSON.stringify({ freshRun, freshUser, entries: state.entries, jobs: state.jobs, requests: (await geode.model.requests()).map(request => ({ reflection: request.system.includes('You reflect on a completed work segment'), messages: request.messages.map(message => ({ role: message.role, text: message.text.slice(-4_000) })) })) })}`);
    expect(freshJob.feature).toBe('personalization');
    expect(freshJob.source.messageIds).toEqual([freshUser.id]);
    expect(freshJob.source.from).toBe(freshUser.seq);
    expect(freshJob.source.from).toBeGreaterThan(fact.sources[0]!.through);
    expect(state.entries.find(entry => entry.title === 'Winter bicycle storage')).toMatchObject({ kind: 'profile', profileKind: 'habit', state: 'active' });

    await route(geode, '/settings', { personalization: false });
    const projectFolder = join(geode.home, 'bicycle-project');
    mkdirSync(projectFolder);
    const { chatId: projectChat } = await geode.owner.action<{ chatId: string }>({ type: 'create', folder: projectFolder, title: 'Workshop bicycle keys' });
    await geode.model.script('Understood.');
    await geode.chats.send(projectChat, 'Workshop bicycle keys are stored in the copper cabinet.');
    await geode.chats.wait(projectChat);
    const { chat: { projectId } } = await geode.owner.json<{ chat: { projectId: string } }>(`/api/chats/${projectChat}`);
    const projectFact = (await route<MutationResult>(geode, '/mutate', { scope: `project:${projectId}`, operation: 'create', kind: 'learning', learningKind: 'fact', title: 'Workshop bicycle keys', content: 'Workshop bicycle keys are stored in the copper cabinet.', confidence: 'verified' })).entry!;
    expect(projectFact).toMatchObject({ scope: `project:${projectId}`, state: 'active' });
    const projectState = await route<State>(geode, `/state?scope=${encodeURIComponent(`project:${projectId}`)}`);
    expect(projectState.scopes).toContainEqual({ scope: `project:${projectId}`, name: 'bicycle-project', folder: projectFolder });
    const scoped = (await toolIn<{ learnings: { id: string }[] }>(geode, projectChat, 'learning_search', { query: 'bicycle winter workshop keys' })).learnings;
    expect(scoped.map(item => item.id)).toEqual(expect.arrayContaining([fact.id, projectFact.id]));
    expect(await titles('workshop bicycle keys')).not.toContain(projectFact.id);

    await route(geode, '/settings', { selfImprovement: false, personalization: true });
    const profileChat = await geode.chats.create('Answer preference');
    await geode.model.script('Understood.', JSON.stringify({ actions: [
      { type: 'entry', input: { operation: 'create', kind: 'profile', profileKind: 'preference', title: 'Answer length', content: 'I prefer concise answers.', confidence: 'verified' } },
      { type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'mistake', title: 'Disabled feature', content: 'This learning must not be saved.', confidence: 'verified' } },
    ] }));
    await geode.chats.send(profileChat, 'I prefer concise answers.');
    await geode.chats.wait(profileChat);
    state = await reflected(geode, profileChat);
    expect(state.jobs.find(job => job.chatId === profileChat)!.feature).toBe('personalization');
    expect(state.jobs.find(job => job.chatId === profileChat)!.skipped).toEqual(['This learning feature does not own that kind']);
    expect(state.entries.find(entry => entry.content === 'I prefer concise answers.')).toMatchObject({ kind: 'profile', state: 'active' });
    expect(state.entries.find(entry => entry.content === 'I prefer concise answers.')!.trust).toBeUndefined();
    expect(state.entries.some(entry => entry.title === 'Disabled feature')).toBe(false);

    const pleasantry = await geode.chats.create('Thanks');
    await geode.model.script('You are welcome.');
    await geode.chats.send(pleasantry, 'Thank you!');
    await geode.chats.wait(pleasantry);
    expect((await route<State>(geode, '/state')).jobs.some(job => job.chatId === pleasantry)).toBe(false);

    // A new global skill needs the same named procedure in three distinct chats.
    await route(geode, '/settings', { selfImprovement: true, personalization: false });
    const bun = process.execPath.replaceAll('\\', '/');
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const firstCommand = `${quote(bun)} -e ${quote('console.log("Procedure check succeeded");')}`;
    for (const attempt of [1, 2, 3]) {
      const skillChat = await geode.chats.create(`Reusable procedure ${attempt}`);
      const release = join(geode.home, `release-learning-skill-${attempt}`);
      const releasePath = release.replaceAll('\\', '/');
      const command = `${quote(bun)} -e ${quote(`while (!await Bun.file(${JSON.stringify(releasePath)}).exists()) await Bun.sleep(25); console.log("Procedure check succeeded");`)}`;
      const ids = [`procedure-check-first-${attempt}`, `procedure-check-${attempt}`];
      await geode.model.script([{ id: ids[0]!, name: 'shell', arguments: { command: firstCommand, waitMs: 30_000 } }], [{ id: ids[1]!, name: 'shell', arguments: { command, waitMs: 30_000 } }], 'Waiting for procedure check.');
      await geode.chats.send(skillChat, 'Demonstrate the same reusable procedure twice and check its result.');
      const view = await until(() => geode.owner.json<View>(`/api/chats/${skillChat}`), view => view.messages.some(message => message.calls?.some(call => call.id === ids[1])));
      const references = ids.map(id => view.messages.find(message => message.calls?.some(call => call.id === id))!.id);
      await geode.model.script('Procedure check succeeded.', JSON.stringify({ actions: [{ type: 'skill', tier: 'global', repeatedIn: references, input: { operation: 'create', skillMd: '---\nname: verify-procedure\ndescription: Verify a repeated procedure before relying on it.\n---\n\nRun the established procedure check and inspect its successful result.\n' } }] }));
      writeFileSync(release, 'continue');
      const completed = await geode.chats.wait(skillChat);
      for (const callId of ids) {
        const result = completed.messages.flatMap(message => message.results ?? []).find(result => result.callId === callId)!;
        expect(result).toBeDefined();
        expect(result.error).toBeUndefined();
        expect(JSON.parse(result.text)).toMatchObject({ status: 'exited', exitCode: 0 });
      }
      state = await reflected(geode, skillChat);
      const skillJob = state.jobs.find(job => job.chatId === skillChat)!;
      expect(skillJob.source.successfulTools).toBe(true);
      expect(skillJob.source.messageIds).toEqual(expect.arrayContaining(references));
      expect(skillJob.skipped).toEqual(attempt < 3 ? [`Skill candidate recorded (${attempt} of 3 chats)`] : []);
      expect(state.skills).toHaveLength(attempt < 3 ? 0 : 1);
      if (attempt < 3) {
        expect(state.pendingSkills).toEqual([expect.objectContaining({ topic: 'verify-procedure', description: 'Verify a repeated procedure before relying on it.', chatCount: attempt })]);
      } else {
        expect(state.pendingSkills).toEqual([]);
      }
    }
    const catalog = await geode.owner.json<{ sourceId: string; name: string; localName?: string; selfWritten?: boolean; backupId?: string }[]>('/api/skills?mode=all');
    const skill = catalog.find(skill => skill.localName === 'verify-procedure')!;
    expect(skill.name).toBe('learning:verify-procedure');
    expect(skill.sourceId).toMatch(/^shard:learning:/);
    expect(skill.selfWritten).toBe(true);
    expect(typeof skill.backupId).toBe('string');
    const inspected = await geode.owner.json<{ skillMd: string }>(`/api/skills/${encodeURIComponent(skill.sourceId)}?scope=global`);
    expect(inspected.skillMd).toContain('inspect its successful result');
    await geode.owner.action({ type: 'skill', scope: 'global', input: { operation: 'revert', sourceId: skill.sourceId, backupId: skill.backupId } });
    await until(() => geode.owner.json<{ sourceId: string }[]>('/api/skills?mode=all'), skills => !skills.some(item => item.sourceId === skill.sourceId));
    expect((await route<State>(geode, '/state')).skills.some(item => item.sourceId === skill.sourceId)).toBe(false);
    expect((await geode.problems('learning')).errors).toBe(0);
  } finally {
    await geode.stop();
  }
}, 300_000);
