'use strict';
/* Modrinth 下载中心：搜索 / 版本 / 安装 / 整合包(.mrpack) */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const util = require('./util');
const store = require('./store');
const paths = require('./paths');
const mcmeta = require('./mcmeta');
const loaders = require('./loaders');
const instances = require('./instances');
const { createTask } = require('./tasks');
const { log, send, toast } = require('./bus');
const { unzip, readFileFromZip, listEntries } = require('./zip');

const API = 'https://api.modrinth.com/v2';
const searchCache = new Map();

function mcVersionOf(versionId) {
  // 沿继承链取底层原版版本（fabric-loader-0.20.1-1.21.4 -> 1.21.4）
  try {
    const chain = mcmeta.resolveVersion(versionId).chainIds;
    const base = chain[chain.length - 1];
    const hits = [...String(base).matchAll(/(?<![\d.])(\d+\.\d+(?:\.\d+)?)/g)].map((m) => m[1]).filter((v) => v.startsWith('1.'));
    if (hits.length) return hits[hits.length - 1];
  } catch (_) { /* 回退到字符串解析 */ }
  const hit = String(versionId || '').match(/(\d+\.\d+(?:\.\d+)?)/);
  return hit ? hit[1] : '';
}

function loaderOf(versionId) {
  try {
    const json = mcmeta.readVersionJson(versionId);
    return mcmeta.detectLoader(json);
  } catch (_) { return 'vanilla'; }
}

const apiCache = new Map();
const API_TTL = 5 * 60 * 1000;
function cachedKey(url) { return String(url); }
async function cachedReq(pathname) {
  const key = cachedKey(pathname);
  const hit = apiCache.get(key);
  if (hit && Date.now() - hit.at < API_TTL) return hit.data;
  const data = await req(pathname);
  apiCache.set(key, { at: Date.now(), data });
  if (apiCache.size > 400) { const first = apiCache.keys().next().value; if (first !== undefined) apiCache.delete(first); }
  return data;
}

async function req(pathname, { timeout = 25000 } = {}) {
  return net.getJson(API + pathname, { source: 'official', timeout, retries: 1 });
}

function encodeFacets(facets) {
  return encodeURIComponent(JSON.stringify(facets));
}

/**
 * 搜索项目
 * type: mod | shader | resourcepack | datapack | modpack
 */
const QUERY_ALIASES = [
  [/自定义局域网联机|自定义局域网|custom lan/i, 'custom lan'],
  [/局域网联机|局域网世界/i, 'lan server'],
  [/钠\s*sodium/i, 'sodium'],
  [/锂\s*lithium/i, 'lithium'],
  [/机械动力/i, 'create'],
  [/旅行地图/i, 'journeymap'],
  [/小地图/i, 'xaero minimap'],
  [/苹果皮/i, 'apple skin'],
  [/暮色森林/i, 'twilight forest'],
  [/匠魂/i, 'tinkers construct'],
  [/植物魔法/i, 'botania'],
  [/星辉魔法/i, 'astral sorcery'],
  [/通用机械/i, 'mekanism'],
  [/沉浸工程/i, 'immersive engineering'],
  [/热力膨胀/i, 'thermal expansion'],
  [/工业时代|工业模组/i, 'industrial craft'],
  [/农夫乐事/i, 'farmers delight'],
  [/高清修复/i, 'optifine'],
  [/光影/i, 'shader']
];
function translateQuery(query) {
  const q = String(query || '').trim();
  if (!q) return q;
  for (const [re, en] of QUERY_ALIASES) if (re.test(q)) return en;
  return q;
}

async function search({ query = '', type = 'mod', gameVersion = '', loader = '', category = '', sort = 'relevance', limit = 20, offset = 0 } = {}) {
  query = translateQuery(query);
  if (/[\u4e00-\u9fff]/.test(query)) query = await require('./translate').translate(query, 'zh-CN', 'en');
  const key = `${type}|${query}|${gameVersion}|${loader}|${category}|${sort}|${limit}|${offset}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 90 * 1000) return hit.data;
  const facets = [[`project_type:${type}`]];
  if (gameVersion) facets.push([`versions:${gameVersion}`]);
  if (loader && (type === 'mod' || type === 'modpack' || type === 'shader')) facets.push([`categories:${loader}`]);
  if (category) facets.push([`categories:${category}`]);
  const qs = new URLSearchParams({
    query,
    facets: JSON.stringify(facets),
    index: sort,
    limit: String(limit),
    offset: String(offset)
  });
  const data = await req('/search?' + qs.toString());
  const result = {
    total: data.total_hits,
    hits: (data.hits || []).map((h) => ({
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
      versions: h.versions || [],
      latest: h.latest_version
    }))
  };
  searchCache.set(key, { at: Date.now(), data: result });
  return result;
}

let categoryCache = null;
async function getCategories() {
  if (categoryCache && Date.now() - categoryCache.at < 3600 * 1000) return categoryCache.data;
  const list = await req('/tag/category');
  const byType = {};
  for (const c of list || []) {
    if (!c || !c.name) continue;
    const type = c.project_type || 'mod';
    (byType[type] = byType[type] || []).push({ name: c.name, header: c.header || '', icon: c.icon || '' });
  }
  // datapack 在 Modrinth 上复用 mod 的分类标签
  byType.datapack = byType.datapack && byType.datapack.length ? byType.datapack : (byType.mod || []);
  for (const k of Object.keys(byType)) byType[k].sort((a, b) => a.name.localeCompare(b.name));
  categoryCache = { at: Date.now(), data: byType };
  return byType;
}

async function getProject(id) {
  const data = await req('/project/' + encodeURIComponent(id));
  return {
    id: data.id,
    slug: data.slug,
    title: data.title,
    description: data.description,
    body: data.body,
    icon: data.icon_url,
    type: data.project_type,
    categories: data.categories,
    downloads: data.downloads,
    follows: data.followers,
    source: data.source_url,
    issues: data.issues_url,
    gallery: (data.gallery || []).slice(0, 4).map((g) => g.url),
    updated: data.updated,
    license: data.license && data.license.id
  };
}

async function getVersions(projectId, { gameVersion = '', loader = '' } = {}) {
  let qs = '';
  const params = [];
  if (gameVersion) params.push('game_versions=' + encodeURIComponent(JSON.stringify([gameVersion])));
  if (loader && loader !== 'vanilla') params.push('loaders=' + encodeURIComponent(JSON.stringify([loader])));
  if (params.length) qs = '?' + params.join('&');
  const list = await req(`/project/${encodeURIComponent(projectId)}/version${qs}`);
  return (list || []).map((v) => ({
    id: v.id,
    name: v.name,
    number: v.version_number,
    type: v.version_type,
    gameVersions: v.game_versions,
    loaders: v.loaders,
    date: v.date_published,
    downloads: v.downloads,
    changelog: (v.changelog || '').slice(0, 1200),
    files: (v.files || []).map((f) => ({
      url: f.url,
      filename: f.filename,
      size: f.size,
      primary: !!f.primary,
      sha1: f.hashes && f.hashes.sha1
    })),
    dependencies: (v.dependencies || []).map((d) => ({ projectId: d.project_id, versionId: d.version_id, type: d.dependency_type }))
  }));
}

const DIR_BY_KIND = {
  mod: 'mods',
  shader: 'shaderpacks',
  resourcepack: 'resourcepacks',
  datapack: 'datapacks'
};

async function installFile(version, kind, targetVersion, task, deep = 0, ctx = null, opts = {}) {
  const file = (version.files || []).find((f) => f.primary) || (version.files || [])[0];
  if (!file) throw new Error('该版本没有可用文件');
  let dir = instances.subdir(targetVersion, DIR_BY_KIND[kind] || 'mods');
  if (kind === 'datapack') {
    const worlds = instances.listWorlds(targetVersion);
    if (worlds.length === 1) {
      dir = path.join(instances.dirFor(targetVersion), 'saves', worlds[0], 'datapacks');
      util.ensureDir(dir);
    }
  }
  const dest = path.join(dir, util.safeName(file.filename));
  task.update({ detail: `下载 ${file.filename}…` });
  await net.downloadFile(dest, {
    url: file.url,
    source: 'official',
    sha1: file.sha1,
    size: file.size,
    timeout: 0,
    signal: (opts && opts.signal) || undefined,
    onChunk: ({ received, total }) => task.update({ percent: 6 + Math.round((total ? received / total : 0.5) * 88), detail: `${file.filename} · ${util.formatBytes(received)}/${util.formatBytes(total || file.size)}` })
  });
  // ZIP 完整性校验：挡住假 jar / 截断文件 / 合并损坏（invalid CEN header 的源头）
  // 失败时自动删掉并重下一遍（单次重试），仍坏才报错
  if (['mod', 'shader', 'resourcepack', 'datapack'].includes(kind)) {
    const zipcheck = require('./zipcheck');
    for (let attempt = 0; attempt < 2; attempt++) {
      const v = zipcheck.validateJarDeep(dest);
      if (v.ok || /zip64/.test(v.reason || '')) break;
      try { fs.rmSync(dest, { force: true }); } catch (_) { /* ignore */ }
      try { require('./net').dlCachePurge(file.sha1); } catch (_) { /* ignore */ }
      if (attempt === 1) throw new Error('下载到的文件已损坏（ZIP 校验失败：' + (v.reason || '') + '），请重试或换一个来源');
      task.update({ detail: '文件校验失败，正在重新下载…' });
      await net.downloadFile(dest, {
        url: file.url, source: 'official', sha1: file.sha1, size: file.size, timeout: 0, noCache: true,
        signal: (opts && opts.signal) || undefined
      });
    }
  }
  log('download', `已安装 ${kind}: ${file.filename} → ${dir}`, 'ok');

  // 去重：同一个 mod id 只保留最新的一个（批量安装时交给最后的校验统一处理，避免每次都扫全部 jar）
  if (kind === 'mod' && !(opts && opts.skipDedupe)) {
    try {
      const modicons = require('./modicons');
      const jars = fs.readdirSync(dir).filter((n) => /\.jar(\.disabled)?$/i.test(n));
      const byId = {};
      for (const j of jars) (byId[modicons.modIdFromJar(path.join(dir, j))] = byId[modicons.modIdFromJar(path.join(dir, j))] || []).push(j);
      for (const [mid, list] of Object.entries(byId)) {
        if (!mid || list.length < 2) continue;
        const keep = list.includes(path.basename(dest)) ? path.basename(dest) : list.sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs)[0];
        for (const j of list) {
          if (j === keep) continue;
          fs.rmSync(path.join(dir, j), { force: true });
          log('download', `移除重复模组 ${j}（同一 mod：${mid}，保留 ${keep}）`, 'warn');
        }
      }
    } catch (_) { /* 去重失败不影响安装 */ }
  }

  // 必装依赖（最多 3 层，缺 versionId 时按项目自动选版本）
  if (deep < 3 && Array.isArray(version.dependencies)) {
    for (const dep of version.dependencies) {
      if (dep.type !== 'required' || !dep.projectId) continue;
      try {
        task.update({ detail: '安装依赖…' });
        let depVersion = null;
        if (dep.versionId) {
          depVersion = await req(`/version/${encodeURIComponent(dep.versionId)}`);
        } else {
          const mc = (ctx && ctx.gameVersion) || mcVersionOf(targetVersion);
          const dl = (ctx && ctx.loader) || loaderOf(targetVersion);
          const list = await getVersions(dep.projectId, { gameVersion: mc, loader: dl });
          const compatible = (list || []).filter((v) => (!mc || v.gameVersions.includes(mc)) && (dl === 'vanilla' || v.loaders.includes(dl)));
          depVersion = compatible[0] || (list || [])[0];
        }
        if (!depVersion) continue;
        const depProject = await req(`/project/${encodeURIComponent(dep.projectId)}`);
        const depKind = depProject.project_type === 'resourcepack' ? 'resourcepack' : (depProject.project_type === 'datapack' ? 'datapack' : 'mod');
        const mapped = {
          files: (depVersion.files || []).map((f) => ({ url: f.url, filename: f.filename, size: f.size, primary: !!f.primary, sha1: f.hashes && f.hashes.sha1 })),
          dependencies: (depVersion.dependencies || []).map((d) => ({ projectId: d.project_id, versionId: d.version_id, type: d.dependency_type }))
        };
        // 已经装过同名文件就跳过
        const primary = mapped.files.find((f) => f.primary) || mapped.files[0];
        const sub = { mod: 'mods', resourcepack: 'resourcepacks', datapack: 'datapacks' }[depKind] || 'mods';
        const already = primary && fs.existsSync(path.join(instances.subdir(targetVersion, sub), primary.filename));
        if (already) continue;
        await installFile(mapped, depKind, targetVersion, task, deep + 1, ctx, opts);
        toast(`已自动安装前置：${depProject.title}`, 'ok');
      } catch (err) {
        log('download', `前置安装失败：${err.message}`, 'warn');
      }
    }
  }
  return { file: dest, filename: file.filename, dir };
}

/**
 * 安装前检查：这个项目选中的版本，其必装前置能不能全部解析到兼容文件。
 * 用于 AI 组包过滤「装了也启动不了」的模组。
 */
async function checkDeps({ projectId, gameVersion, loader, kind = 'mod', deep = 0, seen = new Set() } = {}) {
  const mc = gameVersion || '';
  const dl = loader || 'fabric';
  const missing = [];
  if (!projectId || seen.has(projectId) || deep > 3) return { missing };
  seen.add(projectId);
  let list;
  try {
    list = await getVersions(projectId, { gameVersion: mc, loader: dl });
  } catch (err) {
    // 前置项目在 Modrinth 上不存在（多为 CurseForge 独占）→ 视为无法满足
    return { missing: [{ projectId, reason: '前置不在 Modrinth（CurseForge 独占）' }] };
  }
  const compatible = (list || []).filter((v) => (!mc || v.gameVersions.includes(mc)) && (kind === 'mod' ? v.loaders.includes(dl) || dl === 'vanilla' : true));
  const chosen = compatible[0] || (list || [])[0];
  if (!chosen) return { missing: [{ projectId, title: '', reason: '没有兼容文件' }] };
  for (const dep of chosen.dependencies || []) {
    if (dep.type !== 'required' || !dep.project_id) continue;
    const sub = await checkDeps({ projectId: dep.project_id, gameVersion: mc, loader: dl, deep: deep + 1, seen });
    missing.push(...sub.missing);
  }
  // 自身没有任何兼容文件
  if (!compatible.length) missing.push({ projectId, title: '', reason: '当前版本/加载器无兼容文件' });
  return { missing };
}

/**
 * 查一个项目在当前 MC 版本 / 加载器下的必装前置，并标记是否已安装。
 * @returns {{version:{id,version_number,filename}|null, deps:Array<{projectId,slug,title,icon,installed,versionId,filename}>}}
 */
async function resolveDepEntry(depProjectId, mc, dl, installedNames) {
  const entry = { projectId: depProjectId, slug: '', title: '', icon: '', installed: false, versionId: '', filename: '' };
  try {
    const p = await req('/project/' + encodeURIComponent(depProjectId));
    entry.slug = p.slug;
    entry.title = p.title;
    entry.icon = p.icon_url || '';
    const dv = await getVersions(depProjectId, { gameVersion: mc, loader: dl });
    const pick = (dv || []).filter((v) => !mc || (v.gameVersions || []).includes(mc))[0] || (dv || [])[0];
    if (pick) {
      const f = (pick.files || []).find((x) => x.primary) || (pick.files || [])[0] || null;
      if (f) entry.filename = f.filename;
      entry.versionId = pick.id;
    }
    entry.installed = !!entry.filename && installedNames.includes(entry.filename);
  } catch (_) { entry.title = entry.title || depProjectId; }
  return entry;
}

async function dependencyInfo({ projectId, gameVersion, loader, targetVersion, kind = 'mod' } = {}) {
  const mc = gameVersion || '';
  const dl = loader || ''; // 不默认 fabric：加载器未知时不过滤，避免误判「没有前置」
  const out = { version: null, deps: [], optional: [], source: 'none' };
  let list;
  try { list = await getVersions(projectId, { gameVersion: mc, loader: dl }); } catch (_) { return out; }
  const byMc = (list || []).filter((v) => !mc || (v.gameVersions || []).includes(mc));
  const compatible = dl ? byMc.filter((v) => (v.loaders || []).includes(dl)) : byMc;
  const candidates = (compatible.length ? compatible : byMc.length ? byMc : (list || [])).slice(0, 6);
  const chosen = candidates[0];
  if (!chosen) return out;
  const primary = (chosen.files || []).find((f) => f.primary) || (chosen.files || [])[0];
  out.version = { id: chosen.id, version_number: chosen.version_number, filename: primary ? primary.filename : '' };

  const dir = instances.subdir(targetVersion || store.get().selectedVersion, 'mods');
  let installedNames = [];
  try { installedNames = fs.readdirSync(dir); } catch (_) { /* ignore */ }

  const depIds = [];
  const optIds = [];
  for (const v of candidates) {
    for (const dep of v.dependencies || []) {
      const id = dep.projectId || dep.project_id;
      if (!id) continue;
      if (dep.type === 'required') { if (!depIds.includes(id)) depIds.push(id); }
      else if (dep.type === 'optional') { if (!depIds.includes(id) && !optIds.includes(id)) optIds.push(id); }
    }
  }
  if (depIds.length) out.source = 'modrinth';

  // 兜底：已安装 jar 里声明的前置（Modrinth 未标注时）
  if (!depIds.length) {
    const jarDeps = installedJarDeps(dir, installedNames, chosen, primary);
    if (jarDeps.length) {
      out.source = 'jar';
      const installedIds = installedModIds(dir, installedNames);
      out.deps = jarDeps.map((d) => ({ projectId: '', slug: '', title: d.id, icon: '', installed: installedIds.has(d.id), versionId: '', filename: '', range: d.range || '' }));
      return out;
    }
  }

  out.deps = await Promise.all(depIds.map((id) => resolveDepEntry(id, mc, dl, installedNames)));
  out.optional = await Promise.all(optIds.slice(0, 8).map((id) => resolveDepEntry(id, mc, dl, installedNames)));
  return out;
}

/** 在已安装 jar 里找这个项目的文件 */
function findInstalledJar(dir, names, chosen, primary) {
  const filename = primary ? primary.filename || '' : '';
  if (filename && names.includes(filename)) return path.join(dir, filename);
  const stem = String(filename).replace(/\.jar$/i, '').toLowerCase();
  const token = stem.split(/[-+_]/)[0];
  if (token && token.length >= 3) {
    const hit = names.find((n) => /\.jar$/i.test(n) && n.toLowerCase().includes(token));
    if (hit) return path.join(dir, hit);
  }
  return '';
}

/** 读取 jar 里声明的必装前置 */
function installedJarDeps(dir, names, chosen, primary) {
  try {
    const file = findInstalledJar(dir, names, chosen, primary);
    if (!file) return [];
    const meta = require('./packfix').jarMeta(file);
    return (meta.deps || []).filter((d) => d.mandatory);
  } catch (_) { return []; }
}

/** 已安装 mods 目录里的 mod id 集合 */
function installedModIds(dir, names) {
  const set = new Set();
  try {
    const modicons = require('./modicons');
    for (const n of names) {
      if (!/\.jar$/i.test(n)) continue;
      const id = modicons.modIdFromJar(path.join(dir, n));
      if (id) set.add(id);
    }
  } catch (_) { /* ignore */ }
  return set;
}

async function install({ projectId, versionId, kind = 'mod', targetVersion, gameVersion, loader, autoVersion = true, skipDedupe = false, timeoutMs = 0 } = {}) {
  const version = targetVersion || store.get().selectedVersion;
  if (!version) throw new Error('请先在启动页选择一个版本（决定安装位置）');
  const task = createTask({ title: `安装 ${kind === 'mod' ? '模组' : kind}` });
  const ac = new AbortController();
  task.onCancel(() => { try { ac.abort(); } catch (_) { /* ignore */ } });
  let killTimer = null;
  if (timeoutMs > 0) {
    killTimer = setTimeout(() => { try { ac.abort(); } catch (_) { /* ignore */ } task.update({ detail: '下载超时，已取消' }); }, timeoutMs);
  }
  try {
    task.update({ percent: 4, detail: '读取版本信息…' });
    let chosen = null;
    if (versionId) {
      chosen = await req('/version/' + encodeURIComponent(versionId)).then((v) => ({
        id: v.id,
        files: (v.files || []).map((f) => ({ url: f.url, filename: f.filename, size: f.size, primary: !!f.primary, sha1: f.hashes && f.hashes.sha1 })),
        dependencies: (v.dependencies || []).map((d) => ({ projectId: d.project_id, versionId: d.version_id, type: d.dependency_type }))
      }));
    } else if (autoVersion) {
      let scanEntry = null;
      try { scanEntry = mcmeta.scanVersions().find((v) => v.id === version) || null; } catch (_) { /* ignore */ }
      const mc = gameVersion || (scanEntry && scanEntry.mcVersion) || mcVersionOf(version);
      const dl = loader || (scanEntry && scanEntry.loader && scanEntry.loader !== 'vanilla' ? scanEntry.loader : loaderOf(version));
      const list = await getVersions(projectId, { gameVersion: mc, loader: dl });
      const compatible = list.filter((v) => (!mc || v.gameVersions.includes(mc)) && (kind === 'mod' ? v.loaders.includes(dl) || dl === 'vanilla' : true));
      chosen = compatible[0];
      if (!chosen) {
        // 不要退回到不兼容的文件：把 Fabric 模组装进 Forge 整合包会直接崩
        throw new Error('没有与 ' + (mc || '当前版本') + ' / ' + (dl || '当前加载器') + ' 兼容的文件，已跳过');
      }
      chosen = {
        files: chosen.files,
        dependencies: chosen.dependencies
      };
    }
    if (!chosen) throw new Error('无法确定要安装的文件版本');
    task.throwIfCancelled();
    let scanEntry2 = null;
    try { scanEntry2 = mcmeta.scanVersions().find((v) => v.id === version) || null; } catch (_) { /* ignore */ }
    const result = await installFile(chosen, kind, version, task, 0, { gameVersion: gameVersion || (scanEntry2 && scanEntry2.mcVersion) || mcVersionOf(version), loader: loader || (scanEntry2 && scanEntry2.loader !== 'vanilla' ? scanEntry2.loader : loaderOf(version)) }, { skipDedupe, signal: ac.signal });
    if (killTimer) clearTimeout(killTimer);
    task.done({ detail: '安装完成' });
    send('download:installed', { kind, targetVersion: version, ...result });
    return { ok: true, ...result };
  } catch (err) {
    if (killTimer) clearTimeout(killTimer);
    if (task.cancelled) { task.fail(new Error('已取消')); throw new Error('已取消安装'); }
    task.fail(err);
    throw err;
  }
}

/* ---------------- 整合包 ---------------- */

function packDepsToLoader(deps = {}) {
  if (deps['fabric-loader']) return { loaderKind: 'fabric', loaderVersion: deps['fabric-loader'] };
  if (deps['quilt-loader']) return { loaderKind: 'quilt', loaderVersion: deps['quilt-loader'] };
  if (deps.forge) return { loaderKind: 'forge', loaderVersion: deps.forge };
  if (deps.neoforge) return { loaderKind: 'neoforge', loaderVersion: deps.neoforge };
  return { loaderKind: 'vanilla', loaderVersion: '' };
}

/**
 * 把「整合包描述」落成可启动的版本实例
 * @param {object} opts
 * @param {string} opts.archivePath 整合包 zip 路径（用于解压 overrides）
 * @param {object} opts.spec { mcVersion, loaderKind, loaderVersion, files:[{path,url,sha1,size}] }
 * @param {string} opts.title 显示名
 * @param {string} opts.versionLabel 版本号
 * @param {'pack'|'full'} opts.overrideMode pack=只解压 overrides；full=整包解压
 * @param {string} [opts.baseVersionId] 无 mcVersion 时继承的本地版本
 */
async function materializePack({ archivePath, spec, title, versionLabel, overrideMode = 'pack', baseVersionId = '', sourceLabel = '', task, meta = {}, iconUrl = '', signal } = {}) {
  let { mcVersion, loaderKind = 'vanilla', loaderVersion = '' } = spec;
  let loaderId = mcVersion;
  if (!mcVersion && baseVersionId) {
    const chain = mcmeta.resolveVersion(baseVersionId).chainIds;
    mcVersion = chain[chain.length - 1];
    loaderKind = 'vanilla';
    loaderId = baseVersionId;
  }
  if (!mcVersion) throw new Error('整合包未声明 Minecraft 版本');

  task.update({ percent: 32, detail: `准备 Minecraft ${mcVersion}…` });
  if (!fs.existsSync(mcmeta.versionJsonPath(mcVersion))) await mcmeta.installVersion(mcVersion, { signal });
  if (loaderKind !== 'vanilla') {
    task.update({ percent: 48, detail: `安装 ${loaderKind} ${loaderVersion || '最新'}…` });
    const installed = await loaders.install(loaderKind, mcVersion, loaderVersion);
    loaderId = installed.id;
  }

  const packName = util.safeName(`${title}${versionLabel ? '-' + versionLabel : ''}`).slice(0, 40);
  const packId = `${packName}-${util.uid(4)}`;
  const packDir = util.ensureDir(path.join(paths.minecraftDir(store.get()), 'versions', packId));
  // 瘦子配置：mainClass / libraries / arguments 全部由父版本提供，避免继承链重复拼参数
  util.writeJson(path.join(packDir, packId + '.json'), {
    id: packId,
    inheritsFrom: loaderId,
    type: 'release',
    time: new Date().toISOString()
  });
  for (const sub of instances.SUBDIRS) util.ensureDir(path.join(packDir, sub));
  if (iconUrl) {
    try { await net.downloadFile(path.join(packDir, 'icon.png'), { url: iconUrl, source: 'official', timeout: 30000 }); } catch (_) { /* 图标失败不影响安装 */ }
  }

  const files = (spec.files || []).filter((f) => f.path && f.url);
  if (files.length) {
    task.update({ percent: 55, detail: `下载整合包文件（${files.length} 个）…` });
    await net.downloadMany(files.map((f) => ({
      file: path.join(packDir, f.path.replace(/^\/+/, '')),
      url: f.url,
      sha1: f.sha1 || undefined,
      size: f.size || 0
    })), {
      concurrency: Math.max(8, Number(store.get().download.concurrency) || 16),
      source: 'official',
      label: '整合包文件',
      signal,
      onProgress: (p) => task.update({ percent: 55 + p.percent * 0.38, detail: `${p.files}/${p.totalFiles} · ${util.formatBytes(p.speed)}/s` })
    });
  } else {
    task.update({ percent: 78, detail: '整合包不含直链文件，跳过下载' });
  }

  task.update({ percent: 94, detail: '解压覆盖文件…' });
  if (overrideMode === 'full') {
    await unzip(archivePath, packDir, {
      filter: (n) => !n.endsWith('/') && !/^(modrinth\.index\.json|manifest\.json)$/i.test(n) && !n.startsWith('__MACOSX')
    });
  } else {
    const tmp = path.join(paths.dirs.cache(), 'packs', packId + '-tmp');
    fs.rmSync(tmp, { recursive: true, force: true });
    util.ensureDir(tmp);
    await unzip(archivePath, tmp);
    for (const sub of ['overrides/client-overrides', 'overrides', 'client-overrides']) {
      const from = path.join(tmp, sub);
      if (fs.existsSync(from)) fs.cpSync(from, packDir, { recursive: true, force: true });
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 图标：优先从压缩包里找（icon.png/pack.png/logo.png），否则按标题生成像素风图标
  if (!fs.existsSync(path.join(packDir, 'icon.png'))) {
    try {
      const names = listEntries(archivePath);
      const cand = ['icon.png', 'pack.png', 'logo.png', 'overrides/icon.png', 'client-overrides/icon.png', 'overrides/pack.png'];
      const hit = cand.find((n) => names.includes(n));
      if (hit) {
        const buf = readFileFromZip(archivePath, hit);
        if (buf && buf.length) fs.writeFileSync(path.join(packDir, 'icon.png'), buf);
      }
    } catch (_) { /* ignore */ }
  }
  if (!fs.existsSync(path.join(packDir, 'icon.png'))) {
    try { fs.writeFileSync(path.join(packDir, 'icon.png'), require('./packicon').makePackIcon(title)); } catch (_) { /* ignore */ }
  }

  util.writeJson(path.join(packDir, '.obsidian-pack.json'), {
    title,
    version: versionLabel || '',
    mcVersion,
    loader: loaderKind,
    loaderVersion,
    source: sourceLabel || meta.source || 'local',
    fileCount: files.length,
    ...meta,
    installedAt: Date.now()
  });
  store.patch({ selectedVersion: packId });
  task.done({ detail: `整合包「${title}」安装完成` });
  log('download', `整合包 ${title} 安装完成：${packId}`, 'ok');
  return { ok: true, versionId: packId, title, mcVersion, loader: loaderKind, fileCount: files.length };
}

async function installPack({ projectId, versionId } = {}) {
  const task = createTask({ title: '安装整合包' });
  const ac = new AbortController();
  task.onCancel(() => { try { ac.abort(); } catch (_) { /* ignore */ } });
  try {
    task.update({ percent: 2, detail: '读取整合包版本…' });
    const project = await getProject(projectId);
    const versions = await getVersions(projectId);
    const chosen = versionId ? (await getVersions(projectId)).find((v) => v.id === versionId) || versions[0] : versions[0];
    if (!chosen) throw new Error('没有可用版本');
    const file = chosen.files.find((f) => f.filename.endsWith('.mrpack')) || chosen.files[0];
    if (!file) throw new Error('该版本没有 .mrpack 文件');

    const cacheFile = path.join(paths.dirs.cache(), 'packs', util.safeName(file.filename));
    util.ensureDir(path.dirname(cacheFile));
    task.update({ percent: 5, detail: `下载整合包（${util.formatBytes(file.size)}）…` });
    await net.downloadFile(cacheFile, {
      url: file.url,
      source: 'official',
      sha1: file.sha1,
      size: file.size,
      timeout: 0,
      onChunk: ({ received, total }) => task.update({ percent: 5 + (received / Math.max(1, total || file.size)) * 25, detail: `整合包 ${util.formatBytes(received)} / ${util.formatBytes(total || file.size)}` })
    });

    const indexRaw = readFileFromZip(cacheFile, 'modrinth.index.json');
    if (!indexRaw) throw new Error('不是有效的 Modrinth 整合包（缺少 modrinth.index.json）');
    const index = JSON.parse(indexRaw.toString('utf8'));
    const deps = index.dependencies || {};
    const { loaderKind, loaderVersion } = packDepsToLoader(deps);
    return await materializePack({
    signal: ac.signal,
      archivePath: cacheFile,
      spec: {
        mcVersion: deps.minecraft,
        loaderKind,
        loaderVersion,
        files: (index.files || [])
          .filter((f) => !(f.env && f.env.client === 'unsupported'))
          .filter((f) => f.downloads && f.downloads.length)
          .map((f) => ({ path: f.path, url: f.downloads[0], sha1: f.hashes && f.hashes.sha1, size: f.fileSize }))
      },
      title: project.title,
      versionLabel: chosen.number || chosen.name || '',
      sourceLabel: 'modrinth',
      task,
      iconUrl: project.icon || '',
      meta: { projectId: project.id }
    });
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

/**
 * 本地导入：支持 .mrpack、CurseForge 导出 zip（含 manifest.json）、以及任意含 mods/ 的通用 zip
 */
async function importLocalPack(filePath, { baseVersionId = '', title = '' } = {}) {
  const fsx = fs;
  if (!filePath || !fsx.existsSync(filePath)) throw new Error('文件不存在');
  const task = createTask({ title: '导入整合包' });
  try {
    task.update({ percent: 2, detail: '读取压缩包结构…' });
    const names = listEntries(filePath);
    const baseName = path.basename(filePath).replace(/\.(mrpack|zip)$/i, '');
    const packTitle = title || baseName;

    // 1) Modrinth 格式
    if (names.includes('modrinth.index.json')) {
      const index = JSON.parse(readFileFromZip(filePath, 'modrinth.index.json').toString('utf8'));
      const deps = index.dependencies || {};
      const { loaderKind, loaderVersion } = packDepsToLoader(deps);
      return await materializePack({
        archivePath: filePath,
        spec: {
          mcVersion: deps.minecraft,
          loaderKind,
          loaderVersion,
          files: (index.files || [])
            .filter((f) => !(f.env && f.env.client === 'unsupported'))
            .filter((f) => f.downloads && f.downloads.length)
            .map((f) => ({ path: f.path, url: f.downloads[0], sha1: f.hashes && f.hashes.sha1, size: f.fileSize }))
        },
        title: packTitle,
        versionLabel: index.versionId || '',
        sourceLabel: 'local-mrpack',
        task,
        baseVersionId,
        meta: { importedFrom: filePath }
      });
    }

    // 2) CurseForge 导出包
    if (names.includes('manifest.json')) {
      const man = JSON.parse(readFileFromZip(filePath, 'manifest.json').toString('utf8'));
      const loaders = (man.minecraft && man.minecraft.modLoaders) || [];
      const primary = loaders.find((l) => l.primary) || loaders[0] || { id: '' };
      const [kind, ...rest] = String(primary.id || '').split('-');
      const ver = rest.join('-');
      const deps = { minecraft: man.minecraft && man.minecraft.version };
      if (kind === 'fabric') deps['fabric-loader'] = ver;
      else if (kind === 'quilt') deps['quilt-loader'] = ver;
      else if (kind === 'forge') deps.forge = ver;
      else if (kind === 'neoforge') deps.neoforge = ver;
      const { loaderKind, loaderVersion } = packDepsToLoader(deps);
      const cfFiles = (man.files || []).filter((f) => f.downloadUrl).map((f) => {
        const name = String(f.downloadUrl).split('?')[0].split('/').pop();
        return { path: 'mods/' + name, url: f.downloadUrl };
      });
      const missing = (man.files || []).length - cfFiles.length;
      const res = await materializePack({
        archivePath: filePath,
        spec: { mcVersion: deps.minecraft, loaderKind, loaderVersion, files: cfFiles },
        title: packTitle,
        versionLabel: man.version || '',
        sourceLabel: 'local-curseforge',
        task,
        baseVersionId,
        meta: { importedFrom: filePath, manualMissing: missing, name: man.name }
      });
      if (missing > 0) {
        toast(`CurseForge 未提供 ${missing} 个模组的直链，已安装配置与整合包自带的模组`, 'warn');
      }
      return res;
    }

    // 3) 通用 zip：整包解压到新实例，继承当前选中版本
    if (!baseVersionId) throw new Error('通用压缩包导入需要先在启动页选择一个版本作为底座');
    const res = await materializePack({
      archivePath: filePath,
      spec: { mcVersion: '', loaderKind: 'vanilla', loaderVersion: '', files: [] },
      title: packTitle,
      versionLabel: '',
      overrideMode: 'full',
      sourceLabel: 'local-zip',
      task,
      baseVersionId,
      meta: { importedFrom: filePath }
    });
    return res;
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

async function featured() {
  try {
    const [mods, shaders, packs] = await Promise.all([
      search({ query: '', type: 'mod', sort: 'downloads', limit: 6 }),
      search({ query: '', type: 'shader', sort: 'downloads', limit: 4 }),
      search({ query: '', type: 'modpack', sort: 'downloads', limit: 4 })
    ]);
    return { mods: mods.hits, shaders: shaders.hits, packs: packs.hits };
  } catch (_) {
    return { mods: [], shaders: [], packs: [] };
  }
}

module.exports = { getCategories, dependencyInfo, checkDeps, search, getProject, getVersions, install, installPack, importLocalPack, featured, mcVersionOf, loaderOf };
