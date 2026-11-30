'use strict';
/**
 * 中文资源站整合
 * - BBSMC：https://api.bbsmc.net/v2 （Modrinth 兼容 API，光影/资源包/模组/整合包/数据包）
 * - MC百科：https://www.mcmod.cn （中文百科目录，抓取列表做本地索引，页面/下载走原站）
 *
 * BBSMC 文件 CDN 有 JS 防护：先用隐藏窗口跑一次挑战，再用同一 session 下载。
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const paths = require('./paths');
const util = require('./util');
const net = require('./net');
const { log } = require('./bus');

const BBSMC_API = 'https://api.bbsmc.net/v2';
const MCMOD = 'https://www.mcmod.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function cacheDir(...parts) {
  const dir = paths.at('cache', 'zhsites', ...parts);
  util.ensureDir(dir);
  return dir;
}

/* ---------------- 基础 http ---------------- */
function fetchText(url, { timeout = 25000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout,
      headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9', ...headers }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        fetchText(new URL(res.headers.location, url).toString(), { timeout, headers }).then(resolve, reject);
        return;
      }
      const bufs = [];
      res.on('data', (c) => bufs.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(bufs).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

async function apiJson(url, { timeout = 25000 } = {}) {
  const r = await fetchText(url, { timeout, headers: { accept: 'application/json' } });
  if (r.status !== 200) throw new Error('BBSMC HTTP ' + r.status);
  return JSON.parse(r.body);
}

/* ---------------- BBSMC：搜索 / 版本 / 安装 ---------------- */
const TYPE_MAP = { shader: 'shader', mod: 'mod', resourcepack: 'resourcepack', modpack: 'modpack', datapack: 'datapack' };

function normHit(h) {
  return {
    id: h.project_id,
    slug: h.slug,
    title: h.title,
    description: h.description,
    author: h.author,
    type: h.project_type,
    categories: h.categories || [],
    downloads: h.downloads,
    follows: h.follows,
    icon: h.icon_url,
    updated: h.date_modified,
    source: 'bbsmc'
  };
}

async function bbsmcSearch({ query = '', type = 'shader', gameVersion = '', loader = '', sort = 'downloads', limit = 100, offset = 0 } = {}) {
  const pt = TYPE_MAP[type] || 'shader';
  const facets = [[`project_type:${pt}`]];
  if (gameVersion) facets.push([`versions:${gameVersion}`]);
  if (loader && (pt === 'mod' || pt === 'modpack' || pt === 'shader')) facets.push([`categories:${loader}`]);
  const url = `${BBSMC_API}/search?` + new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    index: sort,
    limit: String(limit),
    offset: String(offset)
  });
  const data = await apiJson(url);
  return { total: data.total_hits || 0, hits: (data.hits || []).map(normHit), source: 'bbsmc' };
}

async function bbsmcProject(id) {
  const data = await apiJson(`${BBSMC_API}/project/${encodeURIComponent(id)}`);
  return {
    id: data.id, slug: data.slug, title: data.title, description: data.description,
    categories: data.categories || [], loaders: data.loaders || [], gameVersions: data.game_versions || [],
    downloads: data.downloads, follows: data.followers, icon: data.icon_url,
    type: data.project_type, source: 'bbsmc'
  };
}

async function bbsmcVersions(id, { gameVersion = '', loader = '' } = {}) {
  const params = new URLSearchParams();
  if (gameVersion) params.set('game_versions', JSON.stringify([gameVersion]));
  if (loader) params.set('loaders', JSON.stringify([loader]));
  const url = `${BBSMC_API}/project/${encodeURIComponent(id)}/version` + (params.toString() ? '?' + params.toString() : '');
  const list = await apiJson(url);
  return (Array.isArray(list) ? list : []).map((v) => ({
    id: v.id,
    version_number: v.version_number,
    name: v.name,
    gameVersions: v.game_versions || [],
    loaders: v.loaders || [],
    date: v.date_published,
    downloads: v.downloads,
    files: (v.files || []).map((f) => ({ url: f.url, filename: f.filename, size: f.size, sha1: f.hashes && f.hashes.sha1, primary: !!f.primary }))
  }));
}

/** 用 Electron 隐藏窗口过 CDN 的 JS 防护，再让 Chromium 直接下载（最稳） */
async function sessionFetchToFile(url, dest, { timeout = 120000, onChunk } = {}) {
  const { BrowserWindow, session } = require('electron');
  const ses = session.defaultSession;
  const win = new BrowserWindow({ show: false, width: 480, height: 320, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  try {
    // 1) 先访问站点根，拿到 guard cookie
    await win.loadURL('https://cdn.bbsmc.net/', { timeout: 20000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    // 2) 让 Chromium 下载（带 cookie，自动过防护）
    const tmp = dest + '.part';
    let finished = false;
    const donePromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (!finished) { finished = true; reject(new Error('下载超时（CDN 防护未通过）')); } }, timeout);
      ses.once('will-download', (event, item) => {
        try { item.setSavePath(tmp); } catch (_) { /* ignore */ }
        item.on('updated', (e, state) => {
          if (onChunk && state === 'progressing') { try { onChunk({ received: item.getReceivedBytes(), total: item.getTotalBytes() }); } catch (_) { /* ignore */ } }
        });
        item.on('done', (e, state) => {
          finished = true;
          clearTimeout(timer);
          if (state === 'completed') resolve({ size: item.getReceivedBytes() });
          else reject(new Error('下载失败：' + state));
        });
      });
    });
    win.webContents.downloadURL(url);
    await donePromise;
    const size = fs.statSync(tmp).size;
    if (size < 1024) throw new Error('下载内容异常（可能被防护页拦截）');
    fs.renameSync(tmp, dest);
    return { size };
  } finally {
    try { win.destroy(); } catch (_) { /* ignore */ }
  }
}

const DIR_OF_KIND = { shader: 'shaderpacks', resourcepack: 'resourcepacks', mod: 'mods', datapack: 'datapacks' };

async function bbsmcInstall({ projectId, versionId, kind = 'shader', targetVersion, slug = '' } = {}) {
  const argSlug = slug;
  const tasks = require('./tasks');
  const instances = require('./instances');
  const store = require('./store');
  const version = targetVersion || store.get().selectedVersion;
  if (!version) throw new Error('请先选择一个游戏版本');
  const sub = DIR_OF_KIND[kind] || 'shaderpacks';
  const dir = instances.subdir(version, sub);
  util.ensureDir(dir);
  const task = tasks.createTask({ title: '安装 BBSMC ' + (kind === 'shader' ? '光影' : kind) });
  try {
    task.update({ percent: 5, detail: '读取版本信息…' });
    let ver = null;
    if (versionId) {
      ver = (await bbsmcVersions(projectId, {}))?.find((x) => x.id === versionId) || null;
      if (!ver) {
        const one = await apiJson(`${BBSMC_API}/version/${encodeURIComponent(versionId)}`).catch(() => null);
        if (one) ver = { id: one.id, version_number: one.version_number, files: (one.files || []).map((f) => ({ url: f.url, filename: f.filename, size: f.size, sha1: f.hashes && f.hashes.sha1 })) };
      }
    } else {
      const list = await bbsmcVersions(projectId, {});
      ver = list[0] || null;
    }
    if (!ver || !ver.files || !ver.files.length) throw new Error('该资源没有可下载文件');
    const file = ver.files.find((f) => f.primary) || ver.files[0];
    const dest = path.join(dir, util.safeName(file.filename));
    task.update({ percent: 10, detail: '优先尝试 Modrinth 同源文件…' });
    if (argSlug) {
      try {
        const modrinth = require('./modrinth');
        const proj = await modrinth.getProject(argSlug);
        await modrinth.install({ projectId: proj.id, kind, targetVersion: version, skipDedupe: true });
        task.done({ detail: '已通过 Modrinth 源安装：' + proj.title });
        return { ok: true, file: '', filename: proj.title + '（Modrinth 源）', viaModrinth: true };
      } catch (_) { /* 继续走 BBSMC 下载 */ }
    }
    task.update({ percent: 15, detail: '下载 ' + file.filename + '…' });
    let ok = false;
    try {
      await net.downloadFile(dest, { url: file.url, sha1: file.sha1, size: file.size, source: 'official', timeout: 0, onChunk: ({ received, total }) => task.update({ percent: 15 + Math.min(80, total ? (received / total) * 80 : 40), detail: '下载 ' + file.filename + ' · ' + util.formatBytes(received) }) });
      ok = true;
    } catch (e) {
      log('bbsmc', '直连失败（' + (e.message || e) + '），改用浏览器会话下载', 'warn');
    }
    if (!ok) {
      task.update({ percent: 25, detail: 'BBSMC CDN 有防护，尝试改用 Modrinth 同源文件…' });
      let altOk = false;
      try {
        const modrinth = require('./modrinth');
        const proj = await modrinth.getProject(argSlug || projectId);
        await modrinth.install({ projectId: proj.id, kind: kind === 'shader' ? 'shader' : kind, targetVersion: version, gameVersion: '', loader: '', skipDedupe: true });
        altOk = true;
        log('bbsmc', '已改用 Modrinth 源安装：' + proj.title, 'ok');
        task.done({ detail: '已通过 Modrinth 源安装：' + proj.title });
        return { ok: true, file: '', filename: proj.title + '（Modrinth 源）', viaModrinth: true };
      } catch (_) { altOk = false; }
      if (!altOk) {
        throw new Error('BBSMC 文件 CDN 有防护，无法直接下载；点「打开网页」去站点下载，或改用同名 Modrinth 项目安装');
      }
    }
    task.done({ detail: '安装完成：' + file.filename });
    return { ok: true, file: dest, filename: file.filename };
  } catch (err) {
    if (task.cancelled) { task.fail(new Error('已取消')); throw new Error('已取消'); }
    task.fail(err);
    throw err;
  }
}

/* ---------------- BBSMC 图标（Modrinth 兜底） ---------------- */
function iconCacheFile() { return path.join(cacheDir('bbsmc'), 'icons.json'); }
function readIconCache() {
  try { return util.readJson(iconCacheFile(), null) || {}; } catch (_) { return {}; }
}
function writeIconCache(data) {
  try { util.writeJson(iconCacheFile(), data); } catch (_) { /* ignore */ }
}

/** 给一批 BBSMC slug 找图标：优先缓存，其次 Modrinth 同 slug 项目图标 */
/** 给一批 BBSMC 项目找图标：缓存 → Modrinth 同 slug → Modrinth 标题搜索 */
async function bbsmcIcons(items = []) {
  const cache = readIconCache();
  const out = {};
  const miss = [];
  for (const raw of Array.isArray(items) ? items.slice(0, 60) : []) {
    const it = typeof raw === 'string' ? { slug: raw, title: '' } : (raw || {});
    const slug = String(it.slug || '').trim();
    if (!slug) continue;
    if (cache[slug]) { out[slug] = cache[slug]; continue; }
    miss.push({ slug, title: String(it.title || '') });
  }
  const norm = (s) => String(s || '').toLowerCase().replace(/^\[[^\]]*\]\s*/, '').replace(/[^a-z0-9]/g, '');
  let idx = 0;
  const workers = Array.from({ length: Math.min(4, miss.length) }, async () => {
    while (idx < miss.length) {
      const { slug, title } = miss[idx++];
      const fetchJsonRetry = async (url) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          try { return await apiJson(url); }
          catch (e) {
            if (/HTTP 429/.test(String(e.message))) { await new Promise((r) => setTimeout(r, 1200 * (attempt + 1))); continue; }
            throw e;
          }
        }
        return null;
      };
      try {
        const data = await fetchJsonRetry('https://api.modrinth.com/v2/project/' + encodeURIComponent(slug));
        if (data && data.icon_url) { out[slug] = data.icon_url; cache[slug] = data.icon_url; continue; }
      } catch (_) { /* 尝试标题搜索 */ }
      if (!title) { cache[slug] = ''; continue; }
      try {
        const cleaned = title.replace(/^\[[^\]]*\]\s*/, '').trim();
        const sr = await fetchJsonRetry('https://api.modrinth.com/v2/search?' + new URLSearchParams({ query: cleaned, limit: '5', index: 'relevance' }));
        const key = norm(cleaned);
        const hit = (sr.hits || []).find((h) => {
          const t2 = norm(h.title);
          if (!t2) return false;
          if (t2 === key || t2.includes(key) || key.includes(t2)) return true;
          // 首词匹配（如 iterationT / Complementary）
          const first = key.slice(0, Math.max(4, Math.min(8, key.length)));
          return first && (t2.includes(first) || norm(h.slug || '').includes(first));
        });
        if (hit && hit.icon_url) { out[slug] = hit.icon_url; cache[slug] = hit.icon_url; continue; }
      } catch (_) { /* ignore */ }
      cache[slug] = '';
    }
  });
  await Promise.all(workers);
  writeIconCache(cache);
  return { icons: out };
}

/* ---------------- MC百科：详情页解析 + 直接下载 ---------------- */
function decodeMcmodLink(href) {
  try {
    const b64 = String(href).split('/target/')[1] || '';
    const raw = Buffer.from(b64, 'base64').toString('utf8');
    const m = raw.match(/https?:\/\/[^\s"'\\\u0000-\u001f]+/);
    return m ? m[0] : '';
  } catch (_) { return ''; }
}

function hostOf(url) {
  try { return new URL(url).host.toLowerCase(); } catch (_) { return ''; }
}

/** 解析 MC百科条目详情：标题 / 英文名 / 封面 / 外链（含真实下载地址） */
async function mcmodDetail(url) {
  const r = await fetchText(url, { timeout: 20000, headers: { referer: MCMOD } });
  const html = r.body;
  const titleM = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || html.match(/<title>([^<]+)<\/title>/);
  const enM = html.match(/<p class="ename">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
  const coverM = html.match(/<img[^>]+src="(\/\/i\.mcmod\.cn[^"]+)"/);
  const links = [];
  for (const m of html.matchAll(/<a[^>]+href="(\/\/link\.mcmod\.cn\/target\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const tip = (m[0].match(/data-original-title="([^"]+)"/) || [])[1] || '';
    const real = decodeMcmodLink(m[1]);
    if (real) links.push({ tip: tip.slice(0, 80), url: real, host: hostOf(real) });
  }
  // 正文里的直链文件
  for (const m of html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+\.(?:jar|zip)(?:\?[^"]*)?)"[^>]*>/gi)) {
    links.push({ tip: '直接文件', url: m[1], host: hostOf(m[1]) });
  }
  // 去重
  const seen = new Set();
  const unique = [];
  for (const l of links) { if (seen.has(l.url)) continue; seen.add(l.url); unique.push(l); }
  return {
    title: stripTags(titleM ? titleM[1] : '').replace(/\s*-\s*MC百科[\s\S]*$/, '').trim(),
    en: stripTags(enM ? enM[1] : ''),
    cover: coverM ? (coverM[1].startsWith('//') ? 'https:' + coverM[1] : coverM[1]) : '',
    links: unique
  };
}

function pickModrinth(links) {
  for (const l of links || []) {
    const m = String(l.url).match(/modrinth\.com\/(mod|shader|resourcepack|modpack|datapack)\/([A-Za-z0-9\-_]+)/i);
    if (m) return { type: m[1].toLowerCase(), slug: m[2] };
  }
  return null;
}

const MC_KIND_DIR = { mods: 'mods', shaders: 'shaderpacks', resourcepacks: 'resourcepacks' };
const MC_KIND_TYPE = { mods: 'mod', shaders: 'shader', resourcepacks: 'resourcepack', modpacks: 'modpack' };

/**
 * 直接下载并安装 MC百科条目：
 * 1) 有 Modrinth 外链 → 直接用 Modrinth 项目下载安装（直连，最快）
 * 2) 有直链文件 → 直接下载到对应目录
 * 3) 只有 CurseForge → 按名字在 Modrinth 智能匹配后安装
 * 4) 都没有 → 返回可用外链让界面展示（不跳转）
 */
async function mcmodInstall({ url, kind = 'mods', targetVersion, gameVersion = '', loader = '' } = {}) {
  const modrinth = require('./modrinth');
  const store = require('./store');
  const instances = require('./instances');
  const net = require('./net');
  const util = require('./util');
  const tasks = require('./tasks');
  const version = targetVersion || store.get().selectedVersion;
  const detail = await mcmodDetail(url);
  const type = MC_KIND_TYPE[kind] || 'mod';
  const failedLinks = () => (detail.links || []).map((l) => ({
    tip: l.tip || l.host,
    url: l.url,
    host: l.host,
    pan: /pan\.baidu\.com|pan\.lanzou|lanzou\.com|123pan\.com|aliyundrive|quark\.cn|weiyun/i.test(l.host)
  }));

  const mr = pickModrinth(detail.links);
  if (mr) {
    if (mr.type === 'modpack' || type === 'modpack') {
      const res = await modrinth.installPack({ projectId: mr.slug });
      return { via: 'modrinth', title: res.title || detail.title, message: '整合包已安装：' + (res.title || mr.slug) };
    }
    const installKind = { mod: 'mod', shader: 'shader', resourcepack: 'resourcepack', datapack: 'datapack' }[mr.type] || 'mod';
    const res = await modrinth.install({ projectId: mr.slug, kind: installKind, targetVersion: version, gameVersion, loader, autoVersion: true });
    return { via: 'modrinth', title: detail.title, message: '已安装：' + (res.filename || detail.title) };
  }

  // 直链文件
  const direct = (detail.links || []).find((l) => /\.(jar|zip)(\?|$)/i.test(l.url) && !/pan\.baidu|lanzou|123pan|aliyundrive|quark|weiyun/i.test(l.host));
  if (direct) {
    const task = tasks.createTask({ title: '从 MC百科直链下载' });
    try {
      const filename = decodeURIComponent((direct.url.split('?')[0].split('/').pop()) || 'mcmod-file');
      if (type === 'modpack') {
        const tmp = require('path').join(require('os').tmpdir(), 'mcmod-' + Date.now() + '-' + util.safeName(filename));
        task.update({ percent: 10, detail: '下载整合包：' + filename });
        await net.downloadFile(tmp, { url: direct.url, source: 'official', timeout: 0, onChunk: ({ received, total }) => task.update({ percent: 10 + Math.min(80, total ? (received / total) * 80 : 40), detail: '下载整合包 · ' + util.formatBytes(received) }) });
        const res = await modrinth.importLocalPack(tmp, { title: detail.title });
        task.done({ detail: '整合包安装完成' });
        try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
        return { via: 'direct', title: detail.title, message: '整合包已安装：' + (res.title || detail.title) };
      }
      const dir = instances.subdir(version, MC_KIND_DIR[kind] || 'mods');
      const dest = require('path').join(dir, util.safeName(filename));
      task.update({ percent: 10, detail: '下载：' + filename });
      await net.downloadFile(dest, { url: direct.url, source: 'official', timeout: 0, onChunk: ({ received, total }) => task.update({ percent: 10 + Math.min(80, total ? (received / total) * 80 : 40), detail: '下载 · ' + util.formatBytes(received) }) });
      const zipcheck = require('./zipcheck');
      if (!zipcheck.isZipValid(dest)) { try { fs.rmSync(dest, { force: true }); } catch (_) { /* ignore */ } throw new Error('下载到的文件损坏，已删除'); }
      task.done({ detail: '安装完成' });
      return { via: 'direct', title: detail.title, message: '已安装：' + filename };
    } catch (err) {
      task.fail(err);
      throw Object.assign(err, { links: failedLinks() });
    }
  }

  // CurseForge 链接：按名字在 Modrinth 智能匹配
  const cf = (detail.links || []).find((l) => /curseforge\.com/i.test(l.host));
  if (cf) {
    const q = String(detail.en || detail.title || '').replace(/^\[[^\]]*\]\s*/, '').trim();
    if (q) {
      try {
        const sr = await modrinth.search({ query: q, type, gameVersion, loader, sort: 'relevance', limit: 5, offset: 0 });
        const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
        const key = norm(q);
        const hit = (sr.hits || []).find((h) => { const k = norm(h.title); return k && (k.includes(key) || key.includes(k)); });
        if (hit) {
          if (type === 'modpack') {
            const res = await modrinth.installPack({ projectId: hit.slug || hit.id });
            return { via: 'modrinth-match', title: hit.title, message: '已通过 Modrinth 匹配安装整合包：' + hit.title };
          }
          const res = await modrinth.install({ projectId: hit.slug || hit.id, kind: type, targetVersion: version, gameVersion, loader, autoVersion: true });
          return { via: 'modrinth-match', title: hit.title, message: '已通过 Modrinth 匹配安装：' + hit.title };
        }
      } catch (_) { /* 继续 */ }
    }
  }

  // 最后兜底：按名称在 Modrinth 匹配（有些条目没挂外链，但项目其实在 Modrinth 上）
  try {
    const q = String(detail.en || detail.title || '').replace(/^\[[^\]]*\]\s*/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    if (q) {
      const sr = await modrinth.search({ query: q, type, gameVersion, loader, sort: 'relevance', limit: 5, offset: 0 });
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
      const key = norm(q);
      const hit = (sr.hits || []).find((h) => { const k = norm(h.title); return k && (k.includes(key) || key.includes(k)); });
      if (hit) {
        if (type === 'modpack') {
          const res = await modrinth.installPack({ projectId: hit.slug || hit.id });
          return { via: 'modrinth-match', title: hit.title, message: '已通过 Modrinth 匹配安装整合包：' + hit.title };
        }
        const res = await modrinth.install({ projectId: hit.slug || hit.id, kind: type, targetVersion: version, gameVersion, loader, autoVersion: true });
        return { via: 'modrinth-match', title: hit.title, message: '已通过 Modrinth 匹配安装：' + hit.title };
      }
    }
  } catch (_) { /* ignore */ }

  const panOnly = failedLinks().filter((l) => l.pan).length > 0;
  throw Object.assign(new Error(panOnly
    ? '该条目在 MC百科只提供网盘下载（百度网盘/蓝奏云等），启动器无法自动从网盘下载；已列出链接，可手动打开获取'
    : '这个条目没有可自动下载的直链，已列出可用外链'), { links: failedLinks() });
}

/* ---------------- MC百科：列表抓取 + 本地索引 ---------------- */
const MCMOD_SECTIONS = {
  mods: { page: '/modlist.html', label: '模组' },
  modpacks: { page: '/modpack.html', label: '整合包' },
  shaders: { page: '/shaderlist.html', label: '光影' }
};

function stripTags(s) {
  return String(s || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}

function parseMcmodList(html) {
  const items = [];
  const blocks = html.split(/<div class="modlist-block">/).slice(1);
  for (const raw of blocks) {
    const hrefM = raw.match(/<a href="\/(class|modpack|shader)\/(\d+)\.html"/);
    if (!hrefM) continue;
    const url = `${MCMOD}/${hrefM[1]}/${hrefM[2]}.html`;
    const titleM = raw.match(/<div class="title">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
    const coverM = raw.match(/<img[^>]+src="([^"]+)"/);
    const introM = raw.match(/<span>([\s\S]*?)<\/span>/);
    const enM = raw.match(/<p class="ename">[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
    const cats = [...raw.matchAll(/<a[^>]+class="[^"]*(?:category|mcmod)[^"]*"[^>]*>([^<]{1,12})<\/a>/g)].map((m) => stripTags(m[1]));
    items.push({
      title: stripTags(titleM ? titleM[1] : ''),
      en: stripTags(enM ? enM[1] : ''),
      url,
      id: hrefM[2],
      kind: hrefM[1] === 'class' ? 'mods' : hrefM[1] === 'modpack' ? 'modpacks' : 'shaders',
      cover: coverM ? (coverM[1].startsWith('//') ? 'https:' + coverM[1] : coverM[1]) : '',
      desc: stripTags(introM ? introM[1] : '').slice(0, 160),
      categories: cats.slice(0, 4),
      source: 'mcmod'
    });
  }
  return items;
}

function mcmodIndexFile(section) { return path.join(cacheDir('mcmod'), section + '.json'); }

function readMcmodIndex(section) {
  try { return util.readJson(mcmodIndexFile(section), null) || { items: [], pages: 0, total: 0, updated: 0 }; } catch (_) { return { items: [], pages: 0, total: 0, updated: 0 }; }
}

function writeMcmodIndex(section, data) {
  try { util.writeJson(mcmodIndexFile(section), data); } catch (_) { /* ignore */ }
}

async function mcmodCrawl({ section = 'mods', pages = 30, startPage = 1, onProgress } = {}) {
  const conf = MCMOD_SECTIONS[section];
  if (!conf) throw new Error('未知分区：' + section);
  const index = readMcmodIndex(section);
  const byUrl = new Map(index.items.map((it) => [it.url, it]));
  let page = Math.max(1, startPage || (index.pages || 0) + 1);
  const endPage = page + pages - 1;
  let done = 0;
  let consecutiveEmpty = 0;
  let totalHint = 0;
  for (; page <= endPage; page++) {
    let html = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetchText(`${MCMOD}${conf.page}?sort=hot&page=${page}`, { timeout: 20000, headers: { referer: MCMOD + conf.page } });
        html = r.body;
        if (/modlist-block|modpack-block|shader-block/.test(html)) break;
      } catch (e) { /* retry */ }
      await new Promise((r2) => setTimeout(r2, 400 * (attempt + 1)));
    }
    const tm = html.match(/(?:当前\s*(\d+)\s*\/\s*(\d+)\s*页[，,]\s*共计\s*([\d,]+)\s*条)/);
    if (tm) totalHint = Number(tm[3].replace(/,/g, '')) || totalHint;
    const items = parseMcmodList(html);
    if (!items.length) { consecutiveEmpty++; if (consecutiveEmpty >= 3) break; continue; }
    consecutiveEmpty = 0;
    for (const it of items) byUrl.set(it.url, it);
    done++;
    index.pages = page;
    if (onProgress) onProgress({ page, endPage, items: byUrl.size });
    if (done % 10 === 0) { index.items = [...byUrl.values()]; index.updated = Date.now(); writeMcmodIndex(section, index); }
  }
  index.items = [...byUrl.values()];
  index.total = totalHint || index.total || 0;
  index.updated = Date.now();
  writeMcmodIndex(section, index);
  log('mcmod', `抓取完成：${section} 第 ${startPage}-${index.pages} 页，索引 ${index.items.length} 条`, 'ok');
  return { section, pages: index.pages, items: index.items.length, total: index.total || 0 };
}

function mcmodList({ section = 'mods', query = '', offset = 0, limit = 100 } = {}) {
  const index = readMcmodIndex(section);
  const q = String(query || '').toLowerCase().trim();
  let items = index.items || [];
  if (q) items = items.filter((it) => (it.title || '').toLowerCase().includes(q) || (it.desc || '').toLowerCase().includes(q));
  return { total: index.total || items.length, shown: items.length, pages: index.pages, updated: index.updated, hits: items.slice(offset, offset + limit), source: 'mcmod' };
}

function mcmodSections() { return Object.entries(MCMOD_SECTIONS).map(([id, c]) => ({ id, label: c.label })); }

module.exports = {
  bbsmcSearch, bbsmcProject, bbsmcVersions, bbsmcInstall, bbsmcIcons, mcmodDetail, mcmodInstall,
  mcmodCrawl, mcmodList, mcmodSections
};
