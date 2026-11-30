'use strict';
/* 内置插件后端：种子结构扫描 / 存档备份 / 模组体检 */
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const store = require('./store');
const mcmeta = require('./mcmeta');
const instances = require('./instances');
const { listEntries, readFileFromZip } = require('./zip');

function selectedVersion() {
  return store.get().selectedVersion || '';
}
function modsDir() {
  const v = selectedVersion();
  if (!v) return '';
  return instances.subdir(v, 'mods');
}
function savesDir() {
  const v = selectedVersion();
  if (!v) return '';
  return path.join(instances.dirFor(v), 'saves');
}
function backupsRoot() {
  const dir = path.join(app.getPath('userData'), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeName(v) { return String(v || '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80); }

function scanStructures() {
  const dir = modsDir();
  const version = selectedVersion();
  const categories = [];
  const bosses = [];
  if (!dir || !fs.existsSync(dir)) return { version, categories, bosses };
  let jars = [];
  try { jars = fs.readdirSync(dir).filter((f) => /\.jar$/i.test(f)).slice(0, 220); } catch (_) { return { version, categories, bosses }; }
  for (const jar of jars) {
    const file = path.join(dir, jar);
    let entries = [];
    try { entries = listEntries(file); } catch (_) { continue; }
    const structures = [];
    for (const e of entries) {
      if (!/\.json$/i.test(e)) continue;
      if (!/\/worldgen\/structures?\//i.test(e) && !/\/structures?\//i.test(e)) continue;
      const base = path.basename(e, '.json');
      if (/^structure_set$|^template_pool$/i.test(base)) continue;
      structures.push(base.replace(/[_-]+/g, ' '));
    }
    const bossNames = [];
    for (const e of entries) {
      if (!/\.json$/i.test(e)) continue;
      if (!/boss/i.test(e)) continue;
      const base = path.basename(e, '.json').replace(/[_-]+/g, ' ');
      if (!bossNames.includes(base)) bossNames.push(base);
    }
    if (structures.length) {
      categories.push({
        mod: jar.replace(/\.jar$/i, '').slice(0, 50),
        structures: [...new Set(structures)].slice(0, 40)
      });
    }
    for (const b of bossNames.slice(0, 8)) bosses.push({ mod: jar.replace(/\.jar$/i, '').slice(0, 36), name: b });
  }
  return { version, categories, bosses };
}

function parseJarMeta(file) {
  let entries = [];
  try { entries = listEntries(file); } catch (_) { return null; }
  try {
    if (entries.includes('fabric.mod.json')) {
      const j = JSON.parse(readFileFromZip(file, 'fabric.mod.json').toString('utf8'));
      return { id: j.id || '', name: j.name || j.id || '', deps: Object.keys(j.depends || {}).filter((d) => d !== 'minecraft' && d !== 'fabricloader') };
    }
    const tomlName = entries.includes('META-INF/neoforge.mods.toml') ? 'META-INF/neoforge.mods.toml' : (entries.includes('META-INF/mods.toml') ? 'META-INF/mods.toml' : '');
    if (tomlName) {
      const txt = readFileFromZip(file, tomlName).toString('utf8');
      const ids = [...txt.matchAll(/modId\s*=\s*"([^"]+)"/gi)].map((m) => m[1]);
      const names = [...txt.matchAll(/displayName\s*=\s*"([^"]+)"/gi)].map((m) => m[1]);
      return { id: ids[0] || '', name: names[0] || ids[0] || '', deps: [...new Set(ids.slice(1).filter((x) => x !== 'minecraft' && x !== 'forge' && x !== 'neoforge'))] };
    }
    if (entries.includes('mcmod.info')) {
      const arr = JSON.parse(readFileFromZip(file, 'mcmod.info').toString('utf8'));
      const first = Array.isArray(arr) ? arr[0] : (arr && arr.modList && arr.modList[0]);
      if (first) return { id: first.modid || '', name: first.name || first.modid || '', deps: [] };
    }
  } catch (_) { /* ignore */ }
  return null;
}

function modDoctor() {
  const dir = modsDir();
  const version = selectedVersion();
  const jars = [];
  const byId = new Map();
  const errors = [];
  if (!dir || !fs.existsSync(dir)) return { version, jars: 0, mods: 0, duplicates: [], missing: [], errors: ['没有选择版本或 mods 目录不存在'] };
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /\.jar$/i.test(f)).slice(0, 300); } catch (_) { /* ignore */ }
  for (const f of files) {
    const meta = parseJarMeta(path.join(dir, f));
    if (!meta || !meta.id) { errors.push(f); continue; }
    jars.push({ file: f, id: meta.id, name: meta.name, deps: meta.deps || [] });
    if (!byId.has(meta.id)) byId.set(meta.id, []);
    byId.get(meta.id).push(f);
  }
  const duplicates = [];
  for (const [id, list] of byId) if (list.length > 1) duplicates.push({ id, files: list });
  const installed = new Set(byId.keys());
  const missing = [];
  for (const j of jars) for (const d of j.deps) if (!installed.has(d)) missing.push({ mod: j.name || j.id, file: j.file, dep: d });
  return { version, jars: files.length, mods: jars.length, duplicates, missing, errors: errors.slice(0, 30) };
}

function listSaves() {
  const dir = savesDir();
  if (!dir || !fs.existsSync(dir)) return { version: selectedVersion(), saves: [] };
  let dirs = [];
  try { dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { /* ignore */ }
  const saves = [];
  for (const d of dirs) {
    const p = path.join(dir, d.name);
    let stat = null;
    try { stat = fs.statSync(path.join(p, 'level.dat')); } catch (_) { continue; }
    let size = 0;
    try {
      for (const f of fs.readdirSync(p, { withFileTypes: true })) {
        if (f.isFile()) size += fs.statSync(path.join(p, f.name)).size;
        else if (f.isDirectory()) {
          const region = path.join(p, f.name);
          try { for (const r of fs.readdirSync(region)) { try { size += fs.statSync(path.join(region, r)).size; } catch (_) { /* ignore */ } } } catch (_) { /* ignore */ }
        }
      }
    } catch (_) { /* ignore */ }
    saves.push({ name: d.name, path: p, mtime: stat.mtimeMs, size });
  }
  saves.sort((a, b) => b.mtime - a.mtime);
  return { version: selectedVersion(), saves };
}

function listBackups() {
  const root = backupsRoot();
  const out = [];
  let versions = [];
  try { versions = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { /* ignore */ }
  for (const v of versions) {
    const vd = path.join(root, v.name);
    let items = [];
    try { items = fs.readdirSync(vd, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { /* ignore */ }
    for (const it of items) {
      const p = path.join(vd, it.name);
      let mtime = 0;
      try { mtime = fs.statSync(p).mtimeMs; } catch (_) { /* ignore */ }
      out.push({ version: v.name, name: it.name, path: p, mtime });
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

function backupSave(name) {
  const dir = savesDir();
  const src = path.join(dir, name || '');
  if (!name || !fs.existsSync(path.join(src, 'level.dat'))) throw new Error('存档不存在');
  const version = selectedVersion();
  const dest = path.join(backupsRoot(), safeName(version), safeName(name) + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return { ok: true, path: dest };
}

function restoreBackup(backupPath, targetName) {
  const root = path.resolve(backupsRoot());
  const src = path.resolve(backupPath || '');
  if (!src.startsWith(root + path.sep)) throw new Error('备份路径非法');
  if (!fs.existsSync(path.join(src, 'level.dat'))) throw new Error('备份中没有 level.dat');
  const dir = savesDir();
  const name = safeName(targetName || path.basename(src).replace(/-\d{4}-.*$/, '') || 'restored');
  let dest = path.join(dir, name);
  if (fs.existsSync(dest)) dest = path.join(dir, name + '-restored-' + Date.now());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  return { ok: true, path: dest };
}

module.exports = { scanStructures, modDoctor, listSaves, backupSave, listBackups, restoreBackup };
