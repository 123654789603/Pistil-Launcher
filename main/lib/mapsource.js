'use strict';
/* 全球地图源：GitHub 地图仓库检索 + 在启动器内下载安装（不跳转任何页面） */
const fs = require('fs');
const path = require('path');
const https = require('https');
const paths = require('./paths');
const util = require('./util');
const net = require('./net');
const instances = require('./instances');
const store = require('./store');
const { log } = require('./bus');
const { unzip, listEntries } = require('./zip');

const API = 'https://api.github.com';
const UA = 'ObsidianLauncher/1.0 (worlds)';

let cache = { search: {}, releases: {} };

function ghJson(url) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      timeout: 15000,
      headers: { 'user-agent': UA, accept: 'application/vnd.github+json' }
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) return resolve({ error: res.statusCode, message: res.statusCode === 403 ? 'GitHub 接口限流（每小时 60 次），稍后再试' : 'GitHub 返回 ' + res.statusCode });
        try { resolve({ data: JSON.parse(text) }); } catch (_) { resolve({ error: 500, message: 'GitHub 返回格式异常' }); }
      });
    });
    req.on('error', (err) => resolve({ error: 'net', message: '连接 GitHub 失败：' + err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ error: 'net', message: '连接 GitHub 超时' }); });
  });
}

/** 取仓库最新发布里的世界包（.zip / .mcworld），优先 zip */
async function releaseWorlds(repo) {
  const hit = cache.releases[repo];
  if (hit && Date.now() - hit.at < 3600 * 1000) return hit.assets;
  const r = await ghJson(`${API}/repos/${repo}/releases?per_page=10`);
  const assets = [];
  if (!r.error && Array.isArray(r.data)) {
    for (const rel of r.data) {
      for (const a of rel.assets || []) {
        if (!/\.(zip|mcworld)$/i.test(a.name)) continue;
        // 明显不是世界包的资产跳过
        if (/resource|datapack|plugin|mod[-_]?jar|setup|installer|source/i.test(a.name)) continue;
        assets.push({ name: a.name, url: a.browser_download_url, size: a.size, tag: rel.tag_name, at: rel.published_at });
      }
      if (assets.length) break;
    }
  }
  cache.releases[repo] = { at: Date.now(), assets };
  return assets;
}

/** 搜索地图仓库：GitHub 仓库检索 + 解析发布包 */
async function search({ query = '', page = 1 } = {}) {
  const q = String(query || '').trim();
  const ghQuery = q
    ? `${q} minecraft map in:name,description`
    : 'topic:minecraft-map';
  const url = `${API}/search/repositories?q=${encodeURIComponent(ghQuery)}&sort=stars&order=desc&per_page=20&page=${Math.max(1, page)}`;
  const key = url;
  if (cache.search[key] && Date.now() - cache.search[key].at < 10 * 60 * 1000) {
    return { ...cache.search[key].payload, cached: true };
  }
  const r = await ghJson(url);
  if (r.error) throw new Error(r.message || 'GitHub 搜索失败');
  const repos = (r.data.items || []).filter((it) => !it.fork);
  const items = [];
  // 并发 4 个仓库查发布包
  for (let i = 0; i < repos.length; i += 4) {
    const group = repos.slice(i, i + 4);
    const assetsArr = await Promise.all(group.map((repo) => releaseWorlds(repo.full_name).catch(() => [])));
    group.forEach((repo, idx) => {
      const assets = assetsArr[idx] || [];
      if (!assets.length) return;
      const best = assets.slice().sort((a, b) => (a.size || 0) - (b.size || 0))[0];
      items.push({
        repo: repo.full_name,
        name: repo.name,
        title: (repo.description || repo.full_name).split('\n')[0].slice(0, 90),
        desc: (repo.description || '').slice(0, 160),
        stars: repo.stargazers_count,
        avatar: repo.owner && repo.owner.avatar_url,
        html: repo.html_url,
        asset: best,
        assets: assets.slice(0, 4)
      });
    });
  }
  const payload = { items, total: r.data.total_count || items.length, page: Math.max(1, page), query: q };
  cache.search[key] = { at: Date.now(), payload };
  return payload;
}

/** 找到解压目录里包含 level.dat 的世界目录（最多两层） */
function findWorldRoot(root) {
  const isWorld = (dir) => {
    try { return fs.existsSync(path.join(dir, 'level.dat')); } catch (_) { return false; }
  };
  if (isWorld(root)) return root;
  const depth1 = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (depth1.length === 1 && isWorld(path.join(root, depth1[0].name))) return path.join(root, depth1[0].name);
  for (const d of depth1) {
    const dir = path.join(root, d.name);
    let sub = [];
    try { sub = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch (_) { continue; }
    if (sub.length === 1 && isWorld(path.join(dir, sub[0].name))) return path.join(dir, sub[0].name);
    if (isWorld(dir)) return dir;
  }
  return null;
}

/** 下载 / 解包世界并安装到当前版本存档 */
async function installFromUrl(url, name, versionId) {
  const u = String(url || '').trim();
  const id = versionId || store.get().selectedVersion;
  if (!id) throw new Error('请先在启动页选择一个版本');
  const savesDir = util.ensureDir(path.join(instances.dirFor(id), 'saves'));
  const tmpDir = util.ensureDir(path.join(paths.dirs.cache(), 'maps', util.uid(6)));
  const zipFile = path.join(tmpDir, 'world.zip');
  let bundledFile = '';
  if (u.startsWith('bundled:')) {
    bundledFile = path.join(__dirname, '..', '..', 'assets', 'maps', u.slice(8));
    if (!fs.existsSync(bundledFile)) throw new Error('内置地图包缺失：' + u.slice(8));
    fs.copyFileSync(bundledFile, zipFile);
  } else {
    if (!/^https?:\/\//i.test(u)) throw new Error('需要 http(s) 直链');
    log('maps', `开始下载地图包：${name || u}`, 'info');
    await net.downloadFile(zipFile, { url: u, source: 'official', timeout: 0 });
  }
  try {
    const entries = listEntries(zipFile);
    const hasLevel = entries.some((e) => /(^|\/)level\.dat$/i.test(e.name || e));
    if (!hasLevel) throw new Error('这个压缩包里没有 world 存档（缺少 level.dat），可能不是地图包');
    const extractDir = path.join(tmpDir, 'x');
    util.ensureDir(extractDir);
    await unzip(zipFile, extractDir);
    const root = findWorldRoot(extractDir);
    if (!root) throw new Error('压缩包里没找到存档目录');
    const base = util.safeName(String(name || '').trim() || path.basename(u.split('?')[0], '.zip')) || '地图';
    let folder = base;
    let n = 1;
    while (fs.existsSync(path.join(savesDir, folder))) { n++; folder = `${base} #${n}`; }
    fs.cpSync(root, path.join(savesDir, folder), { recursive: true });
    log('maps', `地图已安装：${folder}`, 'ok');
    return { folder, dir: savesDir, versionId: id };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { search, installFromUrl, releaseWorlds };
