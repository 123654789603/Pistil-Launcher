'use strict';
/* 启动器插件：本地插件目录、安装 zip、启用/禁用、读取入口代码 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, dialog, shell } = require('electron');
const { unzip } = require('./zip');
const { getWindow } = require('./bus');

function rootDir() {
  const dir = path.join(app.getPath('userData'), 'plugins');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback = null) {
  try { return JSON.parse(String(fs.readFileSync(file, 'utf8')).replace(/^\uFEFF/, '')); } catch (_) { return fallback; }
}

function safeId(v) {
  return String(v || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 64);
}

function readManifest(dir) {
  const m = readJson(path.join(dir, 'plugin.json'), null) || readJson(path.join(dir, 'manifest.json'), null);
  if (!m) return null;
  const id = safeId(m.id || path.basename(dir));
  if (!id) return null;
  return {
    id,
    name: String(m.name || id).slice(0, 60),
    version: String(m.version || '1.0.0').slice(0, 24),
    author: String(m.author || '未知作者').slice(0, 40),
    description: String(m.description || '没有描述').slice(0, 300),
    main: String(m.main || 'index.js'),
    enabled: m.enabled !== false,
    dir,
    installedAt: Number(m.installedAt) || 0
  };
}

function list() {
  const root = rootDir();
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return { dir: root, plugins: [] }; }
  for (const d of dirs) {
    const info = readManifest(path.join(root, d.name));
    if (info) out.push(info);
  }
  out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.installedAt - a.installedAt);
  return { dir: root, plugins: out };
}

function writeEnabled(dir, enabled) {
  const file = path.join(dir, 'plugin.json');
  const alt = path.join(dir, 'manifest.json');
  const target = fs.existsSync(file) ? file : alt;
  const m = readJson(target, {}) || {};
  m.enabled = !!enabled;
  fs.writeFileSync(target, JSON.stringify(m, null, 2));
}

function setEnabled(id, enabled) {
  const hit = list().plugins.find((p) => p.id === id);
  if (!hit) throw new Error('插件不存在');
  writeEnabled(hit.dir, enabled);
  return { ok: true };
}

function remove(id) {
  const hit = list().plugins.find((p) => p.id === id);
  if (!hit) throw new Error('插件不存在');
  const root = path.resolve(rootDir());
  const dir = path.resolve(hit.dir);
  if (!dir.startsWith(root + path.sep)) throw new Error('插件路径非法');
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, removed: dir };
}

function code(id) {
  const hit = list().plugins.find((p) => p.id === id);
  if (!hit) throw new Error('插件不存在');
  const root = path.resolve(hit.dir);
  const file = path.resolve(root, hit.main);
  if (!file.startsWith(root + path.sep)) throw new Error('插件入口路径非法');
  if (!fs.existsSync(file)) throw new Error('插件入口不存在：' + hit.main);
  const stat = fs.statSync(file);
  if (stat.size > 512 * 1024) throw new Error('插件入口过大');
  return { id: hit.id, name: hit.name, code: fs.readFileSync(file, 'utf8') };
}

function findManifestDir(base, depth = 0) {
  if (depth > 3) return '';
  const direct = path.join(base, 'plugin.json');
  if (fs.existsSync(direct)) return base;
  const direct2 = path.join(base, 'manifest.json');
  if (fs.existsSync(direct2)) return base;
  let dirs = [];
  try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return ''; }
  for (const d of dirs) {
    const hit = findManifestDir(path.join(base, d.name), depth + 1);
    if (hit) return hit;
  }
  return '';
}

async function installArchive(file) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pistil-plugin-'));
  try {
    await unzip(file, tmp);
    const base = findManifestDir(tmp);
    if (!base) throw new Error('压缩包内没有 plugin.json / manifest.json');
    return installPrepared(base, path.basename(file, path.extname(file)));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

function installPrepared(base, fallbackName) {
  const manifest = readJson(path.join(base, 'plugin.json'), null) || readJson(path.join(base, 'manifest.json'), null);
  if (!manifest) throw new Error('插件目录没有 plugin.json / manifest.json');
  const id = safeId(manifest.id || manifest.name) || safeId(fallbackName);
  if (!id) throw new Error('插件 id 非法');
  const root = rootDir();
  const dest = path.join(root, id);
  if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(base, dest, { recursive: true });
  const finalManifest = readJson(path.join(dest, 'plugin.json'), null) || readJson(path.join(dest, 'manifest.json'), null) || {};
  finalManifest.id = id;
  finalManifest.installedAt = Date.now();
  if (finalManifest.enabled === undefined) finalManifest.enabled = true;
  const mf = fs.existsSync(path.join(dest, 'manifest.json')) && !fs.existsSync(path.join(dest, 'plugin.json')) ? 'manifest.json' : 'plugin.json';
  fs.writeFileSync(path.join(dest, mf), JSON.stringify(finalManifest, null, 2));
  return { ok: true, plugin: readManifest(dest) };
}

function httpsDownload(url, dest, redirects = 6) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error('重定向过多'));
    const req = https.get(url, { headers: { 'User-Agent': 'PistilLauncher/1.0', Accept: '*/*' }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return httpsDownload(next, dest, redirects - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('下载失败 HTTP ' + res.statusCode)); }
      const ws = fs.createWriteStream(dest);
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(dest)));
      ws.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

function githubCandidates(spec) {
  const m = String(spec).match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)/i);
  if (!m) return [];
  const repo = m[2].replace(/\.git$/i, '');
  return ['main', 'master'].map((b) => 'https://codeload.github.com/' + m[1] + '/' + repo + '/zip/refs/heads/' + b);
}

async function installSpec({ spec, source } = {}) {
  const raw = String(spec || '').trim();
  if (!raw) throw new Error('请输入插件包名、GitHub 地址或本地路径');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pistil-plugin-'));
  try {
    if (/^https?:\/\//i.test(raw)) {
      const zipFile = path.join(tmp, 'plugin.zip');
      if (/\.zip(\?|$)/i.test(raw)) {
        await httpsDownload(raw, zipFile);
      } else {
        const list = githubCandidates(raw);
        if (!list.length) throw new Error('只支持 GitHub 仓库地址或 zip 直链');
        let done = false;
        let lastErr = null;
        for (const url of list) {
          try { await httpsDownload(url, zipFile); done = true; break; } catch (err) { lastErr = err; }
        }
        if (!done) throw lastErr || new Error('GitHub 下载失败');
      }
      return await installArchive(zipFile);
    }
    const file = path.resolve(raw);
    if (!fs.existsSync(file)) throw new Error('路径不存在：' + raw);
    const st = fs.statSync(file);
    if (st.isDirectory()) return installPrepared(findManifestDir(file) || file, path.basename(file));
    if (/\.zip$/i.test(file)) return await installArchive(file);
    throw new Error('只支持 zip 压缩包或插件目录');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
}

async function install() {
  const res = await dialog.showOpenDialog(getWindow(), {
    title: '安装启动器插件',
    properties: ['openFile'],
    filters: [{ name: '启动器插件', extensions: ['zip'] }, { name: '所有文件', extensions: ['*'] }]
  });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  return installArchive(res.filePaths[0]);
}

function create({ id, name, description, code } = {}) {
  const pid = safeId(id || name);
  if (!pid) throw new Error('插件 id 非法');
  const body = String(code || '');
  if (!body.trim()) throw new Error('插件代码为空');
  if (body.length > 256 * 1024) throw new Error('插件代码过大');
  const root = rootDir();
  const dir = path.join(root, pid);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id: pid,
    name: String(name || pid).slice(0, 60),
    version: '1.0.0',
    author: 'AI 插件工坊',
    description: String(description || '由 AI 生成的插件').slice(0, 300),
    main: 'index.js',
    enabled: true,
    installedAt: Date.now()
  };
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, 'index.js'), body);
  return readManifest(dir);
}

function openDir() {
  shell.openPath(rootDir());
  return { ok: true, dir: rootDir() };
}

module.exports = { list, install, installSpec, installArchive, setEnabled, remove, code, openDir, rootDir, create };
