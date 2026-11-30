const { contextBridge, ipcRenderer } = require('electron');
const actions = ['startup', 'open', 'close', 'history', 'directRooms', 'rememberDm', 'prepare',
  'receive', 'pin', 'attachment', 'security', 'verify', 'voice'];
contextBridge.exposeInMainWorld('relayDevice', Object.fromEntries(actions.map(action =>
  [action, (...args) => ipcRenderer.invoke('relay:' + action, ...args)])));
