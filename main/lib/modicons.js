'use strict';
/* 模组图标提取：从 jar 里取 icon.png / pack.png / logo.png，缓存到本地 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const util = require('./util');
const paths = require('./paths');
const { readFileFromZip } = require('./zip');

const CANDIDATES = ['icon.png', 'pack.png', 'logo.png', 'icon.jpg', 'logo.jpg', 'icon.webp'];
let index = null;

function dir() { return util.ensureDir(path.join(paths.dirs.cache(), 'modicons')); }
function indexFile() { return path.join(dir(), 'index.json'); }

function loadIndex() {
  if (index) return index;
  index = util.readJson(indexFile(), {}) || {};
  return index;
}

function saveIndex() {
  try { util.writeJson(indexFile(), index || {}); } catch (_) { /* ignore */ }
}

function keyOf(file) {
  try {
    const st = fs.statSync(file);
    return crypto.createHash('sha1').update(file + '|' + st.size + '|' + Math.floor(st.mtimeMs)).digest('hex').slice(0, 20);
  } catch (_) {
    return '';
  }
}

function fileUrl(file) {
  return 'file:///' + file.replace(/\\/g, '/') + '?t=' + Math.floor(fs.statSync(file).mtimeMs);
}

/** 取单个 jar 的图标（返回 file:// URL 或 ''），带持久化缓存 */
function getIcon(jarPath) {
  if (!jarPath || !/\.jar$/i.test(jarPath)) return '';
  const key = keyOf(jarPath);
  if (!key) return '';
  const idx = loadIndex();
  const cached = idx[key];
  if (cached) {
    try {
      if (fs.existsSync(cached)) return fileUrl(cached);
    } catch (_) { /* ignore */ }
    delete idx[key];
  }
  let buf = null;
  for (const name of CANDIDATES) {
    try {
      buf = readFileFromZip(jarPath, name);
      if (buf && buf.length > 120) break;
      buf = null;
    } catch (_) { buf = null; }
  }
  if (!buf) {
    idx[key] = '';
    return '';
  }
  const ext = buf[0] === 0x89 ? '.png' : (buf.slice(8, 12).toString('ascii') === 'WEBP' ? '.webp' : '.jpg');
  const file = path.join(dir(), key + ext);
  try {
    fs.writeFileSync(file, buf);
    idx[key] = file;
    return fileUrl(file);
  } catch (_) {
    return '';
  }
}

/** 批量取图标：传 jar 文件名数组 */
function batch(versionDir, names) {
  const modsDir = path.join(versionDir, 'mods');
  const out = {};
  for (const name of names || []) {
    const file = path.join(modsDir, util.safeName(name));
    out[name] = getIcon(file);
  }
  // 每批落盘一次，避免频繁写
  saveIndex();
  return out;
}

/** 从 jar 里读出 mod id（fabric.mod.json / mods.toml / neoforge.mods.toml / mcmod.info） */
function modIdFromJar(jarPath) {
  try {
    let buf = readFileFromZip(jarPath, 'fabric.mod.json');
    if (buf && buf.length) {
      const json = JSON.parse(buf.toString('utf8'));
      if (json.id) return String(json.id);
    }
    for (const tomlName of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
      buf = readFileFromZip(jarPath, tomlName);
      if (buf && buf.length) {
        const text = buf.toString('utf8');
        const m = text.match(/^\s*modId\s*=\s*"([^"]+)"/m) || text.match(/^\s*modId\s*=\s*'([^']+)'/m);
        if (m) return m[1];
      }
    }
    buf = readFileFromZip(jarPath, 'mcmod.info');
    if (buf && buf.length) {
      const text = buf.toString('utf8').replace(/^\uFEFF/, '');
      try {
        const json = JSON.parse(text);
        const first = Array.isArray(json) ? json[0] : (json.modListInfo || [])[0];
        if (first && first.modid) return String(first.modid);
      } catch (_) { /* 非标准 JSON，忽略 */ }
    }
  } catch (_) { /* ignore */ }
  return '';
}

/* ---------------- Modrinth 在线图标（按 mod id 批量查，带 30 天缓存） ---------------- */
let projectCache = null;

function projectCacheFile() { return path.join(dir(), 'projects.json'); }

function loadProjects() {
  if (projectCache) return projectCache;
  projectCache = util.readJson(projectCacheFile(), {}) || {};
  return projectCache;
}

function saveProjects() {
  try { util.writeJson(projectCacheFile(), projectCache || {}); } catch (_) { /* ignore */ }
}

function httpsJson(url) {
  const https = require('https');
  return new Promise((resolve) => {
    const req = https.get(url, {
      timeout: 12000,
      headers: { 'user-agent': 'ObsidianLauncher/1.0 (mod icons)', accept: 'application/json' }
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) return resolve(null);
        try { resolve(JSON.parse(text)); } catch (_) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/**
 * 批量补齐图标：本地 jar 里没有的，按 mod id 去 Modrinth 查项目图标
 * @returns {Promise<Record<string,string>>} 文件名 → file:// 或 https 图标
 */
async function batchOnline(versionDir, names, remoteOnly = false) {
  const modsDir = path.join(versionDir, 'mods');
  const out = {};
  const ids = [];
  const idOf = {};
  for (const name of names || []) {
    const file = path.join(modsDir, util.safeName(name));
    const local = remoteOnly ? '' : getIcon(file);
    if (local) { out[name] = local; continue; }
    const id = modIdFromJar(file);
    if (id) { ids.push(id); idOf[name] = id; }
    else out[name] = '';
  }
  saveIndex();
  if (!ids.length) return out;

  const cache = loadProjects();
  const now = Date.now();
  const TTL = 30 * 24 * 3600 * 1000;
  const missing = [];
  for (const id of ids) {
    const hit = cache[id];
    if (hit && (hit.at || 0) > 0 && now - hit.at < TTL) continue;
    missing.push(id);
  }
  // Modrinth 的批量 ids 接口不可用（返回 400），逐个 slug 查，并发 4、带缓存
  const variants = (id) => [...new Set([id, id.toLowerCase(), id.replace(/_/g, '-').toLowerCase()])].filter(Boolean);
  async function lookup(id) {
    for (const slug of variants(id)) {
      const p = await httpsJson('https://api.modrinth.com/v2/project/' + encodeURIComponent(slug));
      if (p && p.icon_url) {
        const entry = { icon: p.icon_url, title: p.title || '', at: now };
        cache[id] = entry;
        cache[id.toLowerCase()] = entry;
        return true;
      }
    }
    // slug 猜不到时用搜索，但只接受名字/别名真的对得上的结果（避免贴错图标）
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const key = norm(id);
    if (key.length >= 4) {
      const data = await httpsJson('https://api.modrinth.com/v2/search?limit=3&facets=' + encodeURIComponent('[["project_type:mod"]]') + '&query=' + encodeURIComponent(id));
      for (const hit of (data && data.hits) || []) {
        const slugN = norm(hit.slug);
        const titleN = norm(hit.title);
        if ((slugN && (slugN.includes(key) || key.includes(slugN))) || (titleN && (titleN.includes(key) || key.includes(titleN)))) {
          const entry = { icon: hit.icon_url || '', title: hit.title || '', at: now };
          cache[id] = entry;
          cache[id.toLowerCase()] = entry;
          return !!entry.icon;
        }
      }
    }
    cache[id] = { icon: '', title: '', at: now };
    return false;
  }
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(missing.slice(i, i + 4).map((id) => lookup(id).catch(() => false)));
  }
  saveProjects();

  for (const [name, id] of Object.entries(idOf)) {
    const hit = cache[id] || cache[id.toLowerCase()] || cache[id.replace(/_/g, '-').toLowerCase()];
    out[name] = hit && hit.icon ? hit.icon : '';
  }
  return out;
}

module.exports = { getIcon, batch, batchOnline, modIdFromJar, dir };
