'use strict';
/* 配置存储：默认值 / 深合并 / 原子落盘 / 变更广播 */
const fs = require('fs');
const path = require('path');
const { dirs } = require('./paths');
const { readJson, writeJson } = require('./util');
const { send, bus } = require('./bus');

const DEFAULTS = {
  schema: 3,
  gameDir: '',
  selectedVersion: '',
  edition: 'java',
  account: { type: 'offline', name: 'Steve', uuid: '', accessToken: '', userType: 'legacy', avatar: '', xuid: '', skin: '' },
  accounts: [],
  java: {
    mode: 'auto',            // auto | manual
    path: '',
    memoryAuto: true,
    minMb: 1024,
    maxMb: 4096,
    extraArgs: '',
    autoMajor: 21,
    autoDownload: true       // 启动时缺少所需 Java 自动下载
  },
  launch: {
    fullscreen: false,
    width: 1280,
    height: 720,
    isolation: true,         // 版本隔离：每个版本独立存档/模组目录
    closeOnLaunch: false,
    autoJoinServer: ''
  },
  download: {
    source: 'auto',          // auto | mirror | official
    concurrency: 24,
    skipAssets: false,
    autoDependencies: true,
    dir: ''                  // 下载目录（默认 gameDir）
  },
  netplay: {
    relayUrl: 'http://127.0.0.1:39010',
    hubPort: 39011,
    nickname: '',
    terracottaPath: '',
    autoDetectLanPort: true
  },
  persona: {
    wallpaper: 'aurora',
    yuanqiWallpaper: null,
    yuanqiEnabled: false,
    customWallpaper: '',
    videoWallpaper: '',
    accent: '#4f8cff',
    blur: 22,
    dim: 26,
    radius: 14,
    fontScale: 1,
    cardOpacity: 68,
    liquidGlass: false,
    particles: true
  },
  settings: {
    animations: true,
    launchAnimation: true,
    launchFxStyle: 'nebula',
    sound: false,
    checkUpdate: true,
    language: 'zh-CN',
    theme: 'dark',
    showParentVersions: false,
    music: { enabled: false, volume: 55, track: 'bgm-1', background: null, backgroundEnabled: false },
    mobileCode: ''
  },
  servers: [],
  stats: { launches: 0, totalMs: 0 },
  meta: { lastVersionCheck: 0, launcherVersion: '1.0.0', firstRun: true }
};

let config = null;
let saveTimer = null;

function deepMerge(base, patch) {
  if (patch === null || patch === undefined) return base;
  if (Array.isArray(patch)) return patch.slice();
  if (typeof patch !== 'object') return patch;
  const out = (base && typeof base === 'object' && !Array.isArray(base)) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = deepMerge(out[k], v);
    else if (Array.isArray(v)) out[k] = v.slice();
    else out[k] = v;
  }
  return out;
}

function load() {
  const file = dirs.config();
  const raw = readJson(file, null);
  config = deepMerge(DEFAULTS, raw || {});
  // schema 2 -> 3：旧的固定镜像源改为自动择优（镜像节点不稳定时会卡大文件）
  if (!raw || (raw.schema || 1) < 3) {
    if (!raw || raw.download && raw.download.source === 'mirror') {
      config.download.source = 'auto';
    }
    config.schema = 3;
  }
  if (!raw) { saveNow(); }
  // schema 4：音乐台动态壁纸改为只作用于音乐台，清掉旧版本音乐面板写入启动器的壁纸
  if (!raw || (raw.schema || 1) < 4) {
    config.persona.yuanqiWallpaper = null;
    config.persona.yuanqiEnabled = false;
    config.schema = 4;
    saveNow();
  }
  if (!config.gameDir) {
    config.gameDir = path.join(dirs.root(), '.minecraft');
  }
  return config;
}

function get() {
  if (!config) load();
  return config;
}

function saveNow() {
  try {
    writeJson(dirs.config(), config);
  } catch (err) {
    send('ui:toast', { message: '配置保存失败：' + err.message, kind: 'error' });
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; saveNow(); }, 120);
}

function patch(next, opts = {}) {
  const before = JSON.stringify(config);
  config = deepMerge(config, next || {});
  if (JSON.stringify(config) === before) return config;
  scheduleSave();
  if (!opts.silent) send('config:changed', config);
  bus.emit('change', config, next);
  return config;
}

function replace(next) {
  config = deepMerge(DEFAULTS, next || {});
  saveNow();
  send('config:changed', config);
  bus.emit('change', config, next);
  return config;
}

function reset() {
  config = deepMerge(DEFAULTS, { gameDir: path.join(dirs.root(), '.minecraft') });
  saveNow();
  send('config:changed', config);
  bus.emit('change', config, {});
  return config;
}

/* ---------------- 账号 ---------------- */

function normalizeUuid(name) {
  // 离线模式 UUID 使用与官方一致的规则：md5("OfflinePlayer:"+name) 带版本位
  const crypto = require('crypto');
  const hash = crypto.createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  hash[6] = (hash[6] & 0x0f) | 0x30;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function getAccounts() {
  const cfg = get();
  const list = Array.isArray(cfg.accounts) ? cfg.accounts.slice() : [];
  if (!list.length && cfg.account && cfg.account.name) {
    list.push({ ...cfg.account, id: 'default' });
  }
  return list;
}

function currentAccount() {
  const cfg = get();
  const list = getAccounts();
  return list.find((a) => a.id === cfg.currentAccountId) || list[0] || cfg.account;
}

function setAccount(account) {
  const list = getAccounts();
  const id = account.id || 'acc-' + Date.now().toString(36);
  const entry = { ...account, id };
  if (entry.type === 'offline') entry.uuid = entry.uuid || normalizeUuid(entry.name);
  const idx = list.findIndex((a) => a.id === id);
  if (idx >= 0) list[idx] = entry; else list.push(entry);
  return patch({ accounts: list, currentAccountId: id, account: entry });
}

function removeAccount(id) {
  const list = getAccounts().filter((a) => a.id !== id);
  const cfg = get();
  const next = list.length ? list[0] : { type: 'offline', name: 'Steve', uuid: normalizeUuid('Steve') };
  return patch({ accounts: list, currentAccountId: next.id, account: next });
}

module.exports = { DEFAULTS, load, get, patch, replace, reset, saveNow, getAccounts, currentAccount, setAccount, removeAccount, normalizeUuid, deepMerge };
