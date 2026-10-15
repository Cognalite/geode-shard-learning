import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatViewMessage, LifecycleEvent, Selection, ShardContext } from '@geode/shard-sdk/server';
import type { LearningStore } from './storage';
import type { Source, MutationInput } from './types';
import type { LearnedSkills } from './skills';
import { excluded, onlyPleasantries, redact, reflectionGuidance, scopeOf, sourceTarget } from './policy';

type Boundary = Extract<LifecycleEvent, {type:'run.outcome'|'compaction.committed'}>;
type Feature = 'selfImprovement'|'personalization';
interface Job {
  id:string; feature:Feature; scope:string; chatId:string; rootChatId:string; historyEpoch?:number;
  selection:Selection; source:Source; outcome:string; status:'queued'|'running'|'completed'|'failed';
  messages?:ChatViewMessage[]; inspectedSkills?:{sourceId:string;skillMd:string;directory?:string;scope?:import('@geode/shard-sdk/server').ShardSkill['scope']}[];
  actions?:Record<string, any>[]; next:number; applied:number; skipped:string[]; error?:string;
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
    if(/(?:^|__)(?:shell|process)$/.test(call.name)) {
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
  private save(job:Job) { this.store.db.query('INSERT INTO reflection_jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(job.id,JSON.stringify(job,(_key,value)=>typeof value==='string'?redact(value):value)); }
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
      if(!/(?:^|__)(?:shell|process)$/.test(calls.get(result.callId)?.name??''))return false;
      try {const outcome=JSON.parse(result.text);return outcome.status==='exited'&&typeof outcome.exitCode==='number'&&outcome.exitCode!==0;}catch{return false;}
    }));
    const fix=failure&&messages.find(message=>message.seq>failure.seq&&message.results?.some(result=>success.includes(result)&&/(?:^|__)(?:shell|process|module_check|module_ui_check|browser_run)$/.test(calls.get(result.callId)?.name??'')));
    const source:Source={chatId:event.chat.id,sourceTarget:sourceTarget(event.chat),chatTitle:event.chat.title,runId:event.runId,messageIds:messages.map(message=>message.id),from:Math.min(...messages.map(message=>message.seq)),through,capturedAt:event.at,
      trust:event.chat.createdByModule || event.chat.shardRequest || page.chat.shardRequest || messages.some(message=>message.results?.length)?'untrusted':undefined,
      successfulTools:success.length>0,verifiedFix:failure&&fix?{failureMessageId:failure.id,fixMessageId:fix.id}:undefined,outcome:event.type==='run.outcome'?event.outcome:'checkpoint'};
    const selection=event.run?.effective??await this.selection(event.chat.id);
    // Bound provider context after computing source gates over the complete permitted range.
    const bounded:ChatViewMessage[]=[]; let remaining=60_000;
    for(const message of [...messages].reverse()) {
      const value={...message,text:message.text.slice(0,4_000),reasoning:undefined,calls:message.calls?.map(call=>({...call,arguments:{}})),results:message.results?.map(result=>({...result,text:result.text.slice(0,2_000)}))};
      const encoded=JSON.stringify(value,(_key,item)=>typeof item==='string'?redact(item):item); if(encoded.length>remaining) break;
      bounded.unshift(JSON.parse(encoded)); remaining-=encoded.length;
    }
    for(const feature of ['selfImprovement','personalization'] as const) {
      const settings=capturedSettings[feature]; if(!settings.enabled) continue;
      const boundary=event.type==='compaction.committed'?`checkpoint:${event.through}`:`${event.outcome}:${through}:${event.run.modelTurns??0}`;
      const id=`${event.runId}:${boundary}:${feature}`;
      if(this.store.db.query('SELECT 1 FROM reflection_jobs WHERE id=?').get(id)) continue;
      const job:Job={id,feature,scope,chatId:event.chat.id,rootChatId:event.chat.worker?.rootChatId??event.chat.id,historyEpoch:page.chat.historyEpoch,
        selection:(settings.selection??selection) as Selection,source,outcome:source.outcome!,status:'queued',messages:bounded,next:0,applied:0,skipped:[]};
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
        delete job.messages; delete job.inspectedSkills; this.save(job);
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
        existingKnowledge:this.store.list(job.scope).slice(0,80),pendingLessonTopics:this.store.pendingLessons(job.scope),inspectedSkills:job.inspectedSkills,messages:job.messages}));
      const reply=await this.context.model.generate({system:reflectionGuidance,prompt:prompt.slice(0,180_000),selection:job.selection},signal);
      if(reply.truncated) throw new Error('Reflection response was truncated');
      const text=reply.text.trim().replace(/^```(?:json)?\s*|\s*```$/g,'');
      const value=!text || /^No changes needed\.?$/i.test(text)?{actions:[]}:JSON.parse(text);
      if(!value || !Array.isArray(value.actions) || value.actions.length>12) throw new Error('Reflection must return at most 12 actions');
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
        if(action.type==='memory') {
          const input=action.input as MutationInput;
          if(!input || !['create','update'].includes(input.operation)) throw new Error('Automatic changes only create or update');
          const kind=input.id?this.store.get(input.id,job.scope)?.kind??input.kind:input.kind;
          if(input.kind && (job.feature==='personalization'?input.kind!=='profile':!['memory','lesson'].includes(input.kind)))throw new Error('This learning feature does not own that kind');
          if(job.feature==='personalization'?kind!=='profile':!['memory','lesson'].includes(kind??'')) throw new Error('This learning feature does not own that kind');
          if(/\b(?:progress|status) (?:report|update|so far)\b|\bwaiting for the owner\b|\bnot yet kept\b/i.test(input.content??'')) throw new Error('Task progress is not durable knowledge');
          if(kind==='lesson' && /\b(?:geode|shards?|module_[a-z_]+|call_tool)\b/i.test(`${input.title} ${input.content}`)) {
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
          if(creating&&action.tier==='global'&&prior&&prior.action_id!==actionId)throw new Error('This chat already created a global skill');
          this.skills.learn({...action.input,tier:action.tier,scope:job.scope==='global'?'global':{kind:'project',projectId:job.scope.slice(8)},chatId:job.rootChatId,inspectedSkillMd:inspected?.skillMd,importFrom,beforeCommit:()=>this.guard(job)},actionId);
          if(creating && action.tier==='global') this.store.db.query('INSERT OR IGNORE INTO learned_roots VALUES (?,?)').run(job.rootChatId,actionId);
        } else throw new Error('Unsupported reflection action');
      } catch(error) { job.skipped.push(redact(error instanceof Error?error.message:String(error)).slice(0,300)); }
      this.save({...job,next:job.next+1});
    }
    job.status='completed'; delete job.messages; delete job.inspectedSkills; delete job.actions; this.save(job);
  }
  async close() { this.disposed=true; this.lifetime.abort(); await this.work; }
}
