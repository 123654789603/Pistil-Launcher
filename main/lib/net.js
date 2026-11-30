'use strict';
/* 网络层：镜像映射 / 超时重试 / 文件下载与校验 / 并发批量下载 */
const fs = require('fs');
const path = require('path');
const { ensureDir, sha1File } = require('./util');

/* 下载临时文件放缓存目录，避免残留在 mods 目录被 Forge 扫描导致启动崩溃 */
let DL_TMP = null;
function dlTmpDir() {
  if (!DL_TMP) {
    try { DL_TMP = require('./paths').at('cache', 'tmp'); } catch (_) { DL_TMP = path.join(require('os').tmpdir(), 'obsidian-downloads'); }
    ensureDir(DL_TMP);
  }
  return DL_TMP;
}
function dlCacheDir() {
  try {
    const dir = require('./paths').at('cache', 'downloads');
    ensureDir(dir);
    return dir;
  } catch (_) { return ''; }
}

/** 已下载文件的本地缓存：命中则直接本地复制，秒完成 */
function dlCacheTry(file, sha1) {
  if (!sha1) return false;
  const dir = dlCacheDir();
  if (!dir) return false;
  const src = path.join(dir, String(sha1).toLowerCase());
  try {
    if (!fs.existsSync(src)) return false;
    const st = fs.statSync(src);
    if (st.size <= 0) return false;
    ensureDir(path.dirname(file));
    try {
      fs.hardlinkSync(src, file); // 同盘硬链接：零拷贝
    } catch (_) {
      fs.copyFileSync(src, file);
    }
    return true;
  } catch (_) { return false; }
}

/** 下载成功后写入缓存（同盘硬链接，失败则复制） */
function dlCachePurge(sha1) {
  if (!sha1) return;
  const dir = dlCacheDir();
  if (!dir) return;
  try { fs.rmSync(path.join(dir, String(sha1).toLowerCase()), { force: true }); } catch (_) { /* ignore */ }
}

function dlCacheStore(file, sha1) {
  if (!sha1) return;
  const dir = dlCacheDir();
  if (!dir) return;
  const dst = path.join(dir, String(sha1).toLowerCase());
  try {
    if (fs.existsSync(dst)) return;
    try { fs.linkSync(file, dst); } catch (_) { fs.copyFileSync(file, dst); }
  } catch (_) { /* ignore */ }
}

/** 缓存目录过大时按最旧文件清理（上限 3GB） */
function dlCachePrune(limitBytes = 3 * 1024 * 1024 * 1024) {
  const dir = dlCacheDir();
  if (!dir) return;
  try {
    const files = fs.readdirSync(dir).map((n) => {
      const full = path.join(dir, n);
      try { const st = fs.statSync(full); return { full, size: st.size, mtime: st.mtimeMs }; } catch (_) { return null; }
    }).filter(Boolean);
    let total = files.reduce((s, x) => s + x.size, 0);
    if (total <= limitBytes) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= limitBytes * 0.8) break;
      try { fs.rmSync(f.full, { force: true }); total -= f.size; } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
}

const localIndex = new Map(); // sha1 -> 本地路径
let localScanAt = 0;
let localScanning = false;

/** 收集可能包含模组的目录（各版本 mods、根 mods） */
function candidateModDirs() {
  const out = [];
  try {
    const store = require('./store');
    const paths = require('./paths');
    const cfg = (store && store.get) ? store.get() : {};
    const roots = [paths.minecraftDir(cfg), cfg.gameDir].filter(Boolean);
    for (const root of roots) {
      out.push(root, path.join(root, 'mods'));
      try {
        for (const v of fs.readdirSync(path.join(root, 'versions'))) out.push(path.join(root, 'versions', v, 'mods'));
      } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
  return [...new Set(out)];
}

function scanLocalIndex() {
  if (localScanning) return;
  if (Date.now() - localScanAt < 30000) return;
  localScanning = true;
  localScanAt = Date.now();
  setImmediate(() => {
    try {
      const crypto = require('crypto');
      let count = 0;
      for (const dir of candidateModDirs()) {
        let files = [];
        try { files = fs.readdirSync(dir); } catch (_) { continue; }
        for (const n of files) {
          if (!/\.jar$/i.test(n)) continue;
          const full = path.join(dir, n);
          try {
            const st = fs.statSync(full);
            if (!st.isFile() || st.size < 1024) continue;
            const h = crypto.createHash('sha1');
            const fd = fs.openSync(full, 'r');
            const buf = Buffer.alloc(1024 * 1024);
            let pos = 0, len = 0;
            do {
              len = fs.readSync(fd, buf, 0, buf.length, pos);
              if (len > 0) h.update(buf.subarray(0, len));
              pos += len;
            } while (len > 0);
            fs.closeSync(fd);
            localIndex.set(h.digest('hex'), full);
            count++;
            if (count > 6000) break;
          } catch (_) { /* ignore */ }
        }
        if (count > 6000) break;
      }
      try { require('./bus').log('download', '本地复用索引：' + count + ' 个 jar'); } catch (_) { /* ignore */ }
    } finally { localScanning = false; }
  });
}

/** 查找本地是否已有相同 sha1 的文件；命中则复制/硬链接到目标 */
function tryLocalReuse(file, sha1, size) {
  const key = String(sha1).toLowerCase();
  const hit = localIndex.get(key);
  if (hit) {
    try {
      if (size && fs.statSync(hit).size !== size) return false;
      ensureDir(path.dirname(file));
      try { fs.linkSync(hit, file); } catch (_) { fs.copyFileSync(hit, file); }
      dlCacheStore(file, sha1);
      return true;
    } catch (_) { /* ignore */ }
  }
  // 没有索引则后台建索引，本次先走网络
  scanLocalIndex();
  return false;
}

function dlTmpPath(file, tag) {
  return path.join(dlTmpDir(), path.basename(file) + '.' + tag + '.' + process.pid + '.' + Date.now() + '.part');
}
/** 把临时文件放到最终位置（跨盘先复制再替换） */
function placeFile(tmp, file) {
  ensureDir(path.dirname(file));
  try { fs.renameSync(tmp, file); return; } catch (_) { /* EXDEV 等跨盘情况 */ }
  const mid = file + '.obsidian-part';
  fs.copyFileSync(tmp, mid);
  fs.renameSync(mid, file);
  try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
}

const UA = 'ObsidianLauncher/1.0.0 (Minecraft dual-edition launcher; +https://example.invalid)';

/* 急速下载：keep-alive 连接池，避免高并发分段下载时每个 Range 都重新 TLS 握手 */
const httpsAgent = new (require('https').Agent)({ keepAlive: true, maxSockets: 1024, maxFreeSockets: 256, scheduling: 'fifo' });
const httpAgent = new (require('http').Agent)({ keepAlive: true, maxSockets: 1024, maxFreeSockets: 256 });

/* 国内镜像映射（BMCLAPI），失败自动回退官方源 */
const MIRROR_MAP = [
  ['https://piston-meta.mojang.com', 'https://bmclapi2.bangbang93.com'],
  ['https://piston-data.mojang.com', 'https://bmclapi2.bangbang93.com'],
  ['https://launchermeta.mojang.com', 'https://bmclapi2.bangbang93.com'],
  ['https://launcher.mojang.com', 'https://bmclapi2.bangbang93.com'],
  ['https://resources.download.minecraft.net', 'https://bmclapi2.bangbang93.com/assets'],
  ['https://libraries.minecraft.net', 'https://bmclapi2.bangbang93.com/libraries'],
  ['https://maven.minecraftforge.net', 'https://bmclapi2.bangbang93.com/maven'],
  ['https://files.minecraftforge.net/maven', 'https://bmclapi2.bangbang93.com/maven'],
  ['https://maven.neoforged.net/releases', 'https://bmclapi2.bangbang93.com/maven'],
  ['https://maven.fabricmc.net', 'https://bmclapi2.bangbang93.com/maven'],
  ['https://meta.fabricmc.net', 'https://bmclapi2.bangbang93.com/fabric-meta'],
  ['https://meta.quiltmc.org', 'https://bmclapi2.bangbang93.com/quilt-meta']
];

function mirrorUrl(url) {
  for (const [from, to] of MIRROR_MAP) {
    if (url.startsWith(from)) return to + url.slice(from.length);
  }
  return url;
}

function candidates(url, source) {
  const official = url;
  const mirrored = mirrorUrl(url);
  if (source === 'official') return [official];
  if (mirrored === official) return [official];
  return [mirrored, official];
}

async function fetchBuffer(url, { timeout = 25000, headers = {}, signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, 'accept-encoding': 'identity', ...headers },
      signal: ctrl.signal,
      redirect: 'follow'
    });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status} @ ${url}`);
      err.status = res.status;
      throw err;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, headers: res.headers, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

/** 取 JSON：先镜像后官方，全部失败才抛错 */
async function getJson(url, { source = 'mirror', timeout = 25000, retries = 1, signal } = {}) {
  let lastErr = null;
  for (const target of candidates(url, source)) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const { buf } = await fetchBuffer(target, { timeout });
        return JSON.parse(buf.toString('utf8'));
      } catch (err) {
        lastErr = err;
        if (err.status === 404) break; // 404 不重试，换源
      }
    }
  }
  throw lastErr || new Error('请求失败：' + url);
}

async function getText(url, opts = {}) {
  const { buf } = await fetchBuffer(url, opts);
  return buf.toString('utf8');
}

/** 进度节流：避免大文件下载时每块都发 IPC */
function throttleProgress(onChunk) {
  if (!onChunk) return () => {};
  let lastAt = 0;
  let lastPct = -1;
  return (p) => {
    const now = Date.now();
    const pct = p.total ? Math.floor((p.received / p.total) * 100) : -1;
    if (now - lastAt < 150 && pct === lastPct) return;
    lastAt = now;
    lastPct = pct;
    try { onChunk(p); } catch (_) { /* ignore */ }
  };
}

/**
 * 分段并发下载（HTTP Range）：单连接被限速时能快 3~8 倍
 * @returns {Promise<{skipped:false,size:number,url:string}|null>} null 表示不支持，退回单连接
 */
let activeParallel = 0;        // 正在走分段下载的文件数
let activeSegments = 0;        // 当前所有分段下载占用的连接数
const MAX_SEGMENTS = 2048;     // 全局连接预算（急速模式）
const MAX_PARALLEL_FILES = 16; // 同时走分段下载的文件数上限

/** 单次 Range 请求（独立 HTTP/1.1 连接），返回响应流 */
function rangeGet(target, start, end, signal) {
  return new Promise((resolve, reject) => {
    const lib = target.startsWith('https:') ? require('https') : require('http');
    const ac = new AbortController();
    if (signal) signal.addEventListener('abort', () => { try { ac.abort(); } catch (_) { /* ignore */ } }, { once: true });
    const req = lib.get(target, {
      timeout: 30000,
      agent: target.startsWith('https:') ? httpsAgent : httpAgent,
      headers: {
        'user-agent': UA,
        'accept-encoding': 'identity',
        range: 'bytes=' + start + '-' + end
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, target).toString();
        rangeGet(next, start, end, signal).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 206 && res.statusCode !== 200) {
        res.resume();
        reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode }));
        return;
      }
      resolve(res);
    });
    req.on('error', (e) => reject(Object.assign(new Error('连接失败：' + e.message), { cause: e })));
    req.on('timeout', () => { req.destroy(new Error('连接超时')); });
    if (ac.signal.aborted) { try { req.destroy(new Error('已取消')); } catch (_) { /* ignore */ } }
  });
}

/**
 * 分段并发下载（HTTP Range）：Modrinth CDN 单连接被限速，多连接可快 5~20 倍
 * @returns {Promise<{skipped:false,size:number,url:string}|null>} null 表示不支持，退回单连接
 */
async function rangedDownload(target, file, { sha1, size = 0, onChunk, signal, timeout = 0 } = {}) {
  const PARALLEL_MIN = 32 * 1024;
  const MIN_WORKERS = 24;          // 起步连接数
  const MAX_WORKERS = 512;         // 自适应上限
  const CHUNK = 96 * 1024;         // 每个任务块
  if (activeParallel >= MAX_PARALLEL_FILES) return null;
  activeParallel++;
  const ctrl = new AbortController();
  const abortAll = () => { try { ctrl.abort(); } catch (_) { /* ignore */ } };
  if (signal) signal.addEventListener('abort', abortAll, { once: true });
  const timer = timeout ? setTimeout(abortAll, timeout) : null;
  let fd = -1;
  let tmpPath = '';
  let usedSegments = 0;
  let governor = null;
  try {
    // 1) 探测总大小
    const probe = await rangeGet(target, 0, 0, ctrl.signal);
    const acceptRanges = /bytes/i.test(probe.headers['accept-ranges'] || '');
    const cr = probe.headers['content-range'];
    const total = cr ? Number(String(cr).split('/')[1]) || 0 : Number(probe.headers['content-length'] || size || 0);
    try { probe.destroy(); } catch (_) { /* ignore */ }
    if (!acceptRanges || !total || total < PARALLEL_MIN) return null;

    // 2) 任务队列（按字节区间）
    const startAt = Date.now();
    const queue = [];
    for (let s = 0; s < total; s += CHUNK) queue.push({ start: s, end: Math.min(total - 1, s + CHUNK - 1) });
    tmpPath = dlTmpPath(file, 'ranged');
    fd = fs.openSync(tmpPath, 'w');
    const onProgress = throttleProgress(onChunk);
    let received = 0;
    let speedSample = 0;
    let lastSampleAt = Date.now();
    let workersSpawned = 0;
    let running = 0;
    let stopped = false;
    let fatal = null;
    let failCount = 0;
    let lastDataAt = Date.now();
    onProgress({ received: 0, total });

    const downloadRange = (startByte, endByte) => new Promise((resolve, reject) => {
      rangeGet(target, startByte, endByte, ctrl.signal).then((res) => {
        res.on('data', (chunk) => {
          const pos = startByte + (res.bytesRead || 0);
          try { fs.writeSync(fd, chunk, 0, chunk.length, pos); } catch (e) { res.destroy(e); return; }
          res.bytesRead = (res.bytesRead || 0) + chunk.length;
          received += chunk.length;
          lastDataAt = Date.now();
          onProgress({ received, total });
        });
        res.on('end', () => {
          const got = res.bytesRead || 0;
          const need = endByte - startByte + 1;
          if (got !== need) { reject(new Error('分段不完整')); return; }
          resolve();
        });
        res.on('error', reject);
      }).catch(reject);
    });

    const worker = async () => {
      while (!stopped && !fatal) {
        const job = queue.shift();
        if (!job) return;
        running++;
        try {
          await downloadRange(job.start, job.end);
        } catch (e) {
          if (ctrl.signal.aborted) { fatal = Object.assign(new Error('已取消'), { cancelled: true }); return; }
          job.fail = (job.fail || 0) + 1;
          if (job.fail <= 3) { queue.push(job); } // 单个分段失败：重排队重试
          else { failCount++; if (failCount > 40) fatal = new Error('分段失败过多：' + (e.message || '')); }
        } finally { running--; }
      }
    };

    // 起步并发 + 自适应调速器
    const initial = Math.min(MAX_WORKERS, Math.max(MIN_WORKERS, Math.min(256, Math.ceil(total / (256 * 1024)))));
    const spawn = () => {
      const n = Math.max(0, Math.min(initial + MAX_WORKERS * 0, MAX_WORKERS) - workersSpawned);
      void n;
    };
    const spawnWorkers = (count) => {
      for (let i = 0; i < count && workersSpawned < MAX_WORKERS; i++) { workersSpawned++; usedSegments++; void worker(); }
    };
    spawnWorkers(initial);
    governor = setInterval(() => {
      const now = Date.now();
      const inst = (received - speedSample) / Math.max(0.001, (now - lastSampleAt) / 1000); // B/s
      speedSample = received;
      lastSampleAt = now;
      if (ctrl.signal.aborted || !queue.length) return;
      // AI 调速：速度低就立刻加连接；速度高就保持
      if (inst < 400 * 1024) spawnWorkers(64);
      else if (inst < 1.2 * 1024 * 1024) spawnWorkers(24);
    }, 900);

    // 等待全部任务完成
    await new Promise((resolve, reject) => {
      const tick = () => {
        if (ctrl.signal.aborted) { reject(Object.assign(new Error('已取消'), { cancelled: true })); return; }
        if (fatal) { reject(fatal); return; }
        if (!queue.length && running === 0) { resolve(); return; }
        if (Date.now() - lastDataAt > 90 * 1000) { reject(new Error('下载停滞超过 90 秒')); return; }
        const elapsed = (Date.now() - startAt) / 1000;
        if (elapsed > 40 && received / elapsed < 25 * 1024) { reject(new Error('平均速度过低（' + Math.round(received / elapsed / 1024) + 'KB/s）')); return; }
        setTimeout(tick, 80);
      };
      tick();
    });
    stopped = true;
    if (governor) { clearInterval(governor); governor = null; }
    if (ctrl.signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
    try { fs.closeSync(fd); } catch (_) { /* ignore */ }
    fd = -1;
    const gotSize = fs.statSync(tmpPath).size;
    if (total && gotSize !== total) throw new Error('分段下载不完整（' + gotSize + '/' + total + '）');
    if (sha1) {
      const actual = await sha1File(tmpPath);
      if (actual && actual.toLowerCase() !== String(sha1).toLowerCase()) {
        try { fs.rmSync(tmpPath, { force: true }); } catch (_) { /* ignore */ }
        throw new Error('SHA1 校验失败');
      }
    }
    placeFile(tmpPath, file);
    dlCacheStore(file, sha1);
    return { skipped: false, size: gotSize, url: target, parallel: workersSpawned };
  } catch (err) {
    if (ctrl.signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
    try { if (fd >= 0) fs.closeSync(fd); } catch (_) { /* ignore */ }
    try { if (tmpPath) fs.rmSync(tmpPath, { force: true }); } catch (_) { /* ignore */ }
    return null;
  } finally {
    if (governor) clearInterval(governor);
    activeParallel = Math.max(0, activeParallel - 1);
    if (usedSegments) activeSegments = Math.max(0, activeSegments - usedSegments);
    if (timer) clearTimeout(timer);
  }
}

/**
 * 下载单个文件；已存在且校验通过则跳过
 * @returns {{skipped:boolean, size:number, url:string}}
 */
async function downloadFile(file, { url, sha1, size = 0, source = 'mirror', onChunk, timeout = 0, signal, noCache = false } = {}) {
  ensureDir(path.dirname(file));
  // 内容缓存命中：本地复制/硬链接，秒完成
  if (sha1 && !noCache) {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size === size) { /* 已存在交给下方逻辑 */ }
      else if (dlCacheTry(file, sha1)) { return { skipped: false, cached: true, size: fs.statSync(file).size, url }; }
      else if (tryLocalReuse(file, sha1, size)) { return { skipped: false, cached: true, size: fs.statSync(file).size, url }; }
    } catch (_) { /* ignore */ }
  }
  if (sha1) {
    const existing = await sha1File(file);
    if (existing && existing.toLowerCase() === String(sha1).toLowerCase()) {
      return { skipped: true, size: fs.statSync(file).size, url: url || '' };
    }
  } else if (fs.existsSync(file) && fs.statSync(file).size > 0 && (!size || fs.statSync(file).size === size)) {
    return { skipped: true, size: fs.statSync(file).size, url: url || '' };
  }
  if (!url) throw new Error('缺少下载地址：' + file);

  let lastErr = null;
  for (const target of candidates(url, source)) {
    if (signal && signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
    // 先尝试分段并发（大文件 + 服务器支持 Range 时能快数倍）
    const par = await rangedDownload(target, file, { sha1, size, onChunk, signal, timeout }).catch(() => null);
    if (par) return par;
    let attempt = 0;
    const maxAttempt = 2;
    while (attempt <= maxAttempt) {
      attempt++;
      const ctrl = new AbortController();
      const timer = timeout ? setTimeout(() => ctrl.abort(), timeout) : null;
      // 连接阶段也必须超时，否则不可达的下载源会一直挂着（timeout=0 时默认 45 秒）
      const connectTimer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, timeout || 45000);
      if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
      const tmp = dlTmpPath(file, 'get');
      try {
        const res = await fetch(target, {
          headers: { 'user-agent': UA, 'accept-encoding': 'identity' },
          signal: ctrl.signal,
          redirect: 'follow'
        });
        clearTimeout(connectTimer);
        if (!res.ok) {
          const e = new Error(`HTTP ${res.status}`);
          e.status = res.status;
          throw e;
        }
        const total = Number(res.headers.get('content-length') || size || 0);
        const handle = fs.createWriteStream(tmp);
        const progress = throttleProgress(onChunk);
        let received = 0;
        const reader = res.body.getReader();
        const idle = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, 12000);
        const startedAt = Date.now();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          idle.refresh();
          received += value.length;
          handle.write(Buffer.from(value));
          progress({ received, total });
          // 低速看门狗：单连接被限速到 20KB/s 以下就尽快换源，避免几小时卡住
          const elapsed = (Date.now() - startedAt) / 1000;
          if (elapsed > 20 && received / elapsed < 20 * 1024) {
            try { ctrl.abort(); } catch (_) { /* ignore */ }
            throw Object.assign(new Error('单连接速度过低（' + Math.round(received / elapsed / 1024) + 'KB/s）'), { slow: true });
          }
        }
        clearTimeout(idle);
        await new Promise((resolve, reject) => {
          handle.end(() => resolve());
          handle.on('error', reject);
        });
        if (sha1) {
          const actual = await sha1File(tmp);
          if (actual && actual.toLowerCase() !== String(sha1).toLowerCase()) {
            try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
            throw new Error('SHA1 校验失败（镜像文件损坏）');
          }
        }
        placeFile(tmp, file);
        dlCacheStore(file, sha1);
        return { skipped: false, size: received, url: target };
      } catch (err) {
        lastErr = err;
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
        if (err.name === 'AbortError') {
          if (signal && signal.aborted) throw new Error('已取消');
          break;
        }
        await new Promise((r) => setTimeout(r, 250 * attempt));
      } finally {
        if (timer) clearTimeout(timer);
        clearTimeout(connectTimer);
      }
    }
  }
  throw new Error(`下载失败：${path.basename(file)} — ${lastErr ? lastErr.message : '未知错误'}`);
}

/**
 * 批量下载，带整体进度
 * @param {Array<{file,url,sha1,size}>} items
 */
async function downloadMany(items, { concurrency = 24, source = 'mirror', onProgress, signal, label = '下载文件' } = {}) {
  const totalBytes = items.reduce((s, i) => s + (i.size || 0), 0);
  let doneBytes = 0;
  let doneFiles = 0;
  const started = Date.now();
  const perFile = new Map();

  // 自动选源：用第一个文件的地址实测一次
  let effectiveSource = source;
  if (!source || source === 'auto') {
    effectiveSource = await autoSource(items.length ? items[0].url : '').catch(() => 'mirror');
  }

  const report = () => {
    if (!onProgress) return;
    const elapsed = Math.max(0.2, (Date.now() - started) / 1000);
    onProgress({
      label,
      files: doneFiles,
      totalFiles: items.length,
      bytes: doneBytes,
      totalBytes,
      percent: totalBytes ? Math.min(100, (doneBytes / totalBytes) * 100) : (doneFiles / Math.max(1, items.length)) * 100,
      speed: doneBytes / elapsed
    });
  };

  report();
  const queue = items.slice();
  const failed = [];
  const { pool } = require('./util');

  let lastBytesAt = Date.now();
  let lastBytesSeen = 0;
  const stallTimer = setInterval(() => {
    if (doneBytes > lastBytesSeen) { lastBytesSeen = doneBytes; lastBytesAt = Date.now(); }
    if (signal && signal.aborted) { clearInterval(stallTimer); return; }
    if (Date.now() - lastBytesAt > 120 * 1000) {
      clearInterval(stallTimer);
      // 通过给所有排队任务抛错来结束：设置统一取消标记
      try { if (!signal) { /* noop */ } } catch (_) { /* ignore */ }
      batchStalled = true;
    }
  }, 3000);
  let batchStalled = false;

  await pool(queue, concurrency, async (item) => {
    if (signal && signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
    if (batchStalled) throw new Error('批量下载停滞，已中止');
    const { file } = item;
    let lastEmit = 0;
    try {
      const res = await downloadFile(file, {
        ...item,
        source: effectiveSource,
        signal,
        onChunk: ({ received }) => {
          perFile.set(file, received);
          doneBytes = [...perFile.values()].reduce((a, b) => a + b, 0);
          const now = Date.now();
          if (now - lastEmit > 180) { lastEmit = now; report(); }
        }
      });
      if (res.skipped) {
        doneBytes += res.size;
        perFile.set(file, res.size);
      } else {
        doneBytes += res.size - (perFile.get(file) || 0);
        perFile.set(file, res.size);
      }
      doneFiles++;
      report();
    } catch (err) {
      perFile.delete(file);
      failed.push({ ...item, error: err.message });
      report();
      throw err;
    }
  }, () => { /* 单个失败不中断整体 */ });

  clearInterval(stallTimer);
  if (signal && signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
  if (batchStalled) throw new Error('批量下载停滞超过 2 分钟，已中止（请检查网络后重试）');
  // 失败文件换一个源重试一轮
  if (failed.length && !signal) {
    const retrySource = effectiveSource === 'official' ? 'mirror' : 'official';
    const stillFailed = [];
    await pool(failed.slice(), 3, async (item) => {
      try {
        const res = await downloadFile(item.file, { url: item.url, sha1: item.sha1, size: item.size, source: retrySource });
        doneBytes += res.size;
        doneFiles++;
        report();
      } catch (err) {
        stillFailed.push({ ...item, error: err.message });
      }
    });
    return { errors: stillFailed, doneBytes, totalBytes, doneFiles, totalFiles: items.length };
  }

  return { errors: failed.map((f) => f.error), failed, doneBytes, totalBytes, doneFiles, totalFiles: items.length };
}

async function ping(url, timeout = 5000) {
  const t = Date.now();
  try {
    await fetchBuffer(url, { timeout });
    return { ok: true, ms: Date.now() - t };
  } catch (err) {
    return { ok: false, ms: Date.now() - t, error: err.message };
  }
}

/* ---------------- 自动选源：实测首字节时间后择优 ---------------- */
const sourceCache = new Map();

function probeTtfb(url, timeout = 6000) {
  const https = require('https');
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const done = (payload) => { if (!settled) { settled = true; resolve(payload); } };
    let req;
    try {
      req = https.get(url, { timeout, headers: { 'user-agent': UA, 'accept-encoding': 'identity' } }, (res) => {
        if (res.statusCode >= 400) { res.resume(); return done({ ok: false, ms: Date.now() - started, status: res.statusCode }); }
        res.once('data', () => {
          const ms = Date.now() - started;
          res.destroy();
          done({ ok: true, ms });
        });
        res.on('end', () => done({ ok: true, ms: Date.now() - started }));
      });
      req.on('timeout', () => { req.destroy(); done({ ok: false, ms: Date.now() - started, error: 'timeout' }); });
      req.on('error', (err) => done({ ok: false, ms: Date.now() - started, error: err.message }));
    } catch (err) {
      done({ ok: false, ms: 99999, error: err.message });
    }
  });
}

/** 实测吞吐：下载最多 maxBytes 或 maxMs，返回 bytes/ms */
function probeSpeed(url, { maxBytes = 1500000, maxMs = 6000 } = {}) {
  const https = require('https');
  return new Promise((resolve) => {
    const started = Date.now();
    let bytes = 0;
    let settled = false;
    let req = null;
    const done = () => {
      if (settled) return;
      settled = true;
      const ms = Date.now() - started;
      resolve({ ok: bytes > 0, bytes, ms, bps: bytes / Math.max(0.05, ms / 1000) });
    };
    const timer = setTimeout(() => { try { req && req.destroy(); } catch (_) { /* ignore */ } done(); }, maxMs);
    try {
      req = https.get(url, { timeout: maxMs, headers: { 'user-agent': UA, 'accept-encoding': 'identity' } }, (res) => {
        if (res.statusCode >= 400) { res.resume(); clearTimeout(timer); return done(); }
        res.on('data', (c) => {
          bytes += c.length;
          if (bytes >= maxBytes) { try { res.destroy(); } catch (_) { /* ignore */ } clearTimeout(timer); done(); }
        });
        res.on('end', () => { clearTimeout(timer); done(); });
        res.on('error', () => { clearTimeout(timer); done(); });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) { /* ignore */ } clearTimeout(timer); done(); });
      req.on('error', () => { clearTimeout(timer); done(); });
    } catch (_) {
      clearTimeout(timer);
      done();
    }
  });
}

/**
 * 根据样本 URL 实测「吞吐 + 首字节」择优，返回 'official' | 'mirror'
 * 结果按域名缓存 10 分钟
 */
async function autoSource(sampleUrl) {
  if (!sampleUrl) return 'mirror';
  let host = '';
  try { host = new URL(sampleUrl).host; } catch (_) { return 'mirror'; }
  const cached = sourceCache.get(host);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.source;
  const mirrored = mirrorUrl(sampleUrl);
  if (mirrored === sampleUrl) return 'official';
  const [official, mirror] = await Promise.all([probeSpeed(sampleUrl), probeSpeed(mirrored)]);
  let source = 'official';
  if (mirror.ok && (!official.ok || mirror.bps > official.bps * 1.15)) source = 'mirror';
  else if (!official.ok) source = 'mirror';
  sourceCache.set(host, { source, at: Date.now(), official, mirror });
  console.log(`[net] 选源 ${host} -> ${source}（官方 ${Math.round((official.bps || 0) / 1024)}KB/s · 镜像 ${Math.round((mirror.bps || 0) / 1024)}KB/s）`);
  return source;
}

module.exports = { dlCachePrune, dlCachePurge, dlCacheStore, dlCacheTry, UA, mirrorUrl, candidates, getJson, getText, fetchBuffer, downloadFile, downloadMany, ping, autoSource, probeTtfb, probeSpeed };

try { const _p = dlCachePrune(); if (_p && _p.then) void _p; } catch (_) { /* ignore */ }
