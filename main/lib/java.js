'use strict';
/* Java 检测 / 自动下载（Adoptium） / 版本匹配 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const net = require('./net');
const util = require('./util');
const paths = require('./paths');
const store = require('./store');
const { log, send } = require('./bus');
const { createTask } = require('./tasks');
const { unzip } = require('./zip');

const detectCache = new Map(); // exe -> {major, version, vendor, at}

const CANDIDATE_GLOBS = [
  () => process.env.JAVA_HOME,
  () => process.env.JDK_HOME,
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Java'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Eclipse Adoptium'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'BellSoft'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Zulu'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Amazon Corretto'),
  () => path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Semeru'),
  () => path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Eclipse Adoptium'),
  () => path.join(require('os').homedir(), '.jdks'),
  () => path.join(paths.root(), 'java'),
  () => path.join(paths.minecraftDir(store.get()), 'runtime')
];

function exeName(console = true) { return process.platform === 'win32' ? (console ? 'java.exe' : 'javaw.exe') : 'java'; }

function findExeIn(dir, depth = 4) {
  const results = [];
  const walk = (p, d) => {
    if (d < 0) return;
    let entries = [];
    try { entries = fs.readdirSync(p, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isFile() && (e.name === 'java.exe' || e.name === 'javaw.exe')) results.push(full);
      else if (e.isDirectory() && d > 0) walk(full, d - 1);
    }
  };
  walk(dir, depth);
  return results;
}

function runJavaVersion(exe) {
  const hit = detectCache.get(exe);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit;
  let out = null;
  try {
    const res = spawnSync(exe, ['-XshowSettings:properties', '-version'], { timeout: 8000, windowsHide: true, encoding: 'utf8' });
    out = (res.stderr || '') + (res.stdout || '');
  } catch (_) { out = ''; }
  const version = (out.match(/java\.version = ([^\s]+)/) || out.match(/version "([^"]+)"/) || [])[1] || '';
  const vendor = (out.match(/java\.vendor = ([^\r\n]+)/) || [])[1] || '';
  const home = (out.match(/java\.home = ([^\r\n]+)/) || [])[1] || '';
  let major = 0;
  if (version) {
    if (version.startsWith('1.')) major = Number(version.split('.')[1]) || 0;
    else major = Number(version.split('.')[0]) || 0;
  }
  const info = { exe, version, vendor: vendor.trim(), home: home.trim(), major: Number.isFinite(major) ? major : 0, at: Date.now() };
  detectCache.set(exe, info);
  return info;
}

function listInstalled() {
  const found = new Map();
  const addExe = (exe) => {
    if (!exe || !fs.existsSync(exe)) return;
    const real = path.resolve(exe);
    if (found.has(real)) return;
    const info = runJavaVersion(real);
    if (!info.major) return;
    const dir = path.dirname(real);
    found.set(real, {
      ...info,
      javaw: fs.existsSync(path.join(dir, exeName(false))) ? path.join(dir, exeName(false)) : real,
      name: path.basename(path.dirname(path.dirname(real))) || dir,
      source: 'system'
    });
  };

  // 1. 用户指定
  const manual = store.get().java.path;
  if (manual) {
    if (fs.existsSync(manual) && manual.toLowerCase().endsWith('.exe')) addExe(manual);
    else if (fs.existsSync(manual)) addExe(path.join(manual, 'bin', exeName(true)));
  }
  // 2. PATH
  const where = spawnSync('where', ['javaw.exe'], { timeout: 4000, windowsHide: true, encoding: 'utf8' });
  if (where && where.stdout) where.stdout.split(/\r?\n/).filter(Boolean).forEach(addExe);

  // 3. 常见目录
  for (const factory of CANDIDATE_GLOBS) {
    let base = '';
    try { base = factory() || ''; } catch (_) { base = ''; }
    if (!base || !fs.existsSync(base)) continue;
    try {
      const st = fs.statSync(base);
      if (st.isFile()) { addExe(base); continue; }
      if (path.basename(base).toLowerCase() === 'bin' && fs.existsSync(path.join(base, 'java.exe'))) {
        addExe(path.join(base, 'java.exe'));
        continue;
      }
      // 一层子目录 + 向下找 bin/java.exe
      for (const entry of fs.readdirSync(base, { withFileTypes: true }).slice(0, 40)) {
        if (!entry.isDirectory()) continue;
        const direct = path.join(base, entry.name, 'bin', 'java.exe');
        if (fs.existsSync(direct)) { addExe(direct); continue; }
        const nested = path.join(base, entry.name);
        const hits = findExeIn(nested, 2).filter((f) => f.toLowerCase().endsWith('java.exe'));
        if (hits[0]) addExe(hits[0]);
      }
    } catch (_) { /* ignore */ }
  }
  // 4. 启动器自动下载的
  const autoRoot = paths.dirs.java();
  try {
    for (const entry of fs.readdirSync(autoRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const exe = path.join(autoRoot, entry.name, 'bin', exeName(true));
      if (fs.existsSync(exe)) {
        addExe(exe);
        const rec = found.get(path.resolve(exe));
        if (rec) { rec.source = 'launcher'; rec.name = entry.name; }
      }
    }
  } catch (_) { /* ignore */ }

  const list = [...found.values()].sort((a, b) => b.major - a.major || a.name.localeCompare(b.name));
  return list;
}

function pickForMajor(major) {
  const list = listInstalled();
  if (!list.length) return null;
  const exact = list.find((j) => j.major === major);
  if (exact) return exact;
  const higher = list.find((j) => j.major > major && j.major <= major + 3);
  if (higher) return higher;
  const any = list.find((j) => j.major >= 8);
  return any || list[0];
}

/** 为某个 Java 主版本解析可用运行时：优先用户指定 -> 自动匹配 -> 手动列表首项 */
function resolveRuntime(major) {
  const cfg = store.get();
  if (cfg.java.mode === 'manual' && cfg.java.path) {
    const exe = cfg.java.path.toLowerCase().endsWith('.exe') ? cfg.java.path : path.join(cfg.java.path, 'bin', exeName(true));
    if (fs.existsSync(exe)) {
      const info = runJavaVersion(exe);
      return { ...info, javaw: fs.existsSync(path.join(path.dirname(exe), exeName(false))) ? path.join(path.dirname(exe), exeName(false)) : exe, manual: true };
    }
  }
  const picked = pickForMajor(major);
  return picked || null;
}

async function availableReleases() {
  const data = await net.getJson('https://api.adoptium.net/v3/info/available_releases', { source: 'official', timeout: 20000 }).catch(() => null);
  if (!data) return { majors: [8, 11, 17, 21, 25], latest: 21, fallback: true };
  const wanted = [8, 11, 17, 21, 25];
  const majors = wanted.filter((m) => (data.available_releases || []).includes(m) || (data.available_release_versions || []).includes(m));
  return { majors: majors.length ? majors : [8, 11, 17, 21], latest: data.most_recent_lts || 21, fallback: false };
}

/** 兜底下载：某些 CDN 对 fetch/undici 不友好，用 node https 直连（支持重定向） */
function httpsDownload(url, dest, onChunk, redirects = 5) {
  const https = require('https');
  const http = require('http');
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('http://') ? http : https;
    let req;
    try {
      req = mod.get(url, { timeout: 20000, headers: { 'user-agent': net.UA, 'accept-encoding': 'identity' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          return httpsDownload(next, dest, onChunk, redirects - 1).then(resolve, reject);
        }
        if (res.statusCode >= 400) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        const total = Number(res.headers['content-length'] || 0);
        let received = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', (c) => {
          received += c.length;
          out.write(c);
          if (onChunk) onChunk({ received, total });
        });
        res.on('end', () => out.end(() => resolve({ received, total })));
        res.on('error', reject);
        out.on('error', reject);
      });
      req.on('timeout', () => { req.destroy(); reject(new Error('连接超时')); });
      req.on('error', reject);
    } catch (err) {
      reject(err);
    }
  });
}

/** 收集可用的 Java 包下载地址：Adoptium 官方 -> 清华镜像 -> 微软 OpenJDK */
async function collectJavaPackages(major) {
  const out = [];
  const preferJre = major >= 11;
  try {
    const apiUrl = `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=x64&image_type=${preferJre ? 'jre' : 'jdk'}&os=windows&vendor=eclipse`;
    const assets = await net.getJson(apiUrl, { source: 'official', timeout: 20000 });
    const pkg = assets && assets[0] && assets[0].binary && assets[0].binary.package;
    if (pkg && pkg.link) out.push({ name: pkg.name, url: pkg.link, size: pkg.size, sha1: pkg.checksum, label: 'Adoptium 官方' });
  } catch (_) { /* 忽略，走镜像 */ }

  // 清华 TUNA 的 Adoptium 镜像（部分网络环境可用）
  for (const type of [preferJre ? 'jre' : 'jdk', 'jdk']) {
    try {
      const dir = `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${major}/${type}/x64/windows/`;
      const html = await net.getText(dir, { timeout: 12000 });
      const files = [...html.matchAll(/href="([^"?#]+\.zip)"/g)]
        .map((m) => m[1].replace(/^\.\//, ''))
        .filter((f) => !f.includes('/'));
      files.sort();
      if (files.length) {
        const file = files[files.length - 1];
        out.push({ name: file, url: dir + encodeURIComponent(file), label: '清华镜像' });
        break;
      }
    } catch (_) { /* 尝试下一个 */ }
  }

  // Azul Zulu（独立 CDN，通常不受 GitHub 影响）
  try {
    const api = `https://api.azul.com/metadata/v1/zulu/packages/?java_version=${major}&os=windows&arch=x64&archive_type=zip&java_package_type=jre&latest=true&release_status=ga&page_size=1`;
    const list = await net.getJson(api, { source: 'official', timeout: 15000 });
    const p = Array.isArray(list) && list[0];
    if (p && p.download_url) out.push({ name: p.name || `zulu-${major}-windows-x64.zip`, url: p.download_url, label: 'Azul Zulu' });
  } catch (_) { /* 忽略 */ }

  return out;
}

/** 快速探测一个下载地址能否出数据（并行探测选源用） */
function probeUrl(url, timeout = 12000, redirects = 5) {
  const https = require('https');
  return new Promise((resolve) => {
    const started = Date.now();
    let bytes = 0;
    let settled = false;
    const done = (note) => { if (!settled) { settled = true; resolve({ bytes, ms: Math.max(1, Date.now() - started), note, bps: bytes / Math.max(0.05, (Date.now() - started) / 1000) }); } };
    let req;
    try {
      req = https.get(url, { timeout, headers: { 'user-agent': net.UA, 'accept-encoding': 'identity' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
          res.resume();
          return probeUrl(new URL(res.headers.location, url).toString(), timeout, redirects - 1).then(resolve);
        }
        if (res.statusCode >= 400) { res.resume(); return done('http ' + res.statusCode); }
        res.on('data', (c) => { bytes += c.length; if (bytes >= 300000) { try { res.destroy(); } catch (_) { /* ignore */ } done('ok'); } });
        res.on('end', () => done('end'));
        res.on('error', () => done('err'));
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) { /* ignore */ } done('timeout'); });
      req.on('error', () => done('err'));
      setTimeout(() => { try { req.destroy(); } catch (_) { /* ignore */ } done('cap'); }, timeout + 500);
    } catch (_) { done('err'); }
  });
}

/** 解压后常见的「单层根目录」摊平，便于统一按 <dir>/bin/java.exe 识别 */
function flattenSingleDir(dir) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory());
    const files = entries.filter((e) => e.isFile());
    if (dirs.length !== 1 || files.length > 0) return dir;
    const inner = path.join(dir, dirs[0].name);
    if (!fs.existsSync(path.join(inner, 'bin'))) return dir;
    for (const e of fs.readdirSync(inner)) {
      fs.renameSync(path.join(inner, e), path.join(dir, e));
    }
    fs.rmSync(inner, { recursive: true, force: true });
    return dir;
  } catch (_) {
    return dir;
  }
}

/** 下载并安装指定主版本 JDK/JRE */
async function downloadMajor(major) {
  const task = createTask({ title: `下载 Java ${major}`, scope: 'java' });
  try {
    task.update({ percent: 1, detail: '查询可用下载源…' });
    const packages = await collectJavaPackages(major);
    if (!packages.length) throw new Error('没有找到可用的下载源（Adoptium / 清华 / Azul 均不可达）');

    task.update({ percent: 3, detail: `并行探测 ${packages.length} 个下载源…` });
    const probed = await Promise.all(packages.map(async (p) => ({ pkg: p, probe: await probeUrl(p.url) })));
    const usable = probed.filter((x) => x.probe.bytes > 0).sort((a, b) => b.probe.bps - a.probe.bps);
    if (!usable.length) {
      throw new Error('所有下载源均无法下载：' + probed.map((x) => `${x.pkg.label}(${x.probe.note})`).join('、'));
    }
    const picked = usable[0].pkg;
    log('java', `选用下载源 ${picked.label}（${Math.round(usable[0].probe.bps / 1024)} KB/s）`, 'info');

    const zipFile = path.join(paths.dirs.java(), 'downloads', `java-${major}-${util.uid(4)}.zip`);
    util.ensureDir(path.dirname(zipFile));
    task.update({ percent: 6, detail: `下载 ${picked.name}（${util.formatBytes(picked.size || 0)}）· ${picked.label}` });
    let lastEmit = 0;
    await httpsDownload(picked.url, zipFile + '.part', ({ received, total }) => {
      const now = Date.now();
      if (now - lastEmit < 250) return;
      lastEmit = now;
      task.update({
        percent: 6 + (received / Math.max(1, total || picked.size || 1)) * 78,
        detail: `${util.formatBytes(received)} / ${util.formatBytes(total || picked.size || 0)} · ${picked.label}`
      });
    });
    fs.renameSync(zipFile + '.part', zipFile);
    const got = fs.statSync(zipFile).size;
    if (picked.size && Math.abs(got - picked.size) > picked.size * 0.02) {
      log('java', `下载大小与预期不符（${got} vs ${picked.size}），继续尝试解压`, 'warn');
    }

    const name = `java-${major}-${String(picked.name).replace(/\.zip$/i, '').replace(/^OpenJDK\d+U?-?/, '').replace(/[^\w.-]/g, '_')}`.slice(0, 60);
    const dest = path.join(paths.dirs.java(), name);
    util.ensureDir(dest);
    task.update({ percent: 88, detail: '解压运行时…' });
    await unzip(zipFile, dest, { filter: (n) => !n.startsWith('__MACOSX') });
    flattenSingleDir(dest);
    let javaExe = path.join(dest, 'bin', exeName(true));
    if (!fs.existsSync(javaExe)) {
      const hits = findExeIn(dest, 3).filter((f) => f.endsWith('java.exe'));
      if (hits[0]) javaExe = hits[0];
    }
    if (!fs.existsSync(javaExe)) throw new Error('解压后未找到 java.exe');
    try { fs.unlinkSync(zipFile); } catch (_) { /* ignore */ }
    const info = runJavaVersion(javaExe);
    task.done({ detail: `Java ${info.version || major} 安装完成` });
    log('java', `已下载 Java ${major}（${picked.label}）-> ${javaExe}`, 'ok');
    send('java:changed', listInstalled());
    return { ok: true, exe: javaExe, info, source: picked.label };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

function status(major = 21) {
  const list = listInstalled();
  const runtime = resolveRuntime(major);
  return {
    installed: list,
    count: list.length,
    recommended: major,
    runtime: runtime ? { exe: runtime.exe, version: runtime.version, major: runtime.major, manual: !!runtime.manual } : null,
    manualPath: store.get().java.path || '',
    mode: store.get().java.mode
  };
}

function removeInstalled(exe) {
  const real = path.resolve(String(exe || ''));
  const autoRoot = path.resolve(paths.dirs.java());
  const dir = path.dirname(path.dirname(real));
  if (!fs.existsSync(real)) return { ok: true, removed: false, path: real };
  if (!dir.startsWith(autoRoot + path.sep)) throw new Error('只能删除启动器下载的 Java');
  if (/^java(w)?\.exe$/i.test(path.basename(real)) === false && process.platform === 'win32') throw new Error('不是有效的 Java 可执行文件');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { throw new Error('删除失败：' + err.message); }
  detectCache.delete(real);
  const cfg = store.get();
  if (cfg.java && cfg.java.path && path.resolve(cfg.java.path) === real) {
    store.patch({ java: { ...(cfg.java || {}), mode: 'auto', path: '' } });
  }
  return { ok: true, removed: true, path: dir };
}

module.exports = { exeName, listInstalled, removeInstalled, resolveRuntime, pickForMajor, availableReleases, downloadMajor, status, runJavaVersion, findExeIn };
