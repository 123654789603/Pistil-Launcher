'use strict';
/* Mojang 元数据 / 版本安装 / 本地版本扫描 / 版本继承解析 */
const fs = require('fs');
const path = require('path');
const net = require('./net');
const util = require('./util');
const store = require('./store');
const paths = require('./paths');
const { dirs } = require('./paths');
const { createTask } = require('./tasks');
const { send, log } = require('./bus');
const { unzip } = require('./zip');
const { readFileFromZip } = require('./zip');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const OS_NAME = 'windows';
const OS_ARCH = process.arch === 'x64' ? 'x86_64' : process.arch;

const cache = { manifest: null, at: 0, versionJson: new Map() };

function mcDir() { return paths.minecraftDir(store.get()); }

/* ---------------- 元数据 ---------------- */

async function getManifest(force = false) {
  const now = Date.now();
  if (!force && cache.manifest && now - cache.at < 10 * 60 * 1000) return cache.manifest;
  const file = path.join(dirs.cache(), 'version_manifest.json');
  if (!force) {
    const disk = util.readJson(file, null);
    if (disk && disk.fetchedAt && now - disk.fetchedAt < 30 * 60 * 1000 && disk.data) {
      cache.manifest = disk.data;
      cache.at = disk.fetchedAt;
      return cache.manifest;
    }
  }
  const source = store.get().download.source;
  const data = await net.getJson(MANIFEST_URL, { source, timeout: 30000, retries: 2 });
  cache.manifest = data;
  cache.at = now;
  try { util.writeJson(file, { fetchedAt: now, data }); } catch (_) { /* ignore */ }
  return data;
}

async function getVersionMeta(id) {
  const manifest = await getManifest();
  const entry = manifest.versions.find((v) => v.id === id);
  if (!entry) throw new Error(`未找到版本：${id}`);
  return entry;
}

async function fetchVersionJson(id, { signal } = {}) {
  if (cache.versionJson.has(id)) return cache.versionJson.get(id);
  const meta = await getVersionMeta(id);
  const source = store.get().download.source;
  let json;
  try {
    // 镜像站对 /version/{id}/json 有专门接口，官方则走 meta.url
    json = await net.getJson(meta.url, { source, timeout: 30000, retries: 1 });
  } catch (err) {
    const mirror = `https://bmclapi2.bangbang93.com/version/${encodeURIComponent(id)}/json`;
    json = await net.getJson(mirror, { source: 'official', timeout: 30000, retries: 1 });
  }
  cache.versionJson.set(id, json);
  return json;
}

/* ---------------- 规则与依赖计算 ---------------- */

function ruleAllows(rules, features = {}) {
  if (!Array.isArray(rules) || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    let match = true;
    if (rule.os) {
      if (rule.os.name && rule.os.name !== OS_NAME) match = false;
      if (rule.os.arch && rule.os.arch !== OS_ARCH) match = false;
    }
    if (rule.features) {
      for (const [k, v] of Object.entries(rule.features)) {
        if (!!features[k] !== !!v) { match = false; break; }
      }
    }
    if (match) allowed = rule.action === 'allow';
  }
  return allowed;
}

function libPathFromName(name) {
  // group:artifact:version[:classifier][@ext]
  const [body, extRaw] = name.split('@');
  const parts = body.split(':');
  const [group, artifact, version, classifier] = parts;
  const ext = extRaw || 'jar';
  const fileName = `${artifact}-${version}${classifier ? '-' + classifier : ''}.${ext}`;
  return path.posix.join(group.replace(/\./g, '/'), artifact, version, fileName);
}

function nativesClassifiers(lib) {
  const out = [];
  if (lib.natives && lib.natives[OS_NAME]) {
    const classifier = lib.natives[OS_NAME].replace('${arch}', OS_ARCH === 'x86_64' ? '64' : '32');
    out.push({ classifier, file: lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers[classifier] });
  }
  // 现代 LWJGL3：独立 natives 条目
  if (!lib.natives && /:natives-/.test(lib.name || '')) {
    out.push({ classifier: 'entry', file: lib.downloads && lib.downloads.artifact, inline: true });
  }
  return out;
}

/**
 * 计算某个版本要下载/使用的所有库与资源
 */
function planLibraries(version) {
  const libs = [];
  const natives = [];
  for (const lib of version.libraries || []) {
    if (lib.rules && !ruleAllows(lib.rules)) continue;
    const dl = lib.downloads || {};
    const klass = nativesClassifiers(lib);
    if (klass.length) {
      for (const k of klass) {
        const info = k.file || (k.classifier !== 'entry' ? {
          path: libPathFromName(`${lib.name}:${k.classifier}`),
          url: (lib.url || 'https://libraries.minecraft.net/') + libPathFromName(`${lib.name}:${k.classifier}`)
        } : null);
        if (info) natives.push({ name: lib.name, path: info.path || libPathFromName(lib.name), url: info.url, sha1: info.sha1, size: info.size });
      }
    }
    const artifact = dl.artifact;
    if (artifact && artifact.url) {
      // natives 专属条目（名字带 :natives-）不进 classpath
      if (/:natives-/.test(lib.name || '')) continue;
      libs.push({ name: lib.name, path: artifact.path, url: artifact.url, sha1: artifact.sha1, size: artifact.size });
    } else if (!artifact && lib.name && !/:natives-/.test(lib.name)) {
      const rel = libPathFromName(lib.name);
      libs.push({ name: lib.name, path: rel, url: (lib.url || 'https://libraries.minecraft.net/') + rel });
    }
  }
  return { libs, natives };
}

function javaMajorFor(version) {
  if (version.javaVersion && version.javaVersion.majorVersion) return version.javaVersion.majorVersion;
  const id = String(version.id || version.inheritsFrom || '');
  const m = id.match(/^1\.(\d+)/);
  if (!m) return 21;
  const minor = Number(m[1]);
  if (minor >= 21) return 21;
  if (minor >= 18) return 17;
  if (minor >= 17) return 16;
  return 8;
}

/* ---------------- 本地版本扫描 ---------------- */

function versionDirById(id) { return path.join(mcDir(), 'versions', id); }
function versionJsonPath(id) { return path.join(versionDirById(id), id + '.json'); }

function detectLoader(json) {
  const text = JSON.stringify(json.mainClass || '') + JSON.stringify((json.libraries || []).map((l) => l.name));
  if (/fabric/i.test(text)) return 'fabric';
  if (/quilt/i.test(text)) return 'quilt';
  if (/neoforge/i.test(text)) return 'neoforge';
  if (/forge/i.test(text)) return 'forge';
  return 'vanilla';
}

function javaMajorFromChain(json, depth = 0) {
  if (json.javaVersion && json.javaVersion.majorVersion) return json.javaVersion.majorVersion;
  if (json.inheritsFrom && depth < 5) {
    const parent = util.readJson(versionJsonPath(json.inheritsFrom), null);
    if (parent) return javaMajorFromChain(parent, depth + 1);
  }
  return javaMajorFor(json);
}

/** 沿 inheritsFrom 找到最底层的原版版本 id */
function chainBaseId(id) {
  const seen = new Set();
  let cur = id;
  let depth = 0;
  while (cur && depth++ < 8 && !seen.has(cur)) {
    seen.add(cur);
    const json = util.readJson(versionJsonPath(cur), null);
    if (!json) break;
    if (!json.inheritsFrom) return cur;
    cur = json.inheritsFrom;
  }
  return cur || id;
}

/** 从任意版本 id 里提取 Minecraft 版本号（优先取形如 1.x 的段，取最后一个） */
function mcVersionFromId(id) {
  const hits = [...String(id || '').matchAll(/(?<![\d.])(\d+\.\d+(?:\.\d+)?)/g)]
    .map((m) => m[1])
    .filter((v) => v.startsWith('1.'));
  return hits.length ? hits[hits.length - 1] : '';
}

/** 严格匹配「1.x / 1.x.y」形式的版本号 */
function strictMcVersion(id) {
  const m = String(id || '').match(/^(\d+\.\d+(?:\.\d+)?)$/);
  return m ? m[1] : '';
}

/** 自包含版本（PCL2 整合包常见）：从客户端 jar 里的 version.json 读真实 MC 版本 */
function mcVersionFromJar(id) {
  try {
    const jar = path.join(versionDirById(id), id + '.jar');
    if (!fs.existsSync(jar)) return '';
    const buf = readFileFromZip(jar, 'version.json');
    if (!buf) return '';
    const data = JSON.parse(buf.toString('utf8'));
    const v = data.id || data.name || '';
    return strictMcVersion(v) || mcVersionFromId(v);
  } catch (_) {
    return '';
  }
}

/** 从库列表里的特征依赖推断 MC 版本（forge/fabric/neoforge/optifine） */
function mcVersionFromLibraries(json) {
  const names = (json.libraries || []).map((l) => l.name || '').join(' ');
  const patterns = [
    /net\.fabricmc:intermediary:(\d+\.\d+(?:\.\d+)?)/,
    /net\.fabricmc:yarn:(\d+\.\d+(?:\.\d+)?)/,
    /net\.minecraftforge:(?:fmlloader|forge|fmlearlydisplay):(\d+\.\d+(?:\.\d+)?)-/,
    /net\.neoforged:(?:neoforge|fmlloader):(\d+\.\d+)\./,
    /optifine:OptiFine:(\d+\.\d+(?:\.\d+)?)_/
  ];
  for (const re of patterns) {
    const m = names.match(re);
    if (m) {
      const v = m[1];
      if (/^\d+\.\d+$/.test(v) && !v.startsWith('1.')) {
        // neoforge 21.1 -> 1.21.1
        return '1.' + v;
      }
      return v;
    }
  }
  return '';
}

/** 查找版本自带图标（PCL2 的 logo.png / icon.png / pack.png 等） */
function findIcon(dir) {
  const candidates = ['icon.png', 'logo.png', 'pack.png', 'PCL/logo.png', 'PCL/Logo.png', 'PCL/icon.png'];
  const toUrl = (file) => 'file:///' + file.replace(/\\/g, '/') + '?t=' + Math.floor(fs.statSync(file).mtimeMs);
  for (const rel of candidates) {
    const file = path.join(dir, rel);
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 100) return toUrl(file);
    } catch (_) { /* ignore */ }
  }
  try {
    const hit = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /^(icon|logo|pack)\.(png|jpe?g|webp)$/i.test(e.name))
      .map((e) => path.join(dir, e.name))[0];
    if (hit) return toUrl(hit);
  } catch (_) { /* ignore */ }
  return '';
}

let scanCache = { at: 0, list: null };
function scanVersionsCached() {
  if (scanCache.list && Date.now() - scanCache.at < 2000) return scanCache.list;
  const list = scanVersions();
  scanCache = { at: Date.now(), list };
  return list;
}

function scanVersions() {
  const root = path.join(mcDir(), 'versions');
  const out = [];
  let dirsList = [];
  try { dirsList = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return out; }
  const parents = new Set();
  for (const dir of dirsList) {
    const id = dir.name;
    const jsonFile = path.join(root, id, id + '.json');
    const json = util.readJson(jsonFile, null);
    if (!json) continue;
    if (json.inheritsFrom) parents.add(json.inheritsFrom);
    const stats = (() => { try { return fs.statSync(jsonFile); } catch (_) { return null; } })();
    const jar = path.join(root, id, id + '.jar');
    let mods = 0;
    try {
      const gameDir = path.join(root, id);
      for (const candidate of ['mods', path.join('..', '..', 'mods')]) {
        const p = path.join(gameDir, candidate);
        if (fs.existsSync(p)) { mods = fs.readdirSync(p).filter((f) => f.endsWith('.jar')).length; break; }
      }
    } catch (_) { /* ignore */ }
    const baseId = json.inheritsFrom ? chainBaseId(id) : id;
    const chainOk = !json.inheritsFrom ? true : (fs.existsSync(versionJsonPath(baseId)) && !(util.readJson(versionJsonPath(baseId), {}) || {}).inheritsFrom);
    let mcVersion = '';
    if (chainOk) mcVersion = strictMcVersion(baseId);
    if (!mcVersion) mcVersion = mcVersionFromJar(id) || mcVersionFromLibraries(json);
    // 加载器识别：自身 json 没特征时沿 inheritsFrom 向上找（如整合包只写 inheritsFrom）
    let loader = detectLoader(json);
    if (loader === 'vanilla' && json.inheritsFrom) {
      let cur = json;
      for (let depth = 0; depth < 5 && cur && cur.inheritsFrom; depth++) {
        const parent = util.readJson(versionJsonPath(cur.inheritsFrom), null);
        if (!parent) break;
        const dl = detectLoader(parent);
        if (dl !== 'vanilla') { loader = dl; break; }
        cur = parent;
      }
    }
    const packMeta = (() => { try { return util.readJson(path.join(root, id, '.obsidian-pack.json'), null); } catch (_) { return null; } })();
    out.push({
      id,
      name: json.id || id,
      type: json.type || 'release',
      mainClass: json.mainClass || '',
      inheritsFrom: json.inheritsFrom || '',
      baseId,
      mcVersion,
      loader,
      javaMajor: javaMajorFromChain(json),
      hasJar: fs.existsSync(jar),
      mods,
      sizeBytes: stats ? stats.size : 0,
      installedAt: stats ? stats.mtimeMs : 0,
      icon: findIcon(path.join(root, id)),
      isModpack: !!packMeta,
      packSource: (packMeta && packMeta.source) || '',
      title: (packMeta && packMeta.title) || '',
      isolated: fs.existsSync(path.join(root, id, 'mods')) || fs.existsSync(path.join(root, id, 'saves'))
    });
  }
  // 被其它版本继承的原版版本：标记出来，界面默认折叠
  for (const v of out) {
    // 被其他版本继承、且自身没有独立 mods/saves 的版本 = 父版本（加载器/原版底座），默认折叠
    v.isParent = parents.has(v.id) && !v.isolated;
  }
  out.sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
  return out;
}

function readVersionJson(id) {
  const file = versionJsonPath(id);
  const json = util.readJson(file, null);
  if (!json) throw new Error(`版本 ${id} 未安装`);
  return json;
}

/** 库去重键：group:artifact[:classifier]（忽略版本，避免父/子版本同名库重复进 classpath） */
function libKey(name) {
  const [body] = String(name || '').split('@');
  const parts = body.split(':');
  if (parts.length < 2) return String(name);
  return `${parts[0]}:${parts[1]}${parts[3] ? ':' + parts[3] : ''}`;
}

/** 合并继承链，得到可直接启动的完整版本描述 */
function resolveVersion(id) {
  const chain = [];
  const seen = new Set();
  let cur = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const json = readVersionJson(cur);
    chain.push(json);
    cur = json.inheritsFrom;
  }
  if (!chain.length) throw new Error('版本链为空');
  const base = chain[chain.length - 1];
  // 沿链从上往下取第一个有值的字段：整合包 → 加载器 → 原版，中间的加载器不能被跳过
  const top = (key) => {
    for (const v of chain) {
      if (v[key] !== undefined && v[key] !== null && v[key] !== '') return v[key];
    }
    return undefined;
  };
  const merged = {
    id,
    type: top('type') || 'release',
    mainClass: top('mainClass'),
    assetIndex: top('assetIndex'),
    assets: top('assets'),
    downloads: top('downloads'),
    javaVersion: top('javaVersion'),
    logging: top('logging'),
    libraries: [],
    arguments: { game: [], jvm: [] },
    minecraftArguments: top('minecraftArguments') || ''
  };
  // 子版本库优先；同一 group:artifact 只保留第一个（加载器的版本）
  const libKeys = new Set();
  for (let i = 0; i < chain.length; i++) {
    const v = chain[i];
    for (const lib of v.libraries || []) {
      const key = libKey(lib.name);
      if (libKeys.has(key)) continue;
      libKeys.add(key);
      merged.libraries.push(lib);
    }
  }
  // 参数合并：按选项去重，子层（加载器）优先，缺失的才从父层补
  // 叠加两套 -cp / -p 会把客户端 jar 塞进模块路径，触发 module ResolutionException
  const VALUE_FLAGS = new Set(['-cp', '-classpath', '--class-path', '-p', '--module-path', '--add-modules', '--add-opens', '--add-exports', '--patch-module', '--limit-modules']);
  const jvmKeys = new Set();
  const gameKeys = new Set();
  for (let i = 0; i < chain.length; i++) {
    const args = chain[i].arguments;
    if (!args) continue;
    // JVM 参数
    const jvm = Array.isArray(args.jvm) ? args.jvm : [];
    for (let k = 0; k < jvm.length; k++) {
      const tok = jvm[k];
      if (typeof tok !== 'string') { merged.arguments.jvm.push(tok); continue; }
      let key = '';
      let takesValue = false;
      // 可重复的选项（--add-opens / --add-exports / --add-modules ...）：按「参数+值」去重
      const REPEATABLE = new Set(['--add-opens', '--add-exports', '--add-modules', '--patch-module', '--limit-modules']);
      if (VALUE_FLAGS.has(tok)) {
        const val = (k + 1 < jvm.length && typeof jvm[k + 1] === 'string') ? jvm[k + 1] : '';
        key = REPEATABLE.has(tok) ? tok + '=' + val : tok;
        takesValue = true;
      } else if (tok.startsWith('-D')) key = tok.split('=')[0];
      else if (tok.startsWith('-X') || tok.startsWith('--enable')) key = tok.split('=')[0];
      if (!key) { merged.arguments.jvm.push(tok); continue; }
      if (jvmKeys.has(key)) { if (takesValue) k++; continue; }
      jvmKeys.add(key);
      merged.arguments.jvm.push(tok);
      if (takesValue && k + 1 < jvm.length) { merged.arguments.jvm.push(jvm[k + 1]); k++; }
    }
    // 游戏参数
    const game = Array.isArray(args.game) ? args.game : [];
    for (let k = 0; k < game.length; k++) {
      const tok = game[k];
      if (typeof tok !== 'string' || !tok.startsWith('--')) { merged.arguments.game.push(tok); continue; }
      const key = tok.split('=')[0];
      if (gameKeys.has(key)) { if (k + 1 < game.length && typeof game[k + 1] === 'string') k++; continue; }
      gameKeys.add(key);
      merged.arguments.game.push(tok);
    }
  }

  // jar 所在版本：从继承链底部往上找带 downloads.client 的
  const jarOwner = chain.slice().reverse().find((v) => v.downloads && v.downloads.client) || base;
  merged.jarId = jarOwner.id;
  merged.clientJar = path.join(versionDirById(jarOwner.id), jarOwner.id + '.jar');
  merged.dir = versionDirById(id);
  merged.isVanilla = chain.length === 1;
  merged.chainIds = chain.map((v) => v.id);
  return merged;
}

/* ---------------- 安装 ---------------- */

async function installVersion(id, { skipAssets, force = false, signal } = {}) {
  const cfg = store.get();
  const root = mcDir();
  const task = createTask({ title: `安装 ${id}`, scope: 'install' });
  const source = cfg.download.source;
  const concurrency = Math.max(4, Number(cfg.download.concurrency) || 16);
  const abortSignal = signal;
  try {
    task.update({ percent: 1, detail: '获取版本信息…' });
    const json = await fetchVersionJson(id);
    const vdir = util.ensureDir(path.join(root, 'versions', id));
    util.writeJson(path.join(vdir, id + '.json'), json);

    const { libs, natives } = planLibraries(json);
    const libRoot = path.join(root, 'libraries');
    const files = [];

    // 客户端 jar
    if (json.downloads && json.downloads.client && json.downloads.client.url) {
      files.push({ file: path.join(vdir, id + '.jar'), url: json.downloads.client.url, sha1: json.downloads.client.sha1, size: json.downloads.client.size });
    }
    for (const lib of libs) {
      files.push({ file: path.join(libRoot, lib.path), url: lib.url, sha1: lib.sha1, size: lib.size });
    }
    for (const nat of natives) {
      files.push({ file: path.join(libRoot, nat.path), url: nat.url, sha1: nat.sha1, size: nat.size });
    }

    task.update({ percent: 3, detail: `下载核心文件（${files.length} 个）…` });
    const coreResult = await net.downloadMany(files, {
      concurrency,
      source,
      label: '核心文件',
      signal: abortSignal,
      onProgress: (p) => task.update({ percent: 3 + p.percent * 0.55, detail: `${p.files}/${p.totalFiles} 文件 · ${util.formatBytes(p.speed)}/s`, speed: p.speed })
    });
    if (coreResult.errors && coreResult.errors.length) {
      throw new Error(`有 ${coreResult.errors.length} 个核心文件下载失败：${coreResult.errors.slice(0, 2).map((e) => e.file ? path.basename(e.file) : e).join('、')}`);
    }

    // 解压 natives（只取当前架构的 dll，并摊平到目录根）
    task.update({ percent: 60, detail: '解压本地库…' });
    const nativesDir = util.ensureDir(path.join(vdir, 'natives'));
    const isNativeFile = (name) => {
      if (name.endsWith('/')) return false;
      if (name.includes('META-INF')) return false;
      if (!/\.(dll|so|dylib)$/i.test(name)) return false;
      if (/\/(arm64|aarch64|i386|x86)\//i.test(name)) return false; // 跳过其它架构
      return true;
    };
    for (const nat of natives) {
      const jar = path.join(libRoot, nat.path);
      if (!fs.existsSync(jar)) continue;
      try { await unzip(jar, nativesDir, { filter: isNativeFile, flatten: true }); } catch (err) { log('natives', `解压失败 ${nat.name}: ${err.message}`, 'warn'); }
    }

    // 资源
    if (!skipAssets) {
      task.update({ percent: 62, detail: '读取资源索引…' });
      const idx = json.assetIndex;
      if (idx && idx.url) {
        const indexPath = path.join(root, 'assets', 'indexes', idx.id + '.json');
        const index = await net.getJson(idx.url, { source, signal: abortSignal });
        util.writeJson(indexPath, index);
        const objects = index.objects || {};
        const assetFiles = Object.entries(objects).map(([name, v]) => ({
          file: path.join(root, 'assets', 'objects', v.hash.slice(0, 2), v.hash),
          url: `https://resources.download.minecraft.net/${v.hash.slice(0, 2)}/${v.hash}`,
          sha1: v.hash,
          size: v.size
        }));
        task.update({ percent: 64, detail: `下载游戏资源（${assetFiles.length} 个文件，约 ${util.formatBytes(idx.totalSize || 0)}）…` });
        const assetResult = await net.downloadMany(assetFiles, {
          concurrency: Math.max(concurrency, 64),
          source,
          label: '游戏资源',
          signal: abortSignal,
          onProgress: (p) => task.update({ percent: 64 + p.percent * 0.34, detail: `${p.files}/${p.totalFiles} 资源 · ${util.formatBytes(p.speed)}/s`, speed: p.speed })
        });
        if (assetResult.errors && assetResult.errors.length) {
          log('version', `有 ${assetResult.errors.length} 个资源文件下载失败（不影响启动，可稍后重装补齐）`, 'warn');
        }
        // 旧版虚拟资源目录
        if (index.virtual) {
          const virt = util.ensureDir(path.join(root, 'assets', 'virtual', index.id));
          for (const [name, v] of Object.entries(objects)) {
            const from = path.join(root, 'assets', 'objects', v.hash.slice(0, 2), v.hash);
            const to = path.join(virt, name);
            try { util.ensureDir(path.dirname(to)); if (fs.existsSync(from)) fs.copyFileSync(from, to); } catch (_) { /* ignore */ }
          }
        }
      }
    } else {
      task.update({ percent: 96, detail: '已跳过游戏资源下载' });
    }

    util.writeJson(path.join(vdir, '.obsidian-install.json'), { installedAt: Date.now(), id, javaMajor: javaMajorFor(json) });
    task.done({ detail: '安装完成' });
    log('version', `已安装版本 ${id}`, 'ok');
    return { ok: true, id };
  } catch (err) {
    task.fail(err);
    log('version', `安装 ${id} 失败：${err.message}`, 'error');
    throw err;
  }
}

async function deleteVersion(id, { removeFiles = false } = {}) {
  const cfg = store.get();
  const dir = versionDirById(id);
  if (removeFiles) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (cfg.selectedVersion === id) store.patch({ selectedVersion: '' });
  return { ok: true };
}

async function openVersionFolder(id) { return versionDirById(id); }

/** 供 UI 展示：可安装的版本列表（带类型/发布日期/是否已安装） */
async function listInstallable({ type = 'release', limit = 80, force = false } = {}) {
  const manifest = await getManifest(force);
  const installed = new Set(scanVersions().map((v) => v.id));
  const list = manifest.versions
    .filter((v) => (type === 'all' ? true : type === 'snapshot' ? v.type === 'snapshot' : v.type === 'release'))
    .slice(0, limit)
    .map((v) => ({ id: v.id, type: v.type, released: v.releaseTime, installed: installed.has(v.id) }));
  return { latest: manifest.latest, versions: list };
}

module.exports = { scanVersionsK: scanVersionsCached, scanVersionsCached,
  mcDir,
  getManifest,
  fetchVersionJson,
  getVersionMeta,
  scanVersions,
  readVersionJson,
  resolveVersion,
  installVersion,
  deleteVersion,
  openVersionFolder,
  listInstallable,
  planLibraries,
  javaMajorFor,
  versionDirById,
  versionJsonPath,
  ruleAllows,
  detectLoader
};
