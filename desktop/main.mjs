import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, protocol, safeStorage, session, shell } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Device } from './device.mjs';

const origin = 'relay://app';
const client = dirname(fileURLToPath(new URL('../public/index.html', import.meta.url)));
const profile = process.env.RELAY_PROFILE;
if (profile && /^[a-z0-9-]{1,40}$/i.test(profile)) app.setPath('userData', join(app.getPath('userData'), profile));
protocol.registerSchemesAsPrivileged([{ scheme: 'relay', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
let window;
let activeDevice;
let pending = Promise.resolve();
app.on('second-instance', () => { if (window) { window.restore(); window.focus(); } });
app.on('window-all-closed', () => app.quit());
const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

async function credentialEncryption() {
  if (!(await safeStorage.isAsyncEncryptionAvailable()) || safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
    throw new Error('Relay needs a system keychain to protect local history and Signal keys.');
  }
}

async function protect(path, value) {
  const encrypted = await safeStorage.encryptStringAsync(value);
  writeFileSync(path + '.tmp', encrypted, { mode: 0o600 });
  renameSync(path + '.tmp', path);
}

async function unprotect(path) {
  const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(readFileSync(path));
  if (shouldReEncrypt) await protect(path, result);
  return result;
}

async function account(endpoint, id) {
  const name = createHash('sha256').update(endpoint + '|' + id).digest('hex');
  const folder = join(app.getPath('userData'), 'accounts', name);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const keyPath = join(folder, 'key');
  if (!existsSync(keyPath)) await protect(keyPath, randomBytes(32).toString('base64'));
  const key = Buffer.from(await unprotect(keyPath), 'base64');
  return new Device(join(folder, 'chat.sqlite'), key, id);
}

function expose(name, fn, deviceRequired = true) {
  ipcMain.handle('relay:' + name, (event, ...args) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== origin + '/') throw new Error('Untrusted Relay client frame.');
    const next = pending.then(() => {
      if (deviceRequired && !activeDevice) throw new Error('Sign in to open local chat data.');
      return fn(...args);
    });
    pending = next.catch(() => {});
    return next;
  });
}

if (single) app.whenReady().then(() => {
  protocol.handle('relay', request => {
    const url = new URL(request.url);
    const file = url.hostname === 'app' && Object.hasOwn(files, url.pathname) && files[url.pathname];
    if (!file || request.method !== 'GET') return new Response(null, { status: 404 });
    return new Response(readFileSync(join(client, file[0])), { headers: {
      'Content-Type': file[1] + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; connect-src https: http://localhost:* http://127.0.0.1:*; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
    } });
  });

  const rememberedPath = join(app.getPath('userData'), 'connection');
  expose('startup', async () => {
    await credentialEncryption();
    const remembered = existsSync(rememberedPath) ? JSON.parse(await unprotect(rememberedPath)) : {};
    return { endpoint: process.env.RELAY_SERVER_URL || 'http://127.0.0.1:3000', ...remembered };
  }, false);
  expose('open', async (endpoint, id, token) => {
    await credentialEncryption();
    if (typeof endpoint !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || !/^[A-Za-z0-9_-]{32}$/.test(token)) throw new Error('Invalid Relay account.');
    const next = await account(endpoint, id);
    try {
      await protect(rememberedPath, JSON.stringify({ endpoint, token }));
    } catch (error) { next.db.close(); throw error; }
    activeDevice?.db.close();
    activeDevice = next;
    return next.bundle();
  }, false);
  expose('close', async endpoint => {
    if (activeDevice) {
      activeDevice.db.close();
      activeDevice = null;
    }
    await credentialEncryption();
    await protect(rememberedPath, JSON.stringify({ endpoint }));
  }, false);
  expose('history', (junction, room) => activeDevice.history(junction, room));
  expose('directRooms', junction => activeDevice.directRooms(junction));
  expose('rememberDm', (junction, room) => activeDevice.rememberDm(junction, room));
  expose('prepare', (...args) => activeDevice.prepare(...args));
  expose('receive', frame => activeDevice.receive(frame));
  expose('pin', (...args) => activeDevice.pin(...args));
  expose('attachment', (...args) => activeDevice.attachment(...args));
  expose('security', id => activeDevice.security(id));
  expose('verify', (id, number) => activeDevice.verify(id, number));
  expose('voice', (...args) => activeDevice.prepareVoice(...args));

  const browserSession = session.defaultSession;
  const trusted = (_contents, _permission, details) => (details.requestingUrl || details.securityOrigin || '').startsWith(origin + '/');
  browserSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    ['media', 'display-capture'].includes(permission) && trusted(contents, permission, { ...details, securityOrigin: requestingOrigin + '/' }));
  browserSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(['media', 'display-capture'].includes(permission) && trusted(contents, permission, details)));
  browserSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!request.userGesture || !request.videoRequested || request.securityOrigin.replace(/\/$/, '') !== origin) return callback({});
    try {
      const sources = (await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })).slice(0, 10);
      const selected = await dialog.showMessageBox(window, {
        type: 'question', title: 'Share your screen', message: 'Choose a screen or window to share',
        buttons: ['Cancel', ...sources.map(source => source.name)], defaultId: 0, cancelId: 0,
      });
      callback(selected.response ? { video: sources[selected.response - 1] } : {});
    } catch { callback({}); }
  });

  window = new BrowserWindow({
    title: 'Relay', width: 1230, height: 800, minWidth: 350, minHeight: 500,
    backgroundColor: '#121617',
    webPreferences: { preload: fileURLToPath(new URL('preload.cjs', import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  return window.loadURL(origin + '/');
}).catch(error => {
  console.error('Relay could not start:', error.message);
  app.exit(1);
});
