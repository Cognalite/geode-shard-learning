import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatViewMessage, ShardContext, PermissionPolicyInput } from '@geode/shard-sdk/server';
import { learning } from '../src/server';

test('pending steering cannot authorize an earlier memory tool, and disabled profiles require owner review', async () => {
  const home=mkdtempSync(join(tmpdir(),'learning-tools-'));
  const messages:ChatViewMessage[]=[
    {id:'first',seq:1,role:'user',text:'Help me with my notes.',createdAt:1,status:'complete',attachments:[]},
    {id:'steering',seq:2,role:'user',text:'Remember my favorite tea.',createdAt:2,status:'pending',attachments:[]},
  ];
  const chat={id:'chat-a',folder:home,title:'Notes',revision:1,createdAt:1,updatedAt:2,selection:{provider:'test',model:'test',hasOptions:false}};
  const context={check:true,storage:{path:home},settings:{},chats:{get:async()=>({chat,messages}),list:async()=>[chat]},ui:{emit:async()=>{}}} as unknown as ShardContext;
  const shard=learning(context),signal=new AbortController().signal;
  const route=async(path:string,body?:unknown)=>shard.route!({path,method:body?'POST':'GET',headers:[],...(body?{body:Buffer.from(JSON.stringify(body)).toString('base64')}:{})},signal);
  try {
    await route('/settings',{selfImprovement:false,personalization:false});
    const invoke=()=>shard.tools!.memory_manage!({name:'memory_manage',callId:crypto.randomUUID(),chat:{id:chat.id,folder:home},args:{input:{operation:'create',kind:'memory',title:'Favorite tea',content:'The owner enjoys jasmine tea.'}}},signal,async()=>{});
    const first=await invoke();expect(JSON.parse(first.text).status).toBe('suppressed');
    expect((await (await route('/state')).json()).entries).toEqual([]);
    messages[1]!.status='complete';
    const second=await invoke();expect(JSON.parse(second.text).status).toBe('applied');
    expect((await (await route('/state')).json()).entries[0].sources[0].messageIds).toEqual(['steering']);
    expect(await shard.permissionPolicy!({chatId:chat.id,runId:'run',authorityChatId:chat.id,mode:'manual',background:false,scope:{kind:'learning',label:'Profiles'},call:{id:'p',name:'shard_learning__memory_search',arguments:{includeProfiles:true}}} satisfies PermissionPolicyInput,signal)).toMatchObject({decision:'ask'});
  } finally {await shard.shutdown!();rmSync(home,{recursive:true,force:true});}
});
