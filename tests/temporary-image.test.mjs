import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { loadBundle, SELF, PEER, GROUP, UID, TIMESTAMP } from './bundle-helper.mjs';

const { UpperCore, Directory, createActions, PushMsg, Request, Response: SendResponse,
  UploadRequest, UploadResponse, ImageTestEnvelope: Envelope, ImageTestRouting: RoutingHead,
  HighwayClient, SessionResponse, RespHead, ReqHead, packFrame, unpackFrame, imageTestEndpointReview } = await loadBundle(
  'init_core(); init_actions(); const ImageTestEnvelope = wireType("oidb.proto", "OidbEnvelope"); const ImageTestRouting = wireType("send_msg.proto", "RoutingHead"); function imageTestEndpointReview(review) { const previous = reviewHighwayEndpoints; reviewHighwayEndpoints = review; return () => { reviewHighwayEndpoints = previous; }; } export { UpperCore, Directory, createActions, PushMsg, Request, Response, UploadRequest, UploadResponse, ImageTestEnvelope, ImageTestRouting, HighwayClient, SessionResponse, RespHead, ReqHead, packFrame, unpackFrame, imageTestEndpointReview };'
);
const OTHER_UID = 'u_zyxwvutsrqponmlkjihgfe';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
const inlineImage = { type: 'image', data: { file: 'base64://' + PNG.toString('base64'), summary: '[fixture]' } };
const remoteImage = { type: 'image', data: { file: 'https://example.invalid/fixture.png', summary: '[fixture]' } };
const cores = new Set();
let clock;
beforeEach((t) => {
  clock = TIMESTAMP * 1000;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(crypto, 'randomBytes', () => Buffer.from('000000000000007b', 'hex'));
  t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected network access'); });
});
afterEach(async () => {
  await Promise.all([...cores].map((core) => core.close()));
  cores.clear();
});

function pause() {
  return { entered: Promise.withResolvers(), release: Promise.withResolvers() };
}

function fixture({ friends = [], rejectUpload = false, mediaPause, oidbPause, highwayPause, needsHighway = false,
  realHighway = false, sessionPause, retryPause, postResult = 'success', defaultPost = false } = {}) {
  const uploads = [], sends = [], highwayCalls = [], reads = [], sessions = [];
  assert.equal(process.env.NERONET_HIGHWAY_REVIEW_DIR, undefined, 'Offline tests cannot access endpoint-review state');
  const transport = {
    uin: SELF, isLoggedIn: true, businessPaused: false,
    async send(command, bytes) {
      if (command === 'MessageSvc.PbSendMsg') {
        sends.push({ bytes: Buffer.from(bytes), request: Request.decode(bytes) });
        return { body: SendResponse.encode({ privateSequence: 77, groupSequence: 88, timestamp1: TIMESTAMP }) };
      }
      if (command === 'HttpConn.0x6ff_501') {
        sessions.push(Buffer.from(bytes));
        if (sessionPause) {
          sessionPause.entered.resolve();
          await sessionPause.release.promise;
        }
        return { body: SessionResponse.encode({ httpConn: {
          sigSession: Buffer.from('fixture'),
          serverInfos: [{ serviceType: 1, serverAddrs: [
            { ip: 0x010200c0, port: 80 }, { ip: 0x020200c0, port: 80 }
          ] }]
        } }) };
      }
      assert.ok(['OidbSvcTrpcTcp.0x11c5_100', 'OidbSvcTrpcTcp.0x11c4_100'].includes(command), 'Unexpected transport work');
      const envelope = Envelope.decode(bytes);
      uploads.push({ command, bytes: Buffer.from(envelope.body), request: UploadRequest.decode(envelope.body) });
      if (oidbPause) {
        oidbPause.entered.resolve();
        await oidbPause.release.promise;
      }
      return { body: Envelope.encode({
        command: command.includes('11c5') ? 4549 : 4548, subCommand: 100,
        ...(rejectUpload ? { errorCode: 170019003, errorMsg: 'verify identify fail' } : {
          body: UploadResponse.encode({ upload: {
            ...(needsHighway ? { uKey: 'fixture-key' } : {}),
            msgInfo: { msgInfoBody: [{ index: { fileUuid: 'fixture' } }] }
          } })
        })
      }) };
    }
  };
  const directory = new Directory(transport);
  directory.cache.set('friends', { at: clock, value: friends });
  const recordedHighway = { async upload(request) {
    highwayCalls.push(request);
    if (highwayPause) {
      highwayPause.entered.resolve();
      await highwayPause.release.promise;
    }
  } };
  const highway = realHighway ? new HighwayClient(transport, {
    post: defaultPost ? undefined : async (server, path, frame) => {
      const decoded = unpackFrame(frame);
      highwayCalls.push({ server, path, head: ReqHead.decode(decoded.head), bytes: decoded.body });
      if (highwayCalls.length === 1 && postResult === 'transport-error')
        throw Error('fixture transport failure');
      return packFrame(RespHead.encode({ errorCode: highwayCalls.length === 1 && postResult === 'busy' ? 102902 : 0 }), Buffer.alloc(0));
    },
    async sleep() {
      assert.ok(retryPause, 'Unexpected retry');
      retryPause.entered.resolve();
      await retryPause.release.promise;
    }
  }) : recordedHighway;
  const core = new UpperCore(transport, {
    directory, highway,
    async fetchImpl(url) {
      assert.equal(url, remoteImage.data.file);
      reads.push(url);
      if (mediaPause) {
        mediaPause.entered.resolve();
        await mediaPause.release.promise;
      }
      return new globalThis.Response(PNG);
    },
    webFetch: () => { throw Error('Unexpected web access'); }
  });
  cores.add(core);
  core.sender.now = () => TIMESTAMP * 1000;
  core.sender.random = () => 123;
  core.sender.clientSequence = 1234;
  const actions = createActions(core, { appVersion: 'offline-test' });
  let sequence = 10;
  async function incoming({ type = 141, source = GROUP, fromUid = UID } = {}) {
    core.handlePacket({ cmd: 'trpc.msg.olpush.OlPushService.MsgPush', body: PushMsg.encode({ message: {
      responseHead: {
        fromUin: Number(PEER), fromUid, toUin: Number(transport.uin), toUid: OTHER_UID,
        forward: { tempGroupUin: source, friendName: 'fixture' }
      },
      contentHead: { msgType: type, sequence: ++sequence, ntMsgSeq: sequence, timestamp: TIMESTAMP, msgId: sequence },
      body: { richText: { elems: [{ text: { str: 'offline incoming fixture' } }] } }
    } }) });
    await core.deliveryQueue;
  }
  return {
    core, transport, directory, actions, incoming, uploads, sends, highwayCalls, reads, sessions,
    send: (message = [inlineImage], hints = {}) => actions.send_private_msg({ ...hints, user_id: PEER, message })
  };
}

// Removing the upload RoutingHead must break this real core/action/media/sender test.
test('incoming141 image upload and final send use identical proven grpTmp bytes', async () => {
  const f = fixture();
  await f.incoming();
  await f.send([{ type: 'text', data: { text: 'offline reply fixture' } }, inlineImage]);
  assert.equal(f.uploads.length, 1);
  assert.equal(f.sends.length, 1);
  const upload = f.uploads[0];
  assert.equal(upload.command, 'OidbSvcTrpcTcp.0x11c5_100');
  assert.equal(upload.request.reqHead.scene.sceneType, 1);
  assert.equal(upload.request.reqHead.scene.group, undefined);
  const c2c = upload.request.reqHead.scene.c2c;
  assert.equal(c2c.accountType, 2);
  assert.equal(c2c.targetUid, UID);
  // Hand-derived RoutingHead field3 -> groupUin3 and toUid4, retaining wire group UIN.
  assert.equal(Buffer.from(c2c.routingHead ?? []).toString('hex'),
    '1a1f1883c2d72f2218755f6162636465666768696a6b6c6d6e6f70717273747576');
  assert.deepEqual(RoutingHead.decode(c2c.routingHead), f.sends[0].request.routingHead);
  assert.deepEqual(f.sends[0].request.routingHead, { grpTmp: { groupUin: 100000003n, toUid: UID } });
  const elems = f.sends[0].request.messageBody.richText.elems;
  assert.equal(elems[0].text.str, 'offline reply fixture');
  assert.equal(elems[1].commonElem.businessType, 10);
});

test('ordinary friend image keeps golden upload bytes and c2c final send', async () => {
  const f = fixture({ friends: [{ uin: PEER, uid: UID }] });
  await f.incoming();
  await f.send();
  assert.equal(f.uploads[0].bytes.toString('hex'), FRIEND_UPLOAD_HEX);
  assert.equal(f.uploads[0].request.reqHead.scene.c2c.routingHead, undefined);
  assert.deepEqual(f.sends[0].request.routingHead, { c2c: { uin: 100000002 } });
});

test('group image keeps golden upload bytes and grp final send', async () => {
  const f = fixture();
  await f.incoming();
  await f.actions.send_group_msg({ group_id: GROUP, message: [inlineImage] });
  assert.equal(f.uploads[0].command, 'OidbSvcTrpcTcp.0x11c4_100');
  assert.equal(f.uploads[0].bytes.toString('hex'), GROUP_UPLOAD_HEX);
  assert.deepEqual(f.sends[0].request.routingHead, { grp: { groupCode: 100000003n } });
});

test('caller hints cannot create a temporary image upload route', async () => {
  const f = fixture();
  f.core.index.learnUid(PEER, UID);
  await f.send([inlineImage], { group_id: GROUP, temporaryGroupId: GROUP, toUid: UID,
    temporaryPrivateRoute: { groupUin: GROUP, toUid: UID } });
  assert.equal(f.uploads[0].bytes.toString('hex'), FRIEND_UPLOAD_HEX);
  assert.deepEqual(f.sends[0].request.routingHead, { c2c: { uin: 100000002 } });
});

test('missing recipient UID rejects before remote media is read', async () => {
  const f = fixture();
  // The directory lookup may fail, but cannot authorize caller-supplied UID or source.
  f.directory.cache.set(`profile:${PEER}`, { at: clock, value: {} });
  await assert.rejects(f.send([remoteImage], { group_id: GROUP, toUid: UID }), /recipient uid unknown/);
  assert.equal(f.reads.length, 0);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.sends.length, 0);
});

test('expired before start retains ordinary c2c image semantics', async () => {
  const f = fixture();
  await f.incoming();
  clock += 30 * 60 * 1000;
  await f.send();
  assert.equal(f.uploads[0].bytes.toString('hex'), FRIEND_UPLOAD_HEX);
  assert.deepEqual(f.sends[0].request.routingHead, { c2c: { uin: 100000002 } });
});

test('conflicting peer UID rejects before remote media is read', async () => {
  const f = fixture();
  await f.incoming();
  f.core.index.learnUid(PEER, OTHER_UID);
  await assert.rejects(f.send([remoteImage]), /NERONET_TEMPORARY_SESSION_INVALID/);
  assert.equal(f.reads.length, 0);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.sends.length, 0);
});

const invalidations = [
  ['TTL expiry', async () => { clock += 30 * 60 * 1000; }],
  ['ordinary166', (f) => f.incoming({ type: 166 })],
  ['source replacement', (f) => f.incoming({ source: Number(SELF) })],
  ['same-source refresh', (f) => f.incoming()],
  ['UID replacement', (f) => f.incoming({ fromUid: OTHER_UID })],
  ['UID cache conflict', async (f) => { f.core.index.learnUid(PEER, OTHER_UID); }],
  ['cached friend change', async (f) => { f.directory.cache.set('friends', { at: clock, value: [{ uin: PEER, uid: UID }] }); }],
  ['account switch', async (f) => { f.transport.uin = String(GROUP); }],
  ['account away and back', async (f) => {
    f.transport.uin = String(GROUP);
    await f.incoming();
    f.transport.uin = SELF;
    await f.incoming();
  }],
  ['close', (f) => f.core.close()]
];
for (const [name, invalidate] of invalidations) {
  test(`${name} during media download rejects before upload without switching route`, async () => {
    const mediaPause = pause();
    const f = fixture({ mediaPause });
    await f.incoming();
    const rejected = assert.rejects(f.send([remoteImage]), /NERONET_TEMPORARY_SESSION_INVALID/);
    await mediaPause.entered.promise;
    await invalidate(f);
    mediaPause.release.resolve();
    await rejected;
    assert.equal(f.reads.length, 1);
    assert.equal(f.uploads.length, 0);
    assert.equal(f.highwayCalls.length, 0);
    assert.equal(f.sends.length, 0);
  });
}

for (const [name, invalidate] of invalidations) {
  test(`${name} during OIDB rejects before Highway and final send`, async () => {
    const oidbPause = pause();
    const f = fixture({ oidbPause, needsHighway: true });
    await f.incoming();
    const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
    await oidbPause.entered.promise;
    await invalidate(f);
    oidbPause.release.resolve();
    await rejected;
    assert.equal(f.uploads.length, 1);
    assert.equal(f.highwayCalls.length, 0);
    assert.equal(f.sends.length, 0);
  });
}

test('source invalidation during Highway rejects at final send boundary', async () => {
  const highwayPause = pause();
  const f = fixture({ highwayPause, needsHighway: true });
  await f.incoming();
  const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
  await highwayPause.entered.promise;
  await f.incoming({ type: 166 });
  highwayPause.release.resolve();
  await rejected;
  assert.equal(f.uploads.length, 1);
  assert.equal(f.highwayCalls.length, 1);
  assert.equal(f.sends.length, 0);
});

test('temporary OIDB rejection propagates once with no Highway or PbSendMsg', async () => {
  const f = fixture({ rejectUpload: true });
  await f.incoming();
  await assert.rejects(f.send(), /NERONET_MEDIA_UPLOAD_FAILED: upload request failed: NERONET_OIDB_FAILED: 0x11c5_100 code 170019003: verify identify fail/);
  assert.equal(f.uploads.length, 1);
  assert.equal(f.highwayCalls.length, 0);
  assert.equal(f.sends.length, 0);
});

for (const [name, invalidate] of invalidations) {
  test(`${name} during actual Highway session rejects before any image POST`, async () => {
    const sessionPause = pause();
    const f = fixture({ realHighway: true, needsHighway: true, sessionPause });
    await f.incoming();
    const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
    await sessionPause.entered.promise;
    await invalidate(f);
    sessionPause.release.resolve();
    await rejected;
    assert.equal(f.uploads.length, 1);
    assert.equal(f.sessions.length, 1);
    assert.equal(f.highwayCalls.length, 0);
    assert.equal(f.sends.length, 0);
  });
}

test('actual Highway endpoint approval cannot authorize a stale temporary session', async (t) => {
  const approvalPause = pause();
  // Replace only the external approval wait, keeping the real upload loop and transport.
  t.after(imageTestEndpointReview(async () => {
    approvalPause.entered.resolve();
    await approvalPause.release.promise;
  }));
  const f = fixture({ realHighway: true, needsHighway: true });
  await f.incoming();
  const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
  await approvalPause.entered.promise;
  await f.incoming({ type: 166 });
  approvalPause.release.resolve();
  await rejected;
  assert.equal(f.sessions.length, 1);
  assert.equal(f.highwayCalls.length, 0);
  assert.equal(f.sends.length, 0);
});

for (const postResult of ['transport-error', 'busy']) {
  test(`actual Highway ${postResult} wait cannot retry after temporary-session invalidation`, async () => {
    const retryPause = pause();
    const f = fixture({ realHighway: true, needsHighway: true, retryPause, postResult });
    await f.incoming();
    const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
    await retryPause.entered.promise;
    await f.incoming({ type: 166 });
    retryPause.release.resolve();
    await rejected;
    assert.equal(f.highwayCalls.length, 1);
    assert.equal(f.sends.length, 0);
  });
}

test('ordinary friend actual Highway keeps endpoint retry and final c2c behavior', async () => {
  const retryPause = pause();
  retryPause.release.resolve();
  const f = fixture({ friends: [{ uin: PEER, uid: UID }], realHighway: true,
    needsHighway: true, retryPause, postResult: 'transport-error' });
  f.core.index.learnUid(PEER, UID);
  await f.send();
  assert.equal(f.uploads[0].bytes.toString('hex'), FRIEND_UPLOAD_HEX);
  assert.equal(f.highwayCalls.length, 2);
  assert.deepEqual(f.highwayCalls.map((call) => call.server.host), ['192.0.2.1', '192.0.2.2']);
  assert.deepEqual(f.highwayCalls.map((call) => call.head.msgBaseHead.retryTimes ?? 0), [0, 1]);
  assert.deepEqual(f.highwayCalls[1].bytes, PNG);
  assert.deepEqual(f.sends[0].request.routingHead, { c2c: { uin: 100000002 } });
});

test('default Highway connection completion rechecks before socket POST writes', async (t) => {
  const connecting = Promise.withResolvers();
  const writes = [];
  class FixtureSocket extends EventEmitter {
    destroyed = false;
    write(bytes, done) {
      writes.push(Buffer.from(bytes));
      done?.();
      if (writes.length === 2) {
        const frame = packFrame(RespHead.encode({}), Buffer.alloc(0));
        queueMicrotask(() => this.emit('data', Buffer.concat([
          Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${frame.length}\r\n\r\n`), frame
        ])));
      }
      return true;
    }
    destroy() {
      if (!this.destroyed) {
        this.destroyed = true;
        this.emit('close');
      }
    }
  }
  const socket = new FixtureSocket();
  t.mock.method(net, 'createConnection', () => {
    connecting.resolve();
    return socket;
  });
  const f = fixture({ realHighway: true, needsHighway: true, defaultPost: true });
  await f.incoming();
  const rejected = assert.rejects(f.send(), /NERONET_TEMPORARY_SESSION_INVALID/);
  await connecting.promise;
  await f.incoming({ type: 166 });
  socket.emit('connect');
  await rejected;
  assert.equal(f.sessions.length, 1);
  assert.equal(writes.length, 0);
  assert.equal(socket.destroyed, true);
  assert.equal(f.sends.length, 0);
});

// Fixed pre-change request bytes, independently reviewed for ordinary C2C/group fields.
const FRIEND_UPLOAD_HEX = '0a340a04080110641228a80602b00601c00c01ca0c1c08021218755f6162636465666768696a6b6c6d6e6f707172737475761a02080212ad010a84010a81010843122066613334333564356561393665373130386565333433376261323162613235381a2862666130346463303866343166383863626664366562666266643565323839376338333331333730222466613334333564356561393665373130386565333433376261323162613235382e706e672a05080110e9073001380148011001207b2801321e0a1812095b666978747572655d5a0b42095b666978747572655d12001a00';
const GROUP_UPLOAD_HEX = '0a1d0a04080110641211a80602b00601c00c02d20c050883c2d72f1a02080212ad010a84010a81010843122066613334333564356561393665373130386565333433376261323162613235381a2862666130346463303866343166383863626664366562666266643565323839376338333331333730222466613334333564356561393665373130386565333433376261323162613235382e706e672a05080110e9073001380148011001207b2802321e0a1812095b666978747572655d620b4a095b666978747572655d12001a00';
