'use strict';
/* 事件总线：主进程 -> 渲染进程 的单向广播 */
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(200);

let win = null;
function bindWindow(w) { win = w; }
function getWindow() { return win; }

function send(channel, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(channel, payload); } catch (_) { /* 窗口销毁中 */ }
  }
  if (process.argv.includes('--trace') && channel !== 'launch:log' && channel !== 'task:progress') {
    let text = '';
    try { text = JSON.stringify(payload); } catch (_) { text = String(payload); }
    console.log(`[s->r] ${channel} ${String(text).slice(0, 260)}`);
  }
}

function toast(message, kind = 'info') {
  send('ui:toast', { message, kind, t: Date.now() });
}

function log(scope, message, level = 'info') {
  send('ui:log', { scope, message, level, t: Date.now() });
  if (!win) {
    const prefix = level === 'error' ? 'ERR' : level === 'warn' ? 'WARN' : 'INFO';
    console.log(`[${prefix}] ${scope}: ${message}`);
  }
}

module.exports = { bus, bindWindow, getWindow, send, toast, log };
