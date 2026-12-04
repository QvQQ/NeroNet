import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadBundle, SELF, PEER, GROUP, SECOND_PEER, SECOND_GROUP, UID, TIMESTAMP
} from './bundle-helper.mjs';

const { UpperCore, Directory, createActions, PushMsg, Request, Response, MessageControl } = await loadBundle(
  'init_core(); init_actions(); const MessageControl = wireType("send_msg.proto", "MessageControl"); export { UpperCore, Directory, createActions, PushMsg, Request, Response, MessageControl };'
);
const text = [{ type: 'text', data: { text: 'offline reply fixture' } }];
const cores = new Set();
let clock = TIMESTAMP * 1000;
beforeEach((t) => {
  clock = TIMESTAMP * 1000;
  t.mock.method(Date, 'now', () => clock);
});
afterEach(async () => {
  await Promise.all([...cores].map((core) => core.close()));
  cores.clear();
});

function fixture({ result = 0, friends = [] } = {}) {
  const packets = [], events = [];
  const transport = {
    uin: SELF, isLoggedIn: true, businessPaused: false,
    async send(command, bytes) {
      assert.equal(command, 'MessageSvc.PbSendMsg', 'Unexpected external work is forbidden');
      packets.push({ command, bytes: Buffer.from(bytes), request: Request.decode(bytes) });
      return { body: Response.encode({
        result, errMsg: result ? 'fixture rejection' : '',
        privateSequence: 77, groupSequence: 88, timestamp1: TIMESTAMP
      }) };
    }
  };
  const directory = new Directory(transport);
  directory.cache.set('friends', { at: Date.now(), value: friends });
  const forbidNetwork = () => { throw Error('Network forbidden'); };
  const core = new UpperCore(transport, { directory, fetchImpl: forbidNetwork, webFetch: forbidNetwork });
  cores.add(core);
  core.on('message', (event) => events.push(event));
  core.sender.now = () => TIMESTAMP * 1000;
  core.sender.random = () => 123;
  core.sender.clientSequence = 1234;
  const actions = createActions(core, { appVersion: 'offline-test' });
  let sequence = 10;
  async function incoming({ type = 141, source = GROUP, from = PEER, fromUid = UID, selfEcho = false } = {}) {
    core.handlePacket({ cmd: 'trpc.msg.olpush.OlPushService.MsgPush', body: PushMsg.encode({ message: {
      responseHead: {
        fromUin: Number(selfEcho ? SELF : from), fromUid: selfEcho ? 'u_zyxwvutsrqponmlkjihgfe' : fromUid,
        toUin: Number(selfEcho ? from : SELF), toUid: selfEcho ? fromUid : 'u_zyxwvutsrqponmlkjihgfe',
        forward: { tempGroupUin: source, friendName: 'fixture' }
      },
      contentHead: { msgType: type, sequence: ++sequence, ntMsgSeq: sequence, timestamp: TIMESTAMP, msgId: sequence },
      body: { richText: { elems: [{ text: { str: 'offline incoming fixture' } }] } }
    } }) });
    await core.deliveryQueue;
  }
  return {
    transport, core, events, packets, incoming, actions,
    send: () => actions.send_private_msg({ user_id: PEER, message: text })
  };
}

function assertTemp(packet, source = GROUP, toUid = UID, clientSequence = 1235) {
  const r = packet.request;
  assert.deepEqual(r.routingHead, { grpTmp: { groupUin: BigInt(source), toUid } },
    'Temporary reply must carry proven source group and peer UID');
  assert.deepEqual(r.contentHead, { type: 1, subType: 0, c2cCmd: 0 });
  assert.equal(r.ctrl, undefined);
  assert.deepEqual(MessageControl.decode(r.syncCookie), { msgFlag: TIMESTAMP });
  // Hand-derived contentHead bytes preserve both explicit scalar zeros.
  assert.ok(packet.bytes.includes(Buffer.from([0x12, 0x06, 0x08, 0x01, 0x10, 0x00, 0x18, 0x00])));
  if (source === GROUP && toUid === UID) {
    // Hand-derived routing bytes: field1 -> grpTmp field3 -> groupUin3/toUid4.
    // Synthetic group 100000003 has varint 83 c2 d7 2f; the UID has 24 bytes.
    assert.ok(packet.bytes.includes(Buffer.concat([
      Buffer.from([0x0a, 0x21, 0x1a, 0x1f, 0x18, 0x83, 0xc2, 0xd7, 0x2f, 0x22, 0x18]),
      Buffer.from('u_abcdefghijklmnopqrstuv')
    ])));
  }
  assert.equal(r.clientSequence, clientSequence);
  assert.equal(r.messageBody.richText.elems[0].text.str, 'offline reply fixture');
}

function assertFriend(packet, to = PEER) {
  assert.deepEqual(packet.request.routingHead, { c2c: { uin: Number(to) } });
  assert.deepEqual(packet.request.contentHead, { type: 1, c2cCmd: 11 });
  assert.deepEqual(packet.request.ctrl, { msgFlag: TIMESTAMP });
  assert.equal(packet.request.syncCookie, undefined);
}

test('incoming141 through core/action/sender preserves source group and peer UID in wire', async () => {
  const f = fixture();
  await f.incoming();
  assert.equal(f.events.length, 1);
  assert.equal(f.events[0].temporaryGroupId, String(GROUP));
  await f.send();
  assert.equal(f.packets.length, 1);
  assertTemp(f.packets[0]);
});

test('ordinary friend send retains independently specified serialized fields', async () => {
  const f = fixture();
  await f.incoming({ type: 166 });
  await f.send();
  assertFriend(f.packets[0]);
  assert.deepEqual(f.packets[0].request, {
    routingHead: { c2c: { uin: 100000002 } },
    contentHead: { type: 1, c2cCmd: 11 },
    messageBody: { richText: { elems: [{ text: { str: 'offline reply fixture' } }] } },
    clientSequence: 1235,
    random: 123,
    ctrl: { msgFlag: 1700000000 }
  });
});

test('known cached friend keeps c2c even after temporary push', async () => {
  const f = fixture({ friends: [{ uin: PEER, uid: UID }] });
  await f.incoming();
  await f.send();
  assertFriend(f.packets[0]);
});

test('send_msg private uses retained provenance with no API group hint', async () => {
  const f = fixture();
  await f.incoming();
  await f.actions.send_msg({ message_type: 'private', user_id: PEER, message: text });
  assertTemp(f.packets[0]);
});

test('caller hints and normal group membership never synthesize a temporary session', async () => {
  const f = fixture();
  await f.actions.send_private_msg({ user_id: PEER, group_id: GROUP, toUid: UID, temporaryGroupId: GROUP, message: text });
  assertFriend(f.packets[0]);
  await f.incoming({ type: 82 });
  await f.send();
  assertFriend(f.packets[1]);
});

for (const value of [0, 1, 9999]) {
  test(`invalid or missing source ${value} cannot establish temporary route`, async () => {
    const f = fixture();
    await f.incoming({ source: value });
    await f.send();
    assertFriend(f.packets[0]);
  });
}

for (const value of ['', 'invalid-peer-uid']) {
  test(`missing or malformed peer UID ${JSON.stringify(value)} cannot establish temporary route`, async () => {
    const f = fixture();
    await f.incoming({ fromUid: value });
    await f.send();
    assertFriend(f.packets[0]);
  });
}

test('self echo cannot establish temporary route', async () => {
  const f = fixture();
  await f.incoming({ selfEcho: true });
  await f.send();
  assertFriend(f.packets[0]);
});

test('cache is per peer so another user cannot borrow source or UID', async () => {
  const f = fixture();
  await f.incoming();
  await f.actions.send_private_msg({ user_id: SECOND_PEER, message: text });
  assertFriend(f.packets[0], SECOND_PEER);
});

test('freshest valid141 replaces source and normal166 clears it', async () => {
  const f = fixture();
  await f.incoming();
  await f.incoming({ source: SECOND_GROUP });
  await f.send();
  assertTemp(f.packets[0], SECOND_GROUP);
  await f.incoming({ type: 166 });
  await f.send();
  assertFriend(f.packets[1]);
});

test('rejected temporary send does not retry or mark a sent record', async () => {
  const f = fixture({ result: 16 });
  await f.incoming();
  const before = f.core.index.byId.size;
  await assert.rejects(f.send(), /NERONET_SEND_REJECTED.*result=16/);
  assert.equal(f.packets.length, 1);
  assertTemp(f.packets[0]);
  assert.equal(f.core.index.byId.size, before);
});

test('ordinary result16 propagates once without inventing group fallback', async () => {
  const f = fixture({ result: 16 });
  await assert.rejects(f.send(), /NERONET_SEND_REJECTED.*result=16/);
  assert.equal(f.packets.length, 1);
  assertFriend(f.packets[0]);
});

test('cache survives same-account pause but not account switch', async () => {
  const f = fixture();
  await f.incoming();
  f.transport.businessPaused = true;
  await assert.rejects(f.send(), /UNAVAILABLE/);
  assert.equal(f.packets.length, 0);
  f.transport.businessPaused = false;
  await f.send();
  assertTemp(f.packets[0]);
  f.transport.uin = SECOND_PEER;
  await f.send();
  assertFriend(f.packets[1]);
  f.transport.uin = SELF;
  await f.send();
  assertFriend(f.packets[2]);
});

test('new core after restart has no route until fresh incoming141', async () => {
  const f = fixture();
  await f.incoming();
  const g = fixture();
  await g.send();
  assertFriend(g.packets[0]);
  await g.incoming();
  await g.send();
  assertTemp(g.packets[1], GROUP, UID, 1236);
});

test('expired route is unused after 30 minutes and can refresh from fresh141', async () => {
  const f = fixture();
  await f.incoming();
  clock += 30 * 60 * 1000 + 1;
  await f.send();
  assertFriend(f.packets[0]);
  await f.incoming();
  await f.send();
  assertTemp(f.packets[1], GROUP, UID, 1236);
});

test('route cache is bounded to 1024 peers', async () => {
  const f = fixture();
  await f.incoming();
  for (let i = 0; i < 1024; i++) await f.incoming({ from: String(200000000 + i) });
  await f.send();
  assertFriend(f.packets[0]);
});

test('group send remains on grp route even when private provenance exists', async () => {
  const f = fixture();
  await f.incoming();
  await f.actions.send_group_msg({ group_id: GROUP, message: text });
  assert.deepEqual(f.packets[0].request.routingHead, { grp: { groupCode: BigInt(GROUP) } });
  assert.deepEqual(f.packets[0].request.contentHead, { type: 1 });
});

test('close clears retained route metadata', async () => {
  const f = fixture();
  await f.incoming();
  await f.core.close();
  await f.send();
  assertFriend(f.packets[0]);
});

test('voice208 and file529 without provenance retain a proven temporary route', async () => {
  const f = fixture();
  await f.incoming();
  await f.incoming({ type: 208, source: 0 });
  await f.incoming({ type: 529, source: 0 });
  await f.send();
  assertTemp(f.packets[0]);
});
