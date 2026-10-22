import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatViewMessage, ShardContext, PermissionPolicyInput } from '@geode/shard-sdk/server';
import { learning } from '../src/server';
import { LearningStore } from '../src/storage';

test('pending steering cannot authorize an earlier memory tool, and disabled profiles require owner review', async () => {
  const home=mkdtempSync(join(tmpdir(),'learning-tools-'));
  const messages:ChatViewMessage[]=[
    {id:'first',seq:1,role:'user',text:'Help me with my notes.',createdAt:1,status:'complete',attachments:[]},
    {id:'steering',seq:2,role:'user',text:'Remember my favorite tea.',createdAt:2,status:'pending',attachments:[]},
  ];
  const chat={id:'chat-a',folder:home,title:'Notes',revision:1,createdAt:1,updatedAt:2,selection:{provider:'test',model:'test',hasOptions:false}};
  const context={check:true,storage:{path:home},settings:{},chats:{get:async()=>({chat,messages}),list:async()=>[chat]},ui:{emit:async()=>{}}} as unknown as ShardContext;
  const shard=learning(context),signal=new AbortController().signal;
  const route=async(path:string,body?:unknown)=>shard.routes!({path,method:body?'POST':'GET',headers:[],...(body?{body:Buffer.from(JSON.stringify(body)).toString('base64')}:{})},signal,context);
  try {
    await route('/settings',{selfImprovement:false,personalization:false});
    const invoke=()=>shard.tool({name:'memory_manage',callId:crypto.randomUUID(),chat:{id:chat.id,folder:home},args:{input:{operation:'create',kind:'memory',title:'Favorite tea',content:'The owner enjoys jasmine tea.'}}},signal);
    const first=await invoke();expect(JSON.parse(first.text).status).toBe('suppressed');
    expect((await (await route('/state')).json()).entries).toEqual([]);
    messages[1]!.status='complete';
    const second=await invoke();expect(JSON.parse(second.text).status).toBe('applied');
    expect((await (await route('/state')).json()).entries[0].sources[0].messageIds).toEqual(['steering']);
    expect(await shard.permissionPolicy!({chatId:chat.id,runId:'run',authorityChatId:chat.id,mode:'manual',background:false,scope:{kind:'learning',label:'Profiles'},call:{id:'p',name:'shard_learning__memory_search',arguments:{includeProfiles:true}}} satisfies PermissionPolicyInput,signal,context)).toMatchObject({decision:'ask'});
  } finally {await shard.shutdown!(context);rmSync(home,{recursive:true,force:true});}
});

test('state snapshots entries and reflection progress together before source metadata awaits', async () => {
  const home=mkdtempSync(join(tmpdir(),'learning-state-'));
  const store=new LearningStore(home);
  let advance: (()=>void)|undefined;
  const context={check:true,storage:{path:home},settings:{},chats:{list:async()=>{advance?.();advance=undefined;return [];}},ui:{emit:async()=>{}}} as unknown as ShardContext;
  const shard=learning(context),signal=new AbortController().signal;
  const state=async()=>await (await shard.routes!({path:'/state',method:'GET',headers:[]},signal,context)).json();
  try {
    const memory=store.mutate('global',{operation:'create',kind:'memory',title:'Bicycle storage',content:'The bicycle is stored at Orchid Quay.',confidence:'verified'}).entry!;
    const queued={id:'reflection-a',status:'queued',applied:0};
    const saveJob=store.db.query('INSERT INTO reflection_jobs(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value');
    saveJob.run(queued.id,JSON.stringify(queued));
    advance=()=>{
      store.mutate('global',{operation:'update',id:memory.id,expectedRevision:1,content:'The bicycle is stored at Cedar Wharf.'});
      store.setSettings({selfImprovement:false});
      saveJob.run(queued.id,JSON.stringify({...queued,status:'completed',applied:1}));
    };
    const before=await state();
    expect(before.entries[0]).toMatchObject({revision:1,content:'The bicycle is stored at Orchid Quay.'});
    expect(before.jobs).toEqual([queued]);
    expect(before.settings.selfImprovement.enabled).toBe(true);
    expect(before.events).toHaveLength(1);
    expect(before.revisions.map((revision:{revision:number})=>revision.revision)).toEqual([1]);
    const after=await state();
    expect(after.entries[0]).toMatchObject({revision:2,content:'The bicycle is stored at Cedar Wharf.'});
    expect(after.jobs).toEqual([{...queued,status:'completed',applied:1}]);
    expect(after.settings.selfImprovement.enabled).toBe(false);
    expect(after.events).toHaveLength(2);
    expect(after.revisions.map((revision:{revision:number})=>revision.revision)).toEqual([2,1]);
  } finally {await shard.shutdown!(context);store.close();rmSync(home,{recursive:true,force:true});}
});
