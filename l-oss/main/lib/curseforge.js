'use strict';
/* CurseForge 浏览/安装：通过 MCIM 公共镜像访问 CurseForge API，不需要 API Key。 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const instances = require('./instances');
const store = require('./store');

const BASE = 'https://mod.mcimirror.top/curseforge/v1';
const MIRROR = 'https://mod.mcimirror.top';
const GAME_ID = 432;
const CLASS_MOD = 6;
const searchCache = new Map();
const LOADERS = { 1: 'forge', 4: 'fabric', 5: 'quilt', 6: 'neoforge' };

async function req(pathname, { timeout = 45000 } = {}) {
  const { buf, status } = await net.fetchBuffer(BASE + pathname, {
    timeout,
    headers: { accept: 'application/json', 'user-agent': 'PistilLauncher/1.0' }
  });
  if (status !== 200) throw new Error('CurseForge 镜像返回 HTTP ' + status);
  return JSON.parse(buf.toString('utf8'));
}

function fileUrl(file) {
  if (file && file.downloadUrl) {
    try {
      const u = new URL(file.downloadUrl);
      return MIRROR + u.pathname + u.search;
    } catch (_) { /* fall through */ }
  }
  if (!file || !file.id || !file.fileName) return '';
  const id = Number(file.id);
  return MIRROR + '/files/' + Math.floor(id / 1000) + '/' + (id % 1000) + '/' + encodeURIComponent(file.fileName);
}

function mapHit(m) {
  return {
    id: String(m.id),
    slug: m.slug,
    title: m.name,
    description: m.summary || '',
    author: (m.authors && m.authors[0] && m.authors[0].name) || '',
    type: 'mod',
    categories: (m.categories || []).map((c) => c.name || c.slug).filter(Boolean),
    downloads: m.downloadCount || 0,
    follows: 0,
    icon: (m.logo && m.logo.thumbnailUrl) || (m.logo && m.logo.url) || '',
    updated: m.dateModified || '',
    versions: [],
    latest: '',
    source: 'curseforge'
  };
}

const QUERY_ALIASES = [
  [/自定义局域网联机|自定义局域网/i, 'Custom LAN'],
  [/局域网联机/i, 'LAN'],
  [/钠/i, 'Sodium'],
  [/锂/i, 'Lithium'],
  [/机械动力/i, 'Create'],
  [/旅行地图/i, 'Journeymap'],
  [/暮色森林/i, 'Twilight Forest'],
  [/匠魂/i, 'Tinkers Construct'],
  [/通用机械/i, 'Mekanism'],
  [/农夫乐事/i, 'Farmers Delight']
];
function translateQuery(query) {
  const q = String(query || '').trim();
  if (!q) return q;
  for (const [re, en] of QUERY_ALIASES) if (re.test(q)) return en;
  return q;
}

async function search({ query = '', classId = CLASS_MOD, gameVersion = '', loader = '', sort = 'downloads', limit = 20, offset = 0 } = {}) {
  limit = Math.max(1, Math.min(20, Number(limit) || 20));
  query = translateQuery(query);
  if (/[\u4e00-\u9fff]/.test(query)) query = await require('./translate').translate(query, 'zh-CN', 'en');
  const sortField = sort === 'newest' ? 3 : sort === 'follows' ? 2 : 6;
  const qs = new URLSearchParams({
    gameId: String(GAME_ID),
    classId: String(classId || CLASS_MOD),
    index: String(offset),
    pageSize: String(limit),
    sortField: String(sortField),
    sortOrder: 'desc',
    searchFilter: String(query || '')
  });
  if (gameVersion) qs.set('gameVersion', gameVersion);
  const loaderId = Object.keys(LOADERS).find((k) => LOADERS[k] === loader);
  if (loaderId) qs.set('modLoaderType', loaderId);
  const cacheKey = qs.toString();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.data;
  const data = await req('/mods/search?' + qs.toString(), { timeout: 45000 });
  const hits = (data.data || []).map(mapHit);
  const q = String(query || '').trim().toLowerCase();
  if (q) hits.sort((a, b) => Number((b.title || '').toLowerCase() === q) - Number((a.title || '').toLowerCase() === q));
  const result = {
    total: (data.pagination && data.pagination.totalCount) || 0,
    hits,
    source: 'curseforge'
  };
  searchCache.set(cacheKey, { at: Date.now(), data: result });
  return result;
}

async function getProject(id) {
  const data = await req('/mods/' + encodeURIComponent(id));
  return data.data || null;
}

async function getFiles(id, { gameVersion = '', loader = '', limit = 30 } = {}) {
  const qs = new URLSearchParams({ pageSize: String(limit), index: '0' });
  if (gameVersion) qs.set('gameVersion', gameVersion);
  const loaderId = Object.keys(LOADERS).find((k) => LOADERS[k] === loader);
  if (loaderId) qs.set('modLoaderType', loaderId);
  const data = await req('/mods/' + encodeURIComponent(id) + '/files?' + qs.toString());
  return (data.data || []).map((f) => ({
    id: String(f.id),
    name: f.displayName,
    fileName: f.fileName,
    release: f.releaseType,
    downloads: f.downloadCount,
    date: f.fileDate,
    gameVersions: f.gameVersions || [],
    url: fileUrl(f)
  }));
}

async function install({ modId, fileId, targetVersion, kind = 'mod' } = {}) {
  const versionId = targetVersion || store.get().selectedVersion;
  if (!versionId) throw new Error('没有选择要安装到的版本');
  if (!modId) throw new Error('缺少模组 ID');
  const files = await getFiles(modId, { limit: 60 });
  const file = files.find((f) => String(f.id) === String(fileId)) || files[0];
  if (!file) throw new Error('这个项目没有可下载文件');
  if (!file.url) throw new Error('CurseForge 没有提供下载直链');
  const full = await getProject(modId).catch(() => null);
  const name = (full && full.name) || file.name;

  if (kind === 'modpack') {
    const tmp = path.join(require('os').tmpdir(), 'pistil-cf-' + Date.now() + '-' + file.fileName);
    await net.downloadFile(tmp, { url: file.url, timeout: 0, source: 'mirror' });
    const modrinth = require('./modrinth');
    await modrinth.importLocalPack(tmp, { baseVersionId: versionId, title: name });
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    return { ok: true, targetVersion: versionId, file: file.fileName, name, imported: true };
  }

  const sub = kind === 'resourcepack' ? 'resourcepacks' : kind === 'shader' ? 'shaderpacks' : kind === 'datapack' ? 'datapacks' : 'mods';
  let dir = instances.subdir(versionId, sub);
  if (kind === 'datapack') {
    const worlds = instances.listWorlds(versionId);
    if (worlds.length) dir = path.join(instances.dirFor(versionId), 'saves', worlds[0], 'datapacks');
  }
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, file.fileName);
  await net.downloadFile(dest, { url: file.url, timeout: 0, source: 'mirror' });
  return { ok: true, targetVersion: versionId, file: path.basename(dest), name };
}

module.exports = { search, getProject, getFiles, install, fileUrl };
