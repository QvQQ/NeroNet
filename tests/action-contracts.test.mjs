import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundle, SELF, PEER, GROUP } from './bundle-helper.mjs';

const { createActions, parseGroupFlag } = await loadBundle(
  'init_actions(); export { createActions, parseGroupFlag };'
);

function fixture() {
  const calls = [];
  const record = (method, result = null) => async (...args) => {
    calls.push({ method, args });
    return result;
  };
  const core = {
    selfUin: SELF,
    sendMessage: record('sendMessage', { messageId: 42 }),
    sendForward: record('sendForward', { messageId: 43, resId: 'fixture' }),
    muteAll: record('muteAll'), muteMember: record('muteMember'), kickMember: record('kickMember'),
    setMemberCard: record('setMemberCard'), setGroupName: record('setGroupName'),
    answerGroupRequest: record('answerGroupRequest'),
    groupNotices: { publish: record('publish', { notice_id: 'fixture' }) }
  };
  return { calls, a: createActions(core, { appVersion: 'offline-test' }) };
}

for (const enable of [true, false]) {
  test(`whole-group mute ${enable} reaches core without inverted boolean`, async () => {
    const { a, calls } = fixture();
    await a.set_group_whole_ban({ group_id: GROUP, enable });
    assert.deepEqual(calls, [{ method: 'muteAll', args: [String(GROUP), enable] }]);
  });
}

for (const seconds of [0, 60]) {
  test(`member mute ${seconds}s preserves unmute/seconds semantics`, async () => {
    const { a, calls } = fixture();
    await a.set_group_ban({ group_id: GROUP, user_id: PEER, duration: seconds });
    assert.deepEqual(calls, [{ method: 'muteMember', args: [String(GROUP), PEER, seconds] }]);
  });
}

test('kick keeps target, rejection option and reason', async () => {
  const { a, calls } = fixture();
  await a.set_group_kick({ group_id: GROUP, user_id: PEER, reject_add_request: false, reason: 'fixture' });
  assert.deepEqual(calls, [{ method: 'kickMember', args: [String(GROUP), PEER, { rejectAddRequest: false, reason: 'fixture' }] }]);
});

test('clearing member card and setting group name preserve values', async () => {
  const { a, calls } = fixture();
  await a.set_group_card({ group_id: GROUP, user_id: PEER, card: '' });
  await a.set_group_name({ group_id: GROUP, group_name: 'fixture' });
  assert.deepEqual(calls, [
    { method: 'setMemberCard', args: [String(GROUP), PEER, ''] },
    { method: 'setGroupName', args: [String(GROUP), 'fixture'] }
  ]);
});

test('join rejection preserves opaque request flag and reason', async () => {
  const { a, calls } = fixture();
  const flag = `nn1:g:123:${GROUP}:1:0`;
  await a.set_group_add_request({ flag, approve: false, reason: 'fixture' });
  assert.deepEqual(calls, [{ method: 'answerGroupRequest', args: [flag, false, 'fixture'] }]);
});

test('unsupported legacy flag is rejected by the real parser', () => {
  assert.throws(() => parseGroupFlag('unsupported-opaque-legacy-flag'), /flag|request/i);
});

test('pinned notice retains content and group', async () => {
  const { a, calls } = fixture();
  await a._send_group_notice({ group_id: GROUP, content: 'fixture', pinned: 1 });
  assert.equal(calls[0].method, 'publish');
  assert.equal(calls[0].args[0].groupId, GROUP);
  assert.equal(calls[0].args[0].pinned, 1);
  assert.equal(calls[0].args[0].content, 'fixture');
});

for (const kind of ['group', 'private']) {
  test(`${kind} text, image, record and shared file payloads reach core`, async () => {
    const { a, calls } = fixture();
    const message = [
      { type: 'text', data: { text: 'fixture' } },
      { type: 'image', data: { file: 'base64://aGVsbG8=' } },
      { type: 'record', data: { file: 'base64://aGVsbG8=' } },
      { type: 'file', data: { file: new URL('./fixtures/offline.txt', import.meta.url).href, name: 'offline.txt' } }
    ];
    const response = await a[`send_${kind}_msg`]({ [kind === 'group' ? 'group_id' : 'user_id']: GROUP, message });
    assert.equal(response.message_id, 42);
    assert.deepEqual(calls, [{ method: 'sendMessage', args: [{ kind, id: String(GROUP) }, message] }]);
  });
}

for (const kind of ['group', 'private']) {
  test(`${kind} forward accepts node aliases`, async () => {
    const { a, calls } = fixture();
    const message = [{ type: 'node', data: { user_id: PEER, nickname: 'fixture', content: [{ type: 'text', data: { text: 'fixture' } }] } }];
    const response = await a[`send_${kind}_forward_msg`]({ [kind === 'group' ? 'group_id' : 'user_id']: GROUP, messages: message });
    assert.equal(response.message_id, 43);
    assert.equal(calls[0].method, 'sendForward');
    assert.deepEqual(calls[0].args[0], { kind, id: String(GROUP) });
    assert.equal(calls[0].args[1][0].userUin, PEER);
    assert.equal(calls[0].args[1][0].nickname, 'fixture');
    assert.deepEqual(calls[0].args[1][0].segments, message[0].data.content);
  });
}

test('invalid duration never reaches moderation core', async () => {
  const { a, calls } = fixture();
  await assert.rejects(a.set_group_ban({ group_id: GROUP, user_id: PEER, duration: -1 }));
  assert.deepEqual(calls, []);
});
