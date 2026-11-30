const $ = id => document.getElementById(id);
const icons = {
  relay: 'M3 13h4l3-7 4 12 3-7h4',
  layers: 'm12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5',
  chevrons: 'm8 9 4-4 4 4m-8 6 4 4 4-4',
  hash: 'M9 3 7 21M17 3l-2 18M4 9h17M3 15h17',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-3-12a4 4 0 0 1 0 8M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  search: 'm21 21-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  pin: 'm16 3 5 5-3 1-3 5v3l-8-8h3l5-3 1-3ZM5 19l5-5',
  'user-plus': 'M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m17-8V7m-3 3h6M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
  plus: 'M12 5v14M5 12h14',
  'plus-circle': 'M12 8v8m-4-4h8m5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  smile: 'M8 14s1.5 2 4 2 4-2 4-2m-7-4h.01M15 10h.01m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  send: 'm22 2-7 20-4-9-9-4 20-7Zm0 0L11 13',
  x: 'm6 6 12 12M18 6 6 18',
  menu: 'M4 6h16M4 12h16M4 18h16',
  settings: 'm9 3-1 3-3 1-2 3 2 2v3l3 2 1 3h4l1-3 3-1 2-3-2-2V8l-3-2-1-3H9Zm5 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  speaker: 'M3 9h4l5-4v14l-5-4H3V9Zm13 0a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
  dm: 'M21 5H3v13h4l4 3v-3h10V5Z',
  chevron: 'm9 5 7 7-7 7',
  reply: 'm10 7-5 5 5 5m-5-5h9c4 0 5 2 5 5',
  edit: 'm4 21 4-1L21 7l-4-4L4 16v5Zm10-15 4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13m-8 3v6m4-6v6',
  file: 'M6 3h8l4 4v14H6V3Zm7 0v5h5M9 13h6m-6 4h6',
  mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0V6Zm-4 5v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6',
  screen: 'M3 4h18v13H3V4Zm9 13v4m-4 0h8',
};
function icon(name) {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + icons[name] + '"/></svg>';
}
function hydrate(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
}
function escape(value = '') {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
function control(name, label, action, small = true) {
  return '<button type="button" class="icon' + (small ? ' sm' : '') + '" title="' + escape(label) + '" aria-label="' + escape(label) + '" data-action="' + action + '">' + icon(name) + '</button>';
}
const device = window.relayDevice;
let endpoint = 'http://127.0.0.1:3000';
let token = '';
let publicBundle = null;
let junctionId = '';
let workspace = null;
let roomId = '';
let loaded = [];
let hasOlder = false;
let historyCursor = '';
let replying = null;
let editing = null;
let attached = null;
let stream = null;
let sequence = 0;
let live = false;
let typing = new Map();
let lastTyped = 0;
let refreshTimer;
let toastTimer;
let openGeneration = 0;
let scrollGeneration = 0;
let voiceRoom = '';
let microphone = null;
let screen = null;
let voiceJoining = false;
const peers = new Map();
const unread = new Map();
const emoji = ['🔥', '🙌', '👀', '❤️', '👍', '🎉', '😂', '✨'];
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const currentRoom = () => workspace?.rooms.find(room => room.id === roomId);
const person = id => workspace?.members.find(user => user.id === id) || { id, name: 'Former member', color: 'slate', status: 'offline' };
const roomName = room => room.kind === 'dm' ? person(room.members.find(id => id !== workspace.me.id)).name : room.name;
const roomIcon = room => ({ text: 'hash', voice: 'speaker', dm: 'dm' })[room?.kind] || 'hash';
const roomLabel = room => (room.kind === 'text' ? '#' : '') + roomName(room);
const atBottom = () => $('conversation').scrollHeight - $('conversation').scrollTop - $('conversation').clientHeight < 100;
const scrollBottom = () => { $('conversation').scrollTop = $('conversation').scrollHeight; };

async function api(path, options = {}) {
  const response = await fetch((options.endpoint || endpoint) + '/api/' + path, {
    method: options.method || 'GET',
    headers: {
      ...(options.token ?? token ? { Authorization: 'Bearer ' + (options.token ?? token) } : {}),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw Object.assign(new Error(error.error || 'The server returned an error.'), { status: response.status });
  }
  return response.json();
}
const post = (path, body = {}) => api(path, { method: 'POST', body });
const inJunction = (path, room) => path + '?' + new URLSearchParams({ junction: junctionId, ...(room && { room }) });
function toast(error) {
  $('toast').textContent = error?.message || String(error);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4500);
}
function resetConnection() {
  ++sequence;
  clearTimeout(refreshTimer);
  stream?.abort();
  stream = null;
  disconnectLocalVoice();
  workspace = null;
  junctionId = '';
  roomId = '';
  loaded = [];
  unread.clear();
  typing.clear();
  clearComposer();
  setOnline(false);
  renderShell();
  renderMessages();
}
async function establish(server, session) {
  const generation = ++openGeneration;
  const state = await api('state', { endpoint: server, token: session });
  if (generation !== openGeneration) return;
  resetConnection();
  endpoint = server;
  token = session;
  publicBundle = await device.open(server, state.me.id, session);
  if (generation !== openGeneration) return;
  workspace = state;
  junctionId = state.junction;
  await restoreDirectRooms(state);
  $('dialog').close();
  renderShell();
  if (workspace.rooms.length) await openRoom(workspace.rooms[0].id);
  else renderMessages();
  liveLoop(++sequence);
}
function setOnline(connected) {
  live = connected;
  $('connection').textContent = connected ? 'Connected · E2EE' : token ? 'Reconnecting' : 'Disconnected';
  document.querySelector('.workspace i').classList.toggle('live', connected);
}
async function liveLoop(version) {
  while (version === sequence && token) {
    const controller = new AbortController();
    stream = controller;
    try {
      const response = await fetch(endpoint + '/api/events', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bundle: publicBundle }), cache: 'no-store', redirect: 'error', signal: controller.signal,
      });
      if (response.status === 401 && version === sequence) {
        await forgetSession();
        connectionDialog();
        return;
      }
      if (response.status === 409 && version === sequence && !controller.signal.aborted) {
        const error = await response.json();
        if (version === sequence && $('toast').hidden) toast(error.error);
      }
      if (!response.ok || !response.body) throw new Error('Live updates unavailable.');
      if (version !== sequence) return;
      setOnline(true);
      refreshState(version);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      while (version === sequence) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let split;
        while ((split = buffer.indexOf('\n\n')) !== -1) {
          const event = buffer.slice(0, split).match(/^event: ([\w-]+)\ndata: (.+)/);
          buffer = buffer.slice(split + 2);
          if (event) await handleEvent(event[1], JSON.parse(event[2]), version);
        }
      }
    } catch (error) {
      if (version !== sequence) return;
      if (error.status === 401) { await forgetSession(); connectionDialog(); return; }
    }
    if (version === sequence) {
      setOnline(false);
      await new Promise(resolve => setTimeout(resolve, 1800));
    }
  }
}
async function handleEvent(type, payload, version) {
  if (version !== sequence) return;
  if (type === 'refresh') {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refreshState(version), 80);
  } else if (type === 'encrypted') {
    try {
      const change = await device.receive(payload);
      if (version !== sequence || !change || payload.junction !== junctionId) return;
      if (change.action === 'voice') {
        if (payload.room === voiceRoom) receiveSignal({ from: payload.from, signal: change.signal }).catch(error => console.debug(error));
        return;
      }
      if (payload.room.startsWith('dm.') && !workspace.rooms.some(room => room.id === payload.room)) {
        await restoreDirectRooms(workspace);
        if (version !== sequence) return;
      }
      showChange(change, true);
    } catch (error) {
      if (version === sequence) toast(error.message.includes('identity') ? 'A Signal identity changed. Verify your contact.' : 'An encrypted update could not be read.');
    }
  } else if (type === 'typing' && payload.junction === junctionId && payload.room === roomId) {
    typing.set(payload.user, Date.now() + 3500);
    renderTyping();
  }
}
function showChange({ action, message }, incoming = false) {
  if (message.junction !== junctionId) return;
  if (message.room === roomId) {
    if (action === 'delete') {
      loaded = loaded.filter(item => item.id !== message.id);
      renderMessages();
    } else if (action === 'create' || loaded.some(item => item.id === message.id)) upsert(message);
    typing.delete(message.author);
    renderTyping();
  } else if (incoming && action === 'create') {
    unread.set(message.room, (unread.get(message.room) || 0) + 1);
  }
  renderNavigation();
}
async function restoreDirectRooms(state) {
  if (!state.junction) return;
  const direct = await device.directRooms(state.junction);
  const memberIds = new Set(state.members.map(user => user.id));
  state.rooms = [...state.rooms.filter(room => room.kind !== 'dm'), ...direct.filter(room => room.members.every(id => memberIds.has(id)))];
}
async function refreshState(version) {
  try {
    const selected = junctionId;
    const state = await api(selected ? inJunction('state') : 'state');
    await restoreDirectRooms(state);
    if (version !== sequence || selected !== junctionId) return;
    if (!selected && state.junction) return selectJunction(state.junction);
    const previous = JSON.stringify(workspace?.members);
    workspace = state;
    if (voiceRoom && !state.voice[voiceRoom]?.some(user => user.id === workspace.me.id) && !voiceJoining) disconnectLocalVoice();
    syncPeers();
    renderShell();
    if (currentRoom()?.kind === 'voice') renderVoice();
    else if (previous !== JSON.stringify(state.members)) renderMessages();
  } catch (error) {
    if (version === sequence && error.status === 401) { await forgetSession(); connectionDialog(); }
  }
}
async function selectJunction(id) {
  if (voiceRoom) await leaveVoiceChannel();
  const state = await api('state?' + new URLSearchParams({ junction: id }));
  await restoreDirectRooms(state);
  junctionId = id;
  workspace = state;
  roomId = '';
  loaded = [];
  unread.clear();
  $('dialog').close();
  await openRoom(workspace.rooms[0]?.id);
}
async function openRoom(id) {
  if (!id) return;
  const version = ++scrollGeneration;
  const junction = junctionId;
  roomId = id;
  loaded = [];
  hasOlder = false;
  historyCursor = '';
  unread.delete(id);
  typing.clear();
  clearComposer();
  $('sidebar').classList.remove('open');
  renderShell();
  renderMessages();
  renderTyping();
  const room = currentRoom();
  if (!room || room.kind === 'voice') return;
  $('messages').innerHTML = '<p class="empty">Loading messages…</p>';
  try {
    const history = await device.history(junction, id);
    const messages = history.slice(-100);
    if (version !== scrollGeneration || roomId !== id || junction !== junctionId) return;
    const merged = new Map(messages.map(message => [message.id, message]));
    for (const message of loaded) merged.set(message.id, message);
    loaded = [...merged.values()].sort((a, b) => a.time - b.time);
    hasOlder = history.length > messages.length;
    historyCursor = messages[0]?.id || '';
    renderMessages();
    scrollBottom();
  } catch (error) {
    if (version === scrollGeneration && roomId === id) {
      $('messages').innerHTML = '<p class="empty">Could not load messages.</p>';
      toast(error);
    }
  }
}
function upsert(message) {
  const bottom = atBottom();
  const index = loaded.findIndex(item => item.id === message.id);
  if (index >= 0) loaded[index] = message;
  else {
    loaded.push(message);
    loaded.sort((a, b) => a.time - b.time);
  }
  renderMessages();
  if (bottom || (index < 0 && message.author === workspace.me.id)) scrollBottom();
}
function avatar(user, presence = false) {
  const color = ['violet', 'orange', 'pink', 'blue', 'slate', 'gold'].includes(user.color) ? user.color : 'teal';
  const initials = user.name.trim().split(/\s+/).slice(0, 2).map(part => [...part][0] || '').join('').toUpperCase();
  return '<span class="avatar ' + color + '">' + escape(initials) + (presence ? '<i class="' + escape(user.status) + '"></i>' : '') + '</span>';
}
function renderNavigation() {
  if (!workspace) { $('channels').innerHTML = ''; return; }
  const sections = [['TEXT CHANNELS', 'text'], ['VOICE CHANNELS', 'voice'], ['DIRECT MESSAGES', 'dm']];
  $('channels').innerHTML = sections.map(([label, kind]) => {
    const list = workspace.rooms.filter(room => room.kind === kind);
    const add = kind === 'dm' || workspace.canManage ? control('plus', kind === 'dm' ? 'New direct message' : 'Create channel', 'add-' + kind) : '';
    const buttons = list.map(room => {
      const count = kind === 'voice' ? workspace.voice[room.id]?.length : unread.get(room.id);
      return '<button class="nav-item' + (room.id === roomId ? ' active' : '') + '" data-room="' + escape(room.id) + '"' + (room.id === roomId ? ' aria-current="page"' : '') + '>' +
        icon(roomIcon(room)) + '<span>' + escape(roomName(room)) + '</span>' + (count ? '<span class="pill">' + count + '</span>' : '') + '</button>';
    }).join('');
    return '<section class="nav-group"><div class="nav-label">' + label + add + '</div>' +
      (buttons || (kind === 'dm' ? '<button class="nav-item" data-action="add-dm">' + icon('dm') + ' New message</button>' : '')) + '</section>';
  }).join('');
}
function renderShell() {
  const room = currentRoom();
  const isVoice = room?.kind === 'voice';
  $('workspace-name').textContent = workspace?.junction ? workspace.name : 'Your Junctions';
  document.title = workspace ? 'Relay — ' + workspace.name : 'Relay';
  $('channel-title').innerHTML = '<span>' + icon(roomIcon(room)) + '</span><strong>' + escape(room ? roomName(room) : 'Chat') + '</strong>' +
    (room?.topic ? '<small>' + escape(room.topic) + '</small>' : '');
  $('pins').disabled = $('search').disabled = !room || isVoice;
  $('conversation').hidden = isVoice;
  $('voice-view').hidden = !isVoice;
  $('compose-area').hidden = !room || isVoice;
  $('draft').placeholder = room ? 'Message ' + roomLabel(room) : 'Message';
  if (room && !isVoice) updateDraft();
  $('invite').disabled = !workspace;
  renderNavigation();
  renderPeople();
  renderVoiceControls();
  if (isVoice) renderVoice();
}
function renderPeople() {
  const users = workspace?.members || [];
  const online = users.filter(user => user.status !== 'offline');
  const offline = users.filter(user => user.status === 'offline');
  $('member-count').textContent = users.length;
  $('members').innerHTML = [['ONLINE', online], ['OFFLINE', offline]].map(([label, list]) => list.length ?
    '<section class="people-group"><div class="people-title">' + label + ' · ' + list.length + '</div>' + list.map(user =>
      '<button class="person" data-person="' + escape(user.id) + '">' + avatar(user, true) + '<span><strong>' + escape(user.name) + '</strong>' +
      (user.role === 'admin' ? '<small>Administrator</small>' : user.status === 'away' ? '<small>Away</small>' : '') + '</span></button>'
    ).join('') + '</section>' : '').join('');
  const me = workspace?.me;
  $('account').innerHTML = me ? '<button data-action="profile">' + avatar(me, true) + '<span><strong>' + escape(me.name) + '</strong><small>' +
    (me.role === 'admin' ? 'Junction owner' : 'Member') + '</small></span></button>' +
    control('settings', 'Settings', 'settings', false) : '<button data-action="settings">Connect to a server</button>';
}
function messageText(text) {
  return text.split(/(https?:\/\/[^\s<>]+|#[a-z0-9-]+)/g).map(part => {
    if (/^https?:\/\//.test(part)) return '<a href="' + escape(part) + '" target="_blank" rel="noopener noreferrer">' + escape(part) + '</a>';
    const channel = part.startsWith('#') && workspace?.rooms.find(room => room.kind === 'text' && room.name === part.slice(1));
    return channel ? '<button class="channel-link" data-room="' + escape(channel.id) + '">' + escape(part) + '</button>' : escape(part);
  }).join('');
}
function renderMessages() {
  const room = currentRoom();
  $('banner').innerHTML = '';
  if (!room || room.kind === 'voice') {
    $('messages').innerHTML = room ? '' : workspace ? '<div class="empty-state"><h1>Your Junctions</h1><p>Create a place for your group or join with an invite.</p>' +
      '<div class="dialog-buttons"><button class="primary" data-action="new-junction">Create a Junction</button>' +
      '<button class="secondary" data-action="join-junction">Join with an invite</button></div></div>' : '<p class="empty">Sign in to Relay to start chatting.</p>';
    return;
  }
  let lastDay = '';
  const visible = loaded;
  $('messages').innerHTML = (hasOlder ? '<button class="secondary older" data-action="older">Load earlier messages</button>' : '') + visible.map(message => {
    const user = person(message.author);
    const date = new Date(message.time);
    const day = dateFormat.format(date);
    const divider = day === lastDay ? '' : '<div class="date-line">' + (date.toDateString() === new Date().toDateString() ? 'Today, ' : '') + escape(day) + '</div>';
    lastDay = day;
    const original = loaded.find(item => item.id === message.reply);
    const own = user.id === workspace.me.id;
    const reactions = Object.entries(message.reactions || {}).map(([symbol, ids]) =>
      '<button class="reaction' + (ids.includes(workspace.me.id) ? ' mine' : '') + '" data-reaction="' + escape(symbol) + '" aria-label="' + escape(symbol + ' ' + ids.length + ' reactions') + '" aria-pressed="' + ids.includes(workspace.me.id) + '">' +
      escape(symbol) + ' ' + ids.length + '</button>').join('');
    return divider + '<article class="message" data-message="' + escape(message.id) + '">' + avatar(user) + '<div>' +
      (message.reply ? '<button class="reply-line" data-jump="' + escape(message.reply) + '">↪ ' + escape(original ? person(original.author).name + ' · ' + (original.text || 'Attachment').slice(0, 90) : 'Earlier message') + '</button>' : '') +
      '<div class="message-meta"><strong>' + escape(user.name) + '</strong>' + (user.role === 'admin' ? '<span class="role">ADMIN</span>' : '') +
      '<time datetime="' + date.toISOString() + '">' + escape(timeFormat.format(date)) + '</time>' + (message.edited ? '<span class="edited">edited</span>' : '') +
      (message.pinned ? '<span class="edited">pinned</span>' : '') + '</div>' +
      (message.text ? '<p class="message-text">' + messageText(message.text) + '</p>' : '') +
      (message.attachment ? '<button class="file-chip" data-action="download">' + escape(message.attachment.name) + ' · ' + Math.ceil(message.attachment.size / 1024) + ' KB ↓</button>' : '') +
      (reactions ? '<div class="reactions">' + reactions + '</div>' : '') +
      '<div class="message-actions">' + control('smile', 'Add reaction', 'react') + control('reply', 'Reply', 'reply') +
      control('pin', message.pinned ? 'Unpin on this device' : 'Pin on this device', 'pin') +
      (own ? control('edit', 'Edit message', 'edit') + control('trash', 'Delete message', 'delete') : '') +
      '</div></div></article>';
  }).join('') + (!visible.length ? '<div class="empty-state"><h1>' + escape(roomLabel(room)) +
    '</h1><p>Messages are encrypted for connected recipients and saved on each device.</p></div>' : '');
  $('message-count').textContent = 'Encrypted · stored on this device';
}
function renderTyping() {
  for (const [id, until] of typing) if (until <= Date.now()) typing.delete(id);
  const names = [...typing.keys()].map(id => person(id).name);
  $('typing').textContent = names.length ? names.slice(0, 2).join(' and ') + (names.length === 1 ? ' is typing…' : ' are typing…') : '';
}
setInterval(renderTyping, 1000);
function dialog(title, content) {
  closePicker();
  $('dialog-body').innerHTML = '<div class="dialog-head"><h2 id="dialog-title">' + escape(title) + '</h2>' + control('x', 'Close', 'close-dialog', false) + '</div>' + content;
  if (!$('dialog').open) $('dialog').showModal();
}
function formDialog(title, fields, submit, handler, description = '') {
  dialog(title, description + '<form id="dialog-form">' + fields + '<div class="error" role="alert"></div><div class="dialog-buttons"><button class="primary">' + escape(submit) +
    '</button><button type="button" class="secondary" data-action="close-dialog">Cancel</button></div></form>');
  $('dialog-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('.primary');
    button.disabled = true;
    form.querySelector('.error').textContent = '';
    try { await handler(Object.fromEntries(new FormData(form))); }
    catch (error) {
      form.querySelector('.error').textContent = error.message;
      button.disabled = false;
    }
  };
}
function field(label, name, value = '', extra = '') {
  return '<label>' + label + '<input name="' + name + '" value="' + escape(value) + '" ' + extra + '></label>';
}
function serverOrigin(value) {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter the server origin, such as https://chat.example.com.');
  }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Remote Relay servers require HTTPS.');
  return url.origin;
}
function connectionDialog(mode = 'login', suggested = endpoint) {
  const register = mode === 'register';
  const title = register ? 'Create a Relay account' : 'Sign in to Relay';
  const server = '<details><summary>Relay server</summary>' + field('Server URL', 'server', suggested, 'type="url" required') + '</details>';
  const handle = field('Username', 'handle', '', 'autocomplete="username" required');
  const password = field('Password', 'password', '', 'type="password" required autocomplete="' + (register ? 'new-password' : 'current-password') + '"');
  dialog(title, '<form id="connection-form">' + server + (register ? field('Display name', 'name', '', 'maxlength="40" required autocomplete="nickname"') : '') +
    handle + password +
    '<div class="error" role="alert"></div><div class="dialog-buttons"><button class="primary">' + (register ? 'Create account' : 'Sign in') + '</button>' +
    '<button class="secondary" type="button" id="switch-auth">' + (register ? 'Sign in instead' : 'Create an account') + '</button></div></form>');
  const form = $('connection-form');
  $('switch-auth').onclick = () => connectionDialog(register ? 'login' : 'register', form.elements.server.value);
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('.primary');
    button.disabled = true;
    const errorBox = form.querySelector('.error');
    errorBox.textContent = '';
    try {
      const input = Object.fromEntries(new FormData(form));
      const target = serverOrigin(input.server);
      const serverInfo = await api('info', { endpoint: target, token: '' });
      if (serverInfo.protocol !== 2) throw new Error('This server does not support encrypted Relay.');
      const { token: nextToken } = await api(register ? 'register' : 'login', {
        endpoint: target, token: '', method: 'POST',
        body: { handle: input.handle, password: input.password, name: input.name },
      });
      await establish(target, nextToken);
    } catch (error) {
      errorBox.textContent = error.message;
      button.disabled = false;
    }
  };
}
function forgetSession() {
  ++openGeneration;
  token = '';
  resetConnection();
  return device.close(endpoint);
}
function settingsDialog() {
  if (!workspace) return connectionDialog();
  dialog('Relay settings', '<p>Connected to ' + escape(endpoint) + '</p><div class="dialog-buttons">' +
    '<button class="primary" data-action="connect">Switch server or account</button><button class="secondary" data-action="profile">Edit profile</button>' +
    '<button class="secondary" data-action="logout">Sign out</button></div>');
}
function junctionDialog() {
  if (!workspace) return connectionDialog();
  dialog('Your Junctions', workspace.junctions.map(junction => '<button class="result" data-junction="' + junction.id + '">' +
    escape(junction.name) + (junction.id === junctionId ? ' · current' : '') + '</button>').join('') +
    '<div class="dialog-buttons"><button class="primary" data-action="new-junction">Create a Junction</button>' +
    '<button class="secondary" data-action="join-junction">Join with an invite</button></div>');
}
function newJunction(joining = false) {
  const input = joining ? field('Junction invite code', 'invite', '', 'required') : field('Junction name', 'name', '', 'required maxlength="50"');
  const title = joining ? 'Join a Junction' : 'Create a Junction';
  formDialog(title, input, title, async data => {
    const junction = await post(joining ? 'junctions/join' : 'junctions', data);
    await selectJunction(junction.id);
  });
}
function profileDialog() {
  if (!workspace) return connectionDialog();
  const { name, status } = workspace.me;
  formDialog('Your profile', field('Display name', 'name', name, 'maxlength="40" required') +
    '<label>Status<select name="status">' + [['online', 'Online'], ['away', 'Away'], ['offline', 'Invisible']].map(([id, label]) =>
      '<option value="' + id + '"' + (status === id ? ' selected' : '') + '>' + label + '</option>').join('') + '</select></label>', 'Save profile', async data => {
    await api('profile', { method: 'PATCH', body: data });
    $('dialog').close();
    refreshState(sequence);
  });
}
function channelDialog(kind) {
  formDialog('Create a ' + kind + ' channel', field('Channel name', 'name', '', 'required maxlength="40"') + field('Topic', 'topic', '', 'maxlength="150"'), 'Create channel', async input => {
    const room = await post('rooms', { ...input, junction: junctionId, kind });
    await refreshState(sequence);
    $('dialog').close();
    await openRoom(room.id);
  });
}
function dmDialog() {
  const recipients = workspace.members.filter(user => user.id !== workspace.me.id);
  dialog('Direct messages', recipients.length ? recipients.map(user => '<button class="person" data-person="' + escape(user.id) + '">' +
    avatar(user, true) + '<strong>' + escape(user.name) + '</strong></button>').join('') : '<p>Invite someone to the workspace to start a direct message.</p>');
}
async function personDialog(id) {
  if (id === workspace?.me.id) return profileDialog();
  const user = person(id);
  const security = await device.security(id);
  dialog(user.name, '<p>' + (user.role === 'admin' ? 'Junction owner' : 'Junction member') + '</p>' +
    (security ? '<p>Signal safety number · ' + (security.verified ? 'Verified' : 'Unverified') + '</p><p class="safety-number">' +
      escape(security.number.match(/.{5}/g).join(' ')) + '</p><p>Compare this number with your contact through a separate trusted channel.</p>' :
      '<p>A safety number appears after your first encrypted exchange.</p>') +
    '<div class="dialog-buttons"><button class="primary" data-action="dm" data-user="' + escape(id) + '">Send a message</button>' +
    (security && !security.verified ? '<button class="secondary" data-action="verify" data-user="' + escape(id) + '">Verify safety number</button>' : '') + '</div>');
}
async function inviteDialog() {
  if (workspace.me.role !== 'admin') {
    dialog('Invite people', '<p>Ask a workspace administrator for the invite code. New members can join using this server URL.</p>' +
      field('Server URL', 'url', endpoint, 'readonly'));
    return;
  }
  const invite = await api(inJunction('invite'));
  dialog('Invite people', '<p>Share the Junction invite code with people who have a Relay account on this service.</p>' +
    field('Server URL', 'url', endpoint, 'readonly') + field('Invite code', 'invite', invite.code, 'readonly'));
}
function resultMarkup(message) {
  return '<button class="result" data-jump="' + escape(message.id) + '" data-time="' + message.time + '"><small>' +
    escape(person(message.author).name + ' · ' + dateFormat.format(new Date(message.time))) + '</small>' +
    escape(message.text || message.attachment?.name || 'Attachment') + '</button>';
}
async function showPins() {
  if (!currentRoom() || currentRoom().kind === 'voice') return;
  const messages = (await device.history(junctionId, roomId)).filter(message => message.pinned);
  dialog('Pinned on this device', messages.length ? messages.map(message => '<div>' + resultMarkup(message) +
    '<button class="secondary" data-action="unpin" data-id="' + escape(message.id) + '">Unpin</button>' +
    '</div>').join('') : '<p>No pinned messages in this channel.</p>');
}
function searchDialog() {
  if (!currentRoom() || currentRoom().kind === 'voice') return;
  const room = roomId;
  const junction = junctionId;
  dialog('Search ' + roomLabel(currentRoom()), '<form id="search-form">' + field('Search messages', 'query', '', 'maxlength="120" required') +
    '<button class="primary">Search</button></form><div id="results" aria-live="polite"></div>');
  $('search-form').onsubmit = async event => {
    event.preventDefault();
    const results = $('results');
    results.textContent = 'Searching…';
    try {
      const query = event.currentTarget.elements.query.value.trim().toLowerCase();
      const messages = (await device.history(junction, room)).filter(message =>
        message.text.toLowerCase().includes(query) || message.attachment?.name.toLowerCase().includes(query));
      results.innerHTML = messages.length ? messages.reverse().map(resultMarkup).join('') : '<p>No matches found.</p>';
    } catch (error) { results.textContent = error.message; }
  };
}
async function jump(id) {
  let target = $('messages').querySelector('[data-message="' + CSS.escape(id) + '"]');
  if (!target) {
    const room = roomId;
    const item = (await device.history(junctionId, room)).find(message => message.id === id);
    if (roomId !== room) return;
    if (!item) return toast('That message is unavailable on this device.');
    upsert(item);
    target = $('messages').querySelector('[data-message="' + CSS.escape(id) + '"]');
  }
  $('dialog').close();
  target?.scrollIntoView({ block: 'center' });
  target?.classList.add('flash');
  setTimeout(() => target?.classList.remove('flash'), 2000);
}
async function earlier() {
  if (!historyCursor) return;
  const cursor = historyCursor;
  const room = roomId;
  const all = await device.history(junctionId, room);
  const cutoff = all.findIndex(message => message.id === cursor);
  const history = all.slice(Math.max(0, cutoff - 100), Math.max(0, cutoff));
  if (room !== roomId || cursor !== historyCursor) return;
  const conversation = $('conversation');
  const oldHeight = conversation.scrollHeight;
  const page = new Set(history.map(message => message.id));
  loaded = [...history, ...loaded.filter(message => !page.has(message.id))].sort((a, b) => a.time - b.time);
  historyCursor = history[0]?.id || cursor;
  hasOlder = cutoff > 100;
  renderMessages();
  conversation.scrollTop += conversation.scrollHeight - oldHeight;
}
function updateDraft() {
  const draft = $('draft');
  draft.style.height = 'auto';
  draft.style.height = Math.min(draft.scrollHeight, 145) + 'px';
}
function clearComposer() {
  replying = editing = attached = null;
  $('draft').value = '';
  $('upload').value = '';
  renderContext();
  updateDraft();
}
function renderContext() {
  const context = [editing ? 'Editing message' : replying ? 'Replying to ' + person(replying.author).name : '', attached ? 'Attached ' + attached.name : ''].filter(Boolean);
  $('compose-context').innerHTML = context.length ? '<div class="context-row">' + escape(context.join(' · ')) + control('x', 'Clear message options', 'clear-compose') + '</div>' : '';
}
function picker(anchor, choose) {
  const popover = $('popover');
  popover.innerHTML = emoji.map(symbol => '<button type="button" aria-label="Use ' + escape(symbol) + '">' + escape(symbol) + '</button>').join('');
  popover.hidden = false;
  const rect = anchor.getBoundingClientRect();
  popover.style.left = Math.max(6, Math.min(rect.left, innerWidth - popover.offsetWidth - 6)) + 'px';
  popover.style.top = Math.max(6, rect.top - popover.offsetHeight - 5) + 'px';
  popover.onclick = event => {
    const button = event.target.closest('button');
    if (button) { closePicker(); choose(button.textContent); }
  };
  popover.querySelector('button')?.focus();
}
function closePicker() { $('popover').hidden = true; }
async function reaction(message, symbol) {
  await sendUpdate(message.room, 'reaction', { id: message.id, emoji: symbol });
}
async function download(message) {
  const encoded = await device.attachment(message.junction, message.room, message.id);
  if (!encoded) throw new Error('This attachment is unavailable on this device.');
  const file = new Blob([Uint8Array.fromBase64(encoded)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = message.attachment.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read the attachment.'));
    reader.readAsDataURL(file);
  });
}
async function sendUpdate(room, action, input) {
  const junction = junctionId;
  const version = sequence;
  const known = workspace.rooms.find(item => item.id === room);
  const peerCount = (known?.members || workspace.members).length - 1;
  let peers = [];
  if (live && peerCount > 0) {
    peers = await api(inJunction('peers', room));
  }
  if (junction !== junctionId || version !== sequence) return;
  const { change, envelopes, blocked } = await device.prepare(junction, room, action, input, peers);
  if (version !== sequence) return;
  showChange(change);
  let forwarded = 0;
  for (const envelope of envelopes) {
    if (version !== sequence) return;
    try {
      if ((await post('relay', { ...envelope, junction, room })).forwarded) forwarded++;
    } catch { /* This attempt stays on the sender's device. */ }
  }
  if (blocked) toast('Delivery blocked for a contact whose Signal identity changed.');
  else if (forwarded < peerCount) {
    toast(forwarded ? 'Forwarded to ' + forwarded + ' of ' + peerCount + ' recipients. Offline members will miss this update.' :
      'Saved on this device. No recipient was connected.');
  }
}
$('composer').onsubmit = async event => {
  event.preventDefault();
  const room = roomId;
  const draft = $('draft');
  const text = draft.value.trim();
  const edit = editing;
  const reply = replying;
  const file = attached;
  const version = sequence;
  if ((!text && !file && !edit?.attachment) || !room || (edit && file)) return;
  const send = $('composer').querySelector('.send');
  if (send.disabled) return;
  send.disabled = true;
  try {
    const attachment = file ? { name: file.name, type: file.type, data: await base64(file) } : undefined;
    if (version !== sequence) return;
    if (room !== roomId) return;
    if (edit) await sendUpdate(room, 'edit', { id: edit.id, text });
    else await sendUpdate(room, 'create', { text, reply: reply?.id, attachment });
    if (version === sequence && room === roomId) {
      if (draft.value.trim() === text && attached === file && editing === edit && replying === reply) clearComposer();
      draft.focus();
    }
  } catch (error) { toast(error); }
  finally { send.disabled = false; }
};
$('draft').addEventListener('input', () => {
  updateDraft();
  if (roomId && Date.now() - lastTyped > 2300 && $('draft').value.trim()) {
    lastTyped = Date.now();
    if (live) post('typing', { junction: junctionId, room: roomId }).catch(() => {});
  }
});
$('draft').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('composer').requestSubmit();
  }
});
$('upload').onchange = () => {
  const file = $('upload').files[0];
  if (!file) return;
  if (!file.size || file.size > 8 * 1024 * 1024) {
    $('upload').value = '';
    return toast('Choose a file between 1 byte and 8 MB.');
  }
  attached = file;
  renderContext();
};
async function signal(id, payload) {
  const junction = junctionId;
  const room = voiceRoom;
  const version = sequence;
  const target = (await api(inJunction('peers', room))).find(peer => peer.id === id);
  if (!target || voiceRoom !== room || version !== sequence) return;
  const envelope = await device.voice(junction, room, target, payload);
  if (voiceRoom === room && version === sequence) await post('relay', { ...envelope, junction, room });
}
function peer(id) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection({ iceServers: workspace?.iceServers || [] });
  const state = { pc, remote: new MediaStream(), candidates: [], makingOffer: false, ignoreOffer: false, settingAnswer: false };
  peers.set(id, state);
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.srcObject = state.remote;
  $('media').append(audio);
  state.audio = audio;
  pc.onicecandidate = ({ candidate }) => {
    if (candidate && voiceRoom) signal(id, { candidate: candidate.toJSON() }).catch(error => console.debug(error));
  };
  pc.onnegotiationneeded = async () => {
    try {
      state.makingOffer = true;
      await pc.setLocalDescription();
      await signal(id, { description: pc.localDescription.toJSON() });
    } catch (error) { console.debug(error); }
    finally { state.makingOffer = false; }
  };
  pc.ontrack = ({ track }) => {
    state.remote.addTrack(track);
    audio.play().catch(() => {});
    if (track.kind === 'video') {
      track.onunmute = track.onmute = () => renderVoice();
      track.onended = () => { state.remote.removeTrack(track); renderVoice(); };
      renderVoice();
    }
  };
  for (const track of microphone.getTracks()) pc.addTrack(track, microphone);
  if (screen) state.screenSender = pc.addTrack(screen.getVideoTracks()[0], screen);
  return state;
}
async function receiveSignal(payload) {
  if (!microphone || !voiceRoom) return;
  const state = peer(payload.from);
  const { pc } = state;
  const { description, candidate } = payload.signal || {};
  if (description) {
    const ready = !state.makingOffer && (pc.signalingState === 'stable' || state.settingAnswer);
    state.ignoreOffer = description.type === 'offer' && !ready && workspace.me.id < payload.from;
    if (state.ignoreOffer) return;
    state.settingAnswer = description.type === 'answer';
    try { await pc.setRemoteDescription(description); }
    finally { state.settingAnswer = false; }
    for (const pending of state.candidates.splice(0)) await pc.addIceCandidate(pending).catch(() => {});
    if (description.type === 'offer') {
      await pc.setLocalDescription();
      await signal(payload.from, { description: pc.localDescription.toJSON() });
    }
  } else if (candidate && !state.ignoreOffer) {
    if (pc.remoteDescription) await pc.addIceCandidate(candidate);
    else state.candidates.push(candidate);
  }
}
function closePeer(id) {
  const state = peers.get(id);
  if (!state) return;
  state.pc.close();
  state.audio.srcObject = null;
  state.audio.remove();
  peers.delete(id);
}
function syncPeers() {
  if (!voiceRoom || voiceJoining || !microphone) return;
  const participants = (workspace.voice[voiceRoom] || []).map(user => user.id).filter(id => id !== workspace.me.id);
  for (const id of peers.keys()) if (!participants.includes(id)) closePeer(id);
  for (const id of participants) peer(id);
}
function disconnectLocalVoice() {
  for (const id of peers.keys()) closePeer(id);
  for (const track of microphone?.getTracks() || []) track.stop();
  for (const track of screen?.getTracks() || []) track.stop();
  microphone = screen = null;
  voiceRoom = '';
  renderVoiceControls();
}
async function joinVoice() {
  const room = currentRoom();
  if (!room || room.kind !== 'voice' || voiceJoining) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error('Voice requires a supported browser on HTTPS or localhost.');
  voiceJoining = true;
  renderVoice();
  const version = sequence;
  try {
    const media = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (version !== sequence) { media.getTracks().forEach(track => track.stop()); return; }
    disconnectLocalVoice();
    microphone = media;
    voiceRoom = room.id;
    await post('voice', { action: 'join', junction: junctionId, room: room.id });
  } catch (error) {
    if (version === sequence) disconnectLocalVoice();
    throw error;
  } finally {
    voiceJoining = false;
    if (version === sequence) {
      await refreshState(version);
      syncPeers();
      renderShell();
    }
  }
}
async function leaveVoiceChannel() {
  disconnectLocalVoice();
  renderShell();
  await post('voice', { action: 'leave', junction: junctionId });
  await refreshState(sequence);
}
async function publishVoiceState() {
  if (!voiceRoom || !microphone) return;
  await post('voice', { action: 'update', junction: junctionId, room: voiceRoom, muted: !microphone.getAudioTracks()[0].enabled, sharing: !!screen });
  await refreshState(sequence);
}
async function muteVoice() {
  const track = microphone?.getAudioTracks()[0];
  if (!track) return;
  track.enabled = !track.enabled;
  renderVoiceControls();
  await publishVoiceState();
}
async function shareScreen() {
  if (screen) {
    for (const track of screen.getTracks()) track.stop();
    screen = null;
    for (const state of peers.values()) {
      if (state.screenSender) state.pc.removeTrack(state.screenSender);
      state.screenSender = null;
    }
  } else {
    if (!navigator.mediaDevices?.getDisplayMedia) throw new Error('Your browser does not expose screen sharing.');
    const localRoom = voiceRoom;
    const media = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    if (voiceRoom !== localRoom || !voiceRoom || screen) { media.getTracks().forEach(track => track.stop()); return; }
    screen = media;
    const track = screen.getVideoTracks()[0];
    track.onended = () => shareScreen().catch(toast);
    for (const state of peers.values()) state.screenSender = state.pc.addTrack(track, screen);
  }
  await publishVoiceState();
}
function renderVoiceControls() {
  $('voice-controls').hidden = !voiceRoom;
  $('voice-controls').innerHTML = voiceRoom ? '<strong>Voice connected</strong><div>' +
    control('mic', microphone?.getAudioTracks()[0]?.enabled ? 'Mute' : 'Unmute', 'mute') +
    control('screen', screen ? 'Stop sharing' : 'Share screen', 'share') +
    control('x', 'Disconnect voice', 'leave-voice') + '</div>' : '';
}
function renderVoice() {
  const room = currentRoom();
  if (room?.kind !== 'voice') return;
  const users = workspace.voice[room.id] || [];
  const joined = voiceRoom === room.id;
  $('voice-view').innerHTML = '<h1>' + escape(room.name) + '</h1><p>' + escape(room.topic || 'Chat live with people in this voice channel.') + '</p>' +
    '<div class="dialog-buttons">' + (joined ? '<button class="secondary" data-action="mute">' + (microphone?.getAudioTracks()[0]?.enabled ? 'Mute microphone' : 'Unmute microphone') +
    '</button><button class="secondary" data-action="share">' + (screen ? 'Stop sharing' : 'Share screen') + '</button><button class="secondary" data-action="leave-voice">Disconnect</button>' :
    '<button class="primary" data-action="join-voice"' + (voiceJoining ? ' disabled' : '') + '>' + (voiceJoining ? 'Joining…' : 'Join voice') + '</button>') + '</div>' +
    (users.length ? '<div class="voice-grid">' + users.map(user => '<div class="voice-card" data-voice-user="' + escape(user.id) + '">' +
      avatar(person(user.id)) + '<strong>' + escape(person(user.id).name) + '</strong><small>' + (user.sharing ? 'Sharing screen' : user.muted ? 'Muted' : 'Connected') + '</small></div>').join('') + '</div>' :
      '<p>Nobody is in this voice channel yet.</p>');
  for (const user of users) {
    if (!joined || !user.sharing) continue;
    const source = user.id === workspace.me.id ? screen : peers.get(user.id)?.remote;
    const tracks = source?.getVideoTracks().filter(track => track.readyState === 'live');
    if (!tracks?.length) continue;
    const video = document.createElement('video');
    video.autoplay = video.muted = video.playsInline = true;
    video.controls = true;
    video.srcObject = new MediaStream(tracks);
    $('voice-view').querySelector('[data-voice-user="' + CSS.escape(user.id) + '"]').append(video);
  }
}

const actions = {
  'close-dialog': () => $('dialog').close(),
  settings: settingsDialog,
  connect: () => connectionDialog(),
  logout: async () => {
    try { await post('logout'); } finally { await forgetSession(); connectionDialog(); }
  },
  'new-junction': () => newJunction(),
  'join-junction': () => newJunction(true),
  profile: profileDialog,
  'add-dm': dmDialog,
  'add-text': () => channelDialog('text'),
  'add-voice': () => channelDialog('voice'),
  dm: async button => {
    const id = 'dm.' + [button.dataset.user, workspace.me.id].sort().join('.');
    await device.rememberDm(junctionId, id);
    await restoreDirectRooms(workspace);
    $('dialog').close();
    await openRoom(id);
  },
  verify: button => {
    formDialog('Verify Signal safety number', field('Safety number from your contact', 'number', '', 'maxlength="75" required'), 'Verify', async data => {
      await device.verify(button.dataset.user, data.number);
      await personDialog(button.dataset.user);
    });
  },
  pins: showPins,
  unpin: async button => {
    const updated = await device.pin(junctionId, roomId, button.dataset.id);
    showChange({ action: 'pin', message: updated });
    await showPins();
  },
  older: earlier,
  'clear-compose': () => {
    if (editing) $('draft').value = '';
    replying = editing = attached = null;
    $('upload').value = '';
    renderContext();
    updateDraft();
  },
  download: (button, message) => download(message),
  react: (button, message) => picker(button, symbol => reaction(message, symbol).catch(toast)),
  reply: (button, message) => {
    if (editing) clearComposer();
    replying = message;
    renderContext();
    $('draft').focus();
  },
  edit: (button, message) => {
    clearComposer();
    editing = message;
    $('draft').value = message.text;
    renderContext();
    updateDraft();
    $('draft').focus();
  },
  delete: (button, message) => {
    dialog('Delete message?', '<p>Relay will remove the message from this device and forward the request to connected recipients.</p><div class="dialog-buttons"><button class="primary" id="confirm-delete">Delete message</button>' +
      '<button class="secondary" data-action="close-dialog">Cancel</button></div>');
    $('confirm-delete').onclick = async event => {
      const confirm = event.currentTarget;
      confirm.disabled = true;
      try {
        await sendUpdate(message.room, 'delete', { id: message.id });
        $('dialog').close();
      } catch (error) { confirm.disabled = false; toast(error); }
    };
  },
  pin: async (button, message) => {
    const updated = await device.pin(message.junction, message.room, message.id);
    showChange({ action: 'pin', message: updated });
  },
  'join-voice': joinVoice,
  'leave-voice': leaveVoiceChannel,
  mute: muteVoice,
  share: shareScreen,
};
document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!event.target.closest('#popover') && button?.dataset.action !== 'react' && button?.id !== 'emoji') closePicker();
  if (!button) return;
  const { room, person: user, action, reaction: symbol, jump: target } = button.dataset;
  const message = loaded.find(item => item.id === button.closest('[data-message]')?.dataset.message);
  try {
    if (room) await openRoom(room);
    else if (button.dataset.junction) await selectJunction(button.dataset.junction);
    else if (user) await personDialog(user);
    else if (target) await jump(target);
    else if (symbol && message) await reaction(message, symbol);
    else if (action && actions[action]) await actions[action](button, message);
  } catch (error) { toast(error); }
});
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && currentRoom()?.kind !== 'voice') {
    event.preventDefault();
    searchDialog();
  } else if (event.key === 'Escape') closePicker();
});
$('workspace').onclick = junctionDialog;
$('pins').onclick = () => showPins().catch(toast);
$('search').onclick = searchDialog;
$('attach').onclick = () => {
  if (editing) return toast('Finish editing before attaching a file.');
  $('upload').click();
};
$('emoji').onclick = event => picker(event.currentTarget, symbol => {
  const draft = $('draft');
  draft.setRangeText(symbol, draft.selectionStart, draft.selectionEnd, 'end');
  draft.focus();
  updateDraft();
});
$('invite').onclick = () => inviteDialog().catch(toast);
$('open-nav').onclick = () => $('sidebar').classList.add('open');
$('close-nav').onclick = () => $('sidebar').classList.remove('open');
function toggleMembers(hidden) {
  document.querySelector('.shell').classList.toggle('hide-members', hidden);
  $('toggle-members').classList.toggle('selected', !hidden);
  $('toggle-members').setAttribute('aria-expanded', String(!hidden));
}
$('toggle-members').onclick = () => toggleMembers(!document.querySelector('.shell').classList.contains('hide-members'));
toggleMembers(matchMedia('(max-width: 830px)').matches);
hydrate();

async function start() {
  try {
    if (!device) throw new Error('Open the Relay desktop client to use local encrypted storage.');
    const startup = await device.startup();
    endpoint = startup.endpoint;
    if (startup.token) {
      try { await establish(endpoint, startup.token); return; }
      catch (error) { if (error.status !== 401) throw error; await forgetSession(); }
    }
    resetConnection();
    connectionDialog();
  } catch (error) {
    resetConnection();
    connectionDialog();
    toast(error);
  }
}
start();
