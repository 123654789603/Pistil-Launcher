'use strict';
/* 联机：服务器列表 Ping（Java/基岩）+ 红石联机房间（中继控制端） */
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const util = require('./util');
const store = require('./store');
const paths = require('./paths');
const { log, send, toast } = require('./bus');

/* ---------------- Minecraft Java 服务器列表 Ping ---------------- */

function writeVarInt(value) {
  const bytes = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    bytes.push(b);
  } while (v);
  return Buffer.from(bytes);
}

function readVarInt(buf, offset = 0) {
  let value = 0;
  let size = 0;
  let byte;
  do {
    if (offset + size >= buf.length) return null;
    byte = buf[offset + size];
    value |= (byte & 0x7f) << (7 * size);
    size++;
    if (size > 5) return null;
  } while (byte & 0x80);
  return { value: value >>> 0, size };
}

function mcPing(host, port = 25565, timeout = 6500) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const done = (payload) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (_) { /* ignore */ }
      resolve({ host, port, ...payload, ms: Date.now() - started });
    };
    const socket = net.connect({ host, port, timeout });
    let buffer = Buffer.alloc(0);
    socket.on('connect', () => {
      const addr = Buffer.from(host, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      const payload = Buffer.concat([Buffer.from([0x00]), writeVarInt(-1), writeVarInt(addr.length), addr, portBuf, writeVarInt(1)]);
      const handshake = Buffer.concat([writeVarInt(payload.length), payload]);
      const request = Buffer.concat([writeVarInt(1), Buffer.from([0x00])]);
      socket.write(Buffer.concat([handshake, request]));
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const len = readVarInt(buffer, 0);
      if (!len) return;
      if (buffer.length < len.size + len.value) return;
      const body = buffer.slice(len.size, len.size + len.value);
      const pid = readVarInt(body, 0);
      if (!pid) return;
      let p = pid.size;
      const strLen = readVarInt(body, p);
      if (!strLen) return;
      p += strLen.size;
      const jsonText = body.slice(p, p + strLen.value).toString('utf8');
      try {
        const data = JSON.parse(jsonText);
        done({ online: true, version: data.version && data.version.name, protocol: data.version && data.version.protocol, players: (data.players && data.players.online) || 0, max: (data.players && data.players.max) || 0, sample: (data.players && data.players.sample) || [], motd: data.description, favicon: data.favicon || null });
      } catch (_) { done({ online: false, error: '响应解析失败' }); }
    });
    socket.on('timeout', () => done({ online: false, error: '连接超时' }));
    socket.on('error', (err) => done({ online: false, error: err.code || err.message }));
    socket.on('close', () => { if (!settled) done({ online: false, error: '连接关闭' }); });
  });
}

function motdToText(motd) {
  if (!motd) return '';
  if (typeof motd === 'string') return motd;
  let out = motd.text || '';
  for (const extra of motd.extra || []) out += motdToText(extra) || '';
  return out.replace(/§./g, '');
}

/* ---------------- 基岩版 Ping（RakNet 未连接 Ping） ---------------- */

function bedrockPing(host, port = 19132, timeout = 4000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = dgram.createSocket('udp4');
    const magic = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
    const time = Buffer.alloc(8);
    time.writeBigUInt64BE(BigInt(Date.now()));
    const guid = Buffer.alloc(8);
    guid.writeBigInt64BE(BigInt.asIntN(64, BigInt(Date.now())));
    const packet = Buffer.concat([Buffer.from([0x01]), time, magic, guid]);
    let settled = false;
    const done = (payload) => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch (_) { /* ignore */ }
      resolve({ host, port, ...payload, ms: Date.now() - started });
    };
    socket.on('message', (msg) => {
      if (msg[0] !== 0x1c) return done({ online: false, error: '未知响应' });
      const strLen = msg.readUInt16BE(33);
      const text = msg.slice(35, 35 + strLen).toString('utf8');
      const parts = text.split(';');
      done({ online: true, motd: parts[1] || '', version: parts[3] || '', players: Number(parts[4]) || 0, max: Number(parts[5]) || 0, edition: parts[0] || 'MCPE' });
    });
    socket.on('error', (err) => done({ online: false, error: err.message }));
    const timer = setTimeout(() => done({ online: false, error: '超时' }), timeout);
    socket.send(packet, port, host, (err) => { if (err) { clearTimeout(timer); done({ online: false, error: err.message }); } });
  });
}

/* ---------------- 房间存储 ---------------- */

const roomsFile = () => paths.dirs.rooms();

function loadRooms() {
  return util.readJson(roomsFile(), { mine: [], joined: [] }) || { mine: [], joined: [] };
}

function saveRooms(data) {
  util.writeJson(roomsFile(), data);
}

/* ---------------- 中继 HTTP API ---------------- */

function relayConfig() {
  const cfg = store.get().netplay || {};
  const url = String(cfg.relayUrl || 'http://127.0.0.1:39010').replace(/\/+$/, '');
  let parsed;
  try { parsed = new URL(url); } catch (_) { parsed = new URL('http://127.0.0.1:39010'); }
  const httpPort = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 39010);
  const hubPort = Number(cfg.hubPort) || httpPort + 1;
  return { url, host: parsed.hostname, httpPort, hubPort, protocol: parsed.protocol };
}

function httpJson(method, pathname, body, timeout = 6000) {
  return new Promise((resolve, reject) => {
    const relay = relayConfig();
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const mod = relay.protocol === 'https:' ? https : http;
    const req = mod.request({
      host: relay.host,
      port: relay.httpPort,
      path: pathname,
      method,
      timeout,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'ObsidianLauncher/1.0',
        ...(payload ? { 'content-length': payload.length } : {})
      }
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(text); } catch (_) { data = null; }
        if (res.statusCode >= 400) {
          const err = new Error((data && (data.error || data.message)) || `HTTP ${res.statusCode}`);
          err.status = res.statusCode;
          return reject(err);
        }
        resolve(data);
      });
    });
    req.on('timeout', () => { req.destroy(new Error('连接联机服务超时')); });
    req.on('error', (err) => reject(err));
    if (payload) req.write(payload);
    req.end();
  });
}

async function relayHealth() {
  try {
    const data = await httpJson('GET', '/api/health', null, 4000);
    return { ok: true, ...data };
  } catch (err) {
    return { ok: false, error: err.message, relay: relayConfig().url };
  }
}

async function listRooms() {
  try {
    const data = await httpJson('GET', '/api/rooms', null, 6000);
    const rooms = (data && data.rooms) || [];
    const local = loadRooms();
    const mineIds = new Set((local.mine || []).map((r) => r.id));
    return {
      ok: true,
      relay: relayConfig().url,
      online: rooms.filter((r) => r.online).length,
      rooms: rooms.map((r) => ({ ...r, mine: mineIds.has(r.id), address: r.publicPort ? `${r.publicHost || relayConfig().host}:${r.publicPort}` : '' }))
    };
  } catch (err) {
    return { ok: false, error: err.message, relay: relayConfig().url, rooms: [] };
  }
}

/* ---------------- 隧道控制端 ---------------- */

let ctl = null; // { socket, room, secret, streams, localPort, buffers }

function lanAddress() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const ip = info.address;
      if (/\.(255|0)$/.test(ip)) continue;                 // 广播/网络地址
      if (/^169\.254\./.test(ip)) continue;                // APIPA
      let score = 0;
      if (/^192\.168\./.test(ip)) score = 3;
      else if (/^10\./.test(ip)) score = 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score = 2;
      else score = 1;
      candidates.push({ ip, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0].ip : '127.0.0.1';
}

function publicAddress(room) {
  if (!room || !room.publicPort) return '';
  const relay = relayConfig();
  let host = room.publicHost || relay.host;
  const isLoopback = ['127.0.0.1', 'localhost', '::1', '0.0.0.0'].includes(host);
  if (isLoopback) host = lanAddress();
  return `${host}:${room.publicPort}`;
}


async function roomPlayers() {
  if (!ctl || !ctl.secret) return { ok: false, error: '房间未上线' };
  try {
    const data = await httpJson('GET', `/api/rooms/${encodeURIComponent(ctl.room.id)}/players?secret=${encodeURIComponent(ctl.secret)}`, null, 6000);
    return { ok: true, players: data.players || [], bans: data.bans || [] };
  } catch (err) {
    return { ok: false, error: err.message, players: [], bans: [] };
  }
}

async function roomModerate({ action, name } = {}) {
  if (!ctl || !ctl.secret) throw new Error('房间未上线');
  if (!name) throw new Error('缺少玩家名');
  const data = await httpJson('POST', `/api/rooms/${encodeURIComponent(ctl.room.id)}/players`, {
    secret: ctl.secret,
    action,
    name
  }, 6000);
  return { ok: true, ...data };
}

function emitRoomState(extra = {}) {
  const local = loadRooms();
  send('room:state', {
    connected: !!ctl,
    localPort: ctl ? ctl.localPort : null,
    room: ctl ? { ...ctl.room, secret: ctl.secret, address: publicAddress(ctl.room) } : null,
    rooms: local,
    ...extra
  });
}

function frame(type, streamId, payload) {
  const body = payload || Buffer.alloc(0);
  const head = Buffer.alloc(9);
  head[0] = type;
  head.writeUInt32BE(streamId >>> 0, 1);
  head.writeUInt32BE(body.length, 5);
  return Buffer.concat([head, body]);
}

function parseFrames(state) {
  while (state.buffer.length >= 9) {
    const type = state.buffer[0];
    const streamId = state.buffer.readUInt32BE(1);
    const len = state.buffer.readUInt32BE(5);
    if (len > 1024 * 1024) { try { state.socket.destroy(); } catch (_) { /* ignore */ } return; }
    if (state.buffer.length < 9 + len) return;
    const payload = state.buffer.slice(9, 9 + len);
    state.buffer = state.buffer.slice(9 + len);
    handleFrame(state, type, streamId, payload);
  }
}

let pausedCount = 0;
function maybePause(state) {
  const total = [...state.streams.values()].reduce((s, sock) => s + (sock.writableLength || 0), 0);
  if (total > 4 * 1024 * 1024 && !state.paused) { state.paused = true; state.socket.pause(); }
  else if (total < 1024 * 1024 && state.paused) { state.paused = false; state.paused = false; state.socket.resume(); }
}

function handleFrame(state, type, streamId, payload) {
  if (type === 1) {
    const sock = net.connect({ host: '127.0.0.1', port: state.localPort, timeout: 10000 });
    state.streams.set(streamId, sock);
    sock.setNoDelay(true);
    sock.on('connect', () => {
      sock.on('data', (chunk) => {
        try { state.socket.write(frame(2, streamId, chunk)); } catch (_) { /* ignore */ }
        maybePause(state);
      });
      sock.on('end', () => { try { state.socket.write(frame(3, streamId)); } catch (_) { /* ignore */ } });
      sock.on('error', () => { try { state.socket.write(frame(3, streamId)); } catch (_) { /* ignore */ } });
      sock.on('close', () => { state.streams.delete(streamId); });
    });
    sock.on('error', () => {
      state.streams.delete(streamId);
      try { state.socket.write(frame(3, streamId)); } catch (_) { /* ignore */ }
    });
    return;
  }
  if (type === 2) {
    const sock = state.streams.get(streamId);
    if (sock && !sock.destroyed) sock.write(payload);
    return;
  }
  if (type === 3) {
    const sock = state.streams.get(streamId);
    if (sock) { try { sock.end(); } catch (_) { /* ignore */ } state.streams.delete(streamId); }
    return;
  }
  if (type === 4) {
    // 中继心跳 PING -> 回 PONG，否则空房间 90 秒会被判定掉线
    try { state.socket.write(frame(5, 0)); } catch (_) { /* ignore */ }
    return;
  }
  if (type === 5) return;
}

function connectControl({ roomId, secret, localPort }) {
  return new Promise((resolve, reject) => {
    const relay = relayConfig();
    const socket = net.connect({ host: relay.host, port: relay.hubPort });
    const state = { socket, streams: new Map(), buffer: Buffer.alloc(0), localPort, room: null, paused: false, helloSent: false };
    let settled = false;
    const fail = (err) => { if (!settled) { settled = true; try { socket.destroy(); } catch (_) { /* ignore */ } reject(err); } };
    socket.setTimeout(15000);
    socket.on('timeout', () => fail(new Error('连接联机服务超时（检查地址与端口）')));
    socket.on('error', (err) => fail(new Error(`无法连接联机服务：${err.message}`)));
    socket.on('connect', () => {
      socket.setTimeout(0);
      socket.write(JSON.stringify({ type: 'host', roomId, secret, localPort, edition: 'java' }) + '\n');
      state.helloSent = true;
    });
    let lineBuffer = '';
    let inFrameMode = false;
    socket.on('data', (chunk) => {
      if (inFrameMode) {
        state.buffer = Buffer.concat([state.buffer, chunk]);
        parseFrames(state);
        return;
      }
      lineBuffer += chunk.toString('utf8');
      const idx = lineBuffer.indexOf('\n');
      if (idx < 0) return;
      const line = lineBuffer.slice(0, idx).trim();
      const rest = Buffer.from(lineBuffer.slice(idx + 1), 'utf8');
      lineBuffer = '';
      let data = null;
      try { data = JSON.parse(line); } catch (_) { /* ignore */ }
      if (!data || !data.ok) {
        fail(new Error((data && data.error) || '中继拒绝连接'));
        return;
      }
      inFrameMode = true;
      state.room = { id: roomId, publicPort: data.publicPort, publicHost: data.publicHost };
      if (rest.length) { state.buffer = rest; parseFrames(state); }
      // 主动心跳：空房间也需要上行帧，否则中继 90 秒判定掉线
      state.pingTimer = setInterval(() => {
        try { if (!socket.destroyed) socket.write(frame(4, 0)); } catch (_) { /* ignore */ }
      }, 25000);
      if (!settled) { settled = true; resolve(state); }
    });
    socket.on('close', () => {
      if (state.pingTimer) { clearInterval(state.pingTimer); state.pingTimer = null; }
      if (ctl && ctl.socket === socket) {
        ctl = null;
        emitRoomState({ status: 'disconnected' });
        log('room', '联机隧道已断开', 'warn');
      }
    });
  });
}

/** 创建房间并上线 */
async function createRoom({ name, mcVersion, maxPlayers = 8, localPort, motd = '', edition = 'java' } = {}) {
  if (ctl) await leaveRoom({ deleteRemote: false });
  const nickname = store.get().netplay.nickname || store.currentAccount().name || '玩家';
  const payload = { name: name || `${nickname} 的房间`, host: nickname, mcVersion: mcVersion || '', edition, maxPlayers, motd };
  const res = await httpJson('POST', '/api/rooms', payload, 8000);
  const room = res.room || res;
  if (!room || !room.id) throw new Error('中继返回的房间信息异常');
  return attachRoom({ id: room.id, secret: room.secret, localPort, name: room.name, mcVersion: room.mcVersion });
}

/** 让某个已有房间上线（房主重连，房间永久保留） */
async function attachRoom({ id, secret, localPort, name, mcVersion }) {
  const local = loadRooms();
  const state = await connectControl({ roomId: id, secret, localPort });
  state.secret = secret;
  ctl = state;
  const record = {
    id,
    secret,
    name: name || (local.mine.find((r) => r.id === id) || {}).name || '我的房间',
    mcVersion: mcVersion || '',
    localPort,
    createdAt: (local.mine.find((r) => r.id === id) || {}).createdAt || Date.now(),
    lastSeen: Date.now()
  };
  local.mine = [record, ...(local.mine || []).filter((r) => r.id !== id)].slice(0, 20);
  saveRooms(local);
  const address = publicAddress(state.room);
  emitRoomState({ status: 'online', address });
  log('room', `房间已上线：${record.name} → ${address}`, 'ok');
  return {
    ok: true,
    room: { ...state.room, name: record.name, mcVersion: record.mcVersion, localPort },
    address,
    lanAddress: `${lanAddress()}:${localPort}`
  };
}

async function heartbeat() {
  if (!ctl) return { ok: false };
  try {
    const local = loadRooms();
    const rec = (local.mine || []).find((r) => r.id === ctl.room.id);
    if (!rec) return { ok: false };
    await httpJson('POST', `/api/rooms/${encodeURIComponent(ctl.room.id)}/heartbeat`, { secret: rec.secret }, 6000);
    rec.lastSeen = Date.now();
    saveRooms(local);
    return { ok: true };
  } catch (_) { return { ok: false }; }
}

/** 自动识别局域网端口后重新绑定 */
async function rebind(localPort) {
  if (!ctl) return { ok: false };
  const local = loadRooms();
  const rec = (local.mine || []).find((r) => r.id === ctl.room.id);
  const prev = ctl.localPort;
  ctl.localPort = localPort;
  for (const [, sock] of ctl.streams) { try { sock.destroy(); } catch (_) { /* ignore */ } }
  ctl.streams.clear();
  if (rec) { rec.localPort = localPort; saveRooms(local); }
  emitRoomState({ status: 'rebound', localPort, previousPort: prev });
  toast(`房间已绑定到局域网端口 ${localPort}`, 'ok');
  return { ok: true, localPort };
}

async function leaveRoom({ deleteRemote = false } = {}) {
  if (!ctl) return { ok: true };
  const roomId = ctl.room.id;
  const local = loadRooms();
  const rec = (local.mine || []).find((r) => r.id === roomId);
  if (ctl.pingTimer) { clearInterval(ctl.pingTimer); ctl.pingTimer = null; }
  try { ctl.socket.destroy(); } catch (_) { /* ignore */ }
  for (const [, sock] of ctl.streams) { try { sock.destroy(); } catch (_) { /* ignore */ } }
  ctl = null;
  if (deleteRemote && rec) {
    try { await httpJson('DELETE', `/api/rooms/${encodeURIComponent(roomId)}`, { secret: rec.secret }, 6000); } catch (_) { /* ignore */ }
    local.mine = (local.mine || []).filter((r) => r.id !== roomId);
    saveRooms(local);
  }
  emitRoomState({ status: 'offline' });
  return { ok: true };
}

function deleteLocalRoom(id) {
  const local = loadRooms();
  const rec = (local.mine || []).find((r) => r.id === id);
  local.mine = (local.mine || []).filter((r) => r.id !== id);
  saveRooms(local);
  if (rec) httpJson('DELETE', `/api/rooms/${encodeURIComponent(id)}`, { secret: rec.secret }, 6000).catch(() => {});
  return { ok: true };
}

async function joinInfo(id) {
  const data = await httpJson('GET', `/api/rooms/${encodeURIComponent(id)}`, null, 6000);
  const room = data.room || data;
  if (!room || !room.publicPort) {
    throw new Error('房主当前不在线，房间已保留，等房主上线后再加入');
  }
  return { ok: true, room, address: publicAddress(room) };
}

function status() {
  const local = loadRooms();
  return {
    relay: relayConfig(),
    connected: !!ctl,
    room: ctl ? { ...ctl.room, localPort: ctl.localPort, address: publicAddress(ctl.room) } : null,
    rooms: local,
    lanIp: lanAddress()
  };
}

/* 心跳定时器 */
let heartbeatTimer = null;
function startHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => { heartbeat().catch(() => {}); }, 20000);
}

/* ---------------- 本机中继进程 ---------------- */

let relayChild = null;

function relayScriptPath() {
  return path.join(__dirname, '..', '..', 'relay', 'relay-server.js');
}

function startLocalRelay() {
  if (relayChild && relayChild.exitCode === null) {
    return { ok: true, pid: relayChild.pid, message: '本机中继已在运行' };
  }
  const script = relayScriptPath();
  if (!fs.existsSync(script)) throw new Error('未找到中继脚本：' + script);
  const { spawn } = require('child_process');
  const relay = relayConfig();
  const args = [script, '--port', String(relay.httpPort), '--hub', String(relay.hubPort), '--data', paths.dirs.relay()];
  const child = spawn(process.execPath, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  });
  relayChild = child;
  child.stdout.on('data', (d) => {
    for (const line of d.toString('utf8').split(/\r?\n/).filter(Boolean)) log('relay', line, 'info');
  });
  child.stderr.on('data', (d) => {
    for (const line of d.toString('utf8').split(/\r?\n/).filter(Boolean)) log('relay', line, 'warn');
  });
  child.on('exit', (code) => {
    log('relay', `本机中继已退出（code ${code}）`, code === 0 ? 'info' : 'warn');
    relayChild = null;
  });
  log('relay', `本机中继启动中（PID ${child.pid}，端口 ${relay.httpPort}/${relay.hubPort}）`, 'ok');
  return { ok: true, pid: child.pid, message: `本机中继已启动，端口 ${relay.httpPort}` };
}

function stopLocalRelay() {
  if (!relayChild) return { ok: true };
  try { relayChild.kill(); } catch (_) { /* ignore */ }
  relayChild = null;
  return { ok: true };
}

/* ---------------- 陶瓦联机（外部 EasyTier/Terracotta 集成） ---------------- */

function detectTerracotta() {
  const candidates = [
    store.get().netplay.terracottaPath,
    path.join(paths.root(), 'tools', 'terracotta', 'terracotta.exe'),
    path.join(paths.root(), 'tools', 'terracotta', 'terracotta'),
    path.join(paths.root(), 'tools', 'terracotta.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Terracotta', 'terracotta.exe')
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (_) { /* ignore */ }
  }
  for (const base of [path.join(paths.root(), 'tools', 'terracotta'), path.join(__dirname, '..', '..', 'assets', 'terracotta'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Terracotta')]) {
    try {
      const hit = findTerracotta(base);
      if (hit) return hit;
    } catch (_) { /* ignore */ }
  }
  return '';
}

const TERRACOTTA_VERSION = 'v0.4.2';
function terracottaAsset() {
  const p = process.platform;
  const a = process.arch;
  const base = 'terracotta-' + TERRACOTTA_VERSION.replace(/^v/, '') + '-';
  if (p === 'win32') return base + (a === 'arm64' ? 'windows-arm64' : 'windows-x86_64') + '-pkg.tar.gz';
  if (p === 'darwin') return base + (a === 'arm64' ? 'macos-arm64' : 'macos-x86_64') + '-pkg.tar.gz';
  if (p === 'linux') return base + (a === 'arm64' ? 'linux-arm64' : 'linux-x86_64') + '-pkg.tar.gz';
  return '';
}

function downloadFile(url, dest, depth = 0, onProgress = null) {
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('重定向过多'));
    const req = https.get(url, { timeout: 120000, headers: { 'user-agent': 'PistilLauncher/1.0.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return downloadFile(res.headers.location, dest, depth + 1, onProgress).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('下载失败 HTTP ' + res.statusCode)); }
      const total = Number(res.headers['content-length']) || 0;
      let received = 0;
      let last = 0;
      if (onProgress) onProgress({ phase: 'download', received, total });
      res.on('data', (chunk) => {
        received += chunk.length;
        const now = Date.now();
        if (onProgress && now - last > 180) {
          last = now;
          try { onProgress({ phase: 'download', received, total }); } catch (_) { /* ignore */ }
        }
      });
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        if (onProgress) { try { onProgress({ phase: 'download', received, total }); } catch (_) { } }
        resolve(dest);
      }));
      out.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

function findTerracotta(dir, depth = 0) {
  if (depth > 3) return '';
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return ''; }
  for (const e of list) {
    const full = path.join(dir, e.name);
    if (e.isFile() && /^terracotta.*(\.exe)?$/i.test(e.name)) return full;
    if (e.isDirectory()) {
      const hit = findTerracotta(full, depth + 1);
      if (hit) return hit;
    }
  }
  return '';
}

async function ensureTerracotta(onProgress = null) {
  const found = detectTerracotta();
  if (found) return found;
  // 安装包内置的陶瓦，直接复用，不依赖网络下载
  try {
    const bundled = findTerracotta(path.join(__dirname, '..', '..', 'assets', 'terracotta'));
    if (bundled) return bundled;
  } catch (_) { /* ignore */ }
  const asset = terracottaAsset();
  if (!asset) throw new Error('当前系统暂无陶瓦联机发行包');
  const toolsDir = path.join(paths.root(), 'tools');
  util.ensureDir(toolsDir);
  const archive = path.join(toolsDir, asset);
  const urls = [
    'https://gitee.com/burningtnt/Terracotta/releases/download/' + TERRACOTTA_VERSION + '/' + asset,
    'https://github.com/burningtnt/Terracotta/releases/download/' + TERRACOTTA_VERSION + '/' + asset
  ];
  let lastErr = null;
  for (const url of urls) {
    try {
      await downloadFile(url, archive, 0, onProgress);
      const size = fs.statSync(archive).size;
      if (size < 500000) throw new Error('下载文件不完整');
      lastErr = null;
      break;
    } catch (e) { lastErr = e; }
  }
  if (lastErr) throw lastErr;
  const target = path.join(toolsDir, 'terracotta');
  fs.mkdirSync(target, { recursive: true });
  const { execFileSync } = require('child_process');
  try {
    execFileSync('tar', ['-xzf', archive, '-C', target], { windowsHide: true, stdio: 'ignore' });
  } catch (e) {
    throw new Error('陶瓦联机解压失败：' + e.message);
  }
  try { fs.rmSync(archive, { force: true }); } catch (_) { }
  const exe = findTerracotta(target);
  if (!exe) throw new Error('陶瓦联机解压后没有找到可执行文件');
  try { if (process.platform !== 'win32') fs.chmodSync(exe, 0o755); } catch (_) { }
  return exe;
}

async function launchTerracotta() {
  let exe = detectTerracotta();
  if (!exe) {
    try { exe = await ensureTerracotta(); }
    catch (e) { return { ok: false, message: '自动安装陶瓦联机失败：' + e.message + '。可在「设置 → 联机」指定本地路径。' }; }
  }
  const { spawn } = require('child_process');
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  log('room', '已启动陶瓦联机客户端', 'ok');
  return { ok: true, exe };
}

module.exports = {
  roomPlayers,
  roomModerate,
  mcPing,
  motdToText,
  bedrockPing,
  relayHealth,
  listRooms,
  createRoom,
  attachRoom,
  rebind,
  leaveRoom,
  deleteLocalRoom,
  joinInfo,
  status,
  relayConfig,
  lanAddress,
  startHeartbeat,
  detectTerracotta,
  ensureTerracotta,
  launchTerracotta,
  startLocalRelay,
  stopLocalRelay,
  loadRooms
};
