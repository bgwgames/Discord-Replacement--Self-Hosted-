import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { openStorage } from './relay-storage.mjs';

const env = process.env;
const host = env.HOST || '127.0.0.1';
const data = resolve(env.DATA_DIR || 'data/relay-v2');
const origins = new Set(['relay://app', ...(env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)]);
const iceServers = JSON.parse(env.ICE_SERVERS || '[]');
if (!Array.isArray(iceServers)) throw new Error('ICE_SERVERS must be a JSON array.');
const palette = ['violet', 'teal', 'orange', 'pink', 'blue', 'gold'];
const connections = new Map();
const voice = new Map();
const presence = new Map();
const attempts = new Map();
const scryptAsync = promisify(scrypt);
const token = () => randomBytes(24).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
let users, sessions, junctions;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const relayLimit = 16 * 1024 * 1024;

function maps(state) {
  return {
    users: new Map(state.users.map(user => [user.id, user])),
    sessions: new Map(Object.entries(state.sessions)),
    junctions: new Map(state.junctions.map(junction => [junction.id, junction])),
  };
}
function snapshot({ users, sessions, junctions }) {
  return { users: [...users.values()], sessions: Object.fromEntries(sessions), junctions: [...junctions.values()] };
}
async function initializeStorage() {
  try {
    const store = await openStorage({ directory: data, databaseUrl: env.DATABASE_URL,
      requireDatabase: env.RELAY_REQUIRE_DATABASE === '1' || env.RENDER === 'true' });
    return { store, initial: maps(await store.load()) };
  } catch (error) {
    console.error('Relay could not open its metadata storage. Check the storage configuration and database connectivity.',
      error.code || error.name);
    process.exit(1);
  }
}
const { store, initial } = await initializeStorage();
({ users, sessions, junctions } = initial);
let writes = Promise.resolve();
function changeMetadata(change) {
  const operation = writes.then(async () => {
    const draft = structuredClone({ users, sessions, junctions });
    const value = change(draft);
    try {
      await store.save(snapshot(draft));
    } catch (error) {
      console.error('Relay metadata write failed:', error.code || error.name);
      try { ({ users, sessions, junctions } = maps(await store.load())); }
      catch { /* A later write can retry once the store is available. */ }
      fail(503, 'Relay metadata storage is temporarily unavailable. Try again.');
    }
    ({ users, sessions, junctions } = draft);
    return value;
  });
  writes = operation.catch(() => {});
  return operation;
}
function json(res, value, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
async function body(req, limit = 32_768) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') ?? {}; }
  catch { fail(400, 'Invalid JSON.'); }
}
function profile(user, junction) {
  return {
    id: user.id, name: user.name, color: user.color, role: junction?.owner === user.id ? 'admin' : 'member',
    status: connections.has(user.id) ? presence.get(user.id) || 'online' : 'offline',
  };
}
function summary(junction, user) {
  return { id: junction.id, name: junction.name, owner: junction.owner === user.id };
}
function requireJunction(id, user) {
  const junction = junctions.get(id);
  if (!junction?.members.includes(user.id)) fail(404, 'Junction not found.');
  return junction;
}
function requireRoom(junction, id, user) {
  const room = junction.rooms.find(item => item.id === id);
  if (room) return room;
  const parts = typeof id === 'string' ? id.split('.') : [];
  if (parts.length === 3 && parts[0] === 'dm' && parts[1] < parts[2] &&
      parts.slice(1).every(member => junction.members.includes(member)) && parts.includes(user.id)) {
    return { id, kind: 'dm', members: parts.slice(1) };
  }
  fail(404, 'Channel not found.');
}
function send(id, type, payload) {
  const entry = connections.get(id);
  if (!entry || entry.res.destroyed || entry.res.writableEnded || entry.expires <= Date.now()) return false;
  const frame = 'event: ' + type + '\ndata: ' + JSON.stringify(payload) + '\n\n';
  if (entry.res.writableLength + Buffer.byteLength(frame) > 2 * relayLimit) {
    entry.res.destroy();
    return false;
  }
  entry.res.write(frame);
  return true;
}
function refresh(junction) {
  for (const id of junction.members) send(id, 'refresh', {});
}
function refreshMemberships(id) {
  for (const junction of junctions.values()) if (junction.members.includes(id)) refresh(junction);
}
function leaveVoice(id) {
  for (const [room, participants] of voice) {
    participants.delete(id);
    if (!participants.size) voice.delete(room);
  }
}
function issueSession(sessions, user) {
  const secret = token();
  for (const [key, session] of sessions) if (session.expires <= Date.now()) sessions.delete(key);
  sessions.set(digest(secret), { user: user.id, expires: Date.now() + 30 * 86400_000 });
  return { token: secret, user: profile(user) };
}
function stream(res, user, active, sessionId, input) {
  const bundle = input.bundle;
  const fields = ['identity', 'signed', 'signedSignature', 'kyber', 'kyberSignature'];
  if (!bundle || !Number.isInteger(bundle.registration) || bundle.registration < 1 || bundle.registration > 16383 ||
      !fields.every(field => typeof bundle[field] === 'string' && /^[a-zA-Z0-9+/]+={0,2}$/.test(bundle[field]) && bundle[field].length <= 2400) ||
      !['signedId', 'kyberId'].every(field => Number.isInteger(bundle[field]) && bundle[field] > 0 && bundle[field] <= 0x7fffffff)) {
    fail(400, 'Valid Signal public keys are required.');
  }
  if (connections.has(user.id)) fail(409, 'This account is already connected on another client.');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  const entry = { res, bundle: { registration: bundle.registration, signedId: bundle.signedId, kyberId: bundle.kyberId,
    ...Object.fromEntries(fields.map(field => [field, bundle[field]])) }, sessionId, expires: active.expires };
  connections.set(user.id, entry);
  send(user.id, 'ready', {});
  refreshMemberships(user.id);
  const heartbeat = setInterval(() => {
    if (Date.now() >= active.expires) res.end();
    else res.write(': heartbeat\n\n');
  }, 20_000);
  res.on('close', () => {
    clearInterval(heartbeat);
    if (connections.get(user.id) !== entry) return;
    connections.delete(user.id);
    presence.delete(user.id);
    leaveVoice(user.id);
    refreshMemberships(user.id);
  });
}
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;
  const origin = req.headers.origin;
  if (origins.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (method === 'OPTIONS' && path.startsWith('/api/')) {
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    return res.writeHead(origins.has(origin) ? 204 : 403).end();
  }
  if (path === '/' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" });
    return res.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Relay</title><h1>Relay</h1><p>Open the Relay desktop client to sign in and connect to your Junctions.</p></html>');
  }
  if (path === '/api/info' && method === 'GET') return json(res, { name: 'Relay', protocol: 2 });
  if (method === 'POST' && ['/api/login', '/api/register'].includes(path)) {
    const ip = req.socket.remoteAddress;
    const attempt = attempts.get(ip);
    const bucket = attempt?.until > Date.now() ? attempt : { count: 0, until: Date.now() + 60_000 };
    if (++bucket.count > 30) fail(429, 'Too many sign-in attempts. Try again in a minute.');
    attempts.set(ip, bucket);
    const input = await body(req);
    const handle = clean(input.handle, 40).toLowerCase();
    const password = typeof input.password === 'string' ? input.password : '';
    if (!/^[a-z0-9_.-]{3,32}$/.test(handle) || password.length < 8 || password.length > 128) {
      fail(400, 'Use a 3–32 character username and an 8–128 character password.');
    }
    const existing = [...users.values()].find(person => person.handle === handle);
    if (path === '/api/login') {
      const key = await scryptAsync(password, existing?.salt || 'missing-user', 64);
      if (!existing || !timingSafeEqual(key, Buffer.from(existing.key, 'hex'))) fail(401, 'Username or password is incorrect.');
      return json(res, await changeMetadata(({ users, sessions }) => issueSession(sessions, users.get(existing.id))));
    }
    const name = clean(input.name, 40);
    if (!name) fail(400, 'Enter a display name.');
    const salt = token();
    const key = (await scryptAsync(password, salt, 64)).toString('hex');
    return json(res, await changeMetadata(({ users, sessions }) => {
      if ([...users.values()].some(person => person.handle === handle)) fail(409, 'That username is already taken.');
      const user = { id: randomUUID(), name, handle, salt, key, color: palette[users.size % palette.length] };
      users.set(user.id, user);
      return issueSession(sessions, user);
    }));
  }

  const authorization = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{32})$/)?.[1];
  const sessionId = authorization && digest(authorization);
  const active = sessions.get(sessionId);
  const user = active?.expires > Date.now() && users.get(active.user);
  if (!user) fail(401, 'Sign in to Relay.');
  if (method === 'GET' && path === '/api/state') {
    const available = [...junctions.values()].filter(junction => junction.members.includes(user.id));
    const id = url.searchParams.get('junction');
    const junction = id ? requireJunction(id, user) : available[0];
    return json(res, {
      name: junction?.name || 'Relay', junction: junction?.id || '', junctions: available.map(item => summary(item, user)),
      me: profile(user, junction), members: junction ? junction.members.map(member => profile(users.get(member), junction)) : [profile(user)],
      rooms: junction?.rooms || [], voice: Object.fromEntries((junction?.rooms || []).filter(room => voice.has(room.id))
        .map(room => [room.id, [...voice.get(room.id).values()]])),
      canManage: junction?.owner === user.id, iceServers,
    });
  }

  const input = await body(req, path === '/api/relay' ? relayLimit : undefined);
  if (method === 'POST' && path === '/api/events') return stream(res, user, active, sessionId, input);
  if (method === 'POST' && path === '/api/logout') {
    await changeMetadata(({ sessions }) => sessions.delete(sessionId));
    if (connections.get(user.id)?.sessionId === sessionId) connections.get(user.id).res.end();
    return json(res, {});
  }
  if (method === 'PATCH' && path === '/api/profile') {
    const name = clean(input.name, 40);
    if (!name || !['online', 'away', 'offline'].includes(input.status)) fail(400, 'Check your name and status.');
    const updated = await changeMetadata(({ users }) => {
      const account = users.get(user.id);
      account.name = name;
      return account;
    });
    presence.set(user.id, input.status);
    refreshMemberships(user.id);
    return json(res, profile(updated));
  }
  if (method === 'POST' && path === '/api/junctions') {
    const name = clean(input.name, 50);
    if (!name) fail(400, 'Enter a Junction name.');
    const junction = { id: randomUUID(), name, owner: user.id, invite: token(), members: [user.id],
      rooms: [{ id: randomUUID(), name: 'general', kind: 'text', topic: 'A little bit of everything.' }] };
    await changeMetadata(({ junctions }) => junctions.set(junction.id, junction));
    return json(res, summary(junction, user), 201);
  }
  if (method === 'POST' && path === '/api/junctions/join') {
    const invite = clean(input.invite, 64);
    const junction = [...junctions.values()].find(item => item.invite === invite);
    if (!junction) fail(404, 'That Junction invite is invalid.');
    if (!junction.members.includes(user.id)) {
      const updated = await changeMetadata(({ junctions }) => {
        const current = junctions.get(junction.id);
        if (!current.members.includes(user.id)) current.members.push(user.id);
        return current;
      });
      refresh(updated);
      return json(res, summary(updated, user));
    }
    return json(res, summary(junction, user));
  }
  if (!['/api/invite', '/api/rooms', '/api/peers', '/api/relay', '/api/typing', '/api/voice'].includes(path)) {
    fail(404, 'Endpoint not found.');
  }
  const junction = requireJunction(input.junction || url.searchParams.get('junction'), user);
  if (method === 'GET' && path === '/api/invite') {
    if (junction.owner !== user.id) fail(403, 'Only the Junction owner can view the invite.');
    return json(res, { code: junction.invite });
  }
  if (method === 'POST' && path === '/api/rooms') {
    if (junction.owner !== user.id) fail(403, 'Only the Junction owner can create channels.');
    const kind = input.kind;
    const name = clean(input.name, 40);
    if (!['text', 'voice'].includes(kind) || !name || (kind === 'text' && !/^[a-z0-9][a-z0-9-]*$/.test(name))) fail(400, 'Use lowercase letters, numbers, or hyphens for text channels.');
    const room = { id: randomUUID(), name, kind, topic: clean(input.topic, 150) };
    const updated = await changeMetadata(({ junctions }) => {
      const current = junctions.get(junction.id);
      if (current.rooms.some(room => room.name.toLowerCase() === name.toLowerCase())) fail(409, 'A channel already has that name.');
      current.rooms.push(room);
      return current;
    });
    refresh(updated);
    return json(res, room, 201);
  }

  if (connections.get(user.id)?.sessionId !== sessionId) fail(409, 'Connect live updates first.');
  if (method === 'POST' && path === '/api/voice' && input.action === 'leave') {
    leaveVoice(user.id);
    refreshMemberships(user.id);
    return json(res, {});
  }
  const room = requireRoom(junction, input.room || url.searchParams.get('room'), user);
  const talking = room.kind === 'voice' && voice.get(room.id);
  const recipients = (talking ? [...talking.keys()] : room.members || junction.members).filter(id => id !== user.id);
  if (method === 'GET' && path === '/api/peers') {
    if (room.kind === 'voice' && !talking?.has?.(user.id)) fail(403, 'Join the voice channel first.');
    return json(res, recipients.filter(id => connections.has(id)).map(id => ({ id, bundle: connections.get(id).bundle })));
  }
  if (method === 'POST' && path === '/api/relay') {
    if ((room.kind === 'voice' && !talking?.has?.(user.id)) || !recipients.includes(input.to)) fail(404, 'Recipient not found.');
    if (!uuid.test(input.envelope) || ![2, 3].includes(input.type) || typeof input.ciphertext !== 'string' ||
        !/^[a-zA-Z0-9+/]+={0,2}$/.test(input.ciphertext)) fail(400, 'Invalid encrypted envelope.');
    const delivered = send(input.to, 'encrypted', {
      from: user.id, junction: junction.id, room: room.id, envelope: input.envelope, type: input.type, ciphertext: input.ciphertext,
    });
    return json(res, { forwarded: delivered });
  }
  if (method === 'POST' && path === '/api/typing') {
    for (const id of recipients) send(id, 'typing', { junction: junction.id, room: room.id, user: user.id });
    return json(res, {});
  }
  if (method === 'POST' && path === '/api/voice') {
    if (room.kind !== 'voice') fail(400, 'Choose a voice channel.');
    const participants = voice.get(room.id) || new Map();
    if (input.action === 'join') {
      if (!participants.has(user.id) && participants.size >= 8) fail(409, 'This voice room is full.');
      leaveVoice(user.id);
      participants.set(user.id, { id: user.id, muted: false, sharing: false });
      voice.set(room.id, participants);
    } else if (input.action === 'update' && participants.has(user.id)) {
      participants.set(user.id, { id: user.id, muted: !!input.muted, sharing: !!input.sharing });
    } else fail(403, 'Join the voice room first.');
    refreshMemberships(user.id);
    return json(res, {});
  }
  fail(404, 'Endpoint not found.');
}

const server = createServer((req, res) => {
  route(req, res).catch(error => {
    if (!error.status) console.error(error.name);
    if (!res.headersSent && !res.destroyed) json(res, { error: error.status ? error.message : 'The server could not finish the request.' }, error.status || 500);
    else if (!res.writableEnded) res.end();
  });
});
const cleanup = setInterval(() => {
  for (const [ip, bucket] of attempts) if (bucket.until <= Date.now()) attempts.delete(ip);
}, 60_000);
cleanup.unref();
server.listen(Number(env.PORT ?? 3000), host, () => {
  console.log('Relay is listening on http://' + host + ':' + server.address().port);
});

