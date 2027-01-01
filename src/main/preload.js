'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const calls = ['init', 'project:create', 'project:open', 'project:type', 'project:reveal', 'brief', 'import', 'role', 'run', 'cancel', 'need:done', 'premiere', 'premiere:manual', 'panel:repair', 'settings', 'secret', 'key:check', 'style', 'kit', 'kit:add', 'kit:set', 'pick', 'link', 'model', 'update:check', 'levels', 'levels:default', 'slow', 'speed', 'approve', 'preview', 'hq:check', 'presets', 'export:reveal'];
contextBridge.exposeInMainWorld('se', {
  call: (ch, arg) => (calls.includes(ch) ? ipcRenderer.invoke(ch, arg) : Promise.reject(new Error(ch))),
  on: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  splash: (fn) => ipcRenderer.on('splash', (_e, s) => fn(s)), skip: () => ipcRenderer.send('splash:skip'),
  file: (f) => { try { return webUtils.getPathForFile(f) || ''; } catch (_) { return ''; } },
});
