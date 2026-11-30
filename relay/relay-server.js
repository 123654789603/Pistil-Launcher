#!/usr/bin/env node
'use strict';

/**
 * 花蕊启动器 · Minecraft 联机房间中继服务
 * ---------------------------------------------------------------------------
 * 零第三方依赖 / CommonJS / Node 20+ / 直接 `node relay-server.js` 运行。
 *
 * 组成：
 *   1) HTTP API（默认 39010）：房间的创建、列表、详情、心跳、续期、删除。
 *   2) TCP 隧道控制端口（默认 39011）：房主启动器连上来，上报 roomId+secret，
 *      校验通过后为房间动态开一个 40000-49999 的公网端口；公网玩家连上该端口
 *      后，中继把负责字节流转成帧，经控制连接转发给房主，再把房主回写的字节
 *      转回玩家 socket —— 纯 TCP 转发，原版 Minecraft Java 客户端可直接连。
 *   3) 持久化：同目录 rooms.json（原子写 + 500ms 节流）。控制连接与端口不持久化。
 *
 * 帧格式（控制连接 HELLO 之后）：
 *   [1B 类型][4B streamId 大端][4B payload 长度 大端][payload]
 *   0x01 OPEN（中继→房主，payload 空）  0x02 DATA（双向）
 *   0x03 CLOSE（payload 空，任一方关闭） 0x04 PING / 0x05 PONG（心跳，本实现扩展）
 */

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

// ============================ 常量 ============================

const VERSION = '1.0.0';
const SERVER_NAME = 'obsidian-relay';
const DEFAULT_HTTP_PORT = 39010;
const DEFAULT_HUB_PORT = 39011;

/** 读取整数环境变量（给运维/自测留的旋钮，默认值即标准行为） */
function envInt(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

const MAX_HTTP_BODY = 1024 * 1024;

function readVarInt(buf, off) {
  let value = 0;
  let shift = 0;
  let pos = off;
  for (let i = 0; i < 5; i += 1) {
    if (pos >= buf.length) return null;
    const byte = buf[pos];
    pos += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, next: pos };
    shift += 7;
  }
  return null;
}

function readMcString(buf, off) {
  const len = readVarInt(buf, off);
  if (!len) return null;
  const end = len.next + len.value;
  if (end > buf.length) return null;
  return { value: buf.subarray(len.next, end).toString('utf8'), next: end };
}
          // HTTP 请求体上限 1MB
const MAX_FRAME_PAYLOAD = 1024 * 1024;      // 单帧 payload 上限 1MB
const MAX_SOCKET_BUFFER = 4 * 1024 * 1024;  // 背压阈值 4MB
const MAX_HELLO_LINE = 64 * 1024;           // HELLO 行长度上限
const HELLO_TIMEOUT_MS = 10 * 1000;         // HELLO 10 秒超时
const HEARTBEAT_PING_MS = envInt('RELAY_PING_MS', 25 * 1000, 50, 600 * 1000);      // 25 秒发一次 PING
const HEARTBEAT_TIMEOUT_MS = envInt('RELAY_TIMEOUT_MS', 90 * 1000, 200, 3600 * 1000); // 90 秒无上行帧视为下线
const SWEEP_INTERVAL_MS = envInt('RELAY_SWEEP_MS', 5 * 1000, 20, 60 * 1000);       // 心跳巡检间隔
const SAVE_THROTTLE_MS = 500;               // rooms.json 写入节流
const MAX_NAME_LEN = 32;
const MAX_HOST_LEN = 48;
const MAX_MOTD_LEN = 128;
const MAX_VERSION_LEN = 32;
const MAX_SECRET_LEN = 128;
const PORT_RANGE_MIN = 40000;
const PORT_RANGE_MAX = 49999;

const FRAME = { OPEN: 0x01, DATA: 0x02, CLOSE: 0x03, PING: 0x04, PONG: 0x05 };
const EMPTY = Buffer.alloc(0);

// ============================ 日志 ============================

function nowIso() {
  return new Date().toISOString();
}
function log(...args) {
  console.log(`[${nowIso()}]`, ...args);
}
function logWarn(...args) {
  console.warn(`[${nowIso()}] [警告]`, ...args);
}
function logError(...args) {
  console.error(`[${nowIso()}] [错误]`, ...args);
}

// ============================ 小工具 ============================

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function randomChars(len, alphabet) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

/** 24 位十六进制 secret（12 字节随机数） */
function randomSecret() {
  return crypto.randomBytes(12).toString('hex');
}

/** 按字符（码点）计长度，避免中文/emoji 被算成双倍 */
function charLen(str) {
  return Array.from(str).length;
}

function truncateChars(str, max) {
  const arr = Array.from(str);
  return arr.length <= max ? str : arr.slice(0, max).join('');
}

/** 定长字符串比较，避免计时侧信道 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/** 取本机第一个可用的局域网 IPv4，用于“对外地址”兜底 */
function detectLanIp() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      if (!info) continue;
      const v4 = info.family === 'IPv4' || info.family === 4;
      if (v4 && !info.internal && typeof info.address === 'string') {
        candidates.push(info.address);
      }
    }
  }
  const preferred = candidates.find(
    (ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
  return preferred || candidates[0] || '';
}

// ============================ 房间模型 ============================

class Room {
  constructor(init) {
    this.id = init.id;
    this.name = init.name;
    this.host = init.host;
    this.mcVersion = init.mcVersion;
    this.edition = init.edition;          // 'java' | 'bedrock'
    this.maxPlayers = init.maxPlayers;
    this.motd = init.motd;
    this.joinCode = init.joinCode;
    this.secret = init.secret;
    this.createdAt = init.createdAt;
    this.lastSeen = init.lastSeen;

    // 运行时状态（不持久化）
    this.online = false;
    this.onlineAt = 0;
    this.publicPort = null;
    this.publicHost = null;
    this.localPort = null;
    this.hostConn = null;
    this.portServer = null;
    this.streams = new Map();   // streamId -> stream
  }

  /** bedrock 房间只登记信息，不开隧道 */
  get tunnelEnabled() {
    return this.edition === 'java';
  }

  get playerCount() {
    return this.online ? this.streams.size : 0;
  }
}

// ============================ 参数解析 ============================

function usage() {
  return [
    '用法：node relay-server.js [选项]',
    '',
    '  --port <端口>    HTTP API 端口（默认 39010）',
    '  --hub <端口>     TCP 隧道控制端口（默认 39011）',
    '  --host <地址>    对外显示的地址（写进房间的 publicHost / 启动器提示）',
    '  --data <目录>    数据目录，rooms.json 存放处（默认脚本同目录）',
    '  --help           显示本帮助',
  ].join('\n');
}

function toPort(value, flag) {
  const n = Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`${flag} 需要一个 1-65535 的端口，收到：${JSON.stringify(value)}`);
  }
  return n;
}

function parseCli(argv) {
  const out = {
    httpPort: DEFAULT_HTTP_PORT,
    hubPort: DEFAULT_HUB_PORT,
    publicHost: '',
    dataDir: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    let flag = raw;
    let inlineValue = null;

    if (raw.startsWith('--')) {
      const eq = raw.indexOf('=');
      if (eq > 0) {
        flag = raw.slice(0, eq);
        inlineValue = raw.slice(eq + 1);
      }
    }

    const takeValue = () => {
      if (inlineValue !== null) return inlineValue;
      if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
      i += 1;
      return argv[i];
    };

    switch (flag) {
      case '--port':
      case '-p':
        out.httpPort = toPort(takeValue(), '--port');
        break;
      case '--hub':
        out.hubPort = toPort(takeValue(), '--hub');
        break;
      case '--host':
        out.publicHost = String(takeValue()).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        break;
      case '--data':
        out.dataDir = String(takeValue()).trim();
        break;
      case '--help':
      case '-h':
        out.help = true;
        break;
      default:
        logWarn(`忽略未知参数：${raw}`);
        break;
    }
  }

  if (out.httpPort === out.hubPort) {
    throw new Error('--port 与 --hub 不能相同');
  }
  return out;
}

// ============================ 持久化 ============================

class RoomStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, 'rooms.json');
    this.rooms = new Map();
    this.dirty = false;
    this.saveTimer = null;
    this.lastSaveError = null;
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        log(`未发现 rooms.json，按空房间列表启动（${this.file}）`);
        return;
      }
      logWarn(`读取 rooms.json 失败，按空列表启动：${err.message}`);
      return;
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch (err) {
      logWarn(`rooms.json 不是合法 JSON，按空列表启动：${err.message}`);
      return;
    }

    const list = Array.isArray(data) ? data : Array.isArray(data && data.rooms) ? data.rooms : [];
    let loaded = 0;
    for (const item of list) {
      const room = this.sanitizeLoaded(item);
      if (!room) continue;
      this.rooms.set(room.id, room);
      loaded += 1;
    }
    log(`已从 ${this.file} 恢复 ${loaded} 个房间记录（全部标记为离线）`);
  }

  /** 宽松校验磁盘上的记录，坏数据直接丢弃 */
  sanitizeLoaded(item) {
    if (!item || typeof item !== 'object') return null;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const joinCode = typeof item.joinCode === 'string' ? item.joinCode.trim() : '';
    const secret = typeof item.secret === 'string' ? item.secret : '';
    if (!/^[a-z0-9]{6}$/.test(id)) return null;
    if (!/^[A-Z0-9]{8}$/.test(joinCode)) return null;
    if (!secret) return null;

    const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : Date.now();
    const lastSeen = Number.isFinite(item.lastSeen) ? item.lastSeen : createdAt;
    return new Room({
      id,
      name: typeof item.name === 'string' && item.name ? truncateChars(item.name, MAX_NAME_LEN) : '未命名房间',
      host: typeof item.host === 'string' && item.host ? truncateChars(item.host, MAX_HOST_LEN) : '匿名玩家',
      mcVersion: typeof item.mcVersion === 'string' ? truncateChars(item.mcVersion, MAX_VERSION_LEN) : '',
      edition: item.edition === 'bedrock' ? 'bedrock' : 'java',
      maxPlayers: clampPlayers(item.maxPlayers),
      motd: typeof item.motd === 'string' ? truncateChars(item.motd, MAX_MOTD_LEN) : '',
      joinCode,
      secret,
      createdAt,
      lastSeen,
    });
  }

  get size() {
    return this.rooms.size;
  }

  list() {
    return Array.from(this.rooms.values());
  }

  get(id) {
    if (typeof id !== 'string') return null;
    return this.rooms.get(id) || null;
  }

  add(room) {
    this.rooms.set(room.id, room);
    this.scheduleSave();
  }

  remove(id) {
    const removed = this.rooms.delete(id);
    if (removed) this.scheduleSave();
    return removed;
  }

  countOnline() {
    let n = 0;
    for (const room of this.rooms.values()) {
      if (room.online && room.hostConn && !room.hostConn.closed) n += 1;
    }
    return n;
  }

  /** 只有持久化需要的字段 */
  snapshot() {
    return {
      version: 1,
      savedAt: new Date().toISOString(),
      rooms: this.list().map((room) => ({
        id: room.id,
        name: room.name,
        host: room.host,
        mcVersion: room.mcVersion,
        edition: room.edition,
        maxPlayers: room.maxPlayers,
        motd: room.motd,
        joinCode: room.joinCode,
        secret: room.secret,
        createdAt: room.createdAt,
        lastSeen: room.lastSeen,
      })),
    };
  }

  /** 500ms 节流合并写入 */
  scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, SAVE_THROTTLE_MS);
    if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref();
  }

  /** 原子写：先写 rooms.json.tmp，再 rename 覆盖 */
  saveNow() {
    if (!this.dirty) return;
    this.dirty = false;
    const tmp = `${this.file}.tmp`;
    let payload;
    try {
      payload = JSON.stringify(this.snapshot(), null, 2);
    } catch (err) {
      logError(`序列化房间数据失败：${err.message}`);
      return;
    }
    try {
      fs.writeFileSync(tmp, payload, 'utf8');
      fs.renameSync(tmp, this.file);
      this.lastSaveError = null;
    } catch (err) {
      this.lastSaveError = err;
      logError(`写入 rooms.json 失败：${err.message}`);
      // rename 失败时退回直接写，至少别把数据丢了
      try {
        fs.writeFileSync(this.file, payload, 'utf8');
      } catch (err2) {
        logError(`兜底写入 rooms.json 同样失败：${err2.message}`);
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 忽略 */
      }
    }
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.dirty = true;
    this.saveNow();
  }
}

// ============================ 参数校验/房间创建 ============================

function clampPlayers(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 8;
  return Math.min(50, Math.max(1, Math.floor(n)));
}

/**
 * 根据请求体构造房间。返回 { error } 或 { room }。
 * 校验规则见 README「HTTP API」。
 */
function buildRoom(input, store) {
  const body = input && typeof input === 'object' ? input : {};

  let name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name === '') name = '未命名房间';
  if (charLen(name) > MAX_NAME_LEN) return { error: 'invalid_name' };

  let host = typeof body.host === 'string' ? body.host.trim() : '';
  if (host === '') host = '匿名玩家';
  host = truncateChars(host, MAX_HOST_LEN);

  let edition = 'java';
  if (body.edition !== undefined && body.edition !== null && body.edition !== '') {
    if (body.edition !== 'java' && body.edition !== 'bedrock') return { error: 'invalid_edition' };
    edition = body.edition;
  }

  const mcVersion = truncateChars(typeof body.mcVersion === 'string' ? body.mcVersion.trim() : '', MAX_VERSION_LEN);
  const motd = truncateChars(typeof body.motd === 'string' ? body.motd.trim() : '', MAX_MOTD_LEN);
  const maxPlayers = clampPlayers(body.maxPlayers);

  let secret = typeof body.secret === 'string' ? body.secret.trim() : '';
  secret = secret === '' ? randomSecret() : truncateChars(secret, MAX_SECRET_LEN);

  const now = Date.now();
  const room = new Room({
    id: makeUniqueId(store),
    name,
    host,
    mcVersion,
    edition,
    maxPlayers,
    motd,
    joinCode: makeUniqueJoinCode(store),
    secret,
    createdAt: now,
    lastSeen: now,
  });
  return { room };
}

function makeUniqueId(store) {
  for (let i = 0; i < 2000; i += 1) {
    const id = randomChars(6, ID_ALPHABET);
    if (!store.get(id)) return id;
  }
  // 极端情况下退化成时间戳片段，保证成功
  return randomChars(4, ID_ALPHABET) + String(Date.now()).slice(-2);
}

function makeUniqueJoinCode(store) {
  const used = new Set(store.list().map((r) => r.joinCode));
  for (let i = 0; i < 2000; i += 1) {
    const code = randomChars(8, CODE_ALPHABET);
    if (!used.has(code)) return code;
  }
  return randomChars(8, CODE_ALPHABET);
}

// ============================ 应用上下文 ============================

const app = {
  config: null,
  store: null,
  hub: null,
  startedAt: Date.now(),
};

/** 对外序列化：绝不泄露 secret（除非显式要求） */
function serializeRoom(room, opts = {}) {
  const online = Boolean(room.online && room.hostConn && !room.hostConn.closed);
  const tunnel = room.tunnelEnabled;
  const connected = online && tunnel;
  const out = {
    id: room.id,
    name: room.name,
    host: room.host,
    mcVersion: room.mcVersion || '',
    edition: room.edition,
    maxPlayers: room.maxPlayers,
    motd: room.motd || '',
    online,
    tunnel,
    publicPort: connected ? room.publicPort : null,
    publicHost: room.publicHost || app.config.publicHost,
    joinCode: room.joinCode,
    players: online ? room.streams.size : 0,
    createdAt: new Date(room.createdAt).toISOString(),
    lastSeen: new Date(room.lastSeen).toISOString(),
    uptime: online ? Math.max(0, Math.floor((Date.now() - room.onlineAt) / 1000)) : 0,
  };
  if (opts.withSecret) out.secret = room.secret;
  return out;
}

// ============================ 隧道中继 ============================

class RelayHub {
  constructor(options) {
    this.hubPort = options.hubPort;
    this.publicHost = options.publicHost;
    this.store = options.store;
    this.allocatedPorts = new Set();   // 已占用的动态端口
    this.connections = new Set();      // 活跃控制连接
    this.sweepTimer = null;
    this.server = null;
    this.closed = false;
  }

  async start() {
    await new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.onControlConnection(socket));
      this.server = server;

      const onError = (err) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        let warned = false;
        server.on('error', (err) => {
          if (!warned) {
            warned = true;
            logError(`隧道控制端口异常：${err.message}`);
          }
        });
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      try {
        server.listen(this.hubPort, '0.0.0.0');
      } catch (err) {
        reject(err);
      }
    });
    log(`隧道控制端口已监听 0.0.0.0:${this.hubPort}`);
  }

  // -------------------------- 控制连接 --------------------------

  onControlConnection(socket) {
    try {
      socket.setNoDelay(true);
      try {
        socket.setKeepAlive(true, 30000);
      } catch {
        /* 某些平台不支持，忽略 */
      }
    } catch (err) {
      logWarn(`设置控制连接参数失败：${err.message}`);
    }

    const conn = {
      socket,
      room: null,
      closed: false,
      teardownDone: false,
      helloTimer: null,
      helloBuffer: Buffer.alloc(0),
      helloListener: null,
      frameListener: null,
      buffer: EMPTY,
      pendingChunks: [],
      attaching: false,
      lastInboundAt: Date.now(),
      lastPingAt: Date.now(),
      hostPaused: false,
      pausedFor: new Set(),      // host→client 方向被卡住的 stream
      pausedClients: new Set(),  // client→host 方向被暂停的 socket
      error: null,
    };

    conn.helloListener = (chunk) => this.onHelloData(conn, chunk);
    this.connections.add(conn);

    socket.on('data', conn.helloListener);
    socket.on('error', (err) => {
      conn.error = err;
      logWarn(`控制连接出错：${err.message}`);
    });
    socket.on('close', () => this.teardown(conn, 'socket_closed'));

    conn.helloTimer = setTimeout(() => {
      if (conn.room) return;
      this.failHello(conn, 'hello_timeout', 'hello_timeout');
    }, HELLO_TIMEOUT_MS);
    if (typeof conn.helloTimer.unref === 'function') conn.helloTimer.unref();
  }

  /** HELLO 阶段：累积一行 JSON 文本 */
  onHelloData(conn, chunk) {
    if (conn.closed) return;
    if (conn.attaching) {
      // 正在分配端口，先缓存，切换完成后按帧解析
      conn.pendingChunks.push(chunk);
      return;
    }
    if (conn.room) {
      this.onControlData(conn, chunk);
      return;
    }

    conn.lastInboundAt = Date.now();
    conn.helloBuffer = conn.helloBuffer.length ? Buffer.concat([conn.helloBuffer, chunk]) : chunk;
    if (conn.helloBuffer.length > MAX_HELLO_LINE) {
      this.failHello(conn, 'hello_too_large', 'hello_too_large');
      return;
    }

    const idx = conn.helloBuffer.indexOf(0x0a);
    if (idx < 0) return;

    const line = conn.helloBuffer.subarray(0, idx).toString('utf8').trim();
    const rest = Buffer.from(conn.helloBuffer.subarray(idx + 1));
    conn.helloBuffer = EMPTY;

    let hello;
    try {
      hello = JSON.parse(line);
    } catch {
      this.failHello(conn, 'bad_hello', 'bad_hello');
      return;
    }

    conn.attaching = true;
    this.attachHost(conn, hello, rest).catch((err) => {
      logError(`处理房主握手失败：${err && err.message ? err.message : err}`);
      this.failHello(conn, 'internal_error', 'hello_internal_error');
    });
  }

  /** 校验 roomId+secret，开房间端口，回 ok，之后进入二进制分帧 */
  async attachHost(conn, hello, rest) {
    if (!hello || typeof hello !== 'object') {
      this.failHello(conn, 'bad_hello', 'bad_hello');
      return;
    }
    if (hello.type !== undefined && hello.type !== 'host') {
      this.failHello(conn, 'bad_hello', 'bad_hello');
      return;
    }

    const roomId = typeof hello.roomId === 'string' ? hello.roomId.trim().toLowerCase() : '';
    const secret = typeof hello.secret === 'string' ? hello.secret : '';
    if (!roomId || !secret) {
      this.failHello(conn, 'bad_hello', 'bad_hello');
      return;
    }

    const room = this.store.get(roomId);
    if (!room) {
      this.failHello(conn, 'room_not_found', 'room_not_found');
      return;
    }
    if (!safeEqual(secret, room.secret)) {
      logWarn(`房间 ${roomId} 房主密钥错误，拒绝连接`);
      this.failHello(conn, 'bad_secret', 'bad_secret');
      return;
    }
    if (!room.tunnelEnabled) {
      this.failHello(conn, 'tunnel_disabled', 'tunnel_disabled');
      return;
    }
    if (conn.closed || conn.socket.destroyed) return;

    // 同一房间重复连接：接管旧连接，保证启动器重启后能立刻恢复
    if (room.hostConn && room.hostConn !== conn) {
      log(`房间 ${room.id} 房主重复连接，接管旧控制连接`);
      this.teardown(room.hostConn, 'taken_over');
    }

    conn.room = room;
    conn.attaching = false;
    room.hostConn = conn;
    room.online = true;
    room.onlineAt = Date.now();
    room.lastSeen = Date.now();
    room.localPort = Number.isFinite(hello.localPort) ? hello.localPort : null;
    room.publicHost = this.publicHost;

    try {
      await this.allocatePort(room);
    } catch (err) {
      logError(`房间 ${room.id} 分配公网端口失败：${err.message}`);
      this.failHello(conn, 'port_alloc_failed', 'port_alloc_failed');
      return;
    }

    if (conn.closed || conn.socket.destroyed) {
      this.teardown(conn, 'closed_during_alloc');
      return;
    }

    const ok = this.sendLine(conn.socket, {
      ok: true,
      publicPort: room.publicPort,
      publicHost: room.publicHost,
      maxPlayers: room.maxPlayers,
    });
    if (!ok) {
      this.teardown(conn, 'hello_reply_failed');
      return;
    }

    // 切到二进制分帧
    conn.socket.removeListener('data', conn.helloListener);
    conn.frameListener = (chunk) => this.onControlData(conn, chunk);
    conn.socket.on('data', conn.frameListener);
    conn.socket.on('drain', () => this.onHostDrain(conn));

    // 处理握手后紧跟的数据（粘包）
    const buffered = conn.pendingChunks.length ? Buffer.concat([rest, ...conn.pendingChunks]) : rest;
    conn.pendingChunks = [];
    conn.lastInboundAt = Date.now();
    if (buffered.length > 0) this.onControlData(conn, buffered);

    this.store.scheduleSave();
    this.startSweep();

    log(
      `房间上线 ${room.id}「${room.name}」房主=${room.host} ` +
        `公网端口=${room.publicPort} 目标=127.0.0.1:${room.localPort || '?'}`
    );
  }

  // -------------------------- 房间端口 --------------------------

  async allocatePort(room) {
    if (room.portServer) {
      try {
        room.portServer.close();
      } catch {
        /* 忽略 */
      }
      room.portServer = null;
    }

    const server = net.createServer((socket) => this.onPublicConnection(room, socket));
    // 注意：监听阶段的 error 由 listenInRange 自己处理（EADDRINUSE 会重试），
    // 监听成功后再挂常驻错误处理，避免每次重试都刷一行日志。
    const port = await this.listenInRange(server);
    server.on('error', (err) => logError(`房间 ${room.id} 公网端口异常：${err.message}`));

    this.allocatedPorts.add(port);
    room.portServer = server;
    room.publicPort = port;
    room.publicHost = this.publicHost;
    log(`为房间 ${room.id} 分配公网端口 0.0.0.0:${port}`);
  }

  /** 在 40000-49999 里随机挑一个能监听的端口 */
  listenInRange(server, maxTries = 300) {
    return new Promise((resolve, reject) => {
      const span = PORT_RANGE_MAX - PORT_RANGE_MIN + 1;
      let tries = 0;

      const attempt = () => {
        try {
          if (this.closed) {
            reject(new Error('relay closed'));
            return;
          }
          if (tries >= maxTries) {
            reject(new Error('40000-49999 内没有空闲端口'));
            return;
          }
          tries += 1;
          const port = PORT_RANGE_MIN + crypto.randomInt(span);
          if (this.allocatedPorts.has(port) || port === this.hubPort) {
            setImmediate(attempt);
            return;
          }

          const onError = (err) => {
            server.removeListener('listening', onListening);
            if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
              setImmediate(attempt);
              return;
            }
            reject(err);
          };
          const onListening = () => {
            server.removeListener('error', onError);
            resolve(port);
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen(port, '0.0.0.0');
        } catch (err) {
          reject(err);
        }
      };

      attempt();
    });
  }

  /** 公网玩家连上房间端口 */
  onPublicConnection(room, socket) {
    try {
      const conn = room.hostConn;
      if (!room.online || !conn || conn.closed || room.portServer === null) {
        socket.destroy();
        return;
      }
      if (room.streams.size >= room.maxPlayers) {
        logWarn(`房间 ${room.id} 已满（${room.maxPlayers} 人），拒绝新连接`);
        socket.destroy();
        return;
      }

      socket.setNoDelay(true);
      try {
        socket.setKeepAlive(true, 30000);
      } catch {
        /* 忽略 */
      }

      const streamId = this.nextStreamId(room);
      const stream = {
        id: streamId,
        room,
        socket,
        closed: false,
        inspectBuf: Buffer.alloc(0),
        mcState: 0,
        inspected: false,
        username: '',
        clientReadPaused: false, // 因控制连接拥塞暂停读公网端
        hostReadPaused: false,   // 因公网端拥塞暂停读控制连接
      };
      room.streams.set(streamId, stream);
      room.lastSeen = Date.now();

      if (!this.sendFrame(conn, FRAME.OPEN, streamId, EMPTY)) {
        room.streams.delete(streamId);
        socket.destroy();
        return;
      }

      socket.on('data', (chunk) => this.onClientData(stream, chunk));
      socket.on('drain', () => this.onClientDrain(conn, stream));
      socket.on('end', () => this.closeStream(stream, 'client_end', { notifyHost: true }));
      socket.on('error', () => this.closeStream(stream, 'client_error', { notifyHost: true }));
      socket.on('close', () => this.closeStream(stream, 'client_close', { notifyHost: true }));

      log(`房间 ${room.id} 新隧道 stream#${streamId}（当前 ${room.streams.size}/${room.maxPlayers}）`);
    } catch (err) {
      logError(`接受房间 ${room.id} 公网连接失败：${err.message}`);
      try {
        socket.destroy();
      } catch {
        /* 忽略 */
      }
    }
  }

  nextStreamId(room) {
    for (let i = 0; i < 0xffffffff; i += 1) {
      const id = (room._nextStreamId = ((room._nextStreamId || 0) % 0xfffffffe) + 1);
      if (!room.streams.has(id)) return id;
    }
    return 1;
  }

  // -------------------------- 分帧解析 --------------------------

  onControlData(conn, chunk) {
    if (conn.closed) return;
    conn.lastInboundAt = Date.now();

    try {
      conn.buffer = conn.buffer.length ? Buffer.concat([conn.buffer, chunk]) : chunk;

      for (;;) {
        if (conn.closed) return;
        if (conn.buffer.length < 9) break;

        const type = conn.buffer[0];
        const streamId = conn.buffer.readUInt32BE(1);
        const len = conn.buffer.readUInt32BE(5);

        if (len > MAX_FRAME_PAYLOAD) {
          logWarn(`控制连接收到超长帧（${len} 字节），断开`);
          this.teardown(conn, 'frame_too_large');
          return;
        }
        if (conn.buffer.length < 9 + len) break;

        const payload = conn.buffer.subarray(9, 9 + len);
        conn.buffer = conn.buffer.subarray(9 + len);
        this.onFrame(conn, type, streamId, payload);
      }

      // 一个合法帧最多 9+1MB，残留超过这个量说明数据流是坏的
      if (conn.buffer.length > MAX_FRAME_PAYLOAD + 9) {
        logWarn('控制连接帧缓冲异常膨胀，断开');
        this.teardown(conn, 'frame_overflow');
      }
    } catch (err) {
      logError(`解析控制连接数据失败：${err.message}`);
      this.teardown(conn, 'parse_error');
    }
  }

  onFrame(conn, type, streamId, payload) {
    const room = conn.room;
    if (!room) return;

    switch (type) {
      case FRAME.DATA: {
        const stream = room.streams.get(streamId);
        if (!stream || stream.closed) {
          // 公网端已经关了，告诉房主也清掉这条流
          this.sendFrame(conn, FRAME.CLOSE, streamId, EMPTY);
          return;
        }
        const sock = stream.socket;
        if (sock.destroyed) {
          this.closeStream(stream, 'client_destroyed', { notifyHost: false });
          return;
        }
        let ok = true;
        try {
          ok = sock.write(payload);
        } catch (err) {
          logWarn(`写公网 stream#${streamId} 失败：${err.message}`);
          this.closeStream(stream, 'client_write_error', { notifyHost: true });
          return;
        }
        this.applyClientBackpressure(conn, stream, ok);
        return;
      }

      case FRAME.CLOSE: {
        const stream = room.streams.get(streamId);
        if (stream) this.closeStream(stream, 'host_close', { notifyHost: false, graceful: true });
        return;
      }

      case FRAME.OPEN: {
        logWarn(`房主不应发送 OPEN 帧（stream#${streamId}），断开控制连接`);
        this.teardown(conn, 'unexpected_open');
        return;
      }

      case FRAME.PING: {
        this.sendFrame(conn, FRAME.PONG, 0, EMPTY);
        return;
      }

      case FRAME.PONG:
        return;

      default:
        logWarn(`控制连接收到非法帧类型 0x${Number(type).toString(16)}，断开`);
        this.teardown(conn, 'bad_frame_type');
    }
  }

  // -------------------------- 流量与背压 --------------------------

  inspectLogin(stream, chunk) {
    if (stream.inspected) return;
    stream.inspectBuf = stream.inspectBuf.length ? Buffer.concat([stream.inspectBuf, chunk]) : chunk;
    for (;;) {
      const len = readVarInt(stream.inspectBuf, 0);
      if (!len) return;
      if (stream.inspectBuf.length < len.next + len.value) return;
      const packet = stream.inspectBuf.subarray(len.next, len.next + len.value);
      stream.inspectBuf = stream.inspectBuf.subarray(len.next + len.value);
      const id = readVarInt(packet, 0);
      if (!id) continue;
      if (stream.mcState === 0 && id.value === 0) {
        let off = id.next;
        const proto = readVarInt(packet, off);
        if (!proto) continue;
        off = proto.next;
        const addr = readMcString(packet, off);
        if (!addr) continue;
        off = addr.next + 2;
        const nextState = readVarInt(packet, off);
        if (!nextState) continue;
        stream.mcState = nextState.value;
        continue;
      }
      if (stream.mcState === 2 && id.value === 0) {
        const name = readMcString(packet, id.next);
        stream.inspected = true;
        if (!name || !name.value) return;
        stream.username = name.value.slice(0, 32);
        const room = stream.room;
        const key = stream.username.toLowerCase();
        if (Array.isArray(room.bans) && room.bans.includes(key)) {
          logWarn(`room ${room.id} rejected banned player ${stream.username}`);
          this.closeStream(stream, 'banned', { notifyHost: true });
          return;
        }
        log(`room ${room.id} player login: ${stream.username} (stream#${stream.id})`);
        return;
      }
    }
  }

  onClientData(stream, chunk) {
    if (stream.closed) return;
    this.inspectLogin(stream, chunk);
    if (stream.closed) return;
    const room = stream.room;
    const conn = room.hostConn;
    if (!conn || conn.closed) {
      this.closeStream(stream, 'host_gone', { notifyHost: false });
      return;
    }

    try {
      // 单条 TCP 数据不会超过 64KB，这里仍按 1MB 上限切分，保证帧合法
      for (let offset = 0; offset < chunk.length; offset += MAX_FRAME_PAYLOAD) {
        const piece = chunk.subarray(offset, Math.min(offset + MAX_FRAME_PAYLOAD, chunk.length));
        this.sendFrame(conn, FRAME.DATA, stream.id, piece);
        if (conn.closed) {
          this.closeStream(stream, 'host_gone', { notifyHost: false });
          return;
        }
      }

      // 控制连接积压过多 → 暂停读公网端，等 drain
      if (conn.socket.writableLength > MAX_SOCKET_BUFFER) {
        stream.clientReadPaused = true;
        conn.pausedClients.add(stream.socket);
        try {
          stream.socket.pause();
        } catch {
          /* 忽略 */
        }
      }
    } catch (err) {
      logError(`转发公网数据失败：${err.message}`);
      this.closeStream(stream, 'relay_error', { notifyHost: true });
    }
  }

  /** 公网端写不动了（host→client 方向），暂停读控制连接 */
  applyClientBackpressure(conn, stream, writeOk) {
    const sock = stream.socket;
    const congested = !writeOk || sock.writableLength > MAX_SOCKET_BUFFER;
    if (!congested || stream.hostReadPaused) return;

    stream.hostReadPaused = true;
    conn.pausedFor.add(stream);
    if (!conn.hostPaused) {
      conn.hostPaused = true;
      try {
        conn.socket.pause();
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 公网端缓冲排空，恢复读控制连接 */
  onClientDrain(conn, stream) {
    if (!stream.hostReadPaused) return;
    stream.hostReadPaused = false;
    conn.pausedFor.delete(stream);
    if (conn.hostPaused && conn.pausedFor.size === 0) {
      conn.hostPaused = false;
      try {
        conn.socket.resume();
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 控制连接缓冲排空，恢复读被暂停的公网端 */
  onHostDrain(conn) {
    if (conn.pausedClients.size === 0) return;
    const sockets = Array.from(conn.pausedClients);
    conn.pausedClients.clear();
    for (const sock of sockets) {
      try {
        sock.resume();
      } catch {
        /* 忽略 */
      }
    }
  }

  /** 关闭一条流：清理映射、按需通知房主、关闭公网 socket */
  closeStream(stream, reason, opts = {}) {
    if (stream.closed) return;
    stream.closed = true;

    const room = stream.room;
    room.streams.delete(stream.id);

    const conn = room.hostConn;
    if (conn) {
      conn.pausedClients.delete(stream.socket);
      if (conn.pausedFor.delete(stream) && conn.hostPaused && conn.pausedFor.size === 0) {
        conn.hostPaused = false;
        try {
          conn.socket.resume();
        } catch {
          /* 忽略 */
        }
      }
    }

    if (opts.notifyHost !== false && conn && !conn.closed) {
      this.sendFrame(conn, FRAME.CLOSE, stream.id, EMPTY);
    }

    try {
      if (opts.graceful) {
        stream.socket.end();
        const timer = setTimeout(() => {
          try {
            stream.socket.destroy();
          } catch {
            /* 忽略 */
          }
        }, 1000);
        if (typeof timer.unref === 'function') timer.unref();
      } else {
        stream.socket.destroy();
      }
    } catch {
      /* 忽略 */
    }

    if (room.online) room.lastSeen = Date.now();
    this.store.scheduleSave();
    log(`房间 ${room.id} 关闭 stream#${stream.id}（${reason}，当前 ${room.streams.size}/${room.maxPlayers}）`);
  }

  // -------------------------- 心跳 --------------------------

  startSweep() {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    if (typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref();
  }

  sweep() {
    const now = Date.now();
    try {
      for (const conn of Array.from(this.connections)) {
        if (conn.closed || !conn.room) continue;

        if (now - conn.lastInboundAt > HEARTBEAT_TIMEOUT_MS) {
          logWarn(`房间 ${conn.room.id} 控制连接 ${Math.round((now - conn.lastInboundAt) / 1000)} 秒无帧，判定下线`);
          this.teardown(conn, 'heartbeat_timeout');
          continue;
        }

        if (now - conn.lastPingAt >= HEARTBEAT_PING_MS) {
          conn.lastPingAt = now;
          this.sendFrame(conn, FRAME.PING, 0, EMPTY);
        }
      }
    } catch (err) {
      logError(`心跳巡检异常：${err.message}`);
    }

    if (this.connections.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  // -------------------------- 下发/清理 --------------------------

  /** 握手失败：先把错误行发出去，再延迟销毁，避免 write 缓冲被 destroy 丢掉 */
  failHello(conn, error, reason) {
    if (!conn || conn.teardownDone) return;
    this.sendLine(conn.socket, { ok: false, error });
    try {
      conn.socket.end();
    } catch {
      /* 忽略 */
    }
    const timer = setTimeout(() => this.teardown(conn, reason), 200);
    if (typeof timer.unref === 'function') timer.unref();
  }

  sendLine(socket, obj) {
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch (err) {
      logWarn(`写入控制连接文本失败：${err.message}`);
      return false;
    }
  }

  sendFrame(conn, type, streamId, payload) {
    if (!conn || conn.closed) return false;
    const socket = conn.socket;
    if (!socket || socket.destroyed) return false;

    const body = payload && payload.length ? payload : EMPTY;
    const frame = Buffer.allocUnsafe(9 + body.length);
    frame[0] = type;
    frame.writeUInt32BE(streamId >>> 0, 1);
    frame.writeUInt32BE(body.length, 5);
    if (body.length) body.copy(frame, 9);

    try {
      return socket.write(frame);
    } catch (err) {
      logWarn(`写入控制连接帧失败：${err.message}`);
      this.teardown(conn, 'write_error');
      return false;
    }
  }

  /** 断开控制连接并回收房间端口/流；房间记录保留 */
  teardown(conn, reason) {
    if (!conn || conn.teardownDone) return;
    conn.teardownDone = true;
    conn.closed = true;

    if (conn.helloTimer) {
      clearTimeout(conn.helloTimer);
      conn.helloTimer = null;
    }
    this.connections.delete(conn);

    try {
      conn.socket.destroy();
    } catch {
      /* 忽略 */
    }

    const room = conn.room;
    if (!room || room.hostConn !== conn) {
      // 旧连接（被接管）或握手失败：只清理连接本身
      return;
    }

    const releasedPort = room.publicPort;
    room.hostConn = null;
    room.online = false;
    room.publicPort = null;
    room.lastSeen = Date.now();
    room.onlineAt = 0;

    if (room.portServer) {
      const server = room.portServer;
      room.portServer = null;
      try {
        server.close();
      } catch (err) {
        logWarn(`关闭房间 ${room.id} 端口失败：${err.message}`);
      }
    }
    if (releasedPort !== null && releasedPort !== undefined) {
      this.allocatedPorts.delete(releasedPort);
    }

    for (const stream of room.streams.values()) {
      stream.closed = true;
      try {
        stream.socket.destroy();
      } catch {
        /* 忽略 */
      }
    }
    room.streams.clear();
    conn.pausedClients.clear();
    conn.pausedFor.clear();

    this.store.scheduleSave();
    log(`房间下线 ${room.id}「${room.name}」（${reason}），记录保留`);
  }

  /** 删除房间时调用：先下线，再让调用方删记录 */
  destroyRoom(room) {
    if (room.hostConn) this.teardown(room.hostConn, 'room_deleted');
    if (room.portServer) {
      try {
        room.portServer.close();
      } catch {
        /* 忽略 */
      }
      room.portServer = null;
    }
    if (room.publicPort !== null) {
      this.allocatedPorts.delete(room.publicPort);
      room.publicPort = null;
    }
    for (const stream of room.streams.values()) {
      stream.closed = true;
      try {
        stream.socket.destroy();
      } catch {
        /* 忽略 */
      }
    }
    room.streams.clear();
    room.online = false;
  }

  close() {
    this.closed = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    for (const conn of Array.from(this.connections)) {
      try {
        this.teardown(conn, 'server_shutdown');
      } catch {
        /* 忽略 */
      }
    }
    this.connections.clear();
    if (this.server) {
      try {
        this.server.close();
      } catch {
        /* 忽略 */
      }
      this.server = null;
    }
  }
}

// ============================ HTTP 层 ============================

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '600',
};

function sendJson(res, status, payload) {
  if (!res || res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  try {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS_HEADERS,
    });
    res.end(body);
  } catch (err) {
    logError(`发送 HTTP 响应失败：${err.message}`);
  }
}

function sendNoContent(res, status = 204) {
  if (!res || res.writableEnded) return;
  try {
    res.writeHead(status, { ...CORS_HEADERS });
    res.end();
  } catch (err) {
    logError(`发送空响应失败：${err.message}`);
  }
}

/** 读取 JSON 请求体，超限返回 { tooLarge:true } */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let finished = false;
    const done = (value) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };

    const declared = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(declared) && declared > MAX_HTTP_BODY) {
      req.resume();
      done({ tooLarge: true });
      return;
    }

    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > MAX_HTTP_BODY) {
        req.resume();
        done({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (raw === '') {
        done({ body: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          done({ body: {} });
          return;
        }
        done({ body: parsed });
      } catch {
        done({ invalid: true });
      }
    });
    req.on('error', () => done({ body: {} }));
    req.on('aborted', () => done({ body: {} }));
  });
}

function methodNotAllowed(res) {
  sendJson(res, 405, { error: 'method_not_allowed' });
}

async function handleHttp(req, res) {
  try {
    if (req.method === 'OPTIONS') {
      sendNoContent(res, 204);
      return;
    }

    let pathname = '/';
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      pathname = url.pathname;
    } catch {
      sendJson(res, 400, { error: 'bad_request' });
      return;
    }

    const seg = pathname.split('/').filter((s) => s !== '');
    if (seg.length < 2 || seg[0] !== 'api') {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const resource = seg[1];
    if (resource === 'health') {
      if (req.method !== 'GET') return methodNotAllowed(res);
      const store = app.store;
      sendJson(res, 200, {
        ok: true,
        name: SERVER_NAME,
        version: VERSION,
        uptime: Math.floor((Date.now() - app.startedAt) / 1000),
        rooms: store.size,
        online: store.countOnline(),
      });
      return;
    }

    if (resource !== 'rooms') {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    // ---- /api/rooms ----
    if (seg.length === 2) {
      if (req.method === 'GET') {
        const rooms = app.store
          .list()
          .sort((a, b) => {
            const ao = a.online ? 1 : 0;
            const bo = b.online ? 1 : 0;
            if (ao !== bo) return bo - ao;
            return b.lastSeen - a.lastSeen;
          })
          .map((room) => serializeRoom(room));
        sendJson(res, 200, { rooms });
        return;
      }
      if (req.method === 'POST') {
        const result = await readJsonBody(req);
        if (result.tooLarge) {
          sendJson(res, 413, { error: 'payload_too_large' });
          return;
        }
        if (result.invalid) {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        const built = buildRoom(result.body, app.store);
        if (built.error) {
          sendJson(res, 400, { error: built.error });
          return;
        }
        const room = built.room;
        app.store.add(room);
        app.store.scheduleSave();
        log(`房间创建 ${room.id}「${room.name}」房主=${room.host} 版本=${room.mcVersion || '未填'} 平台=${room.edition}`);
        sendJson(res, 200, { room: serializeRoom(room, { withSecret: true }), secret: room.secret });
        return;
      }
      return methodNotAllowed(res);
    }

    // ---- /api/rooms/:id ----
    const id = seg[2];
    const tail = seg.length > 3 ? seg[3] : null;
    const room = app.store.get(id);

    if (!room) {
      sendJson(res, 404, { error: 'room_not_found' });
      return;
    }

    if (tail === null) {
      if (req.method === 'GET') {
        sendJson(res, 200, { room: serializeRoom(room) });
        return;
      }
      if (req.method === 'DELETE') {
        const result = await readJsonBody(req);
        if (result.tooLarge) {
          sendJson(res, 413, { error: 'payload_too_large' });
          return;
        }
        if (result.invalid) {
          sendJson(res, 400, { error: 'bad_json' });
          return;
        }
        const secret = typeof result.body.secret === 'string' ? result.body.secret : '';
        if (!safeEqual(secret, room.secret)) {
          sendJson(res, 403, { error: 'bad_secret' });
          return;
        }
        app.hub.destroyRoom(room);
        app.store.remove(room.id);
        app.store.flush();
        log(`房间删除 ${room.id}「${room.name}」`);
        sendJson(res, 200, { ok: true });
        return;
      }
      return methodNotAllowed(res);
    }

    if (tail === 'players') {
      const playerUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      let body = {};
      if (req.method === 'POST') {
        const result = await readJsonBody(req);
        if (result.tooLarge) return sendJson(res, 413, { error: 'payload_too_large' });
        if (result.invalid) return sendJson(res, 400, { error: 'bad_json' });
        body = result.body || {};
      }
      const secret = req.method === 'POST' ? String(body.secret || '') : String(playerUrl.searchParams.get('secret') || '');
      if (!safeEqual(secret, room.secret)) return sendJson(res, 403, { error: 'bad_secret' });
      room.bans = Array.isArray(room.bans) ? room.bans : [];
      if (req.method === 'GET') {
        const names = new Map();
        for (const st of room.streams.values()) {
          if (!st.username) continue;
          names.set(st.username.toLowerCase(), (names.get(st.username.toLowerCase()) || 0) + 1);
        }
        return sendJson(res, 200, {
          players: [...names.entries()].map(([name, count]) => ({ name, count })),
          bans: room.bans.slice()
        });
      }
      if (req.method !== 'POST') return methodNotAllowed(res);
      const action = String(body.action || '');
      const name = String(body.name || '').trim().slice(0, 32);
      const key = name.toLowerCase();
      if (!name) return sendJson(res, 400, { error: 'missing_name' });
      if (action === 'ban') {
        if (!room.bans.includes(key)) room.bans.push(key);
      } else if (action === 'unban') {
        room.bans = room.bans.filter((x) => x !== key);
      } else if (action === 'kick') {
        /* fallthrough */
      } else {
        return sendJson(res, 400, { error: 'bad_action' });
      }
      if (action === 'kick' || action === 'ban') {
        for (const st of [...room.streams.values()]) {
          if (st.username && st.username.toLowerCase() === key) app.hub.closeStream(st, action, { notifyHost: true });
        }
      }
      return sendJson(res, 200, { ok: true, players: room.streams.size, bans: room.bans.slice() });
    }

    if (tail === 'heartbeat') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      const result = await readJsonBody(req);
      if (result.tooLarge) {
        sendJson(res, 413, { error: 'payload_too_large' });
        return;
      }
      if (result.invalid) {
        sendJson(res, 400, { error: 'bad_json' });
        return;
      }
      const secret = typeof result.body.secret === 'string' ? result.body.secret : '';
      if (!safeEqual(secret, room.secret)) {
        sendJson(res, 403, { error: 'bad_secret' });
        return;
      }
      room.lastSeen = Date.now();
      app.store.scheduleSave();
      sendJson(res, 200, { ok: true, room: serializeRoom(room) });
      return;
    }

    if (tail === 'renew') {
      if (req.method !== 'POST') return methodNotAllowed(res);
      const result = await readJsonBody(req);
      if (result.tooLarge) {
        sendJson(res, 413, { error: 'payload_too_large' });
        return;
      }
      if (result.invalid) {
        sendJson(res, 400, { error: 'bad_json' });
        return;
      }
      const body = result.body;
      const secret = typeof body.secret === 'string' ? body.secret : '';
      if (!safeEqual(secret, room.secret)) {
        sendJson(res, 403, { error: 'bad_secret' });
        return;
      }

      if (typeof body.name === 'string') {
        const nextName = body.name.trim() === '' ? '未命名房间' : body.name.trim();
        if (charLen(nextName) > MAX_NAME_LEN) {
          sendJson(res, 400, { error: 'invalid_name' });
          return;
        }
        room.name = nextName;
      }
      if (body.maxPlayers !== undefined && body.maxPlayers !== null && body.maxPlayers !== '') {
        room.maxPlayers = clampPlayers(body.maxPlayers);
      }
      if (typeof body.motd === 'string') {
        room.motd = truncateChars(body.motd.trim(), MAX_MOTD_LEN);
      }
      if (typeof body.host === 'string') {
        const nextHost = body.host.trim();
        room.host = nextHost === '' ? '匿名玩家' : truncateChars(nextHost, MAX_HOST_LEN);
      }
      room.lastSeen = Date.now();
      app.store.scheduleSave();
      log(`房间更新 ${room.id}「${room.name}」上限=${room.maxPlayers}`);
      sendJson(res, 200, { ok: true, room: serializeRoom(room) });
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  } catch (err) {
    logError(`HTTP 处理异常：${err && err.stack ? err.stack : err}`);
    try {
      sendJson(res, 500, { error: 'internal_error' });
    } catch {
      /* 忽略 */
    }
  }
}

function startHttpServer(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handleHttp(req, res).catch((err) => {
        logError(`未捕获的 HTTP 异常：${err.message}`);
        try {
          sendJson(res, 500, { error: 'internal_error' });
        } catch {
          /* 忽略 */
        }
      });
    });

    server.on('clientError', (err, socket) => {
      logWarn(`HTTP 客户端错误：${err.message}`);
      try {
        if (!socket.destroyed) {
          socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
          socket.destroy();
        }
      } catch {
        /* 忽略 */
      }
    });

    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      server.on('error', (err) => logError(`HTTP 服务异常：${err.message}`));
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port, '0.0.0.0');
    } catch (err) {
      reject(err);
    }
  });
}

// ============================ 横幅 / 启动 / 退出 ============================

function printBanner(config, store) {
  const advertise = config.publicHost || detectLanIp() || '127.0.0.1';
  const line = '═'.repeat(64);
  console.log('');
  console.log(line);
  console.log(`  花蕊启动器 · Minecraft 联机房间中继服务  v${VERSION}`);
  console.log(line);
  console.log(`  HTTP API      : http://0.0.0.0:${config.httpPort}`);
  console.log(`  隧道控制端口  : 0.0.0.0:${config.hubPort}`);
  console.log(`  房间动态端口  : 40000-49999（每个在线房间一个）`);
  console.log(`  对外地址      : ${advertise}`);
  console.log(`  已加载房间    : ${store.size} 个`);
  console.log(`  数据文件      : ${path.join(config.dataDir, 'rooms.json')}`);
  console.log('');
  console.log('  在启动器的「联机服务地址」里填写：');
  console.log(`      http://${advertise}:${config.httpPort}`);
  console.log('  （公网服务器填公网 IP，本机/局域网使用填局域网 IP 或 127.0.0.1）');
  console.log(line);
  console.log('');
}

function main() {
  process.title = 'obsidian-relay';

  let config;
  try {
    config = parseCli(process.argv.slice(2));
  } catch (err) {
    logError(err.message);
    console.error('');
    console.error(usage());
    process.exit(1);
    return;
  }

  if (config.help) {
    console.log(usage());
    return;
  }

  const dataDir = config.dataDir ? path.resolve(process.cwd(), config.dataDir) : __dirname;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (err) {
    logError(`无法创建数据目录 ${dataDir}：${err.message}`);
    process.exit(1);
    return;
  }

  const store = new RoomStore(dataDir);
  store.load();

  app.config = {
    httpPort: config.httpPort,
    hubPort: config.hubPort,
    dataDir,
    publicHost: config.publicHost || detectLanIp() || '127.0.0.1',
  };
  app.store = store;

  const hub = new RelayHub({
    hubPort: config.hubPort,
    publicHost: app.config.publicHost,
    store,
  });
  app.hub = hub;

  let httpServer = null;

  const boot = async () => {
    httpServer = await startHttpServer(config.httpPort);
    log(`HTTP API 已监听 0.0.0.0:${config.httpPort}`);
    await hub.start();
    printBanner(config, store);
  };

  boot()
    .then(() => {
      log(`中继服务已就绪：HTTP ${config.httpPort} / 隧道 ${config.hubPort}`);
    })
    .catch((err) => {
      const code = err && err.code;
      if (code === 'EADDRINUSE') {
        logError(`端口已被占用：${err.address || ''}:${err.port || ''}（改 --port / --hub 换端口，或先关掉占用的程序）`);
      } else if (code === 'EACCES') {
        logError(`没有权限监听端口：${err.message}（试试换一个端口或提升权限）`);
      } else {
        logError(`启动失败：${err && err.message ? err.message : err}`);
      }
      process.exit(1);
    });

  // ---------- 退出 ----------
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) {
      log(`再次收到 ${signal}，强制退出`);
      process.exit(1);
      return;
    }
    shuttingDown = true;
    log(`收到 ${signal}，开始优雅退出…`);
    try {
      hub.close();
    } catch (err) {
      logError(`关闭隧道失败：${err.message}`);
    }
    try {
      store.flush();
      log('房间数据已保存');
    } catch (err) {
      logError(`保存房间数据失败：${err.message}`);
    }
    try {
      if (httpServer) httpServer.close();
    } catch {
      /* 忽略 */
    }
    const timer = setTimeout(() => {
      log('退出');
      process.exit(0);
    }, 300);
    timer.ref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // ---------- 兜底：任何异常都不许把进程带走 ----------
  process.on('uncaughtException', (err) => {
    logError(`未捕获异常（进程继续运行）：${err && err.stack ? err.stack : err}`);
  });
  process.on('unhandledRejection', (reason) => {
    logError(`未处理的 Promise 拒绝（进程继续运行）：${reason && reason.stack ? reason.stack : reason}`);
  });
}

if (require.main === module) {
  main();
}

module.exports = {
  VERSION,
  SERVER_NAME,
  FRAME,
  RoomStore,
  RelayHub,
  serializeRoom,
  buildRoom,
  parseCli,
  detectLanIp,
  safeEqual,
};
