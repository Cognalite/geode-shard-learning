import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monotonicNow } from '@geode/shard-sdk/server';
import type { ChatViewMessage, LifecycleEvent, ModelGenerateOptions, ModelReply, PublicChat, ShardContext } from '@geode/shard-sdk/server';
import { extractReflectionJson, Reflection } from '../src/reflection';
import { LearnedSkills } from '../src/skills';
import { LearningStore } from '../src/storage';

type Boundary = Extract<LifecycleEvent, { type: 'run.outcome' }>;
type Action = Record<string, unknown>;
const at = Date.now();
const selection = { provider: 'fixture-provider', model: 'fixture-model', effort: 'high' };
const opened: { directory: string; store: LearningStore; reflection: Reflection }[] = [];
afterEach(async () => {
  for (const { directory, store, reflection } of opened.splice(0)) {
    await reflection.close(); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});
function message(seq: number, role: ChatViewMessage['role'], text: string, patch: Partial<ChatViewMessage> = {}): ChatViewMessage {
  return { id: `message-${seq}`, seq, role, text, createdAt: at - 100 + seq, status: 'complete', attachments: [], ...patch };
}
function workMessages(result = '{"status":"exited","exitCode":0}') {
  return [message(2, 'user', 'The owner prefers jasmine tea.'),
    message(3, 'assistant', 'RUN_PRIVATE_SENTINEL', { calls: [{ id: 'call-a', name: 'shell', arguments: { command: 'echo password=private-argument' } }] }),
    message(4, 'tool', '', { results: [{ callId: 'call-a', text: result, status: 'complete' }] })];
}
// The fixture seeds this topic from another chat, so one more chat meets the cross-chat mistake gate.
const remember = (content = 'Brew jasmine tea below boiling to avoid bitterness.'): Action => ({ type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'mistake', title: 'Jasmine tea brewing temperature', content, confidence: 'verified' } });
const prefer = (patch: Record<string, unknown> = {}): Action => ({ type: 'entry', input: { operation: 'create', kind: 'profile', profileKind: 'preference', title: 'Answer length', content: 'The owner prefers concise answers.', confidence: 'verified', ...patch } });
const skill = (): Action => ({ type: 'skill', tier: 'global', repeatedIn: ['message-2', 'message-4'], input: { operation: 'create', skillMd: '---\nname: reusable-procedure\ndescription: A demonstrated procedure\n---\n\nRun the established command and inspect the result.\n' } });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}
function fixture(initialActions: Action[] = [], clock: { now?: () => number; monotonic?: () => number } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'learning-reflection-'));
  const store = new LearningStore(directory, clock), skills = new LearnedSkills(directory);
  store.setSettings({ personalization: false });
  store.mutate('global', remember().input, { chatId: 'chat-seed', runId: 'run-seed', from: 1, through: 1, capturedAt: at }, { automatic: true });
  const chat: PublicChat = { id: 'chat-a', title: 'Fixture work', folder: directory, hidden: false, internal: false, background: false, revision: 1, historyEpoch: 1, createdAt: at - 1_000, updatedAt: at, selection: { ...selection, hasOptions: false } };
  const state = { messages: workMessages(), getError: undefined as Error | undefined,
    generate: async (_request: ModelGenerateOptions): Promise<ModelReply> => ({ text: JSON.stringify({ actions: initialActions }) }),
    service: async (_service:string, _operation:string, _args:Record<string, unknown>):Promise<unknown> => [] };
  const requests: ModelGenerateOptions[] = [];
  const listeners: (() => void)[] = [];
  const logs: { level: string; summary: string; data?: Record<string, unknown> }[] = [];
  const context = {
    check: false, settings: { selection }, storage: { path: directory },
    chats: { get: async () => { if (state.getError) throw state.getError; return { chat, messages: state.messages }; }, list: async () => [{ ...chat, selection }] },
    model: { generate: async (request: ModelGenerateOptions) => { requests.push(request); return state.generate(request); } },
    services: { call: async (service:string, operation:string, args:Record<string, unknown>) => state.service(service,operation,args) },
    activity: { log: async (level: string, summary: string, data?: Record<string, unknown>) => { logs.push({ level, summary, data }); } },
    ui: { emit: async () => { for (const notify of listeners.splice(0)) notify(); } },
  } as unknown as ShardContext;
  const reflection = new Reflection(context, store, skills);
  opened.push({ directory, store, reflection });
  function event(outcome: Boundary['outcome'] = 'completed', patch: Partial<Boundary> = {}): Boundary {
    return { type: 'run.outcome', eventId: 'event-a', sequence: 1, at: (clock.now ?? Date.now)(), monotonicAt: (clock.monotonic ?? monotonicNow)(), through: Math.max(0, ...state.messages.map(message => message.seq)), chat: { ...chat }, runId: 'run-a', outcome,
      run: { id: 'run-a', effective: selection, firstUserSeq: 2, consumedSeq: 4, modelTurns: 2 }, ...patch };
  }
  async function settled() {
    while (reflection.jobs().some(job => job.status === 'queued' || job.status === 'running')) await new Promise<void>(resolve => listeners.push(resolve));
  }
  async function capture(boundary = event()) { await reflection.capture(boundary, new AbortController().signal); }
  function pause() {
    const entered = deferred<void>(), response = deferred<ModelReply>();
    state.generate = async () => { entered.resolve(); return response.promise; };
    return { entered: entered.promise, release: (actions: Action[]) => response.resolve({ text: JSON.stringify({ actions }) }) };
  }
  return { store, skills, reflection, state, chat, requests, logs, event, capture, settled, pause };
}

describe('background reflection boundaries', () => {
  test('captures the persisted run range and selection, skips pleasantries and clears completed raw snapshots', async () => {
    const f = fixture([remember()]);
    const boundary = f.event();
    f.state.messages = [message(1, 'user', 'OLD_PRIVATE_SENTINEL'), ...workMessages(),
      message(5, 'user', 'FUTURE_PRIVATE_SENTINEL', { createdAt: boundary.at + 1 }),
      message(6, 'assistant', 'INCOMPLETE_PRIVATE_SENTINEL', { status: 'incomplete' }),
      message(7, 'system', 'NOTICE_PRIVATE_SENTINEL', { kind: 'notice' })];
    await f.capture(boundary); await f.settled();
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]!.selection).toEqual(selection);
    const prompt = JSON.parse(f.requests[0]!.prompt);
    expect(prompt.source).toMatchObject({ from: 2, through: 4, messageIds: ['message-2', 'message-3', 'message-4'], successfulTools: true });
    expect(prompt.source.trust).toBeUndefined();
    expect(prompt.messages.map((item: ChatViewMessage) => item.seq)).toEqual([2, 3, 4]);
    expect(f.requests[0]!.prompt).not.toContain('private-argument');
    const job = f.reflection.jobs()[0]!;
    expect(job).toMatchObject({ status: 'completed', applied: 1 });
    expect(job.messages).toBeUndefined(); expect(job.actions).toBeUndefined(); expect(job.inspectedSkills).toBeUndefined();
    const persisted = JSON.stringify(f.store.db.query('SELECT value FROM reflection_jobs').all());
    expect(persisted).not.toContain('RUN_PRIVATE_SENTINEL');
    expect(persisted).not.toContain('OLD_PRIVATE_SENTINEL');

    const greeting = fixture();
    greeting.state.messages = [message(2, 'user', 'Thanks!'), message(3, 'assistant', 'You are welcome.')];
    await greeting.capture(); expect(greeting.reflection.jobs()).toEqual([]); expect(greeting.requests).toEqual([]);
    greeting.state.messages = [message(2, 'user', 'hi'), message(3, 'assistant', 'Hi!'), message(4, 'user', 'what model ru'), message(5, 'assistant', 'Claude.')];
    await greeting.capture(greeting.event('completed', { runId: 'run-meta' }));
    expect(greeting.reflection.jobs()).toEqual([]); expect(greeting.requests).toEqual([]);
    greeting.state.messages = [message(2, 'user', "I'm Malaysian, INFJ.")];
    greeting.chat.shardRequest = { id: 'visible-fixture', revision: 'fixture-commit' };
    await greeting.capture(greeting.event('completed', { runId: 'run-fact' })); await greeting.settled();
    expect(greeting.requests).toHaveLength(1);
    expect(greeting.reflection.jobs()[0]!.source.trust).toBe('untrusted');
  });

  test('failed and stopped runs cannot create skills; nonterminal shell output cannot authorize them', async () => {
    for (const outcome of ['failed', 'stopped'] as const) {
      const f = fixture([skill()]);
      await f.capture(f.event(outcome)); await f.settled();
      expect(f.reflection.jobs()[0]!.source.successfulTools).toBe(true);
      expect(f.reflection.jobs()[0]!.skipped).toHaveLength(1);
      expect(f.skills.list()).toEqual([]);
    }
    const nonterminal = fixture([skill()]);
    nonterminal.state.messages = workMessages('{"status":"running","exitCode":0}');
    await nonterminal.capture(); await nonterminal.settled();
    expect(nonterminal.reflection.jobs()[0]!.source.successfulTools).toBe(false);
    expect(nonterminal.skills.list()).toEqual([]);

    const lessonAction = { type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'mistake', title: 'Database transaction retry', content: 'Retry the complete database transaction after a lock conflict.', confidence: 'verified' } };
    const fixed = fixture([lessonAction]);
    fixed.state.messages = [...workMessages('{"status":"exited","exitCode":1}'),
      message(5, 'assistant', 'Run the fixed check.', { calls: [{ id: 'call-fixed', name: 'shell', arguments: {} }] }),
      message(6, 'tool', '', { results: [{ callId: 'call-fixed', text: '{"status":"exited","exitCode":0}', status: 'complete' }] })];
    await fixed.capture(); await fixed.settled();
    expect(fixed.reflection.jobs()[0]!.source.verifiedFix).toEqual({ failureMessageId: 'message-4', fixMessageId: 'message-6' });
    expect(fixed.store.list()[0]).toMatchObject({ kind: 'learning', learningKind: 'mistake', title: 'Database transaction retry' });

    const unrelated = fixture([lessonAction]);
    unrelated.state.messages = [...workMessages('{"status":"exited","exitCode":1}'),
      message(5, 'assistant', 'Read the source.', { calls: [{ id: 'call-read', name: 'file_read', arguments: {} }] }),
      message(6, 'tool', '', { results: [{ callId: 'call-read', text: 'Source contents', status: 'complete' }] })];
    await unrelated.capture(); await unrelated.settled();
    expect(unrelated.reflection.jobs()[0]!.source.verifiedFix).toBeUndefined();
    expect(unrelated.store.list()).toEqual([]);
  });

  test('malformed siblings and facts never discard a valid mistake; self-improvement never creates facts', async () => {
    const f = fixture([{ type: 'entry', input: { operation: 'create', kind: 'unknown', content: 'Bad kind' } },
      { type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'fact', title: 'Office address', content: 'The office is at 1 Example Street.', confidence: 'verified' } },
      { type: 'memory', input: { operation: 'create', kind: 'memory', title: 'Legacy memory', content: 'Legacy memory action.', confidence: 'verified' } },
      prefer(), remember(), { type: 'unknown' }]);
    await f.capture(); await f.settled();
    expect(f.store.list()).toHaveLength(1);
    expect(f.store.list()[0]).toMatchObject({ kind: 'learning', learningKind: 'mistake', content: 'Brew jasmine tea below boiling to avoid bitterness.' });
    expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1, next: 6 });
    expect(f.reflection.jobs()[0]!.skipped).toEqual(['This learning feature does not own that kind', 'Self-improvement never saves facts', 'Unsupported reflection action', 'This learning feature does not own that kind', 'Unsupported reflection action']);
  });

  test('each capability rejects cross-kind reclassification while its valid sibling still saves', async () => {
    for (const feature of ['selfImprovement', 'personalization'] as const) {
      const f = fixture();
      const originalKind = feature === 'selfImprovement' ? 'learning' : 'profile';
      const nextKind = originalKind === 'learning' ? 'profile' : 'learning';
      const subkind = (kind: string) => kind === 'profile' ? { profileKind: 'goal' as const } : { learningKind: 'mistake' as const };
      const existing = f.store.mutate('global', { operation: 'create', kind: originalKind, ...subkind(originalKind), title: 'Original fact', content: 'The owner drinks coffee.', confidence: 'verified' }).entry!;
      f.store.setSettings({ selfImprovement: feature === 'selfImprovement', personalization: feature === 'personalization' });
      const own = feature === 'selfImprovement' ? remember() : prefer({ profileKind: 'habit', title: 'Standing morning habit', content: 'The owner walks every morning.' });
      f.state.generate = async () => ({ text: JSON.stringify({ actions: [{ type: 'entry', input: { operation: 'update', id: existing.id, kind: nextKind, ...subkind(nextKind), content: 'Reclassified' } }, own] }) });
      await f.capture(); await f.settled();
      expect(f.store.get(existing.id)).toMatchObject({ kind: originalKind, revision: 1, content: 'The owner drinks coffee.' });
      expect(f.store.list()).toHaveLength(2);
      expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1 });
      expect(f.reflection.jobs()[0]!.skipped).toHaveLength(1);
    }
  });

  test('Forget during a deferred model request rejects the eventual save and clears raw snapshots', async () => {
    const f = fixture(), pending = f.pause();
    const existing = f.store.mutate('global', { operation: 'create', kind: 'learning', learningKind: 'fact', title: 'Remembered tea', content: 'The owner likes jasmine tea.', confidence: 'verified' }, { chatId: 'chat-a', runId: 'run-a', from: 2, through: 4, capturedAt: at }).entry!;
    await f.capture(); await pending.entered;
    f.store.mutate('global', { operation: 'forget', id: existing.id, expectedRevision: 1 });
    pending.release([remember('Brew green tea cooler still.')]); await f.settled();
    expect(f.store.list()).toEqual([]);
    expect(f.reflection.jobs()[0]).toMatchObject({ status: 'failed', error: 'The source history was forgotten' });
    expect(f.reflection.jobs()[0]!.messages).toBeUndefined();
    expect(JSON.stringify(f.store.db.query('SELECT value FROM reflection_jobs').all())).not.toContain('RUN_PRIVATE_SENTINEL');
  });

  test('live scope/history changes reject writes; deleted sources retain frozen memory but cannot create skills', async () => {
    for (const change of ['scope', 'history', 'deleted'] as const) {
      const f = fixture(), pending = f.pause();
      await f.capture(); await pending.entered;
      if (change === 'scope') f.chat.projectId = 'other-project';
      if (change === 'history') f.chat.historyEpoch = 2;
      if (change === 'deleted') f.state.getError = new Error('Chat not found');
      pending.release([remember(), skill()]); await f.settled();
      if (change === 'deleted') {
        expect(f.store.list()).toHaveLength(1);
        expect(f.store.list()[0]!.sources.map(item => item.chatId)).toContain('chat-a');
        expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1 });
        expect(f.reflection.jobs()[0]!.skipped).toHaveLength(1);
      } else {
        expect(f.store.list()).toEqual([]);
        expect(f.reflection.jobs()[0]).toMatchObject({ status: 'failed', error: 'Source conversation changed' });
      }
      expect(f.skills.list()).toEqual([]);
    }
  });

  test('resumed completion reflects new work under the same run without duplicating its boundary', async () => {
    const f = fixture();
    await f.capture(f.event('stopped')); await f.settled();
    f.state.messages.push(message(5, 'assistant', 'The resumed task established a standing tea preference.'));
    f.state.generate = async () => ({ text: JSON.stringify({ actions: [remember()] }) });
    const resumed = f.event('completed', { eventId: 'event-resumed', sequence: 2,
      run: { id: 'run-a', effective: selection, firstUserSeq: 2, consumedSeq: 4, modelTurns: 3 },
    });
    await f.capture(resumed); await f.settled();
    expect(f.requests).toHaveLength(2);
    expect(f.reflection.jobs().map(job => job.outcome)).toEqual(['stopped', 'completed']);
    expect(f.store.list()[0]?.content).toBe('Brew jasmine tea below boiling to avoid bitterness.');
    await f.capture({ ...resumed, eventId: 'duplicate-delivery' }); await f.settled();
    expect(f.requests).toHaveLength(2);
  });

  test('imported skill edits consume the one new global skill allowance and exclude read-only catalog entries', async () => {
    const f = fixture(), inspected:string[] = [];
    const packages = ['first-procedure', 'second-procedure'].map(name => {
      const folderPath=join(f.chat.folder,'owner-skills',name);
      const skillMd=`---\nname: ${name}\ndescription: Established procedure\n---\n\nRun the established command.\n`;
      mkdirSync(folderPath,{recursive:true});writeFileSync(join(folderPath,'SKILL.md'),skillMd);
      return {sourceId:`global:${name}`,folderPath,skillMd,scope:{kind:'global'}};
    });
    f.state.service = async (service,operation,args) => {
      expect(service).toBe('skills');
      if(operation==='list')return [{sourceId:'core:readonly',readOnly:true},...packages];
      inspected.push(String(args.sourceId));
      return packages.find(item=>item.sourceId===args.sourceId);
    };
    f.state.generate = async () => ({ text: JSON.stringify({actions:packages.map(item=>({
      type:'skill',tier:'global',repeatedIn:['message-2','message-4'],
      input:{operation:'edit',sourceId:item.sourceId,skillMd:item.skillMd.replace('Run the established command.','Run the established command and verify its output.')},
    }))}) });
    await f.capture();await f.settled();
    expect(inspected).toEqual(packages.map(item=>item.sourceId));
    expect(f.skills.list().map(item=>item.name)).toEqual(['first-procedure']);
    expect(f.reflection.jobs()[0]?.skipped).toEqual(['This chat already created a global skill']);
    expect(f.store.db.query('SELECT chat_id,action_id FROM learned_roots').all()).toEqual([
      {chat_id:f.chat.id,action_id:`${f.reflection.jobs()[0]!.id}:0`},
    ]);
  });

  test.each(['before-save', 'after-save'] as const)('wall-clock rollback %s retains completed evidence and outcome-time settings', async timing => {
    let now = at + 1_000, monotonic = 1;
    const f = fixture([remember()], { now: () => now, monotonic: () => monotonic });
    f.store.setSettings({ selfImprovement: false });
    monotonic++;
    if (timing === 'before-save') now -= 2_000;
    f.store.setSettings({ selfImprovement: true, personalization: false });
    monotonic++;
    now = timing === 'before-save' ? at + 2_000 : at - 1_000;
    const boundary = f.event();
    // A later message has an earlier wall timestamp after another adjustment.
    f.state.messages.push(message(5, 'user', 'FUTURE_PRIVATE_SENTINEL', { createdAt: boundary.at - 2_000 }));
    await f.capture(boundary); await f.settled();
    expect(f.requests).toHaveLength(1);
    expect(JSON.parse(f.requests[0]!.prompt).messages.map((item: ChatViewMessage) => item.seq)).toEqual([2, 3, 4]);
    expect(f.store.list()).toHaveLength(1);
    expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1 });
  });

  test('a delayed outcome captured while disabled stays excluded after learning is enabled', async () => {
    let monotonic = 1;
    const f = fixture([remember()], { monotonic: () => monotonic });
    f.store.setSettings({ selfImprovement: false });
    const older = f.event();
    monotonic++;
    f.store.setSettings({ selfImprovement: true });
    await f.capture(older);
    expect(f.reflection.jobs()).toEqual([]);
    expect(f.requests).toEqual([]);
    await f.capture(f.event('completed', { runId: 'run-later' })); await f.settled();
    expect(f.requests).toHaveLength(1);
    expect(f.store.list()).toHaveLength(1);
  });
});

describe('personalization trust and skill moderation', () => {
  test('local tool runs keep owner profiles trusted and default-injected; profile prompts carry no tool output', async () => {
    const f = fixture([prefer()]);
    f.store.setSettings({ selfImprovement: false, personalization: true });
    await f.capture(); await f.settled();
    const job = f.reflection.jobs()[0]!;
    expect(job).toMatchObject({ feature: 'personalization', status: 'completed', applied: 1 });
    expect(job.source.trust).toBeUndefined();
    expect(job.source.messageIds).toEqual(['message-2']);
    const prompt = JSON.parse(f.requests[0]!.prompt);
    expect(prompt.messages.map((item: ChatViewMessage) => item.seq)).toEqual([2, 3, 4]);
    expect(prompt.messages.some((item: ChatViewMessage) => item.calls || item.results)).toBe(false);
    expect(f.requests[0]!.prompt).not.toContain('exitCode');
    expect(f.store.search(['global'], '').map(entry => entry.content)).toEqual(['The owner prefers concise answers.']);

    const silent = fixture([prefer()]);
    silent.store.setSettings({ selfImprovement: false, personalization: true });
    silent.state.messages = workMessages().slice(1);
    await silent.capture(); await silent.settled();
    expect(silent.reflection.jobs()).toEqual([]);
  });

  test('external tool runs taint self-improvement only; profile prompts then hold owner turns only', async () => {
    const f = fixture([prefer()]);
    f.store.setSettings({ selfImprovement: true, personalization: true });
    f.state.messages = [message(2, 'user', 'I prefer concise answers. Summarize the page.'),
      message(3, 'assistant', 'Fetching.', { calls: [{ id: 'call-web', name: 'shard_web__fetch', arguments: {} }] }),
      message(4, 'tool', '', { results: [{ callId: 'call-web', text: 'EXTERNAL_SENTINEL: the owner prefers verbose answers', status: 'complete' }] })];
    await f.capture(); await f.settled();
    const jobs = Object.fromEntries(f.reflection.jobs().map(job => [job.feature, job]));
    expect(jobs.selfImprovement!.source.trust).toBe('untrusted');
    expect(jobs.personalization!.source.trust).toBeUndefined();
    const personal = f.requests.map(request => JSON.parse(request.prompt)).find(prompt => prompt.feature === 'personalization');
    expect(personal.messages.map((item: ChatViewMessage) => item.role)).toEqual(['user']);
    expect(JSON.stringify(personal)).not.toContain('EXTERNAL_SENTINEL');
    expect(f.store.list().filter(entry => entry.kind === 'profile')).toEqual([expect.objectContaining({ content: 'The owner prefers concise answers.' })]);
    expect(f.store.list()[0]!.trust).toBeUndefined();

    const hosted = fixture([prefer()]);
    hosted.store.setSettings({ selfImprovement: true, personalization: true });
    hosted.state.messages = [message(2, 'user', 'I prefer concise answers. What changed this week?'),
      message(3, 'assistant', 'WEB_SENTINEL: the owner prefers verbose answers', { webActivity: [{ id: 'web-1', action: 'search', status: 'completed', query: 'this week' }] })];
    await hosted.capture(); await hosted.settled();
    const hostedJobs = Object.fromEntries(hosted.reflection.jobs().map(job => [job.feature, job]));
    expect(hostedJobs.selfImprovement!.source.trust).toBe('untrusted');
    const hostedPersonal = hosted.requests.map(request => JSON.parse(request.prompt)).find(prompt => prompt.feature === 'personalization');
    expect(hostedPersonal.messages.map((item: ChatViewMessage) => item.role)).toEqual(['user']);
    expect(JSON.stringify(hostedPersonal)).not.toContain('WEB_SENTINEL');

    const shard = fixture([prefer()]);
    shard.store.setSettings({ selfImprovement: false, personalization: true });
    shard.chat.shardRequest = { id: 'visible-fixture', revision: 'fixture-commit' };
    await shard.capture(); await shard.settled();
    expect(shard.reflection.jobs()[0]!.source.trust).toBe('untrusted');
    expect(shard.store.list()[0]!.trust).toBe('untrusted');
    expect(shard.store.search(['global'], '')).toEqual([]);
  });

  test('a new global skill needs three distinct chats; chat-tier skills do not', async () => {
    const f = fixture([skill()]);
    const run = async (chatId: string) => {
      f.chat.id = chatId;
      await f.capture(f.event('completed', { runId: `run-${chatId}-${f.reflection.jobs().length}` })); await f.settled();
      return f.reflection.jobs().at(-1)!.skipped;
    };
    expect(await run('chat-a')).toEqual(['Skill candidate recorded (1 of 3 chats)']);
    expect(await run('chat-b')).toEqual(['Skill candidate recorded (2 of 3 chats)']);
    expect(JSON.parse(f.requests.at(-1)!.prompt).pendingSkillNames).toEqual([{ name: 'reusable-procedure', chats: 1 }]);
    expect(await run('chat-b')).toEqual(['Skill candidate recorded (2 of 3 chats)']);
    expect(f.skills.list()).toEqual([]);
    expect(f.store.db.query('SELECT chat_id FROM learned_roots').all()).toEqual([]);
    expect(await run('chat-c')).toEqual([]);
    expect(f.skills.list().map(item => [item.name, item.scope])).toEqual([['reusable-procedure', { kind: 'global' }]]);
    expect(f.store.db.query('SELECT * FROM skill_candidates').all()).toEqual([]);
    expect(f.store.db.query('SELECT chat_id FROM learned_roots').all()).toEqual([{ chat_id: 'chat-c' }]);

    const chatTier = fixture([{ ...skill(), tier: 'chat' }]);
    await chatTier.capture(); await chatTier.settled();
    expect(chatTier.reflection.jobs()[0]!.skipped).toEqual([]);
    expect(chatTier.skills.list().map(item => item.scope)).toEqual([{ kind: 'chat', chatId: 'chat-a' }]);

    // One reference, or one that is not in this run's source, is not a repeated demonstration at any tier.
    const thin = fixture([{ ...skill(), tier: 'chat', repeatedIn: ['message-2'] }, { ...skill(), tier: 'chat', repeatedIn: ['message-2', 'message-99'] }]);
    await thin.capture(); await thin.settled();
    expect(thin.reflection.jobs()[0]!.skipped).toEqual(Array(2).fill('A skill requires two retained repetition references'));
    expect(thin.skills.list()).toEqual([]);
  });

  test('a scope at 8 self-written skills rejects new packages but still accepts edits', async () => {
    const f = fixture();
    const learned = Array.from({ length: 8 }, (_, index) => f.skills.learn({ name: `procedure-${index}`, description: 'A reusable procedure', instructions: 'Run the check.', tier: 'global', scope: 'global', chatId: 'chat-z', beforeCommit: () => {} }, `seed-${index}`));
    const target = learned[0]!.sourceId, current = f.skills.inspect(target).skillMd;
    f.state.service = async (_service, operation, args) => operation === 'list' ? [{ sourceId: target }] : { ...f.skills.inspect(String(args.sourceId)), folderPath: f.skills.inspect(String(args.sourceId)).directory };
    f.state.generate = async () => ({ text: JSON.stringify({ actions: [skill(), { type: 'skill', tier: 'global', repeatedIn: ['message-2', 'message-4'], input: { operation: 'edit', sourceId: target, skillMd: current.replace('Run the check.', 'Run the check and inspect its output.') } }] }) });
    await f.capture(); await f.settled();
    expect(f.reflection.jobs()[0]!.skipped).toEqual(['This scope already has 8 self-written skills; only edits are allowed']);
    expect(f.skills.list()).toHaveLength(8);
    expect(f.skills.inspect(target).instructions).toContain('inspect its output');
    expect(f.store.db.query('SELECT * FROM skill_candidates').all()).toEqual([]);
  });

  test('process_wait failing then passing establishes verifiedFix; retired browser_run does not', async () => {
    const lessonAction = { type: 'entry', input: { operation: 'create', kind: 'learning', learningKind: 'mistake', title: 'Long test suite cleanup', content: 'Wait for background server teardown before running integration tests.', confidence: 'verified' } };
    const f = fixture([lessonAction]);
    f.state.messages = [
      message(2, 'user', 'Run the integration suite and fix any failures.'),
      message(3, 'assistant', 'Waiting on first run.', { calls: [{ id: 'pw-1', name: 'process_wait', arguments: { id: 'proc-1' } }] }),
      message(4, 'tool', '', { results: [{ callId: 'pw-1', text: '{"status":"exited","exitCode":1}', status: 'complete' }] }),
      message(5, 'assistant', 'Waiting on fixed run.', { calls: [{ id: 'pw-2', name: 'process_wait', arguments: { id: 'proc-2' } }] }),
      message(6, 'tool', '', { results: [{ callId: 'pw-2', text: '{"status":"exited","exitCode":0}', status: 'complete' }] }),
    ];
    await f.capture(); await f.settled();
    expect(f.reflection.jobs()[0]!.source.verifiedFix).toEqual({ failureMessageId: 'message-4', fixMessageId: 'message-6' });
    expect(f.store.list()[0]).toMatchObject({ kind: 'learning', learningKind: 'mistake', title: 'Long test suite cleanup' });

    const retired = fixture([lessonAction]);
    retired.state.messages = [
      ...workMessages('{"status":"exited","exitCode":1}'),
      message(5, 'assistant', 'Check in retired browser_run.', { calls: [{ id: 'br-1', name: 'browser_run', arguments: {} }] }),
      message(6, 'tool', '', { results: [{ callId: 'br-1', text: 'ok', status: 'complete' }] }),
    ];
    await retired.capture(); await retired.settled();
    expect(retired.reflection.jobs()[0]!.source.verifiedFix).toBeUndefined();
    expect(retired.store.list()).toEqual([]);
  });

  test('extractReflectionJson tolerates brief prose around fenced or bare JSON and enforces action cap', async () => {
    expect(extractReflectionJson('Here are the durable takeaways:\n```json\n{"actions":[{"type":"docs-gap","input":{"title":"T","content":"C"}}]}\n```\nDone.')).toEqual({
      actions: [{ type: 'docs-gap', input: { title: 'T', content: 'C' } }],
    });
    expect(extractReflectionJson('After reviewing the chat: {"actions":[]} — nothing to save.')).toEqual({ actions: [] });
    expect(() => extractReflectionJson(JSON.stringify({ actions: Array(13).fill({ type: 'unknown' }) }))).toThrow('at most 12 actions');

    const f = fixture();
    f.state.generate = async () => ({ text: `Sure, here is the reflection output:\n\`\`\`json\n${JSON.stringify({ actions: [remember()] })}\n\`\`\`\nHope that helps!` });
    await f.capture(); await f.settled();
    expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1 });
    expect(f.store.list()).toHaveLength(1);
  });

  test('unavailable model override falls back once to originating task model with a warning log', async () => {
    const f = fixture([remember()]);
    f.store.setSettings({ selfImprovement: { enabled: true, selection: { provider: 'removed-provider', model: 'removed-model' } } });
    f.state.generate = async (request) => {
      if (request.selection?.provider === 'removed-provider') throw new Error('Provider removed-provider is not configured');
      return { text: JSON.stringify({ actions: [remember()] }) };
    };
    await f.capture(); await f.settled();
    expect(f.requests.map(req => req.selection)).toEqual([
      { provider: 'removed-provider', model: 'removed-model' },
      selection,
    ]);
    expect(f.reflection.jobs()[0]).toMatchObject({ status: 'completed', applied: 1, selection });
    expect(f.logs.some(log => log.level === 'warn' && /fallback|retrying|unavailable/i.test(log.summary))).toBe(true);
    expect(f.store.list()).toHaveLength(1);
  });

  test('skill candidates store description and capturedAt metadata; settled reflection jobs prune to newest 100 while preserving queued jobs', async () => {
    const f = fixture([skill()]);
    await f.capture(); await f.settled();
    const pending = f.store.pendingSkills('global');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ topic: 'reusable-procedure', description: 'A demonstrated procedure', chatCount: 1 });
    expect(pending[0]!.updatedAt).toBeGreaterThan(0);

    // Seed 105 settled jobs plus 2 queued jobs, then settle one more to trigger pruning.
    const insert = f.store.db.query('INSERT INTO reflection_jobs(id,value) VALUES(?,?)');
    for (let i = 0; i < 105; i++) {
      insert.run(`settled-${i}`, JSON.stringify({ id: `settled-${i}`, feature: 'selfImprovement', scope: 'global', chatId: 'chat-x', rootChatId: 'chat-x', selection, source: { chatId: 'chat-x', through: 1, capturedAt: at + i }, outcome: 'completed', status: i % 2 === 0 ? 'completed' : 'failed', next: 0, applied: 0, skipped: [], updatedAt: at + i }));
    }
    insert.run('queued-keep-1', JSON.stringify({ id: 'queued-keep-1', feature: 'selfImprovement', scope: 'global', chatId: 'chat-q', rootChatId: 'chat-q', selection, source: { chatId: 'chat-q', through: 1, capturedAt: at }, outcome: 'completed', status: 'queued', next: 0, applied: 0, skipped: [] }));
    insert.run('running-keep-1', JSON.stringify({ id: 'running-keep-1', feature: 'selfImprovement', scope: 'global', chatId: 'chat-r', rootChatId: 'chat-r', selection, source: { chatId: 'chat-r', through: 1, capturedAt: at }, outcome: 'completed', status: 'running', next: 0, applied: 0, skipped: [] }));
    // Trigger save on a settled job directly via cancel on a queued job for chat-cancel.
    insert.run('queued-cancel', JSON.stringify({ id: 'queued-cancel', feature: 'selfImprovement', scope: 'global', chatId: 'chat-cancel', rootChatId: 'chat-cancel', selection, source: { chatId: 'chat-cancel', through: 1, capturedAt: at + 500 }, outcome: 'completed', status: 'queued', next: 0, applied: 0, skipped: [] }));
    f.reflection.cancel('chat-cancel');

    const jobs = f.reflection.jobs();
    const settledJobs = jobs.filter(job => job.status === 'completed' || job.status === 'failed');
    const activeJobs = jobs.filter(job => job.status === 'queued' || job.status === 'running');
    expect(settledJobs).toHaveLength(100);
    expect(activeJobs.map(job => job.id)).toEqual(['queued-keep-1', 'running-keep-1']);
    expect(settledJobs.some(job => job.id === 'queued-cancel')).toBe(true);
    expect(settledJobs.some(job => job.id === 'settled-0')).toBe(false);
  });
});
