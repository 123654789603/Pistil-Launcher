'use strict';
/* 版本实例目录：是否隔离、子目录创建 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const paths = require('./paths');
const mcmeta = require('./mcmeta');
const util = require('./util');

const SUBDIRS = ['mods', 'saves', 'resourcepacks', 'shaderpacks', 'config', 'logs', 'screenshots', 'datapacks'];

function isIsolated(versionId) {
  const cfg = store.get();
  if (!cfg.launch.isolation) return false;
  const dir = mcmeta.versionDirById(versionId);
  if (['mods', 'saves', 'config', 'shaderpacks', 'resourcepacks'].some((d) => fs.existsSync(path.join(dir, d)))) return true;
  try {
    const json = mcmeta.readVersionJson(versionId);
    return !!json.inheritsFrom;
  } catch (_) { return false; }
}

function dirFor(versionId) {
  const root = paths.minecraftDir(store.get());
  if (!versionId) return root;
  if (!isIsolated(versionId)) return root;
  const dir = path.join(root, 'versions', versionId);
  for (const sub of SUBDIRS) util.ensureDir(path.join(dir, sub));
  return dir;
}

function subdir(versionId, sub) {
  const dir = path.join(dirFor(versionId), sub);
  util.ensureDir(dir);
  return dir;
}

function listWorlds(versionId) {
  const dir = path.join(dirFor(versionId), 'saves');
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (_) { return []; }
}

module.exports = { isIsolated, dirFor, subdir, listWorlds, SUBDIRS };
