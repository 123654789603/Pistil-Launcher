'use strict';
/**
 * 全球 TOP10 资源榜（Modrinth 数据源）
 * 类型：模组 / 光影 / 整合包 / 数据包 / 资源包
 * 每项带：分类、下载量、项目页地址、最新文件的**直链**（CDN 地址）
 */
const modrinth = require('./modrinth');

const TYPES = {
  mod: { label: '模组', path: 'mod' },
  shader: { label: '光影', path: 'shader' },
  modpack: { label: '整合包', path: 'modpack' },
  datapack: { label: '数据包', path: 'datapack' },
  resourcepack: { label: '资源包', path: 'resourcepack' }
};

const cache = new Map();
const TTL = 10 * 60 * 1000; // 10 分钟

function pageUrl(type, slug) {
  const t = TYPES[type] ? TYPES[type].path : 'mod';
  return `https://modrinth.com/${t}/${slug}`;
}

/** 并发受限的 map */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * 排行榜
 * @param {{type?:string, category?:string, limit?:number, gameVersion?:string}} opts
 */
async function list({ type = 'mod', category = '', limit = 10, gameVersion = '' } = {}) {
  const t = TYPES[type] ? type : 'mod';
  const key = [t, category, limit, gameVersion].join('|');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;

  const search = await modrinth.search({
    query: '',
    type: t,
    gameVersion,
    loader: '',
    category,
    sort: 'downloads',
    limit: Math.min(50, Math.max(1, limit)),
    offset: 0
  });
  const hits = (search.hits || []).slice(0, limit);
  const items = hits.map((h, i) => ({
    rank: i + 1,
    id: h.id,
    slug: h.slug,
    title: h.title,
    description: h.description,
    icon: h.icon,
    downloads: h.downloads,
    follows: h.follows,
    categories: h.categories || [],
    page: pageUrl(t, h.slug),
    file: null
  }));
  const data = { type: t, category, limit, gameVersion, total: search.total, items, at: Date.now() };
  cache.set(key, { at: Date.now(), data });
  return data;
}

const fileCache = new Map();
/** 取某个项目最新版本的直链（按需调用） */
async function file(projectId) {
  const key = String(projectId || '');
  if (!key) return { file: null };
  const hit = fileCache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  let result = { file: null };
  try {
    const versions = await modrinth.getVersions(key);
    const v = (versions || [])[0];
    if (v) {
      const f = (v.files || []).find((x) => x.primary) || (v.files || [])[0];
      if (f) result = { file: { url: f.url, filename: f.filename, size: f.size, sha1: f.sha1 || '', version: v.number } };
    }
  } catch (_) { /* ignore */ }
  fileCache.set(key, { at: Date.now(), data: result });
  return result;
}

async function categories(type = 'mod') {
  const t = TYPES[type] ? type : 'mod';
  try {
    const all = await modrinth.getCategories();
    return { type: t, categories: (all[t] || []).map((c) => c.name) };
  } catch (_) {
    return { type: t, categories: [] };
  }
}

function types() {
  return Object.entries(TYPES).map(([id, v]) => ({ id, label: v.label }));
}

module.exports = { list, file, categories, types, TYPES };
