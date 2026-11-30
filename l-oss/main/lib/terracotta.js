'use strict';
/* 陶瓦联机内置集成：启动 Terracotta 的 --hmcl 模式，直接调用本机 HTTP API。
 * 启动器内完成创建房间 / 加入房间 / 状态展示，不再弹出外部窗口。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const paths = require('./paths');
const netplay = require('./netplay');

let child = null;
let port = 0;
let starting = null;
let progress = { phase: 'idle' };

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function lockFile() {
  const base = process.platform === 'win32' || process.platform === 'linux'
    ? path.join(os.tmpdir(), 'terracotta')
    : path.join(os.homedir(), 'terracotta');
  return path.join(base, 'terracotta.lock');
}

function readLockPort() {
  try {
    const buf = fs.readFileSync(lockFile());
    if (buf.length >= 2) return buf.readUInt16BE(0);
  } catch (_) { /* ignore */ }
  return 0;
}

function request(p, timeout = 4000) {
  return new Promise((resolve, reject) => {
    if (!port) return reject(new Error('陶瓦联机未启动'));
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error('陶瓦接口 HTTP ' + res.statusCode));
        try { resolve(s ? JSON.parse(s) : {}); } catch (_) { resolve({ text: s }); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('陶瓦接口超时')));
    req.on('error', reject);
  });
}

async function waitPort(file, ms = 15000) {
  const begin = Date.now();
  while (Date.now() - begin < ms) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const j = JSON.parse(raw);
      if (j && j.port) return Number(j.port);
    } catch (_) { /* not ready */ }
    await sleep(180);
  }
  return 0;
}

async function ensureRunning() {
  if (port) {
    try { await request('/meta', 1500); return port; } catch (_) { port = 0; }
  }
  const lockPort = readLockPort();
  if (lockPort) {
    port = lockPort;
    try { await request('/meta', 1500); return port; } catch (_) { port = 0; }
  }
  if (starting) return starting;
  starting = (async () => {
    progress = { phase: 'preparing' };
    const exe = await netplay.ensureTerracotta((p) => {
      progress = p && p.phase === 'download'
        ? { phase: 'download', received: p.received || 0, total: p.total || 0 }
        : { phase: (p && p.phase) || 'preparing' };
    });
    progress = { phase: 'extracting' };
    const file = path.join(paths.root(), 'terracotta-port.json');
    try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ }
    child = spawn(exe, ['--hmcl', file], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => { /* ignore */ });
    progress = { phase: 'starting-api' };
    const p = await waitPort(file);
    try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ }
    if (!p) throw new Error('陶瓦联机启动超时（没有拿到本地 API 端口）');
    port = p;
    await request('/meta', 4000);
    progress = { phase: 'ready' };
    return port;
  })().finally(() => { starting = null; });
  return starting;
}

async function status() {
  if (!port) return { running: false, installed: !!netplay.detectTerracotta(), progress };
  try {
    const state = await request('/state', 3000);
    return { running: true, port, state };
  } catch (_) {
    port = 0;
    progress = { phase: 'idle' };
    return { running: false, installed: !!netplay.detectTerracotta(), progress };
  }
}

async function start() {
  try { await ensureRunning(); }
  catch (err) { progress = { phase: 'idle' }; throw err; }
  const meta = await request('/meta', 3000).catch(() => ({}));
  return { ok: true, port, meta, progress, state: await request('/state', 3000) };
}

function nodeQuery(nodes) {
  return (Array.isArray(nodes) ? nodes : []).filter(Boolean)
    .map((n) => '&public_nodes=' + encodeURIComponent(String(n))).join('');
}

async function host(player, nodes) {
  await ensureRunning();
  const q = (player ? ('?player=' + encodeURIComponent(player)) : '?') + nodeQuery(nodes);
  await request('/state/scanning' + q, 5000);
  return { ok: true, state: await request('/state', 3000) };
}

async function join(room, player, nodes) {
  await ensureRunning();
  const code = String(room || '').trim();
  if (!code) throw new Error('请填写陶瓦房间邀请码');
  const q = '?room=' + encodeURIComponent(code) + (player ? '&player=' + encodeURIComponent(player) : '') + nodeQuery(nodes);
  await request('/state/guesting' + q, 5000);
  return { ok: true, state: await request('/state', 3000) };
}

async function reset() {
  if (!port) return { ok: true };
  await request('/state/ide', 3000);
  return { ok: true, state: await request('/state', 3000) };
}

async function stop() {
  if (port) {
    try { await request('/panic?peaceful=true', 2000); } catch (_) { /* ignore */ }
  }
  if (child) {
    try { child.kill(); } catch (_) { /* ignore */ }
    child = null;
  }
  port = 0;
  return { ok: true };
}

async function exportGuestPackage() {
  const bin = netplay.detectTerracotta();
  if (!bin) throw new Error('没有找到陶瓦组件，无法导出好友包');
  const roots = [path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'Desktop'), os.homedir()];
  let base = roots.find((p) => { try { return fs.existsSync(p); } catch (_) { return false; } }) || os.homedir();
  const dir = path.join(base, 'Pistil 陶瓦好友包');
  fs.mkdirSync(dir, { recursive: true });
  const srcDir = path.dirname(bin);
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    try {
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(dir, name));
    } catch (_) { /* ignore */ }
  }
  const exe = path.basename(bin);
  fs.writeFileSync(path.join(dir, '加入陶瓦房间.bat'), [
    '@echo off',
    'chcp 65001 >nul',
    'echo 先向房主要陶瓦邀请码（U/ 开头），然后在打开的窗口里加入。',
    'start "" "%~dp0' + exe + '"',
    ''
  ].join('\r\n'), 'utf8');
  fs.writeFileSync(path.join(dir, '使用说明.txt'), [
    'Pistil 陶瓦好友包',
    '',
    '1. 双击「加入陶瓦房间.bat」，会打开陶瓦联机窗口。',
    '2. 把房主给你的 U/ 邀请码填进去，点加入。',
    '3. 加入成功后，用你的 PCL2 / HMCL / 官方启动器启动游戏。',
    '4. 多人游戏里会出现房主的局域网世界；看不到就重启游戏。',
    '',
    '不需要把陶瓦安装进你的启动器，也不需要安装 Pistil。'
  ].join('\r\n'), 'utf8');
  try { require('electron').shell.openPath(dir); } catch (_) { }
  return { ok: true, path: dir };
}

module.exports = { start, status, host, join, reset, stop, request, exportGuestPackage };
