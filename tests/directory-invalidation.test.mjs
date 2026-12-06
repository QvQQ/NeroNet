import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDirectoryBundle, SELF, PEER, GROUP, TIMESTAMP } from './directory-bundle-helper.mjs';

const b = await loadDirectoryBundle();
const turn = () => new Promise(setImmediate);
const outcome = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
const groups = (allShut) => [{ groupId: String(GROUP), name: 'offline group', memberCount: 2, maxMemberCount: 200, allShut }];
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function plannedDirectory(plans, options = {}) {
  let loads = 0;
  const directory = new b.Directory(null, { ...options, fetchers: { ...options.fetchers, groups: () => {
    const plan = plans[loads++];
    if (plan instanceof Error) throw plan;
    return plan?.promise ?? plan ?? groups(9);
  } } });
  return { directory, loads: () => loads };
}
function actionsFor(directory, extras = {}) {
  return b.createActions({ selfUin: SELF, directory, ...extras }, { appVersion: 'offline-test' });
}
async function readBoth(group) {
  const actions = actionsFor({ async groups() { return [group]; }, async group() { return group; } });
  return [(await actions.get_group_list({}))[0].group_all_shut,
    (await actions.get_group_info({ group_id: GROUP })).group_all_shut];
}
function oidbResponse(body, errorCode = 0, command = 4069, subCommand = 2) {
  return { body: b.Envelope.encode({ command, subCommand, errorCode, body }) };
}
const wireGroup = (value, { enclosing = true, scalar = true } = {}) => ({
  groupUin: GROUP,
  ...(enclosing ? { info: { groupName: 'offline group', memberCount: 2, memberMax: 200,
    ...(scalar ? { shutUpAllTimestamp: value } : {}) } } : {}),
});
async function fromWire(value, options) {
  return (await b.fetchGroupList({ async send(command, bytes) {
    assert.equal(command, 'OidbSvcTrpcTcp.0xfe5_2');
    const request = b.GROUP_LIST.request.decode(b.Envelope.decode(bytes).body);
    assert.equal(request.config.config1.field10, 1);
    return oidbResponse(b.GROUP_LIST.response.encode({ groups: [wireGroup(value, options)] }));
  } }))[0];
}

for (const [value, want] of [[0, 0], [1, -1], [604799, -1], [TIMESTAMP - 1, -1],
  [TIMESTAMP, -1], [TIMESTAMP + 600, -1], [4294967295, -1]]) {
  test(`wire/list/info: uint32 ${value} yields ${want} regardless of wall clock`, async () => {
    const group = await fromWire(value);
    assert.equal(group.allShut, value);
    assert.deepEqual(await readBoth(group), [want, want]);
  });
}
test('present wire info with omitted scalar defaults to unmuted', async () => {
  assert.deepEqual(await readBoth(await fromWire(undefined, { scalar: false })), [0, 0]);
});
test('missing wire info stays unknown in list and info', async () => {
  assert.deepEqual(await readBoth(await fromWire(undefined, { enclosing: false })), [null, null]);
});
for (const [label, value] of [
  ['undefined', undefined], ['null', null], ['negative', -1], ['negative fraction', -0.5],
  ['fraction', 0.5], ['above uint32', 4294967296], ['NaN', NaN], ['infinity', Infinity],
  ['negative infinity', -Infinity], ['numeric string', '4294967295'], ['zero string', '0'],
  ['empty string', ''], ['true', true], ['false', false], ['object', {}], ['array', []],
  ['boxed number', new Number(1)], ['bigint', 1n], ['symbol', Symbol('invalid')],
]) {
  test(`list/info: invalid or missing internal ${label} is null`, async () => {
    assert.deepEqual(await readBoth({ ...groups(0)[0], allShut: value }), [null, null]);
  });
}
test('an absent internal allShut property is unknown; numeric negative zero is zero', async () => {
  assert.deepEqual(await readBoth({ groupId: String(GROUP), name: 'offline group' }), [null, null]);
  assert.deepEqual(await readBoth(groups(-0)[0]), [0, 0]);
});

test('same-generation ordinary and fresh queries coalesce, then cache the successful result', async () => {
  const pending = deferred();
  const f = plannedDirectory([pending]);
  const readers = [f.directory.groups(), f.directory.groups({ fresh: true }), f.directory.groups({ fresh: true })];
  await turn();
  assert.equal(f.loads(), 1);
  pending.resolve(groups(0));
  for (const value of await Promise.all(readers)) assert.equal(value[0].allShut, 0);
  assert.equal((await f.directory.groups())[0].allShut, 0);
  assert.equal(f.loads(), 1);
});

for (const oldOutcome of ['success', 'failure']) {
  test(`old ${oldOutcome} finishes first without detaching two concurrent new fresh queries`, async () => {
    const old = deferred(), current = deferred();
    const f = plannedDirectory([old, current]);
    const before = f.directory.groups();
    const checkedBefore = oldOutcome === 'failure' ? assert.rejects(before, /OLD_FAILED/) : before;
    await turn();
    f.directory.invalidate('groups');
    const after = [outcome(f.directory.groups({ fresh: true })), outcome(f.directory.groups({ fresh: true }))];
    await turn();
    const loadsAfterInvalidation = f.loads();
    oldOutcome === 'failure' ? old.reject(new Error('OLD_FAILED')) : old.resolve(groups(0));
    await checkedBefore;
    after.push(outcome(f.directory.groups({ fresh: true })));
    await turn();
    const loadsAfterOldSettles = f.loads();
    current.resolve(groups(1));
    const results = await Promise.all(after);
    assert.equal(loadsAfterInvalidation, 2, 'post-invalidation queries must start a new load');
    assert.equal(loadsAfterOldSettles, 2, 'old finally must not detach the current load');
    for (const result of results) {
      assert.equal(result.error, undefined);
      assert.equal(result.value[0].allShut, 1);
    }
  });
}

test('an old success finishing last cannot overwrite the current successful cache', async () => {
  const old = deferred(), current = deferred();
  const f = plannedDirectory([old, current]);
  const before = f.directory.groups();
  await turn();
  f.directory.invalidate('groups');
  const after = f.directory.groups();
  await turn();
  const loadCount = f.loads();
  current.resolve(groups(1)); old.resolve(groups(0));
  await before;
  assert.equal((await after)[0].allShut, 1);
  assert.equal((await f.directory.groups())[0].allShut, 1);
  assert.equal(loadCount, 2);
  assert.equal(f.loads(), 2);
});

test('an old failure finishing last cannot poison a later cache-expiry reload', async () => {
  let now = 0;
  const old = deferred(), current = deferred();
  const f = plannedDirectory([old, current, groups(2)], { now: () => now, ttlMs: 10, failureMs: 100 });
  const before = assert.rejects(f.directory.groups(), /OLD_FAILED/);
  await turn();
  f.directory.invalidate('groups');
  const after = f.directory.groups();
  const checkedAfter = after.then((value) => ({ value }), (error) => ({ error }));
  await turn();
  current.resolve(groups(1));
  // Do not wait on a stale joined reader in the RED implementation.
  await turn();
  old.reject(new Error('OLD_FAILED'));
  await before;
  const result = await checkedAfter;
  assert.equal(result.error, undefined, 'new generation must not inherit the old failure');
  assert.equal(result.value[0].allShut, 1);
  now = 10;
  assert.equal((await f.directory.groups())[0].allShut, 2);
  assert.equal(f.loads(), 3);
});

test('an old success cannot clear the current generation failure cooldown', async () => {
  const old = deferred(), current = deferred();
  const f = plannedDirectory([old, current], { now: () => 100 });
  const before = f.directory.groups();
  await turn();
  f.directory.invalidate('groups');
  const after = f.directory.groups();
  const checkedAfter = after.then((value) => ({ value }), (error) => ({ error }));
  await turn();
  current.reject(new Error('CURRENT_FAILED'));
  // In RED no caller reached this fixture; mark its rejection handled too.
  current.promise.catch(() => {});
  await turn();
  old.resolve(groups(0));
  await before;
  const result = await checkedAfter;
  assert.match(result.error?.message ?? '', /CURRENT_FAILED/);
  await assert.rejects(f.directory.groups(), /CURRENT_FAILED/);
  assert.equal(f.loads(), 2);
});

test('invalidating a cached failure allows an ordinary query to retry immediately', async () => {
  const f = plannedDirectory([new Error('CACHED_FAILED'), groups(1)], { now: () => 100 });
  await assert.rejects(f.directory.groups(), /CACHED_FAILED/);
  await assert.rejects(f.directory.groups(), /CACHED_FAILED/);
  assert.equal(f.loads(), 1);
  f.directory.invalidate('groups');
  assert.equal((await f.directory.groups())[0].allShut, 1);
  assert.equal(f.loads(), 2);
});

test('invalidated old failure cannot recreate cooldown before a new query starts', async () => {
  const old = deferred();
  const f = plannedDirectory([old, groups(1)], { now: () => 100 });
  const before = assert.rejects(f.directory.groups(), /OLD_FAILED/);
  await turn();
  f.directory.invalidate('groups');
  old.reject(new Error('OLD_FAILED'));
  await before;
  assert.equal((await f.directory.groups())[0].allShut, 1);
  assert.equal(f.loads(), 2);
});

test('synchronous fetch errors retain cooldown and fresh bypass without promise-initialization errors', async () => {
  const f = plannedDirectory([new Error('SYNC_FAILED'), groups(1)], { now: () => 100 });
  await assert.rejects(f.directory.groups(), /SYNC_FAILED/);
  await assert.rejects(f.directory.groups(), /SYNC_FAILED/);
  assert.equal(f.loads(), 1);
  assert.equal((await f.directory.groups({ fresh: true }))[0].allShut, 1);
  assert.equal(f.loads(), 2);
});

test('invalidating groups preserves unrelated cached data, failure cooldown and pending work', async () => {
  let membersLoads = 0, profileLoads = 0, friendsLoads = 0;
  const friends = deferred();
  const f = plannedDirectory([groups(0), groups(1)], { now: () => 100, fetchers: {
    members: async () => { membersLoads++; return [{ uin: PEER, uid: 'u_peer', nickname: 'offline' }]; },
    profile: () => { profileLoads++; throw new Error('PROFILE_FAILED'); },
    friends: () => { friendsLoads++; return friends.promise; },
  } });
  await f.directory.groups();
  await f.directory.members(GROUP);
  await assert.rejects(f.directory.profile(PEER), /PROFILE_FAILED/);
  const firstFriends = f.directory.friends();
  await turn();
  f.directory.invalidate('groups');
  const secondFriends = f.directory.friends({ fresh: true });
  await f.directory.members(GROUP);
  await assert.rejects(f.directory.profile(PEER), /PROFILE_FAILED/);
  assert.equal((await f.directory.groups())[0].allShut, 1);
  await turn();
  friends.resolve([]);
  await Promise.all([firstFriends, secondFriends]);
  assert.equal(membersLoads, 1);
  assert.equal(profileLoads, 1);
  assert.equal(friendsLoads, 1);
});

test('invalidating one member-list key preserves a different member-list cache', async () => {
  const calls = [];
  const directory = new b.Directory(null, { fetchers: { members: async (groupId) => {
    calls.push(groupId); return [{ uin: PEER, uid: 'u_peer' }];
  } } });
  await directory.members('101'); await directory.members('102');
  directory.invalidate('members:101');
  await directory.members('102'); await directory.members('101');
  assert.deepEqual(calls, ['101', '102', '101']);
});

test('generation-map eviction cannot revive an invalidated request', async () => {
  const old = deferred();
  const f = plannedDirectory([old, groups(1)], { maxEntries: 1 });
  const before = f.directory.groups();
  await turn();
  f.directory.invalidate('groups');
  f.directory.invalidate(`profile:${PEER}`);
  old.resolve(groups(0));
  await before;
  assert.equal((await f.directory.groups())[0].allShut, 1);
  assert.equal(f.loads(), 2);
});

function wireFixture({ initial = 0, holdFirst = false, muteError = 0 } = {}) {
  let state = initial, reads = 0;
  const held = deferred();
  const transport = { uin: SELF, isLoggedIn: true, businessPaused: false, async send(command, bytes) {
    const env = b.Envelope.decode(bytes);
    if (command === 'OidbSvcTrpcTcp.0xfe5_2') {
      const request = b.GROUP_LIST.request.decode(env.body);
      assert.equal(request.config.config1.field10, 1);
      const snapshot = state;
      if (++reads === 1 && holdFirst) await held.promise;
      return oidbResponse(b.GROUP_LIST.response.encode({ groups: [wireGroup(snapshot)] }));
    }
    assert.equal(command, 'OidbSvcTrpcTcp.0x89a_0');
    const request = b.GROUP_ADMIN_SERVICES.muteAll.request.decode(env.body);
    assert.equal(request.groupUin, GROUP);
    if (!muteError) state = request.muteState.state ?? 0;
    return oidbResponse(Buffer.alloc(0), muteError, 2202, 0);
  } };
  const directory = new b.Directory(transport);
  const core = new b.UpperCore(transport, { directory });
  const actions = b.createActions(core, { appVersion: 'offline-test' });
  return { directory, core, actions, reads: () => reads, release: held.resolve,
    state(value) { state = value; } };
}
function mutePacket(duration) {
  return { cmd: b.MSG_PUSH_COMMAND, body: b.PushMsg.encode({ message: {
    responseHead: {}, contentHead: { msgType: 732, subType: 12, timestamp: TIMESTAMP },
    body: { msgContent: b.GroupMute.encode({ groupUin: GROUP,
      data: { timestamp: TIMESTAMP, state: { duration } } }) },
  } }) };
}

for (const noCache of [false, true]) {
  test(`successful mute action isolates pre-mutation reads for no_cache=${noCache}`, async () => {
    const f = wireFixture({ holdFirst: true });
    const before = f.actions.get_group_info({ group_id: GROUP });
    await turn();
    assert.equal(await f.actions.set_group_whole_ban({ group_id: GROUP, enable: true }), null);
    const after = f.actions.get_group_info({ group_id: GROUP, no_cache: noCache });
    await turn();
    const reads = f.reads();
    f.release();
    assert.equal((await before).group_all_shut, 0, 'already-started callers retain their snapshot');
    assert.equal((await after).group_all_shut, -1);
    assert.equal(reads, 2);
    assert.equal((await f.actions.get_group_list({}))[0].group_all_shut, -1);
    assert.equal(f.reads(), 2);
  });
}
for (const duration of [0, 4294967295]) {
  test(`whole-mute push ${duration} isolates the old in-flight wire response`, async () => {
    const f = wireFixture({ initial: duration ? 0 : 1, holdFirst: true });
    const before = f.actions.get_group_info({ group_id: GROUP });
    await turn();
    f.state(duration);
    f.core.handlePacket(mutePacket(duration));
    await f.core.deliveryQueue;
    const after = f.actions.get_group_list({ no_cache: true });
    await turn();
    const reads = f.reads();
    f.release(); await before;
    assert.equal((await after)[0].group_all_shut, duration ? -1 : 0);
    assert.equal(reads, 2);
    assert.equal((await f.actions.get_group_info({ group_id: GROUP })).group_all_shut, duration ? -1 : 0);
    assert.equal(f.reads(), 2);
  });
}

test('no_cache still bypasses a completed snapshot through list and info', async () => {
  const f = wireFixture();
  assert.equal((await f.actions.get_group_info({ group_id: GROUP })).group_all_shut, 0);
  f.state(1);
  assert.equal((await f.actions.get_group_list({}))[0].group_all_shut, 0);
  assert.equal((await f.actions.get_group_list({ no_cache: true }))[0].group_all_shut, -1);
  assert.equal(f.reads(), 2);
});
for (const enable of [true, false]) {
  test(`whole mute enable=${enable} keeps uint32 action/OIDB encoding and serial invalidation`, async () => {
    const f = wireFixture({ initial: enable ? 0 : 1 });
    await f.actions.get_group_list({});
    await f.actions.set_group_whole_ban({ group_id: GROUP, enable });
    assert.equal((await f.actions.get_group_info({ group_id: GROUP })).group_all_shut, enable ? -1 : 0);
    assert.equal(f.reads(), 2);
  });
}
test('failed mute OIDB ACK preserves the successful directory snapshot and returns failure', async () => {
  const f = wireFixture({ muteError: 123 });
  await f.actions.get_group_list({});
  const dispatch = b.createDispatcher(f.actions, new Set(['set_group_whole_ban']));
  const result = await dispatch('set_group_whole_ban', { group_id: GROUP, enable: true });
  assert.equal(result.retcode, 100);
  assert.match(result.wording, /NERONET_OIDB_FAILED/);
  assert.equal((await f.actions.get_group_info({ group_id: GROUP })).group_all_shut, 0);
  assert.equal(f.reads(), 1);
});
test('group-admin remains opt-in while list and info remain readable by default', () => {
  const defaults = b.resolveActionPolicy(null).actions;
  assert.equal(defaults.has('set_group_whole_ban'), false);
  assert.equal(defaults.has('get_group_list'), true);
  assert.equal(defaults.has('get_group_info'), true);
  assert.equal(b.resolveActionPolicy({ profiles: ['group-admin'] }).actions.has('set_group_whole_ban'), true);
});

for(const kind of ['profile','members','friends'])test(`late invalidated ${kind} result cannot overwrite current UID index`,async()=>{
  const old=deferred(),current=deferred(),learned=new Map();let loads=0;
  const values=uid=>kind==='profile'?{uin:String(PEER),uid}:[{uin:String(PEER),uid}];
  const directory=new b.Directory(null,{learnUid:(uin,uid)=>learned.set(uin,uid),fetchers:{[kind]:()=>++loads===1?old.promise:current.promise}});
  const key=kind==='profile'?`profile:${PEER}`:kind==='members'?`members:${GROUP}`:'friends';
  const read=()=>kind==='profile'?directory.profile(String(PEER)):kind==='members'?directory.members(String(GROUP)):directory.friends();
  const before=read();await turn();directory.invalidate(key);const after=read();await turn();
  current.resolve(values('u_zyxwvutsrqponmlkjihgfe'));await after;
  old.resolve(values('u_abcdefghijklmnopqrstuv'));await before;
  assert.equal(learned.get(String(PEER)),'u_zyxwvutsrqponmlkjihgfe');
});
