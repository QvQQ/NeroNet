import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadBundle, SELF, GROUP, TIMESTAMP } from './bundle-helper.mjs';

const { createActions, fetchGroupList, GROUP_LIST, Envelope } = await loadBundle(
  'init_contacts(); init_actions(); export { createActions, fetchGroupList, GROUP_LIST, Envelope };'
);
beforeEach((t) => t.mock.method(Date, 'now', () => TIMESTAMP * 1000));

async function groupWith(timestamp, absent = false) {
  const info = { groupName: 'fixture', memberCount: 2, memberMax: 200 };
  if (!absent) info.shutUpAllTimestamp = timestamp;
  const response = GROUP_LIST.response.encode({
    groups: [{ groupUin: GROUP, ...(absent ? {} : { info }) }]
  });
  let calls = 0;
  const transport = { async send(command, bytes) {
    calls++;
    assert.match(command, /0xfe5_2$/);
    const request = GROUP_LIST.request.decode(Envelope.decode(bytes).body);
    assert.equal(request.config.config1.field10, 1, 'Request includes whole-mute field');
    return { body: Envelope.encode({ command: 4069, subCommand: 2, errorCode: 0, body: response }) };
  } };
  const groups = await fetchGroupList(transport);
  assert.equal(calls, 1);
  return groups[0];
}

function actions(group) {
  return createActions({ selfUin: SELF, directory: {
    async groups() { return [group]; },
    async group(id) { assert.equal(String(id), String(GROUP)); return group; }
  } }, { appVersion: 'offline-test' });
}

test('all-member mute timestamp survives real wire decoding into directory', async () => {
  const group = await groupWith(4294967295);
  assert.equal(group.shutUpAllTimestamp, 4294967295);
});

test('enabled global mute is -1 in both OneBot detail and group list', async () => {
  const a = actions(await groupWith(4294967295));
  assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, -1);
  assert.equal((await a.get_group_list({}))[0].group_all_shut, -1);
});

test('explicit zero global mute is disabled', async () => {
  const a = actions(await groupWith(0));
  assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, 0);
});

test('future finite mute expiration is enabled', async () => {
  const a = actions(await groupWith(TIMESTAMP + 600));
  assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, -1);
});

test('past mute expiration is disabled', async () => {
  const a = actions(await groupWith(TIMESTAMP - 1));
  assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, 0);
});

test('missing enclosing group info stays unknown instead of becoming unmuted', async () => {
  const a = actions(await groupWith(undefined, true));
  assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, null);
  assert.equal((await a.get_group_list({}))[0].group_all_shut, null);
});

test('invalid internal mute values stay unknown', async () => {
  for (const value of [-1, NaN, '4294967295']) {
    const a = actions({ groupId: String(GROUP), name: 'fixture', shutUpAllTimestamp: value });
    assert.equal((await a.get_group_info({ group_id: GROUP })).group_all_shut, null);
  }
});
