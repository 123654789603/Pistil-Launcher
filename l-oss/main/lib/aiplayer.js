'use strict';
const fs = require('fs');
const path = require('path');
/**
 * AI 玩家（机器人）主进程模块
 * ============================================================================
 * 基于 mineflayer + mineflayer-pathfinder，让启动器可以拉起一个「像普通玩家一样」
 * 加入离线模式 Minecraft Java 服务器的机器人：
 *
 *   const bot = createAIPlayer({ host, port, username, version, behavior,
 *                                followTarget, onLog, onState });
 *   await bot.start();          // 连接并进入世界（失败抛出中文原因）
 *   bot.chat('hi');             // 发言
 *   bot.setBehavior('follow');  // 切换行为 survive | follow | idle
 *   bot.status();               // 快照
 *   await bot.stop();           // 断开（清空所有定时器/句柄）
 *
 * 设计要点：
 *   - mineflayer / mineflayer-pathfinder 采用「懒加载」，主进程启动时不会因为
 *     依赖缺失而崩溃；只有真正 start() 时才 require，并给出中文缺依赖提示。
 *   - 所有 bot 异步操作的 Promise 都包了超时保护，单个任务失败只记日志，不会
 *     让整个机器人崩溃；事件回调统一 try/catch，异常转日志。
 *   - 断线指数退避重连（最多 5 次）；踢出原因翻译成中文并用 error 级别日志上报。
 *   - 默认用户名是「花蕊AI」；原版服务器不允许中文名（Invalid characters in
 *     username），被踢后会自动改用 ASCII 名「PistilAI」重试一次。
 *   - 寻路全部交给 mineflayer-pathfinder 的 Movements/GoalFollow/GoalNear，
 *     不手写 A*；movements.canDig = false，绝不为了走路去破坏方块。
 *   - 不做任何作弊：只做「普通玩家合法操作」——走、跳、看、挖、放方块、合成、
 *     吃、聊天。
 */

const DEFAULT_USERNAME = '花蕊AI';
// 原版服务器只接受 ASCII 用户名（中文名会被踢：Invalid characters in username），
// 默认名被拒时自动用这个备选名重试一次；调用方也可以自己传 ASCII 用户名。
const ASCII_FALLBACK_USERNAME = 'PistilAI';
const BEHAVIORS = ['survive', 'follow', 'idle'];
const MAX_RECONNECT = 5;
const CONNECT_TIMEOUT = 45000;   // 进入世界的超时
const VERSION_FALLBACK = ['26.1', '1.21.11', '1.21.4', '1.21.1', '1.20.1']; // 新到旧，兼容尝试
// 支持的最高版本：从 mineflayer / minecraft-protocol 的同一份数据里取
const timeoutMsRawPing = 6000;

/** 原始 Server List Ping：不依赖 minecraft-data，可在合成协议数据前探测服务器版本/模组 */
function rawServerPing(host, port, timeoutMs = timeoutMsRawPing) {
  try {
    const net = require('net');
    const writeVarInt = (n) => {
      const bytes = [];
      let v = n >>> 0;
      do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; bytes.push(b); } while (v);
      return Buffer.from(bytes);
    };
    const readVarInt = (buf, offset) => {
      let num = 0, shift = 0, pos = offset;
      for (;;) {
        if (pos >= buf.length) return null;
        const b = buf[pos++];
        num |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
        if (shift > 35) return null;
      }
      return [num >>> 0, pos];
    };
    const mcPacket = (id, payload) => {
      const body = Buffer.concat([writeVarInt(id), payload]);
      return Buffer.concat([writeVarInt(body.length), body]);
    };
    const mcString = (s) => {
      const b = Buffer.from(String(s), 'utf8');
      return Buffer.concat([writeVarInt(b.length), b]);
    };
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(Number(port) || 25565, 0);
    const handshake = mcPacket(0x00, Buffer.concat([writeVarInt(775), mcString(host), portBuf, writeVarInt(1)]));
    const statusReq = mcPacket(0x00, Buffer.alloc(0));
    return new Promise((resolve) => {
      let done = false;
      let buf = Buffer.alloc(0);
      const finish = (v) => { if (done) return; done = true; try { sock.destroy(); } catch (_) { /* ignore */ } resolve(v); };
      const sock = net.connect({ host, port: Number(port) || 25565 });
      sock.setTimeout(timeoutMs, () => finish(null));
      sock.on('error', () => finish(null));
      sock.on('connect', () => { try { sock.write(Buffer.concat([handshake, statusReq])); } catch (_) { finish(null); } });
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const len = readVarInt(buf, 0);
        if (!len) return;
        const [packetLen, afterLen] = len;
        if (buf.length < afterLen + packetLen) return;
        const id = readVarInt(buf, afterLen);
        if (!id) return;
        const [pid, pos] = id;
        if (pid !== 0x00) return finish(null);
        const slen = readVarInt(buf, pos);
        if (!slen) return finish(null);
        const [strLen, strPos] = slen;
        try { finish(JSON.parse(buf.slice(strPos, strPos + strLen).toString('utf8'))); } catch (_) { finish(null); }
      });
    });
  } catch (_) { return Promise.resolve(null); }
}


function mcDataRoot() {
  const candidates = [];
  const add = (file) => { try { candidates.push(path.dirname(require.resolve(file))); } catch (_) { /* ignore */ } };
  add('minecraft-data/package.json');
  add('minecraft-data');
  try {
    const mf = require.resolve('mineflayer/package.json');
    add(require('path').join(path.dirname(mf), 'node_modules', 'minecraft-data', 'package.json'));
    try { candidates.push(path.dirname(require.resolve('minecraft-data/package.json', { paths: [path.dirname(mf)] }))); } catch (_) { /* ignore */ }
  } catch (_) { /* ignore */ }
  for (const dir of candidates) {
    try { if (fs.existsSync(path.join(dir, 'minecraft-data', 'data', 'dataPaths.json'))) return dir; } catch (_) { /* ignore */ }
  }
  return '';
}
function mcDataPath(...parts) {
  const root = mcDataRoot();
  return root ? path.join(root, 'minecraft-data', ...parts) : '';
}
function hasVersionData(version) {
  try { return !!version && fs.existsSync(path.join(mcDataPath('data', 'pc', String(version)), 'version.json')); } catch (_) { return false; }
}
function readDataPaths() {
  try { return JSON.parse(fs.readFileSync(mcDataPath('data', 'dataPaths.json'), 'utf8')); } catch (_) { return null; }
}
function protocolOfDataDir(version) {
  try {
    const vj = JSON.parse(fs.readFileSync(path.join(mcDataPath('data', 'pc', String(version)), 'version.json'), 'utf8'));
    return Number(vj.version || 0);
  } catch (_) { return 0; }
}
/** 用最接近的旧版本数据目录合成新版本数据（仅当协议号已知、但数据目录缺失时） */
function mineflayerVersionFile() {
  const dirs = [];
  try { dirs.push(path.dirname(require.resolve('mineflayer/package.json'))); } catch (_) { /* ignore */ }
  try { dirs.push(path.dirname(require.resolve('mineflayer'))); } catch (_) { /* ignore */ }
  for (const dir of dirs) {
    for (const rel of [['lib', 'version.js'], ['version.js']]) {
      const f = path.join(dir, ...rel);
      if (fs.existsSync(f)) return f;
    }
  }
  return '';
}

function protocolVersionFile() {
  const dirs = [];
  try { dirs.push(path.dirname(require.resolve('minecraft-protocol/package.json'))); } catch (_) { /* ignore */ }
  try { dirs.push(path.dirname(require.resolve('minecraft-protocol'))); } catch (_) { /* ignore */ }
  try {
    const mf = require.resolve('mineflayer/package.json');
    try { dirs.push(path.dirname(require.resolve('minecraft-protocol/package.json', { paths: [path.dirname(mf)] }))); } catch (_) { /* ignore */ }
  } catch (_) { /* ignore */ }
  for (const dir of dirs) {
    for (const rel of [['src', 'version.js'], ['version.js']]) {
      const f = path.join(dir, ...rel);
      if (fs.existsSync(f)) return f;
    }
  }
  return '';
}

function protocolListHas(version) {
  try {
    const v = String(version);
    const vsFile = mcDataPath('data', 'pc', 'common', 'versions.json');
    const vs = JSON.parse(fs.readFileSync(vsFile, 'utf8'));
    if (!Array.isArray(vs) || !vs.includes(v)) return false;
    const vf = protocolVersionFile();
    if (vf) return fs.readFileSync(vf, 'utf8').includes("'" + v + "'");
  } catch (_) { /* ignore */ }
  return false;
}

let __lastEnsureError = '';
/** 用最接近的旧版本数据目录合成新版本数据（仅当协议号已知、但数据目录缺失时） */
function ensureVersionData(version, protocol) {
  try {
    __lastEnsureError = '';
    if (!version || !protocol) return '';
    const target = String(version);
    const already = hasVersionData(target);

    if (!already) {
      const dp = readDataPaths();
      if (!dp || !dp.pc) return '';
      const existing = Object.keys(dp.pc).filter((v) => String(v) !== target && fs.existsSync(path.join(mcDataPath('data', 'pc', v), 'version.json')));
      if (!existing.length) return '';
      const ranked = existing.map((v) => ({ v, p: protocolOfDataDir(v) })).filter((x) => x.p > 0 && x.p <= protocol).sort((a, b) => b.p - a.p);
      const src = (ranked[0] || existing.map((v) => ({ v, p: protocolOfDataDir(v) })).sort((a, b) => b.p - a.p)[0] || {}).v;
      if (!src) return '';
      const srcDir = path.join(mcDataPath('data', 'pc', src));
      const dstDir = path.join(mcDataPath('data', 'pc', target));
      fs.cpSync(srcDir, dstDir, { recursive: true });
      const vjFile = path.join(dstDir, 'version.json');
      const vj = JSON.parse(fs.readFileSync(vjFile, 'utf8'));
      vj.version = Number(protocol);
      vj.minecraftVersion = target;
      vj.majorVersion = target;
      vj.releaseType = 'release';
      fs.writeFileSync(vjFile, JSON.stringify(vj, null, 2));
      const clone = JSON.parse(JSON.stringify(dp.pc[src] || {}));
      for (const k of Object.keys(clone)) clone[k] = String(clone[k]).replace('pc/' + src, 'pc/' + target);
      dp.pc[target] = clone;
      fs.writeFileSync(mcDataPath('data', 'dataPaths.json'), JSON.stringify(dp));
      // data.js（静态生成文件）：minecraft-data 实际从这里加载每个版本的数据
      try {
        const dj = path.join(mcDataRoot(), 'data.js');
        let djText = fs.readFileSync(dj, 'utf8');
        if (!djText.includes("'" + target + "': {")) {
          const key = "    '" + src + "': {\n";
          const s = djText.indexOf(key);
          if (s >= 0) {
            const bodyStart = s + key.length;
            const bodyEnd = djText.indexOf("\n    },", bodyStart);
            if (bodyEnd > bodyStart) {
              const blockBody = djText.slice(bodyStart, bodyEnd).split('pc/' + src + '/').join('pc/' + target + '/');
              const insertAt = djText.indexOf("'pc': {\n") + "'pc': {\n".length;
              djText = djText.slice(0, insertAt) + "    '" + target + "': {\n" + blockBody + "\n    },\n" + djText.slice(insertAt);
              fs.writeFileSync(dj, djText);
            }
          }
        }
      } catch (_) { /* ignore */ }
    }

    // 协议库自己的版本表（minecraft-protocol/src/version.js）
    try {
      const vf = protocolVersionFile();
      if (vf) {
        let txt = fs.readFileSync(vf, 'utf8');
        const m = txt.match(/supportedVersions:\s*\[([^\]]*)\]/);
        if (m) {
          const list = m[1].split(',').map((s) => s.trim()).filter(Boolean);
          const has = list.some((x) => x.replace(/^'|'$/g, '') === target);
          if (!has) list.push("'" + target + "'");
          txt = txt.replace(m[0], 'supportedVersions: [' + list.join(', ') + ']');
          txt = txt.replace(/defaultVersion:\s*'[^']*'/, "defaultVersion: '" + target + "'");
          fs.writeFileSync(vf, txt);
        }
      }
    } catch (_) { /* ignore */ }

    // mineflayer 自己的版本表（lib/version.js 的 testedVersions）
    try {
      const mf = mineflayerVersionFile();
      if (mf) {
        let txt = fs.readFileSync(mf, 'utf8');
        const m = txt.match(/const testedVersions = \[([^\]]*)\]/);
        if (m) {
          const list = m[1].split(',').map((s) => s.trim()).filter(Boolean);
          const has = list.some((x) => x.replace(/^'|'$/g, '') === target);
          if (!has) list.push("'" + target + "'");
          txt = txt.replace(m[0], 'const testedVersions = [' + list.join(', ') + ']');
          fs.writeFileSync(mf, txt);
        }
      }
    } catch (_) { /* ignore */ }

    // versions.json（字符串数组）
    try {
      const vsFile = mcDataPath('data', 'pc', 'common', 'versions.json');
      const vs = JSON.parse(fs.readFileSync(vsFile, 'utf8'));
      if (Array.isArray(vs) && !vs.includes(target)) { vs.push(target); fs.writeFileSync(vsFile, JSON.stringify(vs)); }
    } catch (_) { /* ignore */ }
    // protocolVersions.json（对象数组）
    try {
      const pvFile = mcDataPath('data', 'pc', 'common', 'protocolVersions.json');
      const pv = JSON.parse(fs.readFileSync(pvFile, 'utf8'));
      if (Array.isArray(pv) && !pv.some((x) => x && x.minecraftVersion === target)) {
        pv.push({ minecraftVersion: target, version: Number(protocol), dataVersion: 0, usesNetty: true, majorVersion: target, releaseType: 'release' });
        fs.writeFileSync(pvFile, JSON.stringify(pv));
      }
    } catch (_) { /* ignore */ }
    return target;
  } catch (e) {
    __lastEnsureError = String((e && e.message) || e);
    return '';
  }
}

function cmpVerParts(a, b) {
  const pa = String(a).split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b).split(/[^0-9]+/).filter(Boolean).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

function supportedBotVersions() {
  const all = [];
  try {
    const mf = require('mineflayer');
    if (Array.isArray(mf.supportedVersions) && mf.supportedVersions.length) all.push(...mf.supportedVersions.slice().reverse());
  } catch (_) { /* ignore */ }
  try {
    const mp = require('minecraft-protocol');
    if (Array.isArray(mp.supportedVersions)) all.push(...mp.supportedVersions.slice().reverse());
  } catch (_) { /* ignore */ }
  if (!all.length) all.push(...VERSION_FALLBACK);
  // 只保留本地真正带数据目录的版本（精简安装会删掉部分版本的数据）
  const usable = all.filter((v) => hasVersionData(v));
  const seen = [];
  for (const v of usable) if (!seen.includes(v)) seen.push(v);
  if (seen.length) return seen;
  return all.filter((v) => hasVersionData(v));
}
// 协议号 -> MC 版本（minecraft-data 自带）
function loadProtocolMap() {
  try {
    const base = path.dirname(require.resolve('minecraft-data/package.json'));
    const file = path.join(base, 'minecraft-data', 'data', 'pc', 'common', 'protocolVersions.json');
    const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
    const map = {};
    for (const it of arr) if (it.protocolVersion) map[it.protocolVersion] = it.minecraftVersion;
    return map;
  } catch (_) { return {}; }
}

const HEARTBEAT_MS = 1000;        // 状态心跳节流下限（≥1s）
const STATE_FORCE_MS = 5000;      // 即使无变化也最多 5s 补发一次状态

/* ------------------------------------------------------------------ */
/* 依赖懒加载                                                           */
/* ------------------------------------------------------------------ */

let cachedDeps = null;

function loadDeps() {
  if (cachedDeps) return cachedDeps;
  try {
    const mineflayer = require('mineflayer');
    const pf = require('mineflayer-pathfinder');
    if (!mineflayer || typeof mineflayer.createBot !== 'function') throw new Error('mineflayer 导出异常');
    if (!pf || typeof pf.pathfinder !== 'function' || !pf.goals || !pf.Movements) {
      throw new Error('mineflayer-pathfinder 导出异常');
    }
    cachedDeps = { mineflayer, pathfinder: pf.pathfinder, Movements: pf.Movements, goals: pf.goals };
    return cachedDeps;
  } catch (err) {
    throw new Error(
      '缺少依赖 mineflayer / mineflayer-pathfinder，请在项目根目录执行 pnpm install 后重试（' +
      (err && err.message ? err.message : String(err)) + '）'
    );
  }
}

/** 检查依赖是否可用（供启动器启动前提示，不会抛异常） */
function checkDependencies() {
  try {
    loadDeps();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

/* ------------------------------------------------------------------ */
/* 通用小工具                                                           */
/* ------------------------------------------------------------------ */

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

function randInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }

function round2(n) { return Math.round(n * 100) / 100; }

function errText(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  return err.message || String(err);
}

const BEHAVIOR_NAMES = { survive: '生存', follow: '跟随', idle: '待机' };

/** 把 mineflayer 的 kick reason（可能是聊天组件 JSON 字符串）压平成可读文本 */
function flattenKickReason(raw, depth = 0) {
  if (raw == null || depth > 4) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try { return flattenKickReason(JSON.parse(trimmed), depth + 1); } catch (_) { return raw; }
    }
    return raw;
  }
  if (Array.isArray(raw)) return raw.map((x) => flattenKickReason(x, depth + 1)).join(' ');
  if (typeof raw === 'object') {
    const parts = [];
    if (typeof raw.text === 'string') parts.push(raw.text);
    if (typeof raw.translate === 'string') parts.push(raw.translate);
    if (Array.isArray(raw.with)) parts.push(raw.with.map((x) => flattenKickReason(x, depth + 1)).join(' '));
    if (Array.isArray(raw.extra)) parts.push(raw.extra.map((x) => flattenKickReason(x, depth + 1)).join(' '));
    const text = parts.filter(Boolean).join(' ').trim();
    if (text) return text;
    try { return JSON.stringify(raw); } catch (_) { return String(raw); }
  }
  return String(raw);
}

/** 服务器踢出/报错原因翻译成中文（保留原文便于排查） */
function translateKickReason(raw) {
  let text = '';
  try {
    text = flattenKickReason(raw);
    if (typeof raw === 'string' && text === raw) text = raw;
  } catch (_) { text = String(raw); }
  const rules = [
    [/already logged in|logged in from another location|you are already/i, '同名账号已在服务器登录（服务器判定重复登录）'],
    [/server is full|the server is full|full!/i, '服务器人数已满'],
    [/whitelist/i, '服务器开启了白名单，当前账号不在名单内'],
    [/banned|you are banned/i, '已被服务器封禁'],
    [/invalid characters in username|invalid username|illegal characters/i, '用户名含非法字符（原版服务器通常只允许 3~16 位英文/数字/下划线）'],
    [/verify username|online mode|authentication|failed to verify/i, '服务器为在线模式，离线账号无法加入'],
    [/outdated|unsupported protocol|incompatible|version/i, '游戏版本与服务端不匹配'],
    [/server closed|connection closed|disconnect/i, '服务器关闭了连接'],
    [/kicked|kick/i, '被服务器踢出']
  ];
  for (const [re, zh] of rules) {
    if (re.test(text)) return zh;
  }
  return text ? '服务器踢出了机器人：' + text : '服务器踢出了机器人（未提供原因）';
}

/* ------------------------------------------------------------------ */
/* 主体                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 创建 AI 玩家实例（不连接，调用 start() 才连接）
 * @param {object} options
 * @param {string} [options.host='127.0.0.1']
 * @param {number} [options.port=25565]
 * @param {string} [options.username='花蕊AI']
 * @param {string} [options.version] Minecraft 版本，如 '1.20.1'；留空自动探测
 * @param {'survive'|'follow'|'idle'} [options.behavior='survive']
 * @param {string} [options.followTarget] behavior=follow 时跟随的玩家名
 * @param {(line:string, level:'info'|'warn'|'error'|'chat')=>void} [options.onLog]
 * @param {(state:object)=>void} [options.onState]
 * @param {boolean} [options.debug] 打印到 console（调试用）
 */
function createAIPlayer(options = {}) {
  const opt = options && typeof options === 'object' ? options : {};

  /* ---------------- 配置 ---------------- */
  const host = String(opt.host || '127.0.0.1').trim();
  const port = clamp(Math.floor(num(opt.port, 25565)), 1, 65535);
  const baseUsername = String(opt.username || DEFAULT_USERNAME).trim().slice(0, 16) || DEFAULT_USERNAME;
  const version = opt.version ? String(opt.version).trim() : '';
  const onLogCb = typeof opt.onLog === 'function' ? opt.onLog : null;
  const onStateCb = typeof opt.onState === 'function' ? opt.onState : null;
  const debug = !!opt.debug;

  let username = baseUsername;
  let behavior = BEHAVIORS.includes(opt.behavior) ? opt.behavior : 'survive';
  let followTarget = String(opt.followTarget || '').trim();

  /* ---------------- 运行时状态 ---------------- */
  let bot = null;                 // 当前 mineflayer bot
  let deps = null;                // loadDeps 结果
  let started = false;            // start() 已调用且未 stop()
  let running = false;            // 模块处于工作状态（重连期间仍为 true）
  let stopping = false;
  let connected = false;          // 已进入世界（spawn）
  let pluginReady = false;        // pathfinder 插件已加载 & movements 已设置
  let usernameSuffix = 0;         // 同名冲突时叠加的数字后缀序号
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let loopTimer = null;
  let pendingSettler = null;      // 当前连接等待者
  let spawnPoint = null;          // 首次出生点（巡逻/撤离的锚点）
  let lastTargetPos = null;       // follow 目标最后一次出现的位置
  let followGoalActive = false;
  let followEntityId = null;
  let hurtAt = 0;
  let deathCount = 0;
  let action = '待机';            // 当前动作描述（onState.path）
  let lastStateKey = '';
  let lastStateAt = 0;
  let lastChatReplyAt = 0;
  let lastCraftAttemptAt = 0;
  let shelterTriedAt = 0;
  let lastPickupAt = 0;
  let Vec3 = null;                // 从 bot.entity.position 拿到的 Vec3 构造器
  let logBlockIds = null;
  let stoneBlockId = null;

  const timeouts = new Set();     // 所有内部定时器（stop 时统一清理）

  /* ---------------- 内部工具 ---------------- */

  function emitLog(line, level = 'info') {
    const text = String(line == null ? '' : line);
    const lv = ['info', 'warn', 'error', 'chat'].includes(level) ? level : 'info';
    try { if (onLogCb) onLogCb(text, lv); } catch (_) { /* 回调异常绝不影响机器人 */ }
    if (debug) {
      try { console.log('[aiplayer/' + lv + '] ' + text); } catch (_) { /* ignore */ }
    }
  }

  function invoke(fn) {
    try {
      const ret = fn();
      if (ret && typeof ret.catch === 'function') ret.catch((err) => emitLog('异步回调异常：' + errText(err), 'warn'));
      return ret;
    } catch (err) {
      emitLog('回调异常：' + errText(err), 'warn');
      return null;
    }
  }

  function later(fn, ms) {
    const t = setTimeout(() => {
      timeouts.delete(t);
      invoke(fn);
    }, ms);
    timeouts.add(t);
    return t;
  }

  function clearTracked(timer) {
    if (!timer) return;
    clearTimeout(timer);
    timeouts.delete(timer);
  }

  function clearAllTimers() {
    for (const t of timeouts) {
      try { clearTimeout(t); } catch (_) { /* ignore */ }
    }
    timeouts.clear();
  }

  function delay(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        timeouts.delete(t);
        resolve();
      }, ms);
      timeouts.add(t);
    });
  }

  function withTimeout(promise, ms, label) {
    const p = Promise.resolve(promise);
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        timeouts.delete(timer);
        reject(new Error((label || '操作') + '超时（' + Math.max(1, Math.round(ms / 1000)) + ' 秒）'));
      }, ms);
      timeouts.add(timer);
      p.then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        timeouts.delete(timer);
        resolve(value);
      }, (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        timeouts.delete(timer);
        reject(err);
      });
    });
  }

  /* ---------------- 状态快照 ---------------- */

  function currentPosition() {
    if (!bot || !bot.entity || !bot.entity.position) return null;
    const p = bot.entity.position;
    return { x: round2(p.x), y: round2(p.y), z: round2(p.z) };
  }

  function inventoryItems() {
    try {
      if (!bot || !bot.inventory) return [];
      return bot.inventory.items() || [];
    } catch (_) { return []; }
  }

  function inventoryCount() {
    return inventoryItems().reduce((sum, it) => sum + (it.count || 0), 0);
  }

  function buildState() {
    const hasEntity = !!(bot && bot.entity && bot.entity.position);
    return {
      connected: connected && hasEntity,
      username,
      health: bot && Number.isFinite(bot.health) ? Math.round(bot.health * 10) / 10 : 0,
      food: bot && Number.isFinite(bot.food) ? bot.food : 0,
      position: hasEntity ? currentPosition() : null,
      behavior,
      heldItem: bot && bot.heldItem ? bot.heldItem.name : null,
      path: action,
      // —— 以下为辅助字段，调用方可以忽略 ——
      action,
      target: behavior === 'follow' ? followTarget : '',
      inventoryCount: inventoryCount(),
      reconnects: reconnectAttempts,
      deaths: deathCount,
      spawnPoint: spawnPoint ? { ...spawnPoint } : null,
      since: Date.now()
    };
  }

  function emitState(force = false) {
    const state = buildState();
    const now = Date.now();
    const key = JSON.stringify({
      connected: state.connected,
      username: state.username,
      health: state.health,
      food: state.food,
      position: state.position,
      behavior: state.behavior,
      heldItem: state.heldItem,
      path: state.path,
      inventoryCount: state.inventoryCount
    });
    const changed = key !== lastStateKey;
    if (!force) {
      if (!changed && now - lastStateAt < STATE_FORCE_MS) return;
      if (now - lastStateAt < HEARTBEAT_MS) return; // 心跳节流：最快 1s 一次
    }
    lastStateKey = key;
    lastStateAt = now;
    try {
      if (onStateCb) onStateCb(state);
    } catch (err) {
      emitLog('onState 回调异常：' + errText(err), 'warn');
    }
  }

  function setAction(next) {
    const text = String(next || '待机');
    if (text !== action) action = text;
  }

  function status() {
    const state = buildState();
    return {
      running: running && started && !stopping,
      connected: state.connected,
      username: state.username,
      health: state.health,
      food: state.food,
      position: state.position,
      behavior: state.behavior,
      inventoryCount: state.inventoryCount,
      heldItem: state.heldItem,
      path: state.path,
      target: state.target,
      reconnects: state.reconnects,
      deaths: state.deaths
    };
  }

  /* ---------------- 机器人生存状态判断 ---------------- */

  function hasEntity() { return !!(bot && bot.entity && bot.entity.position); }
  function alive() { return !!(bot && connected && hasEntity() && bot.health > 0); }
  function isReady() { return !!(bot && connected && hasEntity() && pluginReady && !stopping); }
  function isNight() {
    try {
      const t = bot && bot.time ? bot.time.timeOfDay : 0;
      return typeof t === 'number' && t >= 13000 && t <= 23000;
    } catch (_) { return false; }
  }

  function itemId(name) {
    try {
      const it = bot.registry.itemsByName[name];
      return it ? it.id : null;
    } catch (_) { return null; }
  }

  function blockId(name) {
    try {
      const b = bot.registry.blocksByName[name];
      return b ? b.id : null;
    } catch (_) { return null; }
  }

  function isLogItemName(name) { return /_log$|_stem$/.test(name) && !/^stripped_/.test(name); }
  function isLogBlockName(name) { return /_log$|_stem$/.test(name) && !/^stripped_/.test(name); }

  function countItem(name) {
    return inventoryItems().filter((it) => it.name === name).reduce((s, it) => s + (it.count || 0), 0);
  }

  function countLogs() {
    return inventoryItems().filter((it) => isLogItemName(it.name)).reduce((s, it) => s + (it.count || 0), 0);
  }

  function planksCount() {
    return inventoryItems().filter((it) => /_planks$/.test(it.name)).reduce((s, it) => s + (it.count || 0), 0);
  }

  function planksNameForLog(logName) {
    const base = String(logName || '')
      .replace(/^stripped_/, '')
      .replace(/_log$/, '')
      .replace(/_stem$/, '');
    const name = base + '_planks';
    return itemId(name) !== null ? name : null;
  }

  function toolsState() {
    const list = inventoryItems();
    return {
      pickaxe: list.some((it) => /_pickaxe$/.test(it.name)),
      axe: list.some((it) => /_axe$/.test(it.name)),
      sword: list.some((it) => /_sword$/.test(it.name))
    };
  }

  function pickFood() {
    try {
      const reg = bot.registry;
      const foods = reg && reg.foodsByName;
      if (!foods) return null;
      const list = inventoryItems().filter((it) => !!foods[it.name] && it.name !== 'honey_bottle');
      if (!list.length) return null;
      list.sort((a, b) => {
        const fa = foods[a.name] || {};
        const fb = foods[b.name] || {};
        return (fb.foodPoints || 0) - (fa.foodPoints || 0);
      });
      return list[0];
    } catch (_) { return null; }
  }

  /** 已知敌对生物名（mineflayer 的 entity.kind 是英文分类，这里做双保险） */
  const HOSTILE_NAMES = new Set([
    'zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'enderman', 'witch', 'drowned', 'husk',
    'stray', 'pillager', 'vindicator', 'evoker', 'illusioner', 'ravager', 'vex', 'phantom', 'slime',
    'magma_cube', 'blaze', 'ghast', 'wither_skeleton', 'zombified_piglin', 'hoglin', 'zoglin', 'piglin',
    'piglin_brute', 'silverfish', 'endermite', 'guardian', 'elder_guardian', 'shulker', 'warden',
    'breeze', 'bogged', 'zombie_villager', 'giant', 'skeleton_horse'
  ]);

  function isHostileEntity(entity) {
    if (!entity || !entity.name) return false;
    if (entity.type === 'player') return false;
    if (entity.kind && /hostile/i.test(String(entity.kind))) return true;
    return HOSTILE_NAMES.has(entity.name);
  }

  function nearestHostile(range = 12) {
    if (!hasEntity()) return null;
    let best = null;
    let bestDist = range;
    try {
      for (const id in bot.entities) {
        const e = bot.entities[id];
        if (!e || !e.position || e.id === bot.entity.id) continue;
        if (!isHostileEntity(e)) continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (d < bestDist) { best = e; bestDist = d; }
      }
    } catch (_) { /* ignore */ }
    return best;
  }

  function nearestItemEntity(range = 6) {
    if (!hasEntity()) return null;
    let best = null;
    let bestDist = range;
    try {
      for (const id in bot.entities) {
        const e = bot.entities[id];
        if (!e || !e.position || e.name !== 'item') continue;
        const d = e.position.distanceTo(bot.entity.position);
        if (d < bestDist) { best = e; bestDist = d; }
      }
    } catch (_) { /* ignore */ }
    return best;
  }

  /* ---------------- 移动 / 寻路 ---------------- */

  function resetMovement() {
    followGoalActive = false;
    followEntityId = null;
    try { if (bot && bot.pathfinder) bot.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
    try { if (bot) bot.clearControlStates(); } catch (_) { /* ignore */ }
  }

  /**
   * 用 pathfinder 走到目标附近；失败/超时只返回 false，不抛异常。
   * @returns {Promise<boolean>}
   */
  async function moveTo(goal, timeoutMs, label) {
    if (!isReady()) return false;
    followGoalActive = false;
    followEntityId = null;
    try {
      bot.pathfinder.setGoal(goal);
      await withTimeout(bot.pathfinder.goto(goal), timeoutMs, label || '寻路');
      return true;
    } catch (err) {
      const message = errText(err);
      if (/超时/.test(message)) emitLog('走位超时：' + message, 'info');
      else if (!/GoalChanged|PathStopped|goal/i.test(message)) emitLog('寻路失败：' + message, 'warn');
      return false;
    } finally {
      try { if (bot && bot.pathfinder) bot.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
      try { if (bot) bot.clearControlStates(); } catch (_) { /* ignore */ }
    }
  }

  function getGoals() {
    return deps ? deps.goals : null;
  }

  /* ---------------- 背包操作 ---------------- */

  async function equipItem(item, label) {
    if (!item || !isReady()) return false;
    try {
      await withTimeout(bot.equip(item, 'hand'), 5000, label || '装备物品');
      return true;
    } catch (err) {
      emitLog('装备「' + item.name + '」失败：' + errText(err), 'warn');
      return false;
    }
  }

  async function eatFood(item) {
    if (!item || !isReady()) return false;
    const food = bot.food;
    setAction('进食：' + item.name);
    emitLog('饥饿值 ' + food + '，吃「' + item.name + '」', 'info');
    try {
      await withTimeout((async () => {
        await bot.equip(item, 'hand');
        await bot.consume();
      })(), 15000, '进食');
      emitLog('吃完，饥饿值 ' + bot.food + ' / 生命 ' + Math.round(bot.health), 'info');
      emitState(true);
      return true;
    } catch (err) {
      emitLog('进食失败：' + errText(err), 'warn');
      return false;
    }
  }

  /* ---------------- 挖掘 / 采集 ---------------- */

  function findBlocksNear(ids, maxDistance, count = 8) {
    if (!isReady() || !ids || !ids.length) return [];
    try {
      const positions = bot.findBlocks({ matching: ids, maxDistance, count }) || [];
      return positions
        .filter((p) => !!bot.blockAt(p))
        .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    } catch (_) { return []; }
  }

  function findLogBlocks(maxDistance = 48, count = 10) {
    if (!isReady()) return [];
    if (!logBlockIds) {
      try {
        logBlockIds = Object.values(bot.registry.blocksByName)
          .filter((b) => isLogBlockName(b.name))
          .map((b) => b.id);
      } catch (_) { logBlockIds = []; }
    }
    return findBlocksNear(logBlockIds, maxDistance, count);
  }

  async function equipBestTool(block) {
    let tool = null;
    try {
      if (bot.pathfinder && typeof bot.pathfinder.bestHarvestTool === 'function') {
        tool = bot.pathfinder.bestHarvestTool(block);
      }
    } catch (_) { /* ignore */ }
    if (tool) await equipItem(tool, '装备工具');
  }

  /** 挖掉 pos 处方块，并尽量把掉落物捡回来；失败返回 false */
  async function mineBlockAt(pos, timeout = 25000) {
    if (!isReady() || !pos || behavior !== 'survive') return false;
    try {
      let block = bot.blockAt(pos);
      if (!block) return false;
      const dist = bot.entity.position.distanceTo(block.position);
      if (dist > 3.2) {
        const GoalNear = getGoals().GoalNear;
        // 寻路失败也没关系：只要距离够近就还能尝试挖
        await moveTo(new GoalNear(pos.x, pos.y, pos.z, 2), Math.min(timeout, 20000), '靠近目标方块');
        if (behavior !== 'survive') return false;
        block = bot.blockAt(pos);
        if (!block) return false;
      }
      if (!bot.canDigBlock(block)) return false;
      await equipBestTool(block);
      await withTimeout(bot.dig(block, true), timeout, '挖掘方块');
      await collectDropsNear(pos);
      await delay(350); // 给服务器一点时间把掉落物塞进背包
      return true;
    } catch (err) {
      const msg = errText(err);
      if (!/Digging aborted|blockUpdate|goal was changed|PathStopped/i.test(msg)) {
        emitLog('挖掘失败：' + msg, 'warn');
      }
      try { if (bot && bot.stopDigging) bot.stopDigging(); } catch (_) { /* ignore */ }
      return false;
    }
  }

  /** 挖完后走到掉落物处，让服务器自动拾取（尽力而为） */
  async function collectDropsNear(pos) {
    if (!isReady()) return;
    await delay(250);
    try {
      const GoalNear = getGoals().GoalNear;
      const drop = nearestItemEntity(4);
      if (drop) {
        await moveTo(new GoalNear(drop.position.x, drop.position.y, drop.position.z, 1), 4000, '拾取掉落物');
      } else if (hasEntity() && bot.entity.position.distanceTo(pos) > 2.2) {
        await moveTo(new GoalNear(pos.x, pos.y, pos.z, 1.2), 4000, '拾取掉落物');
      }
      await delay(250);
    } catch (_) { /* 掉落物拾取失败无所谓 */ }
  }

  async function mineLogs(want = 4) {
    let mined = 0;
    for (let i = 0; i < want; i++) {
      if (!alive() || stopping || behavior !== 'survive') break;
      let blocks = findLogBlocks(48, 10);
      if (!blocks.length) {
        emitLog('附近 48 格内没有发现树木，先探索一下…', 'info');
        setAction('探索寻找树木');
        const found = await exploreFor(15000);
        if (behavior !== 'survive') break;
        blocks = findLogBlocks(found ? 64 : 48, 10);
        if (!blocks.length) {
          emitLog('仍然没有找到树木，稍后继续探索', 'warn');
          break;
        }
      }
      setAction('挖掘原木（' + (mined + 1) + '/' + want + '）');
      const ok = await mineBlockAt(blocks[0], 25000);
      if (ok) {
        mined++;
        emitLog('挖到原木，背包共 ' + inventoryCount() + ' 件物品', 'info');
        emitState(true);
      } else {
        emitLog('这棵原木没挖成，换一棵试试', 'warn');
      }
      await delay(150);
    }
    return mined;
  }

  function findStoneBlocks(maxDistance = 32, count = 8) {
    if (!isReady()) return [];
    if (!stoneBlockId) stoneBlockId = blockId('stone');
    if (!stoneBlockId) return [];
    return findBlocksNear([stoneBlockId], maxDistance, count)
      .filter((p) => {
        const b = bot.blockAt(p);
        return b && b.name === 'stone';
      });
  }

  async function mineStone(want = 3) {
    let mined = 0;
    for (let i = 0; i < want; i++) {
      if (!alive() || stopping || behavior !== 'survive') break;
      const blocks = findStoneBlocks(32, 8);
      if (!blocks.length) {
        emitLog('附近 32 格内没有找到石头', 'info');
        break;
      }
      setAction('挖石头（' + (mined + 1) + '/' + want + '）');
      const ok = await mineBlockAt(blocks[0], 25000);
      if (ok) {
        mined++;
        emitLog('挖到石头，背包共 ' + inventoryCount() + ' 件物品', 'info');
        emitState(true);
      } else {
        break;
      }
    }
    return mined;
  }

  /* ---------------- 方块判断 ---------------- */

  function isAirLike(block) {
    return !!block && (block.name === 'air' || block.name === 'cave_air' || block.name === 'void_air');
  }

  function isSolidBlock(block) {
    return !!block && (block.boundingBox === 'block');
  }

  function findPlaceTarget(radius = 3) {
    if (!hasEntity()) return null;
    const base = bot.entity.position.floored();
    const self = bot.entity.position;
    let best = null;
    let bestDist = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (dx === 0 && dy === 0 && dz === 0) continue;
          const pos = base.offset(dx, dy, dz);
          const target = bot.blockAt(pos);
          if (!isAirLike(target)) continue;
          const below = bot.blockAt(pos.offset(0, -1, 0));
          if (!isSolidBlock(below)) continue;
          const horiz = Math.hypot(pos.x + 0.5 - self.x, pos.z + 0.5 - self.z);
          if (horiz < 1.2 || horiz > 4.0) continue;
          if (Math.abs(pos.y - Math.floor(self.y)) > 1) continue;
          const d = horiz + Math.abs(dy) * 0.5;
          if (d < bestDist) { bestDist = d; best = { pos, ref: below, face: { x: 0, y: 1, z: 0 } }; }
        }
      }
    }
    return best;
  }

  /** 在目标位置放一个方块（自动找参考方块与朝向），失败返回 false */
  async function placeBlockAt(targetPos, item) {
    if (!isReady() || !item || !Vec3) return false;
    const target = bot.blockAt(targetPos);
    if (!isAirLike(target)) return false;
    const candidates = [];
    const dirs = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
    for (const [dx, dy, dz] of dirs) {
      const ref = bot.blockAt(targetPos.offset(dx, dy, dz));
      if (isSolidBlock(ref)) candidates.push({ ref, face: { x: -dx, y: -dy, z: -dz } });
    }
    if (!candidates.length) return false;
    await equipItem(item, '装备方块');
    for (const candidate of candidates) {
      try {
        await withTimeout(bot.placeBlock(candidate.ref, new Vec3(candidate.face.x, candidate.face.y, candidate.face.z)), 6000, '放置方块');
        await delay(250);
        if (!isAirLike(bot.blockAt(targetPos))) return true;
      } catch (_) { /* 换一个参考方块重试 */ }
    }
    return false;
  }

  /* ---------------- 合成 ---------------- */

  /** 合成/开窗口失败后确保把合成窗口关掉，避免下次 activateBlock 收不到 windowOpen */
  function closeCraftWindow() {
    try {
      if (bot && bot.currentWindow) bot.closeWindow(bot.currentWindow);
    } catch (_) { /* ignore */ }
  }

  async function findTableBlock(range = 10) {
    if (!isReady()) return null;
    const id = blockId('crafting_table');
    if (!id) return null;
    const positions = findBlocksNear([id], range, 4);
    for (const p of positions) {
      const b = bot.blockAt(p);
      if (b && b.name === 'crafting_table') return b;
    }
    return null;
  }

  function tableDistance(table) {
    if (!table || !hasEntity()) return Infinity;
    return bot.entity.position.distanceTo(table.position);
  }

  /** 找附近的工作台并走到可交互距离；做不到返回 null */
  async function ensureTableReachable() {
    if (!isReady()) return null;
    let table = await findTableBlock(16);
    if (!table) return null;
    if (tableDistance(table) > 3.5) {
      const GoalNear = getGoals().GoalNear;
      const okMove = await moveTo(
        new GoalNear(table.position.x, table.position.y, table.position.z, 2),
        15000,
        '走到工作台'
      );
      if (!okMove) {
        emitLog('附近的工作台走不过去，准备重新放一个', 'warn');
        return null;
      }
      table = await findTableBlock(6);
    }
    if (!table || tableDistance(table) > 4.2) return null;
    return table;
  }

  async function placeTable() {
    let table = await findTableBlock(4);
    if (table && tableDistance(table) <= 4.2) return table;
    const tableItem = inventoryItems().find((it) => it.name === 'crafting_table');
    if (!tableItem) return null;
    const spot = findPlaceTarget(3);
    if (!spot) {
      emitLog('附近找不到可以放工作台的空位', 'warn');
      return null;
    }
    setAction('放置工作台');
    const ok = await placeBlockAt(spot.pos, tableItem);
    if (!ok) {
      emitLog('放置工作台失败（可能被地形挡住）', 'warn');
      return null;
    }
    for (let i = 0; i < 5; i++) {
      table = await findTableBlock(4);
      if (table && tableDistance(table) <= 4.2) {
        emitLog('工作台已放好', 'info');
        return table;
      }
      await delay(300);
    }
    return null;
  }

  async function craftOnePlanks() {
    if (!isReady()) return false;
    const seen = new Set();
    for (const logItem of inventoryItems()) {
      if (!isLogItemName(logItem.name) || seen.has(logItem.name)) continue;
      seen.add(logItem.name);
      const planksName = planksNameForLog(logItem.name);
      if (!planksName) continue;
      const id = itemId(planksName);
      if (id === null) continue;
      const recipes = bot.recipesFor(id, null, 4, null);
      if (!recipes.length) continue;
      setAction('合成木板');
      try {
        await withTimeout(bot.craft(recipes[0], 1, null), 15000, '合成木板');
        return true;
      } catch (err) {
        emitLog('合成木板失败：' + errText(err), 'warn');
        return false;
      }
    }
    return false;
  }

  async function craftPlanks(targetPlanks) {
    let guard = 0;
    while (planksCount() < targetPlanks && countLogs() > 0 && guard++ < 6) {
      const ok = await craftOnePlanks();
      if (!ok) return false;
      await delay(120);
    }
    if (planksCount() > 0) emitLog('木板 x' + planksCount(), 'info');
    return planksCount() >= Math.min(targetPlanks, 4);
  }

  async function craftTableItem() {
    if (!isReady()) return false;
    if (countItem('crafting_table') > 0) return true;
    const id = itemId('crafting_table');
    if (id === null) return false;
    const recipes = bot.recipesFor(id, null, 1, null);
    if (!recipes.length) return false;
    setAction('合成工作台');
    try {
      await withTimeout(bot.craft(recipes[0], 1, null), 15000, '合成工作台');
      emitLog('合成工作台成功', 'info');
      return countItem('crafting_table') > 0;
    } catch (err) {
      closeCraftWindow();
      emitLog('合成工作台失败：' + errText(err), 'warn');
      return false;
    }
  }

  async function craftSticks(want = 4) {
    let guard = 0;
    while (countItem('stick') < want && guard++ < 3) {
      if (behavior !== 'survive') break;
      const id = itemId('stick');
      if (id === null) return countItem('stick') >= 2;
      const recipes = bot.recipesFor(id, null, 4, null);
      if (!recipes.length) return countItem('stick') >= 2;
      setAction('合成木棍');
      try {
        await withTimeout(bot.craft(recipes[0], 1, null), 12000, '合成木棍');
      } catch (err) {
        closeCraftWindow();
        emitLog('合成木棍失败：' + errText(err), 'warn');
        return countItem('stick') >= 2;
      }
      await delay(100);
    }
    return countItem('stick') >= 2;
  }

  async function craftTool(name, table) {
    if (!isReady()) return false;
    if (!table || tableDistance(table) > 4.2) {
      emitLog('工作台不在可交互范围（' + name + '），先走近工作台', 'info');
      table = await ensureTableReachable();
    }
    if (!table) {
      emitLog('没有可用的工作台，暂时合不了 ' + name, 'info');
      return false;
    }
    const id = itemId(name);
    if (id === null) return false;
    const recipes = bot.recipesFor(id, null, 1, table);
    if (!recipes.length) {
      emitLog('材料不足，暂时合不了 ' + name, 'info');
      return false;
    }
    setAction('合成 ' + name);
    try {
      await withTimeout(bot.craft(recipes[0], 1, table), 20000, '合成 ' + name);
      emitLog('合成成功：' + name, 'info');
      emitState(true);
      return true;
    } catch (err) {
      closeCraftWindow();
      emitLog('合成 ' + name + ' 失败：' + errText(err), 'warn');
      return false;
    }
  }

  /** 有原木/木板后：木板 → 工作台 → 木棍 → 木镐（→ 木斧/木剑）。返回是否有进展 */
  async function craftPlan() {
    if (!isReady() || behavior !== 'survive') return false;
    let tools = toolsState();
    if (tools.pickaxe && tools.axe && tools.sword) return false;
    let did = false;

    // 1) 工作台：优先复用附近已有的，避免反复合成/放置
    let table = await ensureTableReachable();
    if (!table) {
      if (planksCount() < 4 && countLogs() > 0) {
        setAction('合成木板');
        await craftPlanks(4);
        did = true;
      }
      if (planksCount() < 4) {
        emitLog('木板不够做工作台（原木 ' + countLogs() + '，木板 ' + planksCount() + '）', 'info');
        return did;
      }
      if (countItem('crafting_table') <= 0) {
        const okTable = await craftTableItem();
        if (!okTable) return did;
        did = true;
      }
      table = await placeTable();
      if (!table) return did;
      did = true;
    }

    // 2) 木棍（镐/斧/剑都要）
    if (countItem('stick') < 2) {
      if (planksCount() < 2 && countLogs() > 0) {
        setAction('合成木板');
        await craftPlanks(4);
        did = true;
      }
      if (planksCount() >= 2) {
        await craftSticks(4);
        did = true;
      }
    }

    // 3) 木镐优先
    tools = toolsState();
    if (!tools.pickaxe) {
      if (planksCount() < 3 && countLogs() > 0) {
        setAction('合成木板');
        await craftPlanks(4);
        did = true;
      }
      if (planksCount() >= 3 && countItem('stick') >= 2) {
        const okPick = await craftTool('wooden_pickaxe', table);
        if (okPick) return true;
      }
      return did;
    }

    // 4) 有余料再做木斧/木剑
    if ((!toolsState().axe || !toolsState().sword) && countLogs() > 0) {
      setAction('合成木板');
      await craftPlanks(7);
      did = true;
    }
    tools = toolsState();
    if (!tools.axe && planksCount() >= 5 && countItem('stick') >= 2) {
      did = (await craftTool('wooden_axe', table)) || did;
    }
    if (!toolsState().sword && planksCount() >= 4) {
      if (countItem('stick') < 1) await craftSticks(2);
      did = (await craftTool('wooden_sword', table)) || did;
    }
    return did;
  }

  /* ---------------- 躲危险 / 避难所 ---------------- */

  function retreatPoint() {
    if (!hasEntity()) return null;
    const self = bot.entity.position;
    const threat = nearestHostile(12);
    let dx = 0;
    let dz = 0;
    if (threat && threat.position) {
      dx = self.x - threat.position.x;
      dz = self.z - threat.position.z;
    } else if (spawnPoint) {
      dx = spawnPoint.x - self.x;
      dz = spawnPoint.z - self.z;
    }
    let len = Math.hypot(dx, dz);
    if (!len || !Number.isFinite(len)) {
      const angle = Math.random() * Math.PI * 2;
      dx = Math.cos(angle);
      dz = Math.sin(angle);
      len = 1;
    }
    return { x: self.x + (dx / len) * 8, z: self.z + (dz / len) * 8 };
  }

  async function retreatFromDanger() {
    if (!isReady()) return false;
    const point = retreatPoint();
    if (!point) return false;
    setAction('远离危险（8 格）');
    emitLog('生命值偏低/附近有威胁，先退开 8 格', 'warn');
    const GoalNearXZ = getGoals().GoalNearXZ;
    return moveTo(new GoalNearXZ(point.x, point.z, 2), 12000, '远离危险');
  }

  async function buildShelter() {
    if (!isReady()) return false;
    emitLog('天黑了/状态不佳，尝试挖坑做个简易避难所…', 'info');
    setAction('挖避难所');
    let dug = 0;
    for (let i = 0; i < 3; i++) {
      if (!alive() || stopping) return false;
      const feet = bot.entity.position.floored();
      const below = bot.blockAt(feet.offset(0, -1, 0));
      if (!below) break;
      if (/water|lava|bedrock|air|cave_air/i.test(below.name)) break;
      if (!bot.canDigBlock(below)) break;
      try {
        await withTimeout(bot.dig(below), 10000, '向下挖掘');
        dug++;
      } catch (_) { break; }
      await delay(700);
    }
    if (dug < 2) {
      emitLog('向下挖掘受阻，放弃避难所', 'warn');
      return false;
    }
    await delay(300);
    // 找方块封顶
    let capItem = inventoryItems().find((it) => it.name === 'dirt' || it.name === 'cobblestone' || /_planks$/.test(it.name));
    if (!capItem) capItem = inventoryItems().find((it) => it.name !== 'crafting_table' && !/_pickaxe$|_axe$|_sword$/.test(it.name));
    if (!capItem) {
      emitLog('没有可用的方块封顶，放弃避难所', 'warn');
      return false;
    }
    const feet = bot.entity.position.floored();
    const capPos = feet.offset(0, 2, 0);
    const ok = await placeBlockAt(capPos, capItem);
    if (ok) {
      emitLog('简易避难所完成，等待天亮', 'info');
      setAction('避难所内待机');
    } else {
      emitLog('封顶失败，改为原地待机', 'warn');
    }
    return ok;
  }

  async function idleSafely(ms = 3000) {
    const until = Date.now() + ms;
    while (Date.now() < until && alive() && !stopping) {
      if (bot.food <= 16) {
        const food = pickFood();
        if (food) { await eatFood(food); continue; }
      }
      try {
        bot.setControlState('jump', true);
        await delay(120);
        bot.setControlState('jump', false);
        bot.look(Math.random() * Math.PI * 2, 0, true);
      } catch (_) { /* ignore */ }
      await delay(900 + Math.random() * 800);
    }
  }

  /* ---------------- 巡逻 / 探索 ---------------- */

  async function wander(radius = 12) {
    if (!isReady()) return;
    const anchor = spawnPoint || currentPosition();
    if (!anchor) return;
    const angle = Math.random() * Math.PI * 2;
    const dist = 4 + Math.random() * Math.max(0, radius - 4);
    const tx = anchor.x + Math.cos(angle) * dist;
    const tz = anchor.z + Math.sin(angle) * dist;
    setAction('巡逻（半径 ' + Math.round(radius) + ' 格）');
    const GoalNearXZ = getGoals().GoalNearXZ;
    try {
      await moveTo(new GoalNearXZ(tx, tz, 2), 15000, '巡逻');
    } catch (_) { /* ignore */ }
    try { bot.look(Math.random() * Math.PI * 2, 0, true); } catch (_) { /* ignore */ }
    if (Math.random() < 0.3) {
      try {
        bot.setControlState('jump', true);
        await delay(120);
        bot.setControlState('jump', false);
      } catch (_) { /* ignore */ }
    }
  }

  async function exploreFor(ms) {
    const until = Date.now() + ms;
    while (Date.now() < until && alive() && !stopping) {
      await wander(16);
      if (findLogBlocks(64, 4).length) return true;
    }
    return findLogBlocks(64, 4).length > 0;
  }

  /* ---------------- survive 行为 ---------------- */

  async function surviveStep() {
    if (!isReady()) { setAction(connected ? '等待世界数据' : '等待连接'); return; }
    if (!alive()) return;

    // 1) 饥饿值 ≤ 16 且有食物 → 吃
    if (bot.food <= 16) {
      const food = pickFood();
      if (food) { await eatFood(food); return; }
    }

    // 2) 生命偏低 → 先吃，再远离危险 8 格
    if (bot.health < 8) {
      const food = pickFood();
      if (food) { await eatFood(food); return; }
      await retreatFromDanger();
      return;
    }
    if (bot.health < 14 && Date.now() - hurtAt < 5000) {
      await retreatFromDanger();
      return;
    }

    // 3) 没有原木 → 找最近的树挖 3~6 个
    if (countLogs() === 0) {
      // 工具还没齐、木板也不够做工作台时，先补木头
      const tsNow = toolsState();
      if (!tsNow.pickaxe && planksCount() < 4) {
        await mineLogs(randInt(3, 5));
        return;
      }
      // 有木头/工具在身时偶尔也补充一点原木（斧/剑需要）
      if (!(tsNow.pickaxe && tsNow.axe && tsNow.sword) && planksCount() < 5 && Math.random() < 0.5) {
        await mineLogs(randInt(2, 3));
        return;
      }
      if (!tsNow.pickaxe) { await mineLogs(randInt(3, 5)); return; }
    }

    // 4) 有原木但没工作台/工具 → 合木板、工作台、木镐（有余料再合斧/剑）
    const tools = toolsState();
    const materialReady = countLogs() > 0 || planksCount() >= 4;
    const needCraft = (!tools.pickaxe && materialReady) ||
      (tools.pickaxe && !(tools.axe && tools.sword) && materialReady);
    if (needCraft && Date.now() - lastCraftAttemptAt >= 8000) {
      lastCraftAttemptAt = Date.now();
      const progressed = await craftPlan();
      if (progressed) return;
    }

    // 5) 有工具 → 挖最近的石头 8~12 个（顺路捡掉落物）
    if (toolsState().pickaxe && countItem('cobblestone') < 8) {
      const mined = await mineStone(randInt(2, 3));
      if (mined > 0) return;
    }

    // 6) 夜晚或生命偏低 → 挖三四格向下 + 封顶做简易避难所；做不到就原地待机
    if (isNight() || bot.health < 12) {
      if (Date.now() - shelterTriedAt > 90000) {
        shelterTriedAt = Date.now();
        const ok = await buildShelter();
        if (ok) return;
      }
      await idleSafely(3000);
      return;
    }

    // 7) 空闲时在出生点半径 12 格内随机走动，避免被判定挂机
    await wander(12);
    await delay(randInt(800, 2500));
  }

  /* ---------------- follow 行为 ---------------- */

  function findFollowTarget() {
    if (!hasEntity()) return null;
    try {
      if (followTarget) {
        const exact = bot.players[followTarget];
        if (exact && exact.entity) return exact.entity;
        const lower = followTarget.toLowerCase();
        for (const name in bot.players) {
          const p = bot.players[name];
          if (!p || !p.entity) continue;
          if (String(p.username || name).toLowerCase() === lower) return p.entity;
        }
        return null;
      }
      // 没指定 followTarget：跟随最近的玩家
      let best = null;
      let bestDist = Infinity;
      for (const name in bot.players) {
        const p = bot.players[name];
        if (!p || !p.entity || !p.entity.position) continue;
        if (p.username === username || name === username) continue;
        const d = p.entity.position.distanceTo(bot.entity.position);
        if (d < bestDist) { best = p.entity; bestDist = d; }
      }
      return best;
    } catch (_) { return null; }
  }

  function applyFollowGoal(targetEntity, dist) {
    if (!isReady() || !targetEntity) return;
    const GoalFollow = getGoals().GoalFollow;
    const same = followGoalActive && followEntityId === targetEntity.id;
    if (!same) {
      try {
        bot.pathfinder.setGoal(new GoalFollow(targetEntity, 3), true);
        followGoalActive = true;
        followEntityId = targetEntity.id;
        if (dist > 16) emitLog('目标距离 ' + Math.round(dist) + ' 格，冲刺跟随', 'info');
      } catch (err) {
        emitLog('设置跟随目标失败：' + errText(err), 'warn');
      }
    }
  }

  async function followStep() {
    if (!isReady()) { setAction(connected ? '等待世界数据' : '等待连接'); return; }
    if (!alive()) return;

    if (bot.food <= 16) {
      const food = pickFood();
      if (food) { await eatFood(food); return; }
    }

    const target = findFollowTarget();
    if (!target) {
      if (behavior === 'follow' && !followTarget) {
        setAction('等待其他玩家出现（followTarget 未指定）');
      } else {
        setAction('等待跟随目标「' + (followTarget || '最近玩家') + '」出现');
      }
      if (lastTargetPos && hasEntity()) {
        const d = bot.entity.position.distanceTo(lastTargetPos);
        if (d > 8) {
          setAction('前往目标最后出现的位置');
          const GoalNear = getGoals().GoalNear;
          await moveTo(new GoalNear(lastTargetPos.x, lastTargetPos.y, lastTargetPos.z, 3), 12000, '前往目标位置');
        }
      }
      return;
    }

    lastTargetPos = target.position.clone();
    const dist = bot.entity.position.distanceTo(target.position);
    const hurtRecently = Date.now() - hurtAt < 4000;
    const targetName = followTarget || target.username || '玩家';

    // 距离 > 4 格才走（受击时立刻贴近目标）
    if (dist > 4 || hurtRecently) {
      applyFollowGoal(target, dist);
      if (dist > 16) {
        try { bot.setControlState('sprint', true); } catch (_) { /* ignore */ }
        setAction('冲刺跟随「' + targetName + '」（' + Math.round(dist) + ' 格）');
      } else {
        setAction('跟随「' + targetName + '」（' + Math.round(dist) + ' 格）');
      }
      // 途中顺路捡掉落物：有冷却，且只在目标不远时短暂绕路，避免抢走跟随目标
      if (dist < 16 && Date.now() - lastPickupAt > 10000) {
        const drop = nearestItemEntity(4);
        if (drop) {
          lastPickupAt = Date.now();
          setAction('顺路捡起掉落物');
          const GoalNear = getGoals().GoalNear;
          const ok = await moveTo(new GoalNear(drop.position.x, drop.position.y, drop.position.z, 1), 4000, '拾取掉落物');
          if (ok) emitLog('顺路捡起了掉落物', 'info');
        }
      }
      return;
    }

    // 已在目标身边：停下，顺手捡周围的掉落物
    if (followGoalActive) resetMovement();
    setAction('已在「' + targetName + '」身边（' + dist.toFixed(1) + ' 格）');
    if (Date.now() - lastPickupAt > 5000) {
      const drop = nearestItemEntity(6);
      if (drop) {
        lastPickupAt = Date.now();
        setAction('捡拾掉落物');
        const GoalNear = getGoals().GoalNear;
        await moveTo(new GoalNear(drop.position.x, drop.position.y, drop.position.z, 1), 5000, '拾取掉落物');
      }
    }
  }

  /* ---------------- idle 行为 ---------------- */

  async function idleStep() {
    setAction('待机（仅保持连接、回应聊天）');
    resetMovement();
    await delay(600);
  }

  /* ---------------- 聊天 ---------------- */

  function replyToChat(sender, message) {
    if (!bot || !connected) return;
    const now = Date.now();
    if (now - lastChatReplyAt < 1500) return; // 防刷屏，但保证指令能及时响应
    lastChatReplyAt = now;
    const name = sender || '朋友';
    const text = String(message || '').trim();
    let reply = '';
    let handled = false;

    // 自然语言指令：跟随 / 停下 / 自由活动
    if (/过来|跟我|跟着|follow|come/i.test(text)) {
      behavior = 'follow';
      followTarget = sender || '';
      handled = true;
      reply = followTarget ? '来了，跟着 ' + followTarget + '。' : '来了。';
    } else if (/停下|别动|站住|原地|stay|stop/i.test(text)) {
      behavior = 'idle';
      followTarget = '';
      try { if (bot.pathfinder) bot.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
      handled = true;
      reply = '好，我停在这里。';
    } else if (/自由|自己玩|随便|survive/i.test(text)) {
      behavior = 'survive';
      followTarget = '';
      handled = true;
      reply = '好，我自己去砍树挖矿。';
    } else if (/坐标|位置|在哪|where/i.test(text)) {
      const p = bot.entity && bot.entity.position;
      handled = true;
      reply = p ? ('我在 ' + p.x.toFixed(1) + ', ' + p.y.toFixed(1) + ', ' + p.z.toFixed(1)) : '我还没加载好位置。';
    } else if (/血量|生命|饥饿|状态|health/i.test(text)) {
      handled = true;
      reply = '生命 ' + Math.round(bot.health || 0) + '/20，饥饿 ' + Math.round(bot.food || 0) + '/20，当前' + (action || '待机') + '。';
    } else if (/背包|物品|有什么|inventory/i.test(text)) {
      const items = bot.inventory && bot.inventory.items ? bot.inventory.items() : [];
      const brief = items.slice(0, 5).map((i) => (i.displayName || i.name) + '×' + i.count).join('、');
      handled = true;
      reply = brief ? ('背包里有：' + brief) : '背包是空的。';
    } else if (/谢谢|thank/i.test(text)) {
      handled = true;
      reply = '不客气。';
    } else if (/你好|hi|hello|在吗|在不在|干嘛|在做什么|做什么/i.test(text)) {
      handled = true;
      reply = /干嘛|在做什么|做什么/i.test(text)
        ? '正在' + (action || '待机') + '。'
        : '在的，我是花蕊AI，正在' + (BEHAVIOR_NAMES[behavior] || '待机') + '。';
    }

    if (!handled) reply = '我在。想让我跟着就说「过来」，想让我停下就说「停下」。';
    try {
      if (sender) bot.whisper(sender, reply);
      else bot.chat(reply);
      emitLog('回复 ' + name + '：' + reply, 'chat');
    } catch (err) {
      emitLog('回复聊天失败：' + errText(err), 'warn');
    }
  }

  /* ---------------- 行为循环 ---------------- */

  function scheduleLoop(ms) {
    clearTracked(loopTimer);
    loopTimer = later(runBehaviorLoop, ms);
  }

  function runBehaviorLoop() {
    loopTimer = null;
    if (!running || stopping) return;
    (async () => {
      try {
        if (behavior === 'follow') await followStep();
        else if (behavior === 'idle') await idleStep();
        else await surviveStep();
      } catch (err) {
        emitLog('行为循环异常：' + errText(err), 'warn');
        resetMovement();
      } finally {
        if (running && !stopping) scheduleLoop(randInt(900, 1600));
      }
    })();
  }

  function startLoops() {
    if (heartbeatTimer || loopTimer) return;
    const heartbeat = () => {
      heartbeatTimer = null;
      if (!running || stopping) return;
      try { emitState(false); } catch (_) { /* ignore */ }
      heartbeatTimer = later(heartbeat, HEARTBEAT_MS);
    };
    heartbeatTimer = later(heartbeat, HEARTBEAT_MS);
    scheduleLoop(400);
  }

  function stopLoops() {
    clearTracked(heartbeatTimer);
    heartbeatTimer = null;
    clearTracked(loopTimer);
    loopTimer = null;
  }

  /* ---------------- 连接 / 断开 / 重连 ---------------- */

  function describeNetworkError(err) {
    const code = err && (err.code || err.errno) ? String(err.code || err.errno) : '';
    const msg = errText(err);
    if (code === 'ECONNREFUSED' || /ECONNREFUSED/i.test(msg)) return '无法连接服务器（连接被拒绝：服务器可能尚未启动或端口不对）';
    if (code === 'ETIMEDOUT' || /ETIMEDOUT|timed out/i.test(msg)) return '连接服务器超时（网络不通或被防火墙拦截）';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /ENOTFOUND|getaddrinfo/i.test(msg)) return '服务器地址无法解析';
    if (code === 'ECONNRESET' || /ECONNRESET|socket closed/i.test(msg)) return '连接被重置';
    return '连接服务器失败：' + msg;
  }

  function makeSettler() {
    let done = false;
    let timer = null;
    let resolveFn = null;
    let rejectFn = null;
    const promise = new Promise((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const settle = (err, value) => {
      if (done) return;
      done = true;
      if (timer) { clearTimeout(timer); timeouts.delete(timer); timer = null; }
      if (pendingSettler === handle) pendingSettler = null;
      if (err) rejectFn(err instanceof Error ? err : new Error(String(err)));
      else resolveFn(value);
    };
    const handle = {
      promise,
      resolve: (value) => settle(null, value),
      reject: (err) => settle(err),
      get done() { return done; }
    };
    timer = setTimeout(() => {
      settle(new Error('连接超时：' + Math.round(CONNECT_TIMEOUT / 1000) + ' 秒内没能进入 ' + host + ':' + port +
        ' 的世界（请确认服务器已启动、版本匹配，且服务器允许离线加入）'));
    }, CONNECT_TIMEOUT);
    timeouts.add(timer);
    pendingSettler = handle;
    return handle;
  }

  function loadPlugins(b) {
    if (!b || b !== bot || pluginReady) return;
    // 注册表没就绪（连接还没完成）时先不加载，等 inject_allowed / login / spawn 再试
    if (!b.registry || !b.registry.blocksByName) return;
    try {
      if (typeof b.loadPlugin === 'function' && !b.pathfinder) b.loadPlugin(deps.pathfinder);
      // mineflayer 的 loadPlugin 在 inject_allowed 之前只是排队，真正的注入在之后
      if (!b.pathfinder) return;
      const movements = new deps.Movements(b);
      // 不做「作弊/破坏方块」：禁止为了走路挖 / 搭方块
      movements.canDig = false;
      movements.allow1by1towers = false;
      movements.scafoldingBlocks = [];
      movements.allowParkour = false;
      movements.canOpenDoors = false;
      movements.maxDropDown = 3;
      movements.allowSprinting = true;
      b.pathfinder.setMovements(movements);
      // 降低寻路 CPU：每 tick 最多算 12ms，单次最多想 2 秒；算不出来就走下一条行为
      b.pathfinder.thinkTimeout = 2000;
      b.pathfinder.tickTimeout = 12;
      pluginReady = true;
    } catch (err) {
      emitLog('加载寻路插件失败：' + errText(err), 'warn');
    }
  }

  function onSpawn(b) {
    if (b !== bot) return;
    connected = true;
    reconnectAttempts = 0;
    resolvedVersion = version || '';
    usernameSuffix = 0;
    if (b.entity && b.entity.position) {
      try { Vec3 = b.entity.position.constructor; } catch (_) { Vec3 = null; }
      if (!spawnPoint) {
        spawnPoint = { x: round2(b.entity.position.x), y: round2(b.entity.position.y), z: round2(b.entity.position.z) };
      }
    }
    loadPlugins(b);
    const pos = b.entity && b.entity.position ? b.entity.position : null;
    emitLog('已进入世界：' + username + (pos ? '，坐标 ' + pos.x.toFixed(1) + ', ' + pos.y.toFixed(1) + ', ' + pos.z.toFixed(1) : ''), 'info');
    emitState(true);
  }

  function bumpUsernameByKick() {
    usernameSuffix += 1;
    const suffix = String(usernameSuffix + 1);
    const base = baseUsername.slice(0, Math.max(1, 16 - suffix.length));
    username = base + suffix;
    emitLog('检测到同名玩家在线，之后重连将改用用户名「' + username + '」', 'warn');
  }

  function attachBotEvents(b, settler) {
    const on = (event, handler) => {
      b.on(event, (...args) => {
        try { handler(...args); } catch (err) {
          emitLog('事件 ' + event + ' 处理异常：' + errText(err), 'warn');
        }
      });
    };

    on('inject_allowed', () => { loadPlugins(b); });
    on('login', () => { loadPlugins(b); });
    on('spawn', () => { onSpawn(b); settler.resolve(true); });
    on('respawn', () => { emitLog('已重新出生', 'info'); emitState(true); });
    on('death', () => {
      deathCount += 1;
      hurtAt = Date.now();
      setAction('死亡，等待重生');
      resetMovement();
      emitLog('AI 玩家死亡了（第 ' + deathCount + ' 次），等待服务器重生…', 'warn');
      emitState(true);
    });
    on('entityHurt', (entity, source) => {
      if (!entity || !b.entity || entity.id !== b.entity.id) return;
      hurtAt = Date.now();
      const src = source && (source.name || (source.type === 'player' ? '玩家' : ''));
      emitLog('受到伤害' + (src ? '（来源：' + src + '）' : '') + '，生命 ' + Math.round(b.health), 'warn');
      emitState(true);
    });
    on('health', () => { emitState(false); });
    on('chat', (chatUsername, message) => {
      if (!message) return;
      if (chatUsername === username || (b.username && chatUsername === b.username)) return;
      emitLog(chatUsername + ': ' + message, 'chat');
      const mention = message.includes(username) || message.includes(baseUsername) || /@(ai|bot|花蕊)/i.test(message);
      if (mention) invoke(() => replyToChat(chatUsername, message));
    });
    on('whisper', (sendUsername, message) => {
      emitLog(sendUsername + ' 悄悄对我说: ' + message, 'chat');
      invoke(() => replyToChat(sendUsername, message));
    });
    on('kicked', (reason) => {
      const zh = translateKickReason(reason);
      emitLog('被服务器踢出：' + zh, 'error');
      setAction('已被踢出');
      if (/重复|同名|already logged in|another location/i.test(zh)) bumpUsernameByKick();
      if (!connected && settler && !settler.done) {
        settler.reject(new Error('被服务器踢出：' + zh));
      }
    });
    on('error', (err) => {
      const zh = describeNetworkError(err);
      emitLog('连接错误：' + zh, 'error');
      if (!connected && settler && !settler.done) settler.reject(new Error(zh));
    });
    on('end', (reason) => {
      const wasConnected = connected;
      connected = false;
      pluginReady = false;
      followGoalActive = false;
      followEntityId = null;
      stopLoops();
      resetMovement();
      const text = reason ? ('连接已断开：' + String(reason)) : '与服务器的连接已断开';
      if (wasConnected) emitLog(text, 'warn');
      else emitLog(text, 'info');
      emitState(true);
      if (!wasConnected && settler && !settler.done) {
        settler.reject(new Error(text));
        return;
      }
      if (!stopping && started) scheduleReconnect(text);
    });
  }

  /**
   * 安全摘掉旧 bot 的监听：只保留一个吞异常的 error 监听。
   * mineflayer/minecraft-protocol 在 socket 关闭后还可能再 emit 'error'，
   * 如果完全没有监听，Node 的 EventEmitter 会把它变成未捕获异常直接崩主进程。
   */
  function detachBotListeners(b) {
    if (!b) return;
    try { b.removeAllListeners(); } catch (_) { /* ignore */ }
    try { b.on('error', (err) => emitLog('连接关闭后的延迟错误（已忽略）：' + errText(err), 'info')); } catch (_) { /* ignore */ }
  }

  function disposeBot() {
    const old = bot;
    bot = null;
    pluginReady = false;
    followGoalActive = false;
    followEntityId = null;
    connected = false;
    logBlockIds = null;
    stoneBlockId = null;
    if (!old) return;
    detachBotListeners(old);
    try { if (old.pathfinder) old.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
    try { old.clearControlStates(); } catch (_) { /* ignore */ }
    try { old.quit(); } catch (_) { /* ignore */ }
  }

  let resolvedVersion = version || '';
  let serverInfo = null;

  async function connectOnce() {
    deps = loadDeps();
    disposeBot();
    const settler = makeSettler();
    let b = null;
    try {
      const botOptions = {
        host,
        port,
        username,
        auth: 'offline',
        hideErrors: true,
        checkTimeoutInterval: 90000,
        respawn: true,
        // AI 玩家只加载极小范围区块：进服时不再把主世界一大片区块拉起来
        viewDistance: 2
      };
      if (resolvedVersion) botOptions.version = resolvedVersion;
      b = deps.mineflayer.createBot(botOptions);
    } catch (err) {
      const e = new Error('创建机器人失败：' + errText(err) + '（请检查游戏版本参数是否正确）');
      e.cause = err;
      if (pendingSettler === settler) pendingSettler = null;
      throw e;
    }
    bot = b;
    attachBotEvents(b, settler);
    try {
      await settler.promise;
    } catch (err) {
      disposeBot();
      throw err instanceof Error ? err : new Error(String(err));
    }
    return true;
  }

  /**
   * 连接一次；若服务器因「用户名含非法字符」踢人（原版服务器不支持中文名），
   * 自动改用 ASCII 备选名重试一次。其它错误原样抛出。
   */
  async function detectServer() {
    const result = await rawServerPing(host, port);
    if (!result || !result.version) return null;
    const protocol = Number(result.version.protocol || 0);
    const name = String(result.version.name || '');
    let mods = [];
    try {
      if (result.forgeData && Array.isArray(result.forgeData.mods)) mods = result.forgeData.mods.map((m) => m.modId || m.id || m);
      else if (result.fmlNetworkVersion && Array.isArray(result.mods)) mods = result.mods;
      else if (Array.isArray(result.modinfo)) mods = result.modinfo.map((m) => m.modid || m.id || m);
    } catch (_) { /* ignore */ }
    return { protocol, name, mods };
  }

  async function buildVersionCandidates() {
    if (version) return [version];
    const info = await detectServer();
    serverInfo = info;
    if (info && info.mods && info.mods.length) {
      emitLog('检测到服务器模组 ' + info.mods.length + ' 个：' + info.mods.slice(0, 12).join('、'), 'info');
    }
    const candidates = [];
    const push = (v) => { if (v && !candidates.includes(String(v))) candidates.push(String(v)); };
    let synth = '';
    if (info) {
      emitLog('检测到服务器版本 ' + (info.name || '?') + '（协议 ' + info.protocol + '）', 'info');
      const map = loadProtocolMap();
      const known = map[info.protocol] || '';
      // 优先用与服务器完全一致的版本；数据缺失时选「不高于服务器版本里最接近的」
      const botSupported = supportedBotVersions();
      if (known && botSupported.includes(known)) {
        synth = known;
      } else if (known) {
        const nearest = botSupported.find((v) => cmpVerParts(v, known) <= 0) || botSupported[0] || '';
        if (nearest) {
          synth = nearest;
          emitLog('服务器版本 ' + known + ' 的协议数据未安装，改用最接近的 ' + nearest + ' 尝试连接', 'warn');
        }
      }
      if (known && hasVersionData(known)) push(known);
      if (info.name && hasVersionData(info.name)) push(info.name);
    }
    const supported = supportedBotVersions();
    for (const v of supported) push(v);
    for (const v of VERSION_FALLBACK) push(v);
    return candidates.slice(0, synth ? 6 : 5);
  }

  async function connectWithFallback() {
    const candidates = await buildVersionCandidates();
    if (!candidates.length) throw new Error('没有可用的协议数据，无法连接服务器');
    let lastErr = null;
    let fallbackTried = false;
    for (let i = 0; i < candidates.length; i++) {
      resolvedVersion = candidates[i];
      emitLog('尝试版本 ' + resolvedVersion + ' 连接（' + (i + 1) + '/' + candidates.length + '）…', 'info');
      for (;;) {
        try {
          await connectOnce();
          if (i > 0) emitLog('已用兼容版本 ' + resolvedVersion + ' 成功进入服务器（服务器版本：' + ((serverInfo && serverInfo.name) || '未知') + '）', 'ok');
          return true;
        } catch (err) {
          const message = errText(err);
          const nameRejected = /用户名含非法字符|Invalid characters in username/i.test(message);
          if (!fallbackTried && nameRejected && /[^\x00-\x7F]/.test(username)) {
            fallbackTried = true;
            emitLog('服务器不接受中文用户名「' + username + '」，自动改用「' + ASCII_FALLBACK_USERNAME + '」重试', 'warn');
            username = ASCII_FALLBACK_USERNAME;
            continue;
          }
          lastErr = err;
          const versionIssue = /No data available|Unsupported protocol|Incompatible client|Outdated (server|client)|protocol|版本|不匹配|协议/i.test(message);
          if (versionIssue && i < candidates.length - 1) {
            emitLog('版本 ' + resolvedVersion + ' 不兼容（' + message + '），换下一个版本重试', 'warn');
            break;
          }
          throw err;
        }
      }
    }
    const srv = serverInfo ? (serverInfo.name + '（协议 ' + serverInfo.protocol + '）') : '未知版本';
    const highest = supportedBotVersions()[0] || '?';
    throw new Error('AI 无法加入该服务器：服务器版本 ' + srv + '，AI 协议数据最高支持 ' + highest +
      '（已尝试 ' + candidates.join(' / ') + '）。解决方式：① 用 ' + highest + ' 及更低的原版版本开世界/开服（Fabric 服务端也可）；② Forge 服务器需要 FML 握手，任何第三方机器人都无法直接加入');
  }

  async function unusedConnectWithFallbackOld() {
    let fallbackTried = false;
    for (;;) {
      try {
        await connectOnce();
        return true;
      } catch (err) {
        const message = errText(err);
        const nameRejected = /用户名含非法字符|Invalid characters in username/i.test(message);
        if (!fallbackTried && nameRejected && /[^\x00-\x7F]/.test(username)) {
          fallbackTried = true;
          emitLog('服务器不接受中文用户名「' + username + '」，自动改用「' + ASCII_FALLBACK_USERNAME +
            '」重试一次（原版服务器用户名只允许 3~16 位英文/数字/下划线）', 'warn');
          username = ASCII_FALLBACK_USERNAME;
          continue;
        }
        throw err;
      }
    }
  }

  function scheduleReconnect(reasonText) {
    if (stopping || !started) return;
    if (reconnectTimer) return;
    if (reconnectAttempts >= MAX_RECONNECT) {
      running = false;
      emitLog('重连次数已达上限（' + MAX_RECONNECT + ' 次），停止重连：' + reasonText, 'error');
      emitState(true);
      return;
    }
    reconnectAttempts += 1;
    const wait = Math.min(30000, 1000 * Math.pow(2, reconnectAttempts));
    emitLog('将在 ' + Math.round(wait / 1000) + ' 秒后进行第 ' + reconnectAttempts + '/' + MAX_RECONNECT + ' 次重连（原因：' + reasonText + '）', 'warn');
    reconnectTimer = later(async () => {
      reconnectTimer = null;
      if (stopping || !started) return;
      emitLog('正在重连…（用户名 ' + username + '）', 'info');
      try {
        await connectWithFallback();
        startLoops();
        emitState(true);
        emitLog('重连成功：' + username + ' 已回到 ' + host + ':' + port, 'info');
      } catch (err) {
        emitLog('第 ' + reconnectAttempts + ' 次重连失败：' + errText(err), 'warn');
        scheduleReconnect(errText(err));
      }
    }, wait);
  }

  /* ---------------- 对外 API ---------------- */

  async function start() {
    if (started && running) throw new Error('AI 玩家已经在运行，如需重连请先调用 stop()');
    if (started && !running) { started = false; }
    stopping = false;
    started = true;
    reconnectAttempts = 0;
    usernameSuffix = 0;
    username = baseUsername;
    action = '连接服务器';
    emitLog('正在连接 ' + host + ':' + port + '（用户名 ' + username + (version ? '，版本 ' + version : '，版本自动') + '）…', 'info');
    try {
      await connectWithFallback();
    } catch (err) {
      started = false;
      running = false;
      connected = false;
      clearAllTimers();
      const message = errText(err);
      emitLog('启动失败：' + message, 'error');
      throw new Error(message);
    }
    running = true;
    startLoops();
    emitLog('AI 玩家已就绪（行为：' + (BEHAVIOR_NAMES[behavior] || behavior) + '）', 'info');
    emitState(true);
    return status();
  }

  async function stop() {
    if (!started && !bot) return status();
    stopping = true;
    running = false;
    started = false;
    setAction('已停止');
    connected = false;
    stopLoops();
    if (pendingSettler) {
      try { pendingSettler.reject(new Error('连接已被手动停止')); } catch (_) { /* ignore */ }
      pendingSettler = null;
    }
    const b = bot;
    if (b) {
      try { if (b.pathfinder) b.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
      try { b.clearControlStates(); } catch (_) { /* ignore */ }
      detachBotListeners(b);
      try { b.quit(); } catch (_) { /* ignore */ }
    }
    bot = null;
    pluginReady = false;
    followGoalActive = false;
    followEntityId = null;
    clearTracked(reconnectTimer);
    reconnectTimer = null;
    await new Promise((resolve) => {
      // 给 socket 一点关闭时间，但最多等 500ms；随后清掉所有定时器，保证进程可干净退出
      const t = setTimeout(() => {
        timeouts.delete(t);
        resolve();
      }, 500);
      timeouts.add(t);
    });
    clearAllTimers();
    emitState(true);
    emitLog('AI 玩家已断开连接', 'info');
    stopping = false;
    return status();
  }

  function chat(text) {
    const message = String(text == null ? '' : text);
    if (!message) return false;
    if (!bot || !connected) {
      emitLog('尚未连接服务器，无法发送聊天：' + message, 'warn');
      return false;
    }
    try {
      bot.chat(message);
      emitLog('我：' + message, 'chat');
      return true;
    } catch (err) {
      emitLog('发送聊天失败：' + errText(err), 'warn');
      return false;
    }
  }

  /**
   * 切换行为
   * @param {'survive'|'follow'|'idle'} next
   * @param {string} [nextFollowTarget] 可选：同时更新 follow 目标（调用方如 IPC 会这样用）
   */
  function setBehavior(next, nextFollowTarget) {
    const value = String(next || '').trim();
    if (!BEHAVIORS.includes(value)) {
      emitLog('未知行为「' + value + '」，可选：' + BEHAVIORS.join(' / '), 'warn');
      return false;
    }
    let targetChanged = false;
    if (nextFollowTarget !== undefined && nextFollowTarget !== null) {
      const name = String(nextFollowTarget).trim();
      if (name !== followTarget) { followTarget = name; targetChanged = true; }
    }
    if (value === behavior && !targetChanged) return true;
    behavior = value;
    // 立刻中断当前动作：停止寻路/挖掘/合成窗口，让新行为尽快接管
    try { if (bot && bot.pathfinder) bot.pathfinder.setGoal(null); } catch (_) { /* ignore */ }
    try { if (bot && bot.clearControlStates) bot.clearControlStates(); } catch (_) { /* ignore */ }
    try { if (bot && bot.stopDigging) bot.stopDigging(); } catch (_) { /* ignore */ }
    closeCraftWindow();
    resetMovement();
    lastPickupAt = 0;
    if (value === 'follow' && !followTarget) {
      emitLog('已切换到跟随行为，但没有指定 followTarget，将跟随最近的玩家', 'warn');
    }
    emitLog('切换行为：' + (BEHAVIOR_NAMES[value] || value) +
      (value === 'follow' && followTarget ? '（目标：' + followTarget + '）' : ''), 'info');
    setAction('切换行为：' + (BEHAVIOR_NAMES[value] || value));
    emitState(true);
    return true;
  }

  /** 获取内部 mineflayer 实例（调试/扩展用，可能为 null） */
  function getRawBot() { return bot; }

  return { start, stop, chat, setBehavior, status, getRawBot };
}

module.exports = {
  mineflayerVersionFile,
  protocolVersionFile,
  rawServerPing,
  __lastEnsureError: () => __lastEnsureError,
  ensureVersionData,
  hasVersionData,
  loadProtocolMap,
  createAIPlayer,
  checkDependencies,
  DEFAULT_USERNAME,
  BEHAVIORS,
  MAX_RECONNECT
};
