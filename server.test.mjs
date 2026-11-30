import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { Device } from './desktop/device.mjs';
import pg from 'pg';

async function start(dataDir, databaseUrl = '') {
  const processHandle = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1', PORT: '0', DATA_DIR: dataDir, DATABASE_URL: databaseUrl,
      RELAY_REQUIRE_DATABASE: databaseUrl ? '1' : '0', RENDER: 'false',
      ALLOWED_ORIGINS: 'https://client.example', ICE_SERVERS: '[{"urls":"stun:stun.example:3478"}]',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const lines = createInterface({ input: processHandle.stdout });
    const line = await Promise.race([
      once(lines, 'line').then(([value]) => value),
      once(processHandle, 'exit').then(([code]) => { throw new Error('Server exited with code ' + code); }),
    ]);
    const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(origin, line);
    return {
      origin,
      stop: async () => {
        if (processHandle.exitCode !== null || processHandle.signalCode !== null) return;
        const exited = once(processHandle, 'exit');
        processHandle.kill();
        await exited;
      },
    };
  } catch (error) {
    processHandle.kill();
    throw error;
  }
}
async function api(server, path, { expected = 200, method = 'GET', token, body } = {}) {
  const response = await fetch(server.origin + '/api/' + path, {
    method,
    headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, expected, path);
  return response.json();
}
const post = (server, path, token, body, expected) => api(server, path, { token, body, expected, method: 'POST' });


async function connect(server, account, device) {
  const controller = new AbortController();
  const response = await fetch(server.origin + '/api/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bundle: device.bundle() }),
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  return {
    close: () => controller.abort(),
    async next(type) {
      while (true) {
        const split = buffer.indexOf('\n\n');
        if (split >= 0) {
          const frame = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          if (frame.startsWith('event: ' + type + '\n')) return JSON.parse(frame.split('\ndata: ')[1]);
          continue;
        }
        const { value, done } = await reader.read();
        assert.equal(done, false);
        buffer += value;
      }
    },
  };
}
const bytes = value => Buffer.from(value).toString('base64');

test('Relay only persists accounts and Junctions while libsignal delivers local-only content', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'relay-chat-'));
  const aliceKey = randomBytes(32);
  const bobKey = randomBytes(32);
  const aliceDb = join(directory, 'alice.sqlite');
  const bobDb = join(directory, 'bob.sqlite');
  const serverDir = join(directory, 'service');
  let server;
  let aliceDevice;
  let bobDevice;
  let aliceLive;
  let bobLive;
  let database;
  let databaseUrl = '';
  const schema = 'relay_test_' + randomUUID().replaceAll('-', '');
  t.after(async () => {
    aliceLive?.close();
    bobLive?.close();
    await server?.stop();
    aliceDevice?.db.close();
    bobDevice?.db.close();
    if (database) {
      try { await database.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
      finally { await database.end(); }
    }
    await rm(directory, { force: true, recursive: true });
  });
  if (process.env.TEST_DATABASE_URL) {
    database = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await database.connect();
    await database.query('CREATE SCHEMA ' + schema);
    const target = new URL(process.env.TEST_DATABASE_URL);
    target.searchParams.set('options', '-c search_path=' + schema);
    databaseUrl = target.href;
  }
  server = await start(serverDir, databaseUrl);
  assert.equal((await api(server, 'info')).protocol, 2);
  const preflight = await fetch(server.origin + '/api/events', {
    method: 'OPTIONS', headers: { Origin: 'relay://app', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'relay://app');
  const register = name => post(server, 'register', null, { name, handle: name.toLowerCase(), password: 'test-password' });
  const alice = await register('Alice');
  const bob = await register('Bob');
  const outsider = await register('Morgan');
  const junction = await post(server, 'junctions', alice.token, { name: 'Friends' }, 201);
  await post(server, 'junctions', alice.token, { name: 'Family' }, 201);
  const suffix = '?junction=' + junction.id;
  const invite = await api(server, 'invite' + suffix, { token: alice.token });
  await api(server, 'state' + suffix, { token: outsider.token, expected: 404 });
  await post(server, 'junctions/join', bob.token, { invite: invite.code });
  const state = await api(server, 'state' + suffix, { token: alice.token });
  assert.equal(state.junctions.length, 2);
  assert.equal((await api(server, 'state' + suffix, { token: bob.token })).junctions.length, 1);
  assert.equal(state.junction, junction.id);
  await post(server, 'rooms', bob.token, { junction: junction.id, name: 'blocked', kind: 'text' }, 403);

  aliceDevice = new Device(aliceDb, aliceKey, alice.user.id);
  bobDevice = new Device(bobDb, bobKey, bob.user.id);
  aliceLive = await connect(server, alice, aliceDevice);
  bobLive = await connect(server, bob, bobDevice);
  await aliceLive.next('ready');
  await bobLive.next('ready');

  const dm = 'dm.' + [alice.user.id, bob.user.id].sort().join('.');
  const room = state.rooms[0].id;
  const peers = await api(server, 'peers' + suffix + '&room=' + dm, { token: alice.token });
  assert.deepEqual(peers.map(peer => peer.id), [bob.user.id]);
  await api(server, 'peers' + suffix + '&room=' + dm, { token: outsider.token, expected: 404 });
  const plaintext = 'User-only test message with a secret attachment';
  const outgoing = await aliceDevice.prepare(junction.id, dm, 'create', {
    text: plaintext, attachment: { name: 'private.txt', data: bytes('private-file-content') },
  }, peers);
  const [first] = outgoing.envelopes;
  assert.equal(first.type, 3);
  assert.equal((await post(server, 'relay', alice.token, { ...first, junction: junction.id, room: dm })).forwarded, true);
  const frame = await bobLive.next('encrypted');
  assert.equal(frame.ciphertext, first.ciphertext);
  assert.ok(!JSON.stringify(frame).includes(plaintext));
  await assert.rejects(bobDevice.receive({ ...frame, room }), /routing data/);
  const change = await bobDevice.receive(frame);
  assert.equal(change.message.text, plaintext);
  assert.equal(bobDevice.attachment(junction.id, dm, change.message.id), bytes('private-file-content'));
  await assert.rejects(bobDevice.receive(frame));
  assert.deepEqual(bobDevice.directRooms(junction.id).map(room => room.id), [dm]);

  const reverse = await api(server, 'peers' + suffix + '&room=' + room, { token: bob.token });
  const reply = await bobDevice.prepare(junction.id, room, 'create', { text: 'Junction channel reply' }, reverse);
  assert.equal(reply.envelopes[0].type, 2);
  await post(server, 'relay', bob.token, { ...reply.envelopes[0], junction: junction.id, room });
  assert.equal((await aliceDevice.receive(await aliceLive.next('encrypted'))).message.text, 'Junction channel reply');
  const aliceSecurity = await aliceDevice.security(bob.user.id);
  assert.equal(aliceSecurity.number, (await bobDevice.security(alice.user.id)).number);
  await aliceDevice.verify(bob.user.id, aliceSecurity.number);
  assert.equal((await aliceDevice.security(bob.user.id)).verified, true);

  const studio = await post(server, 'rooms', alice.token, { junction: junction.id, name: 'Studio', kind: 'voice' }, 201);
  await post(server, 'voice', alice.token, { junction: junction.id, room: studio.id, action: 'join' });
  await post(server, 'voice', bob.token, { junction: junction.id, room: studio.id, action: 'join' });
  const studioPeers = await api(server, 'peers' + suffix + '&room=' + studio.id, { token: alice.token });
  const signal = { description: { type: 'offer', sdp: 'test-SDP' } };
  const voice = await aliceDevice.prepareVoice(junction.id, studio.id, studioPeers[0], signal);
  await post(server, 'relay', alice.token, { ...voice, junction: junction.id, room: studio.id });
  assert.deepEqual(await bobDevice.receive(await bobLive.next('encrypted')), { action: 'voice', signal });
  assert.deepEqual(bobDevice.history(junction.id, studio.id), []);

  await post(server, 'logout', bob.token, {});
  bobLive.close();
  const offline = await post(server, 'relay', alice.token, {
    ...first, envelope: randomUUID(), junction: junction.id, room: dm,
  });
  assert.equal(offline.forwarded, false);
  await api(server, 'messages' + suffix, { token: alice.token, expected: 404 });

  let persisted;
  if (database) {
    const { rows } = await database.query('SELECT metadata FROM ' + schema + '.relay_metadata');
    assert.equal(rows.length, 1);
    persisted = JSON.stringify(rows[0].metadata);
    await assert.rejects(readdir(serverDir), { code: 'ENOENT' });
  } else {
    persisted = await readFile(join(serverDir, 'relay.json'), 'utf8');
    assert.deepEqual((await readdir(serverDir)).sort(), ['relay.json']);
  }
  assert.deepEqual(Object.keys(JSON.parse(persisted)).sort(), ['junctions', 'sessions', 'users']);
  for (const forbidden of [plaintext, first.ciphertext, 'private.txt', 'private-file-content', 'test-SDP',
    aliceDevice.bundle().identity, bobDevice.bundle().identity, 'test-password', dm]) {
    assert.ok(!persisted.includes(forbidden), 'Found unexpected server-side content.');
  }
  bobDevice.db.close();
  assert.ok(!(await readFile(bobDb)).includes(Buffer.from(plaintext)));
  bobDevice = new Device(bobDb, bobKey, bob.user.id);
  assert.equal(bobDevice.history(junction.id, dm)[0].text, plaintext);

  aliceLive.close();
  await server.stop();
  server = await start(serverDir, databaseUrl);
  assert.equal((await api(server, 'state' + suffix, { token: alice.token })).name, 'Friends');
  assert.equal((await api(server, 'state' + suffix, { token: alice.token })).members.find(user => user.id === bob.user.id).status, 'offline');
});
