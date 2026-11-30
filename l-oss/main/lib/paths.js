'use strict';
/* 统一路径规划：启动器数据目录 / 全局面板 / 缓存 */
const path = require('path');
const fs = require('fs');
const os = require('os');

/** 数据目录名（英文品牌名，避免中文路径带来的兼容问题） */
const APP_DIR_NAME = 'PistilLauncher';
const APP_DIR_NAME_PORTABLE = 'PistilLauncherData';
/** 旧品牌（曜石启动器）的数据目录名：改名后首次启动时自动迁移 */
const LEGACY_DIR_NAMES = ['ObsidianLauncher', 'ObsidianLauncherData'];
const appDataBase = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
let appDataRoot = path.join(appDataBase, APP_DIR_NAME);

/** 复制完成后尽力清理源目录：被占用的文件跳过，不因个别文件失败而留下整份副本 */
function removeTreeBestEffort(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { removeTreeBestEffort(p); continue; }
    try { fs.unlinkSync(p); } catch (_) { /* 被占用的文件留着 */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* 目录非空/被占用则保留 */ }
}

/** 把旧数据目录搬到新目录：同盘直接 rename（瞬间完成）；目录本身被占用时逐个搬子项 */
function moveTree(from, to) {
  try {
    fs.renameSync(from, to);
    return true;
  } catch (_) { /* 目录句柄被占用（Explorer/杀软），继续逐个搬子项 */ }
  let entries;
  try { entries = fs.readdirSync(from, { withFileTypes: true }); } catch (_) { return false; }
  try { fs.mkdirSync(to, { recursive: true }); } catch (_) { return false; }
  let ok = true;
  for (const e of entries) {
    const s = path.join(from, e.name);
    const d = path.join(to, e.name);
    if (e.isDirectory()) {
      // 先试整体改名；被占用（EPERM/EBUSY）时退回复制，源目录能删就删、删不掉就留着
      try {
        fs.renameSync(s, d);
        continue;
      } catch (_) { /* 继续走复制兜底 */ }
      try {
        fs.cpSync(s, d, { recursive: true, force: true, errorOnExist: false });
        removeTreeBestEffort(s); // 尽力删源：被占用（正在被游戏的 JRE 等）就留一点残留
      } catch (_) { ok = false; }
      continue;
    }
    try {
      fs.renameSync(s, d);
    } catch (_) {
      try { fs.copyFileSync(s, d); fs.unlinkSync(s); } catch (_) { ok = false; }
    }
  }
  return ok;
}

function migrateDir(from, to) {
  try {
    if (!from || !to || from === to) return false;
    if (fs.existsSync(to)) return false;      // 新目录已在：说明迁移过了
    if (!fs.existsSync(from)) return false;   // 没有旧目录：全新安装
    const done = moveTree(from, to);
    try { fs.writeFileSync(path.join(to, '.migrated-from-obsidian.txt'), new Date().toISOString(), 'utf8'); } catch (_) { /* ignore */ }
    return done;
  } catch (_) { return false; }
}

function init(app) {
  // 便携模式：可执行文件旁存在 portable.txt 时，数据放在启动器同目录
  try {
    const exeDir = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..', '..');
    if (fs.existsSync(path.join(exeDir, 'portable.txt'))) {
      const portableRoot = path.join(exeDir, APP_DIR_NAME_PORTABLE);
      for (const legacy of LEGACY_DIR_NAMES) {
        migrateDir(path.join(exeDir, legacy), portableRoot);
      }
      if (fs.existsSync(path.join(portableRoot, 'config.json')) || fs.existsSync(portableRoot)) {
        appDataRoot = portableRoot;
      }
    }
  } catch (_) { /* 保底用 APPDATA */ }
}

function root() { return appDataRoot; }
function at(...parts) { return path.join(appDataRoot, ...parts); }

const dirs = {
  root: () => at(),
  cache: () => at('cache'),
  logs: () => at('logs'),
  wallpapers: () => at('wallpapers'),
  music: () => at('music'),
  java: () => at('java'),
  relay: () => at('relay'),
  config: () => at('config.json'),
  accounts: () => at('accounts.json'),
  rooms: () => at('rooms.json'),
  serverDir: () => at('servers'),
  downloads: () => at('downloads')
};

function ensure(...parts) {
  const p = path.join(...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

/** 确保所有基础目录存在 */
function ensureAll() {
  for (const fn of Object.values(dirs)) {
    if (fn === dirs.config || fn === dirs.accounts || fn === dirs.rooms) continue;
    try { fs.mkdirSync(fn(), { recursive: true }); } catch (_) { /* ignore */ }
  }
}

function minecraftDir(settings) {
  return settings && settings.gameDir ? settings.gameDir : at('.minecraft');
}

/* 模块加载时立刻做旧目录迁移：必须早于任何 log()/ensureAll()，
   否则日志会先把新目录建出来，迁移就被判定成「已迁移过」而跳过。 */
try {
  const legacyRoot = path.join(appDataBase, 'ObsidianLauncher');
  migrateDir(legacyRoot, appDataRoot);
  // 迁移没成功（目录被独占/权限异常）：退回旧目录，绝不用空配置覆盖用户数据
  if (!fs.existsSync(appDataRoot) && fs.existsSync(path.join(legacyRoot, 'config.json'))) {
    appDataRoot = legacyRoot;
  }
} catch (_) { /* ignore */ }

module.exports = { init, root, at, dirs, ensure, ensureAll, minecraftDir };
