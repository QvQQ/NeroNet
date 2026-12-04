import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundle, SELF, PEER, GROUP, UID, TIMESTAMP } from './bundle-helper.mjs';

const { decodeMessagePush, messageEvent, PushMsg } = await loadBundle(
  'init_inbound(); init_events(); export { decodeMessagePush, messageEvent, PushMsg };'
);
const incomingText = 'offline incoming fixture';

function incoming(type, extra = {}) {
  return PushMsg.encode({ message: {
    responseHead: {
      fromUin: Number(PEER), fromUid: UID, toUin: Number(SELF),
      toUid: 'u_zyxwvutsrqponmlkjihgfe', ...extra
    },
    contentHead: { msgType: type, timestamp: TIMESTAMP, sequence: 123, ntMsgSeq: 456, msgId: 987 },
    body: { richText: { elems: [{ text: { str: incomingText } }] } }
  } });
}

test('temporary messages reach OneBot as private events with group provenance', () => {
  const decoded = decodeMessagePush(incoming(141, {
    forward: { tempGroupUin: GROUP, friendName: 'fixture' }
  }), SELF);
  assert.equal(decoded.kind, 'private');
  assert.equal(decoded.peer, PEER);
  const event = messageEvent({ ...decoded, messageId: 77 }, SELF);
  assert.equal(event.post_type, 'message');
  assert.equal(event.message_type, 'private');
  assert.equal(event.sub_type, 'group');
  assert.equal(event.group_id, GROUP);
  assert.equal(event.raw_message, incomingText);
  assert.deepEqual(event.message, [{ type: 'text', data: { text: incomingText } }]);
});

test('normal friend messages retain friend subtype and no group id', () => {
  const decoded = decodeMessagePush(incoming(166), SELF);
  const event = messageEvent({ ...decoded, messageId: 78 }, SELF);
  assert.equal(event.message_type, 'private');
  assert.equal(event.sub_type, 'friend');
  assert.equal(event.group_id, undefined);
  assert.equal(event.raw_message, incomingText);
});

test('unknown service messages stay unhandled', () => {
  assert.equal(decodeMessagePush(incoming(999), SELF).kind, 'unhandled');
});

test('group messages remain group events', () => {
  const decoded = decodeMessagePush(incoming(82, {
    grp: { groupUin: GROUP, memberName: 'fixture' }
  }), SELF);
  const event = messageEvent({ ...decoded, messageId: 79 }, SELF);
  assert.equal(event.message_type, 'group');
  assert.equal(event.group_id, GROUP);
  assert.equal(event.raw_message, incomingText);
});
