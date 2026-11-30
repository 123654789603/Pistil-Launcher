'use strict';
const fs = require('fs');
const path = require('path');
const { unzip, readFileFromZip, listEntries } = require('./zip');
const mcmeta = require('./mcmeta');
const instances = require('./instances');
const store = require('./store');

function safeJson(text, fallback) {
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

function mcRangeToVersions(spec) {
  if (!spec) return [];
  const out = [];
  const re = /(\d+\.\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(String(spec)))) out.push(m[1]);
  return [...new Set(out)];
}

function loaderFromEntries(names) {
  if (names.includes('fabric.mod.json')) return 'fabric';
  if (names.includes('META-INF/neoforge.mods.toml')) return 'neoforge';
  if (names.includes('META-INF/mods.toml')) return 'forge';
  return '';
}

function inspectJar(file) {
  const names = listEntries(file);
  const loader = loaderFromEntries(names);
  let name = path.basename(file, '.jar');
  let version = '';
  let id = '';
  let mc = '';
  const deps = [];
  if (names.includes('fabric.mod.json')) {
    const j = safeJson(readFileFromZip(file, 'fabric.mod.json').toString('utf8'), {}) || {};
    id = j.id || id;
    name = j.name || name;
    version = j.version || version;
    mc = (j.depends && (j.depends.minecraft || j.depends['minecraft'])) || '';
    if (j.depends) for (const [k, v] of Object.entries(j.depends)) if (k !== 'minecraft' && k !== 'fabricloader') deps.push({ id: k, version: String(v) });
  } else if (names.includes('META-INF/mods.toml') || names.includes('META-INF/neoforge.mods.toml')) {
    const file2 = names.includes('META-INF/neoforge.mods.toml') ? 'META-INF/neoforge.mods.toml' : 'META-INF/mods.toml';
    const txt = readFileFromZip(file, file2).toString('utf8');
    const grab = (k) => { const m = txt.match(new RegExp(k + '\\s*=\\s*"([^"]+)"', 'i')); return m ? m[1] : ''; };
    id = grab('modId');
    name = grab('displayName') || name;
    version = grab('version') || version;
    const mcMatch = txt.match(/modId\s*=\s*"minecraft"[\s\S]{0,220}?versionRange\s*=\s*"([^"]+)"/i);
    if (mcMatch) mc = mcMatch[1];
  } else if (names.includes('mcmod.info')) {
    const j = safeJson(readFileFromZip(file, 'mcmod.info').toString('utf8'), null);
    const first = Array.isArray(j) ? j[0] : (j && (j.modList || [])[0]);
    if (first) { id = first.modid || first.modId || id; name = first.name || name; version = first.version || version; mc = first.mcversion || first.mcVersion || ''; }
  }
  const mcVersions = mcRangeToVersions(mc);
  return {
    file, name, ext: '.jar', type: 'mod',
    meta: {
      id, version, loader, mc, mcVersions, deps,
      label: [name, version ? 'v' + version : '', loader ? loader[0].toUpperCase() + loader.slice(1) : ''].filter(Boolean).join(' · ')
    }
  };
}

function inspectArchive(file) {
  const ext = path.extname(file).toLowerCase();
  const names = listEntries(file);
  if (names.some((n) => n.endsWith('level.dat')) || names.some((n) => /^[^/]+\/level\.dat$/.test(n))) {
    return { file, name: path.basename(file, ext), ext, type: 'world', meta: { label: 'Minecraft 存档' } };
  }
  if (names.includes('modrinth.index.json') || names.includes('manifest.json') || names.includes('minecraftinstance.json')) {
    return { file, name: path.basename(file, ext), ext, type: 'pack', meta: { label: '整合包' } };
  }
  if (names.includes('pack.mcmeta')) return { file, name: path.basename(file, ext), ext, type: 'resourcepack', meta: { label: '资源包 / 数据包' } };
  return { file, name: path.basename(file, ext), ext, type: 'archive', meta: { label: '压缩包' } };
}

function matchVersions(type, meta) {
  const versions = mcmeta.scanVersionsCached();
  const loader = (meta && meta.loader) || '';
  const wanted = (meta && meta.mcVersions) || [];
  const scored = versions.map((v) => {
    let score = 0;
    if (wanted.length) {
      if (wanted.includes(v.mcVersion)) score += 6;
      else score -= 4;
    }
    if (loader && v.loader === loader) score += 4;
    else if (loader && v.loader) score -= 2;
    if (type === 'mod' && /fabric/i.test(v.id) && loader === 'fabric') score += 1;
    return { id: v.id, name: v.title || v.name || v.id, mcVersion: v.mcVersion, loader: v.loader, score };
  }).sort((a, b) => b.score - a.score);
  return scored;
}

async function inspectFiles(paths) {
  const files = [];
  for (const file of paths || []) {
    try {
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      let info;
      if (ext === '.jar') info = inspectJar(file);
      else if (ext === '.zip' || ext === '.mrpack' || ext === '.7z') info = inspectArchive(file);
      else info = { file, name: path.basename(file), ext, type: 'unknown', meta: { label: '未知文件' } };
      info.matches = matchVersions(info.type, info.meta).slice(0, 8);
      files.push(info);
    } catch (err) {
      files.push({ file, name: path.basename(file), ext: path.extname(file), type: 'error', error: err.message, meta: { label: '无法识别' }, matches: [] });
    }
  }
  return { files };
}

async function installFiles({ files = [], targetVersion = '' } = {}) {
  const versionId = targetVersion || store.get().selectedVersion;
  if (!versionId) throw new Error('没有选择要安装到的版本');
  const installed = [];
  for (const item of files) {
    const file = item && (item.file || item.path);
    if (!file || !fs.existsSync(file)) continue;
    const type = item.type;
    const base = path.basename(file);
    if (type === 'mod') {
      const dir = instances.subdir(versionId, 'mods');
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, base);
      fs.copyFileSync(file, dest);
      installed.push({ type, file: dest, name: base });
    } else if (type === 'world') {
      const dir = path.join(instances.dirFor(versionId), 'saves');
      fs.mkdirSync(dir, { recursive: true });
      const name = path.basename(file, path.extname(file));
      let dest = path.join(dir, name);
      let n = 1;
      while (fs.existsSync(dest)) { dest = path.join(dir, name + '_' + n++); }
      fs.mkdirSync(dest, { recursive: true });
      await unzip(file, dest);
      installed.push({ type, file: dest, name: path.basename(dest) });
    } else if (type === 'resourcepack') {
      const dir = path.join(instances.dirFor(versionId), 'resourcepacks');
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, base);
      fs.copyFileSync(file, dest);
      installed.push({ type, file: dest, name: base });
    }
  }
  return { ok: true, version: versionId, installed };
}

module.exports = { inspectFiles, installFiles };
