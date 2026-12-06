import test, {beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import net from 'node:net';
import dns from 'node:dns/promises';
import {loadBundle, SELF, PEER, GROUP, UID, TIMESTAMP} from './bundle-helper.mjs';
const OTHER_UID='u_zyxwvutsrqponmlkjihgfe';
const bundle=await loadBundle(`init_core(); init_actions(); init_native_client();
const ProbeEnvelope=wireType('oidb.proto','OidbEnvelope');
const ProbeRouting=wireType('send_msg.proto','RoutingHead');
function probeReview(fn){const saved=reviewHighwayEndpoints;reviewHighwayEndpoints=fn;return()=>{reviewHighwayEndpoints=saved;};}
init_message_store(); export {NativeClient,SqliteMessageStore,postFrame,UpperCore,Directory,createActions,PushMsg,Request,Response,UploadRequest,UploadResponse,ProbeEnvelope,ProbeRouting,HighwayClient,SessionResponse,RespHead,ReqHead,packFrame,unpackFrame,probeReview,MessageIndex};`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
const inlineImage = {type:'image',data:{file:'base64://'+PNG.toString('base64'),summary:'[fixture]'}};
const remoteImage = {type:'image',data:{file:'https://example.invalid/offline.png',summary:'[fixture]'}};
const cores = new Set();
let clock;
beforeEach(t => {
  clock = TIMESTAMP * 1000;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(crypto, 'randomBytes', () => Buffer.from('000000000000007b','hex'));
  t.mock.method(globalThis, 'fetch', () => { throw Error('NETWORK FORBIDDEN'); });
  t.mock.method(net, 'connect', () => { throw Error('SOCKET FORBIDDEN'); });
  t.mock.method(net, 'createConnection', () => { throw Error('SOCKET FORBIDDEN'); });
  t.mock.method(dns, 'lookup', () => { throw Error('DNS FORBIDDEN'); });
});
afterEach(async () => { for(const c of cores) { c.highway?.close?.(); await c.close(); } cores.clear(); });
const pause = () => ({entered:Promise.withResolvers(),release:Promise.withResolvers()});

function fixture(name, {mediaPause, oidbPause, highwayPause, sessionPause, retryPause, facePause,
  needsHighway=false, realHighway=false, firstPost='success', rejectUpload=false, friends=[]}={}) {
  assert.equal(process.env.NERONET_HIGHWAY_REVIEW_DIR, undefined);
  const b=bundle, uploads=[], sends=[], posts=[], sessions=[], reads=[];
  const transport={uin:SELF,isLoggedIn:true,businessPaused:false,async send(command,bytes){
    if(command==='MessageSvc.PbSendMsg') {
      sends.push({account:this.uin,bytes:Buffer.from(bytes),request:b.Request.decode(bytes)});
      return {body:b.Response.encode({privateSequence:77,groupSequence:88,timestamp1:TIMESTAMP})};
    }
    if(command==='HttpConn.0x6ff_501') {
      sessions.push({account:this.uin});
      if(sessionPause) { sessionPause.entered.resolve(); await sessionPause.release.promise; }
      return {body:b.SessionResponse.encode({httpConn:{sigSession:Buffer.from('fixture'),serverInfos:[{serviceType:1,serverAddrs:[{ip:0x010200c0,port:80},{ip:0x020200c0,port:80}]}]}})};
    }
    assert.ok(['OidbSvcTrpcTcp.0x11c5_100','OidbSvcTrpcTcp.0x11c4_100'].includes(command),`Unexpected ${command}`);
    const env=b.ProbeEnvelope.decode(bytes);
    uploads.push({account:this.uin,command,bytes:Buffer.from(env.body),request:b.UploadRequest.decode(env.body)});
    if(oidbPause) { oidbPause.entered.resolve(); await oidbPause.release.promise; }
    return {body:b.ProbeEnvelope.encode({command:command.includes('11c5')?4549:4548,subCommand:100,...(rejectUpload?{errorCode:170019003,errorMsg:'verify identify fail'}:{body:b.UploadResponse.encode({upload:{...(needsHighway?{uKey:'fixture-key'}:{}),msgInfo:{msgInfoBody:[{index:{fileUuid:'fixture'}}]}}})})})};
  }};
  const directory=new b.Directory(transport);
  directory.cache.set('friends',{at:clock,value:friends});
  const highway=realHighway?new b.HighwayClient(transport,{
    async post(server,path,frame) {
      const decoded=b.unpackFrame(frame);
      posts.push({server,path,head:b.ReqHead.decode(decoded.head),bytes:decoded.body});
      if(posts.length===1 && firstPost==='transport-error') throw Error('offline transport fixture');
      return b.packFrame(b.RespHead.encode({errorCode:posts.length===1 && firstPost==='busy'?102902:0}),Buffer.alloc(0));
    },async sleep(){assert.ok(retryPause);retryPause.entered.resolve();await retryPause.release.promise;}
  }):{async upload(request){posts.push(request);if(highwayPause){highwayPause.entered.resolve();await highwayPause.release.promise;}}};
  const core=new b.UpperCore(transport,{directory,highway,lookup:async()=>[{address:'8.8.8.8',family:4}],async fetchImpl(url){
    assert.equal(url,remoteImage.data.file);reads.push(url);
    if(mediaPause){mediaPause.entered.resolve();await mediaPause.release.promise;}
    return new globalThis.Response(PNG);
  },webFetch:()=>{throw Error('WEB FORBIDDEN');}});
  if(facePause) core.faces.element=async()=>{facePause.entered.resolve();await facePause.release.promise;return {face:{index:1}};};
  cores.add(core); core.sender.now=()=>TIMESTAMP*1000;core.sender.random=()=>123;core.sender.clientSequence=1234;
  const actions=b.createActions(core,{appVersion:'offline-audit'});let sequence=10;
  async function incoming({type=141,source=GROUP,fromUid=UID,peer=PEER}={}) {
    core.handlePacket({
      cmd:'trpc.msg.olpush.OlPushService.MsgPush',
      body:b.PushMsg.encode({message:{
        responseHead:{fromUin:Number(peer),fromUid,toUin:Number(transport.uin),toUid:OTHER_UID,forward:{tempGroupUin:source,friendName:'fixture'}},
        contentHead:{msgType:type,sequence:++sequence,ntMsgSeq:sequence,timestamp:TIMESTAMP,msgId:sequence},
        body:{richText:{elems:[{text:{str:'offline fixture'}}]}}
      }})
    });
    await core.deliveryQueue;
  }
  return {name,b,core,transport,directory,actions,incoming,uploads,sends,posts,sessions,reads,
    send:(message=[inlineImage],hints={})=>actions.send_private_msg({user_id:PEER,message,group_id:GROUP,...hints})};
}

function route(f){return f.b.ProbeRouting.decode(f.uploads[0].request.reqHead.scene.c2c.routingHead);}
test('temporary image upload and send bind the same proven UID',async()=>{
 const f=fixture();await f.incoming();await f.send();assert.deepEqual(route(f),{grpTmp:{groupUin:BigInt(GROUP),toUid:UID}});assert.deepEqual(route(f),f.sends[0].request.routingHead);
});
const changes=[
 ['seven-day expiry',async()=>{clock+=7*864e5;}],
 ['same-source refresh',f=>f.incoming()],
 ['changed incoming UID',f=>f.incoming({fromUid:OTHER_UID})],
 ['UID cache conflict',async f=>f.core.index.learnUid(PEER,OTHER_UID)],
 ['account change',async f=>{f.transport.uin='100000006';}],
 ['business pause',async f=>{f.transport.businessPaused=true;}],
 ['close',f=>f.core.close()]
];
for(const boundary of ['media','oidb','highway'])for(const[name,change]of changes)test(`${boundary}: ${name} cancels before next side effect`,async()=>{
 const p=pause(),f=fixture(undefined,{[boundary+'Pause']:p,needsHighway:boundary!=='media'});await f.incoming();
 const result=f.send(boundary==='media'?[remoteImage]:[inlineImage]).then(()=>null,e=>e);
 await p.entered.promise;await change(f);p.release.resolve();const error=await result;
 assert.match(error?.message??'sent unexpectedly',/NERONET_TEMPORARY_SESSION_INVALID/);assert.equal(f.sends.length,0);
 if(boundary==='media')assert.equal(f.uploads.length,0);if(boundary==='oidb')assert.equal(f.posts.length,0);
});
test('UID change during face resolution cannot split image and send recipients',async()=>{
 const p=pause(),f=fixture(undefined,{facePause:p});await f.incoming();const result=f.send([inlineImage,{type:'face',data:{id:'1'}}]).then(()=>null,e=>e);
 await p.entered.promise;f.core.index.learnUid(PEER,OTHER_UID);p.release.resolve();assert.match((await result)?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);assert.equal(f.uploads.length,0);assert.equal(f.sends.length,0);
});
test('another source group remains independent; ordinary166 does not revoke seven-day record',async()=>{
 const f=fixture();await f.incoming();await f.incoming({source:100000005});await f.incoming({type:166});await f.send();assert.equal(route(f).grpTmp.groupUin,BigInt(GROUP));
});
for(const firstPost of ['transport-error','busy'])test(`Highway ${firstPost} retry cannot outlive session`,async()=>{
 const p=pause(),f=fixture(undefined,{retryPause:p,firstPost,needsHighway:true,realHighway:true});await f.incoming();const result=f.send().then(()=>null,e=>e);
 await p.entered.promise;clock+=7*864e5;p.release.resolve();assert.match((await result)?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);assert.equal(f.posts.length,1);assert.equal(f.sends.length,0);
});
test('Highway session wait rechecks before first POST',async()=>{
 const p=pause(),f=fixture(undefined,{sessionPause:p,needsHighway:true,realHighway:true});await f.incoming();const result=f.send().then(()=>null,e=>e);
 await p.entered.promise;clock+=7*864e5;p.release.resolve();assert.match((await result)?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);assert.equal(f.posts.length,0);assert.equal(f.sends.length,0);
});
test('Highway endpoint approval rechecks session before source/POST',async()=>{
 const p=pause(),f=fixture(undefined,{needsHighway:true,realHighway:true});await f.incoming();const restore=bundle.probeReview(async()=>{p.entered.resolve();await p.release.promise;});
 try{const result=f.send().then(()=>null,e=>e);await p.entered.promise;clock+=7*864e5;p.release.resolve();assert.match((await result)?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);assert.equal(f.posts.length,0);}finally{restore();}
});
test('OIDB refusal is propagated once without upload or send fallback',async()=>{
 const f=fixture(undefined,{rejectUpload:true,needsHighway:true});await f.incoming();await assert.rejects(f.send(),/NERONET_OIDB_FAILED/);assert.equal(f.uploads.length,1);assert.equal(f.posts.length,0);assert.equal(f.sends.length,0);
});
test('missing trusted pair and unsupported media fail before reading',async()=>{
 const f=fixture();await assert.rejects(f.send(),/NERONET_TEMP_SESSION_UNKNOWN/);await f.incoming();
 for(const type of ['record','video','file','forward','node'])await assert.rejects(f.send([{type,data:{file:'https://example.invalid/missing'}}]),/NERONET_SEGMENT_UNSUPPORTED/);
 assert.equal(f.reads.length,0);assert.equal(f.uploads.length,0);
});
test('restoration respects live capacity and retains newest proven sessions',async()=>{
 const index=new bundle.MessageIndex();index.recentTempSessions=()=>Array.from({length:10001},(_,i)=>({peer:String(300000000+i),tempGroupId:String(GROUP),toUid:UID,time:TIMESTAMP}));
 const c=new bundle.UpperCore({uin:SELF,isLoggedIn:true},{index});cores.add(c);assert.equal(c.tempSessions.size,10000);assert.equal(c.tempSessions.has(`300000000:${GROUP}`),false);
});
test('cross-source reference is degraded instead of leaking a quote across temporary conversations',async()=>{
 const f=fixture();await f.incoming();const id=f.core.index.findId('private',PEER,11,String(GROUP));assert.ok(id);await f.incoming({source:100000005});
 const r=await f.send([{type:'reply',data:{id}},{type:'text',data:{text:'safe'}}],{group_id:100000005});assert.equal(r.degraded[0].reason,'NERONET_REPLY_NOT_FOUND');assert.equal(f.sends[0].request.messageBody.richText.elems.some(e=>e.srcMsg),false);
});

test('account away and back observed by network notifications revokes old operations', async () => {
  const p = pause(), f = fixture(undefined, {mediaPause: p});
  await f.incoming();
  const result = f.send([remoteImage]).then(() => null, e => e);
  await p.entered.promise;
  f.transport.uin = '100000006'; f.core.networkChanged();
  f.transport.uin = SELF; f.core.networkChanged();
  p.release.resolve();
  assert.match((await result)?.message ?? 'sent', /NERONET_TEMPORARY_SESSION_INVALID/);
  assert.equal(f.uploads.length, 0);
});
test('SQLite restoration uses recorded sender UID and skips malformed provenance', async () => {
  const store = new bundle.SqliteMessageStore(':memory:');
  const f = fixture(); cores.delete(f.core); await f.core.close();
  const core = new bundle.UpperCore(f.transport, {index: store, directory: f.directory, highway: {close(){}}});
  cores.add(core);
  const id = store.remember({scene:'private', peer:PEER, sequence:15, time:TIMESTAMP,
    sender:{uin:PEER, uid:UID}, self:false, tempGroupId:String(GROUP), segments:[]});
  assert.ok(id);
  assert.deepEqual(store.recentTempSessions(TIMESTAMP - 1), [{peer:PEER, tempGroupId:String(GROUP), toUid:UID, time:TIMESTAMP}]);
  const restored = new bundle.UpperCore(f.transport, {index:store, directory:f.directory, highway:{close(){}}});
  cores.add(restored);
  assert.equal(restored.tempSessions.get(`${PEER}:${GROUP}`).toUid, UID);
  store.db.prepare('UPDATE messages SET sender_json = ?').run('{malformed');
  assert.deepEqual(store.recentTempSessions(TIMESTAMP - 1), []);
});
test('ordinary friend and group image upload/send routing remains unchanged', async () => {
  const friend = fixture(); friend.core.index.learnUid(PEER, UID);
  await friend.send([inlineImage], {group_id:undefined});
  assert.deepEqual(friend.sends[0].request.routingHead, {c2c:{uin:Number(PEER)}});
  assert.equal(friend.uploads[0].request.reqHead.scene.c2c.routingHead, undefined);
  assert.equal(friend.uploads[0].request.reqHead.scene.c2c.targetUid, UID);
  const group = fixture(); await group.actions.send_group_msg({group_id:GROUP, message:[inlineImage]});
  assert.deepEqual(group.sends[0].request.routingHead, {grp:{groupCode:BigInt(GROUP)}});
  assert.equal(group.uploads[0].request.reqHead.scene.group.groupUin, Number(GROUP));
});
test('default TCP connection completion checks validity before HTTP writes', async t => {
  const entered = Promise.withResolvers(); let valid = true; const writes = [];
  class Socket extends EventEmitter {
    destroyed = false;
    write(bytes, done) { writes.push(bytes); done?.(); return true; }
    destroy() { this.destroyed = true; this.emit('close'); }
  }
  const socket = new Socket();
  t.mock.method(net, 'createConnection', () => {entered.resolve(); return socket;});
  const result = bundle.postFrame({host:'192.0.2.1',port:80}, '/fixture', Buffer.from('fixture'), {
    socket:null,server:null,deadline:Date.now()+10000,
    assertCurrent(){if(!valid)throw Error('NERONET_TEMPORARY_SESSION_INVALID');}
  }).then(() => null, e => e);
  await entered.promise; valid=false; socket.emit('connect');
  assert.match((await result)?.message ?? 'posted', /NERONET_TEMPORARY_SESSION_INVALID/);
  assert.equal(writes.length,0); assert.equal(socket.destroyed,true);
});

for (const kind of ['send','oidb','highway']) test(`native capacity queue revalidates temporary ${kind} before write`, async () => {
  const f=fixture(); await f.incoming();
  const client=new bundle.NativeClient(12345,{socketPath:'/tmp/neronet-offline-unused.sock'});
  client.hello=true;client.uin=SELF;client.msf=1;
  const writes=[];client.socket={write(frame,cb){writes.push(frame);cb?.();},destroy(){}};
  for(let i=100;i<116;i++)client.pending.set(i,{});
  let run;
  if(kind==='send'){f.core.sender.transport=client;run=()=>f.send([{type:'text',data:{text:'fixture'}}]);}
  if(kind==='oidb'){f.core.transport=client;run=()=>f.send();}
  if(kind==='highway'){const hw=new bundle.HighwayClient(client);f.core.highway=hw;
    // The fixture's OIDB must request a Highway upload.
    const t=f.transport,send=t.send;t.send=async function(cmd,bytes){const r=await send.call(this,cmd,bytes);if(cmd.includes('11c5')){const e=bundle.ProbeEnvelope.decode(r.body);const b=bundle.UploadResponse.decode(e.body);b.upload.uKey='fixture';e.body=bundle.UploadResponse.encode(b);return {body:bundle.ProbeEnvelope.encode(e)};}return r;};
    run=()=>f.send();}
  const result=run().then(()=>null,e=>e);await new Promise(setImmediate);
  const queued=client.queue.length;await f.incoming();client.pending.clear();client.startQueued();
  for(const pending of [...client.pending.values()])pending.finish(null,{body:bundle.Response.encode({privateSequence:77,timestamp1:TIMESTAMP})});
  const error=await result;
  assert.equal(queued,1);assert.equal(writes.length,0);
  assert.match(error?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);
});
for(const stage of ['retry','dns','redirect','body'])test(`source ${stage} wait cannot authorize another side effect after refresh`,async()=>{
  const p=pause(),f=fixture();await f.incoming();let calls=0,readCalls=0;
  const rawFetch=async()=>{calls++;
    if(stage==='retry'&&calls===1){p.entered.resolve();await p.release.promise;throw Error('fixture failure');}
    if(stage==='redirect'&&calls===1)return {status:302,headers:new Headers({location:'/second.png'}),body:{async cancel(){p.entered.resolve();await p.release.promise;}}};
    if(stage==='body')return {ok:true,status:200,headers:new Headers(),body:{getReader(){return {async read(){readCalls++;if(readCalls===1){p.entered.resolve();await p.release.promise;return {done:false,value:PNG};}return {done:true};},releaseLock(){},cancel(){return Promise.resolve();}};}}};
    return new Response(PNG);
  };
  // Reuse the bundle's actual checkedFetch through a newly constructed core.
  const core=new bundle.UpperCore(f.transport,{directory:f.directory,highway:f.core.highway,fetchImpl:rawFetch,
    lookup:async()=>{if(stage==='dns'){p.entered.resolve();await p.release.promise;}return [{address:'8.8.8.8',family:4}];}});
  cores.add(core);core.index.learnUid(PEER,UID);core.rememberTempSession(PEER,GROUP,UID,clock+7*864e5);
  const actions=bundle.createActions(core,{appVersion:'offline-test'});const result=actions.send_private_msg({user_id:PEER,group_id:GROUP,message:[remoteImage]}).then(()=>null,e=>e);
  await p.entered.promise;core.rememberTempSession(PEER,GROUP,UID,clock+7*864e5);p.release.resolve();
  const error=await result;assert.match(error?.message??'sent',/NERONET_TEMPORARY_SESSION_INVALID/);
  assert.equal(calls,stage==='dns'?0:1);if(stage==='body')assert.equal(readCalls,1);
});
