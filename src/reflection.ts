import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatViewMessage, LifecycleEvent, ModelReply, Selection, ShardContext } from '@geode/shard-sdk/server';
import type { LearningStore } from './storage';
import type { Source, MutationInput } from './types';
import type { LearnedSkills } from './skills';
import { excluded, externalMessage, onlyPleasantries, redact, reflectionGuidance, scopeOf, sourceTarget } from './policy';

type Boundary = Extract<LifecycleEvent, {type:'run.outcome'|'compaction.committed'}>;
type Feature = 'selfImprovement'|'personalization';
interface Job {
  id:string; feature:Feature; scope:string; chatId:string; rootChatId:string; historyEpoch?:number;
  selection:Selection; fallbackSelection?:Selection; source:Source; outcome:string; status:'queued'|'running'|'completed'|'failed';
  messages?:ChatViewMessage[]; inspectedSkills?:{sourceId:string;skillMd:string;directory?:string;scope?:import('@geode/shard-sdk/server').ShardSkill['scope']}[];
  actions?:Record<string, any>[]; next:number; applied:number; skipped:string[]; error?:string;
  createdAt?:number; updatedAt?:number;
}
const MAX_SETTLED_JOBS = 100;
const exitToolPattern = /(?:^|__)(?:shell|process|process_wait)$/;
const verifyToolPattern = /(?:^|__)(?:shell|process|process_wait|module_check|module_ui_check)$/;
const unavailableSelectionPattern = /\b(?:unavailab\w*|unconfigur\w*|not configured|not found|unknown (?:provider|model)|no (?:api )?key|missing (?:api )?key|invalid model|model .* does not exist|provider .* (?:disabled|missing|unknown|unavailable|not configured))\b/i;

function isUnavailableSelectionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return unavailableSelectionPattern.test(message);
}

function sameSelection(a: Selection, b: Selection): boolean {
  return a.provider === b.provider && a.model === b.model && (a.effort ?? '') === (b.effort ?? '');
}

/** Extract and validate `{ actions: [...] }` even when a model wraps JSON in brief prose or a fenced block. */
export function extractReflectionJson(raw: string): { actions: Record<string, any>[] } {
  const trimmed = raw.trim();
  if (!trimmed || /^No changes needed\.?$/i.test(trimmed)) return { actions: [] };

  const validate = (parsed: unknown): { actions: Record<string, any>[] } | undefined => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const obj = parsed as { actions?: unknown };
    if (!Array.isArray(obj.actions)) return undefined;
    if (obj.actions.length > 12) throw new Error('Reflection must return at most 12 actions');
    return { actions: obj.actions as Record<string, any>[] };
  };

  const tryParse = (candidate: string): { actions: Record<string, any>[] } | undefined => {
    try { return validate(JSON.parse(candidate)); }
    catch (error) {
      if (error instanceof Error && error.message === 'Reflection must return at most 12 actions') throw error;
      return undefined;
    }
  };

  const unfenced = trimmed.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const direct = tryParse(unfenced);
  if (direct) return direct;

  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const inside = match[1]?.trim();
    if (!inside) continue;
    const found = tryParse(inside);
    if (found) return found;
  }

  for (let start = trimmed.indexOf('{'); start !== -1; start = trimmed.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < trimmed.length; i++) {
      const ch = trimmed[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const found = tryParse(trimmed.slice(start, i + 1));
          if (found) return found;
          break;
        }
      }
    }
  }

  throw new Error('Reflection must return at most 12 actions');
}

function extractSkillDescription(input: Record<string, any> | undefined): string | undefined {
  const skillMd = typeof input?.skillMd === 'string' ? input.skillMd : undefined;
  if (skillMd) {
    const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(skillMd);
    if (match) {
      try {
        const parsed = Bun.YAML.parse(match[1]!) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object' && typeof parsed.description === 'string' && parsed.description.trim()) {
          return redact(parsed.description.trim()).slice(0, 300);
        }
      } catch {
        const line = /^description:[ \t]*["']?([^"'\r\n]+)/m.exec(match[1]!)?.[1]?.trim();
        if (line) return redact(line).slice(0, 300);
      }
    }
  }
  if (typeof input?.description === 'string' && input.description.trim()) {
    return redact(input.description.trim()).slice(0, 300);
  }
  return undefined;
}
export async function transcript(context:ShardContext, chatId:string, signal?:AbortSignal, from=0) {
  let page=await context.chats.get(chatId,{limit:200},signal);
  const chat=page.chat, messages=[...page.messages];
  while(page.nextBefore !== undefined && page.nextBefore>from) {
    page=await context.chats.get(chatId,{limit:200,before:page.nextBefore},signal); messages.unshift(...page.messages);
  }
  return {chat,messages:messages.filter(message=>message.seq>=from)};
}
function successfulCalls(messages:ChatViewMessage[]) {
  const calls=new Map(messages.flatMap(message=>(message.calls??[]).map(call=>[call.id,call] as const)));
  return messages.flatMap(message=>(message.results??[]).filter(result=>{
    const call=calls.get(result.callId); if(!call || result.error || result.status==='pending' || result.status==='progress') return false;
    if(exitToolPattern.test(call.name)) {
      try { const outcome=JSON.parse(result.text); return outcome.status==='exited'&&outcome.exitCode===0; } catch { return false; }
    }
    return true;
  }));
}
export class Reflection {
  private lifetime=new AbortController();
  private running=false;
  private work?:Promise<void>;
  private disposed=false;
  private controllers=new Map<string,AbortController>();
  constructor(private context:ShardContext, private store:LearningStore, private skills:LearnedSkills) {
    store.db.exec('CREATE TABLE IF NOT EXISTS reflection_jobs (id TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS learned_roots (chat_id TEXT PRIMARY KEY, action_id TEXT NOT NULL)');
  }
  jobs() { return (this.store.db.query('SELECT value FROM reflection_jobs ORDER BY rowid').all() as {value:string}[]).map(row=>JSON.parse(row.value) as Job); }
  private save(job:Job) {
    const now=Date.now();
    const record:Job={...job,createdAt:job.createdAt??now,updatedAt:now};
    this.store.db.query('INSERT INTO reflection_jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(record.id,JSON.stringify(record,(_key,value)=>typeof value==='string'?redact(value):value));
    if(record.status==='completed'||record.status==='failed') {
      this.store.db.query(`DELETE FROM reflection_jobs WHERE json_extract(value,'$.status') IN ('completed','failed') AND rowid NOT IN (SELECT rowid FROM reflection_jobs WHERE json_extract(value,'$.status') IN ('completed','failed') ORDER BY COALESCE(json_extract(value,'$.updatedAt'),rowid) DESC, rowid DESC LIMIT ?)`).run(MAX_SETTLED_JOBS);
    }
  }
  start() { this.kick(); }
  cancel(chatId:string) {
    this.controllers.get(chatId)?.abort(new Error('Learning stopped'));
    for(const job of this.jobs().filter(job=>job.chatId===chatId&&job.status==='queued')) {
      job.status='failed';job.error='Learning stopped';delete job.messages;delete job.inspectedSkills;this.save(job);
    }
  }
  async capture(event:Boundary, signal:AbortSignal) {
    if(excluded(event.chat) || this.context.check) return;
    const capturedSettings=this.store.settingsAt(event.monotonicAt);
    if(!capturedSettings.selfImprovement.enabled&&!capturedSettings.personalization.enabled)return;
    if(event.type==='run.outcome' && !event.run.modelTurns) return;
    const scope=scopeOf(event.chat), from=event.type==='run.outcome'?event.run.firstUserSeq??0:0;
    const page=await transcript(this.context,event.chat.id,signal,from);
    const selected=event.type==='compaction.committed'?new Set(event.messageIds):undefined;
    const messages=page.messages.filter(message=>message.seq<=event.through && message.seq>this.store.suppression(scope,event.chat.id)
      && (selected?selected.has(message.id):true) && message.status==='complete' && !message.kind);
    if(!messages.length || onlyPleasantries(messages)) return;
    const through=Math.max(...messages.map(message=>message.seq)); this.store.observe(scope,event.chat.id,through);
    const success=successfulCalls(messages);
    const calls=new Map(messages.flatMap(message=>(message.calls??[]).map(call=>[call.id,call] as const)));
    const failure=messages.find(message=>message.results?.some(result=>{
      if(result.error)return true;
      if(!exitToolPattern.test(calls.get(result.callId)?.name??''))return false;
      try {const outcome=JSON.parse(result.text);return outcome.status==='exited'&&typeof outcome.exitCode==='number'&&outcome.exitCode!==0;}catch{return false;}
    }));
    const fix=failure&&messages.find(message=>message.seq>failure.seq&&message.results?.some(result=>success.includes(result)&&verifyToolPattern.test(calls.get(result.callId)?.name??'')));
    const shardChat=!!(event.chat.createdByModule || event.chat.shardRequest || page.chat.shardRequest), external=messages.some(externalMessage);
    const source:Source={chatId:event.chat.id,sourceTarget:sourceTarget(event.chat),chatTitle:event.chat.title,runId:event.runId,messageIds:messages.map(message=>message.id),from:Math.min(...messages.map(message=>message.seq)),through,capturedAt:event.at,
      trust:shardChat || external?'untrusted':undefined,
      successfulTools:success.length>0,verifiedFix:failure&&fix?{failureMessageId:failure.id,fixMessageId:fix.id}:undefined,outcome:event.type==='run.outcome'?event.outcome:'checkpoint'};
    // Profiles are grounded in owner turns only, so local tool runs cannot taint them and tool output never reaches their prompt.
    const users=messages.filter(message=>message.role==='user');
    const personal:Source={...source,messageIds:users.map(message=>message.id),trust:shardChat?'untrusted':undefined};
    const selection=event.run?.effective??await this.selection(event.chat.id);
    // Bound provider context after computing source gates over the complete permitted range.
    const bound=(list:ChatViewMessage[],tools:boolean)=>{
      const bounded:ChatViewMessage[]=[]; let remaining=60_000;
      for(const message of [...list].reverse()) {
        const value={...message,text:message.text.slice(0,4_000),reasoning:undefined,calls:tools?message.calls?.map(call=>({...call,arguments:{}})):undefined,results:tools?message.results?.map(result=>({...result,text:result.text.slice(0,2_000)})):undefined};
        const encoded=JSON.stringify(value,(_key,item)=>typeof item==='string'?redact(item):item); if(encoded.length>remaining) break;
        bounded.unshift(JSON.parse(encoded)); remaining-=encoded.length;
      }
      return bounded;
    };
    for(const feature of ['selfImprovement','personalization'] as const) {
      const settings=capturedSettings[feature]; if(!settings.enabled || feature==='personalization'&&!users.length) continue;
      const boundary=event.type==='compaction.committed'?`checkpoint:${event.through}`:`${event.outcome}:${through}:${event.run.modelTurns??0}`;
      const id=`${event.runId}:${boundary}:${feature}`;
      if(this.store.db.query('SELECT 1 FROM reflection_jobs WHERE id=?').get(id)) continue;
      const override=settings.selection;
      const job:Job={id,feature,scope,chatId:event.chat.id,rootChatId:event.chat.worker?.rootChatId??event.chat.id,historyEpoch:page.chat.historyEpoch,
        selection:(override??selection) as Selection,...(override?{fallbackSelection:selection as Selection}:{}),source:feature==='personalization'?personal:source,outcome:source.outcome!,status:'queued',
        messages:feature==='personalization'?bound(external?users:messages,false):bound(messages,true),next:0,applied:0,skipped:[],createdAt:Date.now(),updatedAt:Date.now()};
      this.save(job);
    }
    this.kick();
  }
  private async selection(id:string):Promise<Selection> {
    const chat=(await this.context.chats.list(this.lifetime.signal)).find(chat=>chat.id===id);
    return chat?.selection ?? this.context.settings.selection as Selection;
  }
  private kick() {
    if(this.running || this.disposed) return; this.running=true;
    this.work=this.drain().finally(()=>{this.running=false;if(!this.disposed&&this.jobs().some(job=>job.status==='queued'))this.kick();});
  }
  private async drain() {
    while(!this.lifetime.signal.aborted) {
      const job=this.jobs().find(job=>job.status==='queued'||job.status==='running'); if(!job) break;
      const controller=new AbortController(); this.controllers.set(job.chatId,controller);
      try { await this.run(job,AbortSignal.any([this.lifetime.signal,controller.signal])); }
      catch(error) {
        if(this.lifetime.signal.aborted) break;
        job.status='failed'; job.error=redact(error instanceof Error?error.message:String(error)).slice(0,500);
        delete job.messages; delete job.inspectedSkills; delete job.fallbackSelection; this.save(job);
        await this.context.activity.log('warn','Learning reflection failed',{jobId:job.id,error:job.error}).catch(()=>{});
      }
      this.controllers.delete(job.chatId);
      await this.context.ui.emit('changed').catch(()=>{});
    }
  }
  private guard(job:Job) {
    this.lifetime.signal.throwIfAborted(); this.controllers.get(job.chatId)?.signal.throwIfAborted();
    if(!this.store.settings()[job.feature].enabled) throw new Error('Learning was disabled before the change was saved');
    if(this.store.suppression(job.scope,job.chatId)>= (job.source.from??job.source.through)) throw new Error('The source history was forgotten');
  }
  private async run(job:Job,signal:AbortSignal) {
    this.guard(job); job.status='running'; this.save(job);
    if(!job.actions) {
      job.inspectedSkills=[];
      try {
        const catalog=await this.context.services.call<{sourceId:string;readOnly?:boolean;manualOnly?:boolean}[]>('skills','list',{chatId:job.chatId},signal);
        for(const summary of catalog.filter(skill=>!skill.readOnly&&!skill.manualOnly).slice(0,3)) {
          try {
            const inspected=await this.context.services.call<{sourceId:string;skillMd:string;folderPath:string;scope:import('@geode/shard-sdk/server').ShardSkill['scope']}>('skills','inspect',{chatId:job.chatId,sourceId:summary.sourceId},signal);
            if(inspected.skillMd.length<=7_000)job.inspectedSkills.push({sourceId:inspected.sourceId,skillMd:redact(inspected.skillMd),directory:inspected.folderPath,scope:inspected.scope});
          } catch { /* An unavailable package cannot discard otherwise useful memories. */ }
        }
      } catch { /* Reflection can still learn scoped facts when package inspection is unavailable. */ }
      const prompt=redact(JSON.stringify({feature:job.feature,outcome:job.outcome,source:job.source,
        existingKnowledge:this.store.list(job.scope).slice(0,80),pendingLearningTopics:this.store.pendingLearnings(job.scope),
        // Without the pending names a model cannot keep one skill name across the three chats the gate needs.
        pendingSkillNames:this.store.db.query('SELECT topic AS name,COUNT(*) AS chats FROM skill_candidates WHERE scope=? GROUP BY topic').all(job.scope),inspectedSkills:job.inspectedSkills,messages:job.messages}));
      let reply:ModelReply;
      try {
        reply=await this.context.model.generate({system:reflectionGuidance,prompt:prompt.slice(0,180_000),selection:job.selection},signal);
      } catch(error) {
        if(signal.aborted||!isUnavailableSelectionError(error))throw error;
        const fallback=job.fallbackSelection??(this.store.settings()[job.feature].selection?await this.selection(job.chatId).catch(()=>undefined):undefined);
        if(!fallback||sameSelection(fallback,job.selection))throw error;
        await this.context.activity.log('warn','Learning reflection model override unavailable; retrying with task model',{jobId:job.id,failedSelection:{provider:job.selection.provider,model:job.selection.model},fallbackSelection:{provider:fallback.provider,model:fallback.model},error:redact(error instanceof Error?error.message:String(error)).slice(0,300)}).catch(()=>{});
        job.selection=fallback; delete job.fallbackSelection; this.save(job);
        reply=await this.context.model.generate({system:reflectionGuidance,prompt:prompt.slice(0,180_000),selection:fallback},signal);
      }
      if(reply.truncated) throw new Error('Reflection response was truncated');
      const value=extractReflectionJson(reply.text);
      job.actions=value.actions; this.save(job);
    }
    this.guard(job);
    for(;job.next<job.actions!.length;job.next++) {
      let sourceAvailable=true;
      try {
        const {chat}=await this.context.chats.get(job.chatId,signal);
        if(scopeOf(chat)!==job.scope || chat.historyEpoch!==job.historyEpoch || chat.deleting) throw new Error('Source conversation changed');
      } catch(error) { if(!/not found|unavailable/i.test(String(error))) throw error; sourceAvailable=false; }
      this.guard(job);
      const action=job.actions![job.next], actionId=`${job.id}:${job.next}`;
      try {
        if(!action || typeof action!=='object') throw new Error('Invalid reflection action');
        if(action.type==='entry') {
          const input=action.input as MutationInput;
          if(!input || !['create','update'].includes(input.operation)) throw new Error('Automatic changes only create or update');
          const existing=input.id?this.store.get(input.id,job.scope):undefined, kind=existing?.kind??input.kind??(input.operation==='create'?'learning':undefined);
          const owned=job.feature==='personalization'?'profile':'learning';
          if(input.kind && input.kind!==owned || kind!==owned) throw new Error('This learning feature does not own that kind');
          if(kind==='learning' && (input.learningKind??existing?.learningKind??'mistake')!=='mistake') throw new Error('Self-improvement never saves facts');
          if(/\b(?:progress|status) (?:report|update|so far)\b|\bwaiting for the owner\b|\bnot yet kept\b/i.test(input.content??'')) throw new Error('Task progress is not durable knowledge');
          if(kind==='learning' && /\b(?:geode|shards?|module_[a-z_]+|call_tool)\b/i.test(`${input.title} ${input.content}`)) {
            await this.context.services.call('docs-gaps','report',{chatId:job.chatId,title:input.title,content:input.content},signal);
          } else {
            const result=this.store.mutate(job.scope,{...input,actionId},job.source,{automatic:true});
            if(result.status==='applied') { job.applied++; if(Array.isArray(action.supersedes)&&result.entry) this.store.retire(job.scope,action.supersedes.filter((id:unknown)=>typeof id==='string'&&id!==result.entry!.id),result.entry.kind,job.source); }
          }
        } else if(action.type==='docs-gap' && job.feature==='selfImprovement') {
          await this.context.services.call('docs-gaps','report',{chatId:job.chatId,title:action.input?.title,content:action.input?.content},signal);
        } else if(action.type==='skill' && job.feature==='selfImprovement') {
          if(!sourceAvailable)throw new Error('Skills require an available source conversation');
          if(!job.source.successfulTools || !['completed','checkpoint'].includes(job.outcome)) throw new Error('Skills require successful source-run tools and a successful outcome');
          const repeats=new Set(Array.isArray(action.repeatedIn)?action.repeatedIn:[]);
          if(repeats.size<2 || [...repeats].some(id=>!job.source.messageIds?.includes(id))) throw new Error('A skill requires two retained repetition references');
          if(!['chat','global'].includes(action.tier) || action.tier==='global' && job.outcome!=='completed') throw new Error('Checkpoints may only write chat skills');
          const inspected=job.inspectedSkills?.find(skill=>skill.sourceId===action.input?.sourceId);
          const importFrom=inspected?.directory&&inspected.scope&&!inspected.sourceId.startsWith('shard:learning:')?{directory:inspected.directory,scope:inspected.scope,skillMd:readFileSync(join(inspected.directory,'SKILL.md'),'utf8')}:undefined;
          const creating=action.input?.operation!=='edit'||!!importFrom||job.scope!=='global'&&inspected?.scope?.kind==='global';
          const prior=this.store.db.query('SELECT action_id FROM learned_roots WHERE chat_id=?').get(job.rootChatId) as {action_id:string}|null;
          const replay=prior?.action_id===actionId;
          if(creating&&action.tier==='global'&&prior&&!replay)throw new Error('This chat already created a global skill');
          const topic=String(/^name:[ \t]*["']?([^"'\r\n]+)/m.exec(action.input?.skillMd??'')?.[1]??action.input?.name??'').trim().toLowerCase();
          if(creating&&action.tier==='global'&&!replay) {
            const scope=job.scope==='global'?{kind:'global'}:{kind:'project',projectId:job.scope.slice(8)};
            if(this.skills.list().filter(skill=>JSON.stringify(skill.scope)===JSON.stringify(scope)).length>=8) throw new Error('This scope already has 8 self-written skills; only edits are allowed');
            if(action.input?.operation!=='edit') {
              if(!topic) throw new Error('A new skill needs a name');
              const description=extractSkillDescription(action.input);
              this.store.db.query('INSERT INTO skill_candidates(scope,topic,chat_id,data) VALUES(?,?,?,?) ON CONFLICT(scope,topic,chat_id) DO UPDATE SET data=excluded.data').run(job.scope,topic,job.rootChatId,JSON.stringify({actionId,...(description?{description}:{}),capturedAt:Date.now()}));
              const chats=(this.store.db.query('SELECT COUNT(*) AS count FROM skill_candidates WHERE scope=? AND topic=?').get(job.scope,topic) as {count:number}).count;
              if(chats<3) throw new Error(`Skill candidate recorded (${chats} of 3 chats)`);
            }
          }
          this.skills.learn({...action.input,tier:action.tier,scope:job.scope==='global'?'global':{kind:'project',projectId:job.scope.slice(8)},chatId:job.rootChatId,inspectedSkillMd:inspected?.skillMd,importFrom,beforeCommit:()=>this.guard(job)},actionId);
          if(creating && action.tier==='global') {
            this.store.db.query('INSERT OR IGNORE INTO learned_roots VALUES (?,?)').run(job.rootChatId,actionId);
            this.store.db.query('DELETE FROM skill_candidates WHERE scope=? AND topic=?').run(job.scope,topic);
          }
        } else throw new Error('Unsupported reflection action');
      } catch(error) { job.skipped.push(redact(error instanceof Error?error.message:String(error)).slice(0,300)); }
      this.save({...job,next:job.next+1});
    }
    job.status='completed'; delete job.messages; delete job.inspectedSkills; delete job.actions; delete job.fallbackSelection; this.save(job);
  }
  async close() { this.disposed=true; this.lifetime.abort(); await this.work; }
}
