'use strict';
/* PCL2（Plain Craft Launcher 2）数据迁移
 * 探测 PCL2 安装 / .minecraft 位置 -> 统计可迁移内容 -> 迁移到花蕊启动器数据目录。
 * 默认「复制」不移动；仅当调用方显式传 archiveSource=true 时才移动（归档源目录）并清理空目录。
 *
 * 所有函数都在纯 Node 下可用（不 require electron），便于 tools/migrate-test.js 自测：
 *   detect()  自动探测 -> { candidates: [{ path, pclDir, launcherExe, source, versions, sizeBytes }] }
 *   scan(dir) 统计 -> { versions: [{ id, size, mods }], mods: {count,bytes}, ..., totalBytes }
 *   migrate({ sourceDir, targetDir, parts, onProgress, archiveSource }) -> { copied, skipped, bytes, report }
 *   cancel()  取消当前迁移
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { ensureDir } = require('./util');

/* ---------------- 常量 ---------------- */

const ALL_PARTS = ['versions', 'mods', 'resourcepacks', 'shaderpacks', 'saves', 'datapacks', 'config', 'options', 'servers', 'assets', 'libraries'];

const PART_LABEL = {
  versions: '版本', mods: '模组', resourcepacks: '资源包', shaderpacks: '光影', saves: '存档',
  datapacks: '数据包', config: '配置', options: '选项', servers: '服务器列表', assets: '资源文件', libraries: '依赖库'
};

/** 目录型 part：source/<dir> -> target/<dir>，逐文件「目标不存在才复制」（幂等、不覆盖） */
const DIR_PARTS = {
  mods: 'mods',
  resourcepacks: 'resourcepacks',
  shaderpacks: 'shaderpacks',
  saves: 'saves',
  datapacks: 'datapacks',
  config: 'config',
  assets: 'assets',
  libraries: 'libraries'
};

/** 单文件型 part：source/<file> -> target/<file> */
const FILE_PARTS = { options: 'options.txt', servers: 'servers.dat' };

/** 扫描时跳过的系统/重度目录（避免把 C:\Windows 之类扫穿） */
const SKIP_DIRS = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', 'recovery', 'perflogs',
  '$recycle.bin', 'system volume information', 'node_modules', '.git', '.svn', '.hg', '.gradle',
  'build', 'dist', 'out', 'cache', 'temp', 'tmp', 'logs', 'run', 'appdata', 'application data',
  'packages', '.cache', '.npm', '.dsh', '.vscode', '.idea', '__pycache__', 'vendor', 'obj', 'bin'
]);

const PROGRESS_INTERVAL = 200;      // onProgress 节流：最多每 200ms 一次
const BATCH_FILES = 500;            // assets / libraries：每 500 个文件作为一批
const DETECT_BUDGET = 20000;        // detect 总耗时上限
const DETECT_SIZE_BUDGET = 4000;    // detect 体积统计额外预算（每个候选项均分，超时即返回近似值）
const SCAN_MAX_DIRS = 20000;

/* ---------------- 通用小工具 ---------------- */

function existsDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function existsFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

function normPath(p) {
  try { return path.resolve(p); } catch (_) { return p; }
}

function stripTrailingSep(p) {
  if (!p) return p;
  const root = path.parse(p).root;
  let out = p;
  while (out.length > root.length && /[\\/]$/.test(out)) out = out.slice(0, -1);
  return out;
}

function samePath(a, b) {
  return stripTrailingSep(normPath(a)).toLowerCase() === stripTrailingSep(normPath(b)).toLowerCase();
}

function isInside(child, parent) {
  const c = stripTrailingSep(normPath(child)).toLowerCase();
  const p = stripTrailingSep(normPath(parent)).toLowerCase();
  return c !== p && c.startsWith(p + path.sep);
}

function uniquePush(arr, item) {
  if (!arr.includes(item)) arr.push(item);
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (_) { return []; }
}

function hasVersions(dir) {
  return existsDir(path.join(dir, 'versions'));
}

function countVersionDirs(mcDir) {
  return listDirs(path.join(mcDir, 'versions')).length;
}

function yieldNow() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 读文本：兼容 UTF-8 / UTF-8 BOM / UTF-16LE / GBK；读不到返回 '' */
function readTextFlexible(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch (_) { return ''; }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.slice(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const text = buf.toString('utf8');
  if (!text.includes('\ufffd')) return text.replace(/^\ufeff/, '');
  try { return new TextDecoder('gbk').decode(buf); } catch (_) { return buf.toString('latin1'); }
}

/** 递归统计目录（异步，每 256 个文件让出事件循环，可被 cancel 打断） */
async function walkStats(root, opts = {}) {
  const out = { exists: false, files: 0, bytes: 0, cancelled: false };
  if (!root) return out;
  let st;
  try { st = fs.statSync(root); } catch (_) { return out; }
  if (st.isFile()) { out.exists = true; out.files = 1; out.bytes = st.size; return out; }
  if (!st.isDirectory()) return out;
  out.exists = true;
  const stack = [root];
  let sinceYield = 0;
  const shouldStop = typeof opts.shouldStop === 'function' ? opts.shouldStop : null;
  while (stack.length) {
    if (shouldStop && shouldStop()) { out.cancelled = true; return out; }
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(p);
      else if (ent.isFile()) {
        out.files++;
        try { out.bytes += fs.statSync(p).size; } catch (_) { /* 单个文件失败不影响统计 */ }
        if (opts.yieldEvery && ++sinceYield >= opts.yieldEvery) {
          sinceYield = 0;
          await yieldNow();
          if (shouldStop && shouldStop()) { out.cancelled = true; return out; }
        }
      }
      // 符号链接一律跳过（避免环、也避免把系统文件搬进来）
    }
  }
  return out;
}

/* ---------------- Setup.ini / 注册表解析 ---------------- */

/** 从任意字符串里提取 Windows 盘符路径（容忍 PCL 的 name>path 与 path\ 结尾格式） */
function extractWindowsPaths(text) {
  const out = [];
  const re = /[A-Za-z]:[\\/][^<>|"\r\n]*/g;
  let m;
  while ((m = re.exec(text))) {
    let p = m[0].trim().replace(/[\\/]+$/, '');
    if (p && p.length > 2) out.push(p);
  }
  return out;
}

/** 展开 %VAR% 环境变量 */
function expandEnv(text) {
  return String(text || '').replace(/%([^%]+)%/g, (whole, name) => {
    const v = process.env[name];
    return v ? v : whole;
  });
}

/** 把候选字符串解析成「确实存在且带 versions 的 .minecraft 目录」，失败返回 null */
function minecraftPathFrom(value) {
  let p = String(value || '').trim().replace(/^["']|["']$/g, '');
  p = p.replace(/[\\/]+$/, '');
  if (!p || p.length < 3) return null;
  if (/^[A-Za-z]:$/.test(p)) p += path.sep;
  p = normPath(p);
  if (!existsDir(p)) return null;
  if (hasVersions(p)) return p;
  // 传进来的是父目录 / PCL 安装目录：往下找 .minecraft
  const child = path.join(p, '.minecraft');
  if (existsDir(child) && hasVersions(child)) return child;
  // 传进来的是 .minecraft 里面的深层目录：往上找 .minecraft 祖先
  let cur = p;
  for (let i = 0; i < 8; i++) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
    if (path.basename(cur).toLowerCase() === '.minecraft' && hasVersions(cur)) return cur;
  }
  return null;
}

/** 相对路径（PCL Setup.ini 里 $.minecraft\ 这类）的解析基准目录组 */
function relativeBases(iniFile) {
  const dir = path.dirname(iniFile);
  const parent = path.dirname(dir);
  const bases = [dir];
  const baseName = path.basename(dir).toLowerCase();
  if (baseName === 'pcl') bases.push(parent);
  else if (baseName === '.minecraft') bases.push(parent);
  else bases.push(parent);
  return [...new Set(bases)];
}

/** 解析 Setup.ini / PCL.ini 里所有可能的 .minecraft 路径 */
function minecraftPathsFromSetupIni(iniFile) {
  const found = [];
  const add = (mc) => { if (mc) uniquePush(found, mc); };
  const text = readTextFlexible(iniFile);
  if (!text) return found;
  const bases = relativeBases(iniFile);
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) continue;
    // 普通盘符路径（LaunchFolderSelect:C:\... 或 Key=Value）
    for (const p of extractWindowsPaths(expandEnv(line))) add(minecraftPathFrom(p));
    // $ 开头的相对路径（PCL2 便携版：$.minecraft\）
    const relRe = /\$[\\/]?([^<>|"\r\n]*)/g;
    let m;
    while ((m = relRe.exec(line))) {
      const rel = m[1].replace(/^[\\/]+/, '').trim();
      if (!rel) continue;
      for (const base of bases) {
        add(minecraftPathFrom(path.join(base, rel)));
        // $.minecraft 本身也可能指安装目录（再拼一层）
        add(minecraftPathFrom(path.join(base, rel, '.minecraft')));
      }
    }
  }
  return found;
}

function parseRegQueryText(text) {
  const values = [];
  if (!text) return values;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '');
    const m = line.match(/^\s+(.+?)\s{2,}(REG_[A-Z_]+)\s{2,}([\s\S]*)$/);
    if (!m) continue;
    const name = m[1].trim();
    let data = expandEnv(m[3]);
    // 部分值（例如 JSON 里的 JavaList）是双反斜杠，统一还原后再提取路径
    data = data.replace(/\\\\/g, '\\');
    values.push({ name, data });
  }
  return values;
}

function decodeRegHex(str) {
  // .reg 里 hex(2): 是 UTF-16LE 字节
  const hex = String(str || '').replace(/[^0-9a-fA-F]/g, '');
  if (hex.length < 4) return '';
  const buf = Buffer.from(hex, 'hex');
  try { return buf.toString('utf16le').replace(/\0+$/g, ''); } catch (_) { return ''; }
}

function parseRegExportText(text) {
  const values = [];
  if (!text) return values;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';') || line.startsWith('[')) continue;
    const m = line.match(/^(@|"[^"]*")=(.*)$/);
    if (!m) continue;
    const name = m[1] === '@' ? '' : m[1].slice(1, -1);
    let data = m[2].trim();
    if (/^hex\([12]\):/i.test(data)) {
      data = decodeRegHex(data.replace(/^hex\([12]\):/i, ''));
    } else if (data.startsWith('"') && data.endsWith('"')) {
      data = data.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      continue;
    }
    values.push({ name, data: expandEnv(data) });
  }
  return values;
}

function runRegQuery(key) {
  if (process.platform !== 'win32') return [];
  try {
    const res = cp.spawnSync('reg', ['query', key, '/s'], {
      encoding: 'buffer', windowsHide: true, timeout: 4000, maxBuffer: 8 * 1024 * 1024
    });
    if (!res || res.error || res.status !== 0 || !res.stdout || !res.stdout.length) return [];
    const buf = res.stdout;
    // 不同环境（控制台代码页/管道）下输出编码不同，全部尝试，后续用「路径真实存在」兜底过滤
    const texts = [buf.toString('utf8')];
    try { texts.push(new TextDecoder('gbk').decode(buf)); } catch (_) { /* 无 gbk 解码器 */ }
    texts.push(buf.toString('latin1'));
    const values = [];
    for (const t of texts) {
      for (const v of parseRegQueryText(t)) {
        const exists = values.some((x) => x.name === v.name && x.data === v.data);
        if (!exists) values.push(v);
      }
    }
    return values;
  } catch (_) { return []; }
}

function runRegExport(key) {
  if (process.platform !== 'win32') return [];
  const tmp = path.join(os.tmpdir(), `obsidian-pcl-${process.pid}-${Date.now().toString(36)}.reg`);
  try {
    const res = cp.spawnSync('reg', ['export', key, tmp, '/y'], { windowsHide: true, timeout: 5000, encoding: 'buffer' });
    if (!res || res.error || res.status !== 0) return [];
    if (!existsFile(tmp)) return [];
    const buf = fs.readFileSync(tmp);
    const text = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
      ? buf.slice(2).toString('utf16le')
      : readTextFlexible(tmp);
    return parseRegExportText(text);
  } catch (_) { return []; } finally {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
  }
}

/** 查询 PCL2 相关注册表键（按探测优先级），返回 [{name, data}] */
function readPclRegistry() {
  const keys = [
    'HKCU\\Software\\PCL',
    'HKCU\\Software\\Plain Craft Launcher',
    'HKLM\\SOFTWARE\\WOW6432Node\\PCL'
  ];
  const values = [];
  for (const key of keys) {
    const got = runRegQuery(key);
    if (got.length) {
      for (const v of got) values.push(v);
    } else {
      // reg query 失败或解析不到（编码/权限问题）时用 reg export 兜底
      for (const v of runRegExport(key)) values.push(v);
    }
  }
  return values;
}

/** 从一段值里找 .minecraft（名字带 launch/folder/path/setup/minecraft 的值优先） */
function minecraftPathsFromRegistryValues(values) {
  const found = [];
  const add = (mc) => { if (mc) uniquePush(found, mc); };
  const importantName = /(launch|folder|path|setup|minecraft|version)/i;
  for (const v of values) {
    const important = importantName.test(v.name || '');
    const data = String(v.data || '');
    if (!important && !/\.minecraft/i.test(data)) continue;
    for (const p of extractWindowsPaths(data)) add(minecraftPathFrom(p));
    // Setup.ini / Path 直接指向 ini 文件的情况
    if (/\.ini$/i.test(data.trim())) {
      const ini = data.trim().replace(/^["']|["']$/g, '');
      if (existsFile(ini)) for (const mc of minecraftPathsFromSetupIni(ini)) add(mc);
    }
  }
  return found;
}

/** 根据 .minecraft 反推 PCL 数据目录与启动器 exe */
function inferPclTrace(mcDir) {
  const parent = path.dirname(mcDir);
  const candidates = [
    path.join(mcDir, 'PCL'),
    path.join(parent, 'PCL'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'PCL') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'PCL') : '',
    path.join(os.homedir(), 'AppData', 'Roaming', 'PCL')
  ].filter(Boolean);
  let pclDir = '';
  for (const dir of candidates) {
    if (!existsDir(dir)) continue;
    if (existsFile(path.join(dir, 'Setup.ini')) || existsFile(path.join(dir, 'PCL.ini')) || existsFile(path.join(dir, 'config.json'))) {
      pclDir = dir;
      break;
    }
  }
  let launcherExe = '';
  for (const dir of [parent, path.dirname(parent), mcDir, pclDir ? path.dirname(pclDir) : '']) {
    if (!dir) continue;
    const exe = path.join(dir, 'Plain Craft Launcher 2.exe');
    if (existsFile(exe)) { launcherExe = exe; break; }
  }
  return { pclDir, launcherExe };
}

/* ---------------- detect ---------------- */

function defaultScanRoots() {
  const env = process.env.OBSIDIAN_MIGRATE_SCAN_ROOTS;
  if (env) return env.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const roots = [];
  const home = os.homedir();
  for (const name of ['Desktop', 'Downloads']) {
    const p = path.join(home, name);
    if (existsDir(p)) roots.push(p);
  }
  for (const drive of ['D:\\', 'E:\\']) {
    if (existsDir(drive)) roots.push(drive);
  }
  return roots;
}

/**
 * 扫描常见位置：桌面 / 下载 / D:\ / E:\ 下名为 .minecraft 且含 versions 的目录，
 * 以及紧邻 Plain Craft Launcher 2.exe / PCL 文件夹的 .minecraft。带深度与时间限制。
 */
function scanCommonLocations(roots, deadline, maxDepth) {
  const found = []; // { path, pclDir, launcherExe }
  const seen = new Set();
  const add = (mc, pclDir, launcherExe) => {
    if (!mc || seen.has(mc.toLowerCase())) return;
    seen.add(mc.toLowerCase());
    found.push({ path: mc, pclDir: pclDir || '', launcherExe: launcherExe || '' });
  };
  const queue = roots.map((dir) => ({ dir: normPath(dir), depth: 0 }));
  let visited = 0;
  const limit = Number(process.env.OBSIDIAN_MIGRATE_SCAN_MAX_DIRS || SCAN_MAX_DIRS) || SCAN_MAX_DIRS;
  while (queue.length) {
    if (Date.now() > deadline || visited >= limit) break;
    const { dir, depth } = queue.shift();
    visited++;
    if (!existsDir(dir)) continue;
    const base = path.basename(dir);
    if (base.toLowerCase() === '.minecraft') {
      if (hasVersions(dir)) {
        const trace = inferPclTrace(dir);
        add(dir, trace.pclDir, trace.launcherExe);
      }
      continue; // 不往 .minecraft 里深扫
    }
    if (SKIP_DIRS.has(base.toLowerCase())) continue;
    if (base.startsWith('.') && base.toLowerCase() !== '.minecraft') continue;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
    const exeDir = byName.has('plain craft launcher 2.exe') ? dir : '';
    const pclFolder = byName.get('pcl');
    const pclDir = pclFolder && pclFolder.isDirectory() ? path.join(dir, 'PCL') : '';
    // 1) 启动器目录：exe 旁的 .minecraft，以及 PCL\Setup.ini 指向的位置
    if (exeDir) {
      const mc = path.join(dir, '.minecraft');
      if (hasVersions(mc)) add(mc, pclDir || exeDir, path.join(exeDir, 'Plain Craft Launcher 2.exe'));
      if (pclDir) {
        for (const ini of ['Setup.ini', 'PCL.ini']) {
          const file = path.join(pclDir, ini);
          if (existsFile(file)) {
            for (const mcPath of minecraftPathsFromSetupIni(file)) {
              add(mcPath, pclDir, path.join(exeDir, 'Plain Craft Launcher 2.exe'));
            }
          }
        }
      }
    }
    // 2) 只有 PCL 文件夹：解析其 Setup.ini，并看同级 .minecraft
    if (pclDir && !exeDir) {
      for (const ini of ['Setup.ini', 'PCL.ini']) {
        const file = path.join(pclDir, ini);
        if (!existsFile(file)) continue;
        for (const mcPath of minecraftPathsFromSetupIni(file)) add(mcPath, pclDir, '');
      }
      const mc = path.join(dir, '.minecraft');
      if (hasVersions(mc)) add(mc, pclDir, '');
    }
    // 3) 启动器目录内的 .minecraft（PCL2 便携版：PCL 文件夹在 .minecraft 旁边，或者反过来）
    const mcChild = byName.get('.minecraft');
    if (mcChild && mcChild.isDirectory()) {
      const mc = path.join(dir, '.minecraft');
      if (hasVersions(mc)) add(mc, pclDir, exeDir ? path.join(exeDir, 'Plain Craft Launcher 2.exe') : '');
    }
    if (depth >= maxDepth) continue;
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const child = path.join(dir, ent.name);
      if (ent.name.toLowerCase() === '.minecraft') {
        if (hasVersions(child)) {
          const trace = inferPclTrace(child);
          add(child, trace.pclDir, trace.launcherExe);
        }
        continue;
      }
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name.toLowerCase())) continue;
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return found;
}

/**
 * 自动探测 PCL2 安装与 .minecraft 位置。
 * @param {object} [opts] 主要给自测/高级场景用：scanRoots / skipRegistry / maxScanMs / maxDepth
 * @returns {Promise<{candidates: Array}>}
 */
async function detect(opts = {}) {
  const startedAt = Date.now();
  const maxScanMs = Number(opts.maxScanMs) > 0 ? Number(opts.maxScanMs) : DETECT_BUDGET;
  const deadline = startedAt + maxScanMs;
  const raw = []; // { path, pclDir, launcherExe, source }
  const add = (mc, source, extra = {}) => {
    if (!mc || !hasVersions(mc)) return;
    const trace = inferPclTrace(mc);
    raw.push({
      path: normPath(mc),
      pclDir: extra.pclDir || trace.pclDir || '',
      launcherExe: extra.launcherExe || trace.launcherExe || '',
      source
    });
  };

  /* 1) 注册表（最高优先级） */
  if (!opts.skipRegistry) {
    const values = readPclRegistry();
    for (const mc of minecraftPathsFromRegistryValues(values)) add(mc, 'registry');
  }

  /* 2) %APPDATA%\PCL\Setup.ini（以及 LOCALAPPDATA / 家目录兜底） */
  const appDataRoots = [
    process.env.APPDATA,
    process.env.LOCALAPPDATA,
    path.join(os.homedir(), 'AppData', 'Roaming'),
    path.join(os.homedir(), 'AppData', 'Local')
  ].filter(Boolean);
  for (const root of [...new Set(appDataRoots)]) {
    const pclDir = path.join(root, 'PCL');
    if (!existsDir(pclDir)) continue;
    const iniFiles = ['Setup.ini', 'PCL.ini'].map((n) => path.join(pclDir, n)).filter(existsFile);
    for (const ini of iniFiles) {
      for (const mc of minecraftPathsFromSetupIni(ini)) add(mc, 'appdata', { pclDir });
    }
    // PCL 数据目录本身也可能带着 .minecraft（便携布局）
    const localMc = path.join(pclDir, '.minecraft');
    if (hasVersions(localMc)) add(localMc, 'appdata', { pclDir });
  }

  /* 3) 常见位置扫描（深度、目录数、时间都有限制） */
  const roots = Array.isArray(opts.scanRoots) ? opts.scanRoots : defaultScanRoots();
  const maxDepth = Number.isInteger(opts.maxDepth) ? opts.maxDepth : 4;
  for (const hit of scanCommonLocations(roots, deadline, maxDepth)) {
    if (Date.now() > deadline) break;
    add(hit.path, 'scan', hit);
  }

  /* 去重 + 按「source 权重 + 是否同时有 versions/PCL 痕迹」排序 */
  const scoreSource = { registry: 300, appdata: 200, scan: 100 };
  const merged = new Map();
  for (const item of raw) {
    const key = stripTrailingSep(item.path).toLowerCase();
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...item });
      continue;
    }
    const better = scoreSource[item.source] > scoreSource[prev.source];
    const keep = better ? item : prev;
    const drop = better ? prev : item;
    merged.set(key, {
      path: keep.path,
      source: keep.source,
      pclDir: keep.pclDir || drop.pclDir || '',
      launcherExe: keep.launcherExe || drop.launcherExe || ''
    });
  }
  const candidates = [...merged.values()].map((c) => {
    const hasPcl = !!(c.pclDir || c.launcherExe);
    const score = (scoreSource[c.source] || 0) + (hasVersions(c.path) ? 20 : 0) + (hasPcl ? 40 : 0);
    return { ...c, hasPcl, score };
  }).sort((a, b) => b.score - a.score).slice(0, 5);

  /* 统计候选的版本数与体积：每个候选项分到一小份时间预算，避免 detect 被大目录拖死。
     超时的 sizeBytes 是近似值（sizeApprox=true），精确体积请调用 scan()。 */
  const perSize = Math.max(250, Math.floor(DETECT_SIZE_BUDGET / Math.max(1, candidates.length)));
  const out = [];
  for (const c of candidates) {
    const sizeDeadline = Math.min(deadline, Date.now() + perSize);
    const st = await walkStats(c.path, { shouldStop: () => Date.now() > sizeDeadline, yieldEvery: 512 });
    out.push({
      path: c.path,
      pclDir: c.pclDir || '',
      launcherExe: c.launcherExe || '',
      source: c.source,
      versions: countVersionDirs(c.path),
      sizeBytes: st.bytes || 0,
      sizeApprox: !!st.cancelled
    });
  }
  return { candidates: out };
}

/* ---------------- scan ---------------- */

/** 解析出真正的 .minecraft 根目录（容忍 PCL 安装目录 / PCL 数据目录 / 父目录） */
function resolveMinecraftDir(input) {
  if (!input) return null;
  const p = normPath(input);
  if (hasVersions(p)) return p;
  if (existsDir(p)) {
    const child = path.join(p, '.minecraft');
    if (hasVersions(child)) return child;
    // PCL 安装目录：PCL\Setup.ini 或 Setup.ini
    const inis = [
      path.join(p, 'PCL', 'Setup.ini'),
      path.join(p, 'PCL', 'PCL.ini'),
      path.join(p, 'Setup.ini'),
      path.join(p, 'PCL.ini')
    ];
    for (const ini of inis) {
      if (!existsFile(ini)) continue;
      for (const mc of minecraftPathsFromSetupIni(ini)) {
        if (hasVersions(mc)) return mc;
      }
    }
  }
  return null;
}

function emptyPart() {
  return { count: 0, bytes: 0, exists: false };
}

/**
 * 统计 .minecraft 里可迁移内容（供 UI 展示「将迁移多少」）。
 * 目录型 part 返回 { count, bytes, exists }；versions 返回 [{ id, size, mods }]。
 */
async function scan(sourceDir) {
  const mcDir = resolveMinecraftDir(sourceDir);
  if (!mcDir) throw new Error(`无法识别 .minecraft 目录：${sourceDir || '(空)'}`);
  const trace = inferPclTrace(mcDir);
  const result = {
    sourceDir: mcDir,
    inputDir: normPath(sourceDir),
    pclDir: trace.pclDir,
    launcherExe: trace.launcherExe,
    versions: [],
    mods: emptyPart(),
    resourcepacks: emptyPart(),
    shaderpacks: emptyPart(),
    saves: emptyPart(),
    datapacks: emptyPart(),
    config: emptyPart(),
    options: emptyPart(),
    serversDat: emptyPart(),
    assets: emptyPart(),
    libraries: emptyPart(),
    totalBytes: 0,
    totalFiles: 0
  };

  const versionRoot = path.join(mcDir, 'versions');
  const versionIds = listDirs(versionRoot).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  for (const id of versionIds) {
    const dir = path.join(versionRoot, id);
    const st = await walkStats(dir, { yieldEvery: 512 });
    let mods = 0;
    try {
      mods = fs.readdirSync(path.join(dir, 'mods'), { withFileTypes: true })
        .filter((e) => e.isFile() && /\.jar(\.disabled)?$/i.test(e.name)).length;
    } catch (_) { mods = 0; }
    result.versions.push({ id, path: dir, size: st.bytes, mods });
    result.totalBytes += st.bytes;
    result.totalFiles += st.files;
  }

  for (const [part, dirName] of Object.entries(DIR_PARTS)) {
    const dir = path.join(mcDir, dirName);
    const st = await walkStats(dir, { yieldEvery: 512 });
    result[part] = { count: st.files, bytes: st.bytes, exists: st.exists };
    result.totalBytes += st.bytes;
    result.totalFiles += st.files;
  }
  for (const [part, fileName] of Object.entries(FILE_PARTS)) {
    const file = path.join(mcDir, fileName);
    let size = 0;
    let exists = false;
    try {
      const st = fs.statSync(file);
      exists = st.isFile();
      if (exists) size = st.size;
    } catch (_) { exists = false; }
    result[part === 'servers' ? 'serversDat' : 'options'] = { count: exists ? 1 : 0, bytes: size, exists };
    result.totalBytes += size;
    result.totalFiles += exists ? 1 : 0;
  }
  return result;
}

/* ---------------- migrate ---------------- */

let currentRun = null; // 当前迁移上下文（cancel() 用）

function sameFileSize(src, dest) {
  try { return fs.statSync(src).size === fs.statSync(dest).size; } catch (_) { return false; }
}

async function copyOne(ctx, src, dest, part, entry) {
  let size = 0;
  try { size = fs.statSync(src).size; } catch (err) {
    ctx.skip(part, src, err);
    entry.skipped++;
    ctx.noteFile();
    await ctx.maybeYield();
    return;
  }
  if (fs.existsSync(dest)) {
    // 目标已存在：跳过（幂等；不覆盖用户已有数据）
    ctx.skipped++;
    ctx.processedBytes += size;
    entry.skipped++;
    ctx.current = ctx.rel(src);
    ctx.noteFile();
    await ctx.maybeYield();
    return;
  }
  try {
    ensureDir(path.dirname(dest));
    if (ctx.archiveSource) {
      await moveFile(ctx, src, dest);
      ctx.moved++;
    } else {
      fs.copyFileSync(src, dest);
    }
    ctx.copied++;
    ctx.bytes += size;
    ctx.processedBytes += size;
    entry.count++;
    entry.bytes += size;
    ctx.current = ctx.rel(src);
  } catch (err) {
    ctx.skip(part, src, err);
    entry.skipped++;
    ctx.processedBytes += size;
  } finally {
    ctx.noteFile();
    await ctx.maybeYield();
  }
}

/** archiveSource 模式：优先 rename（同盘极快），跨盘/权限失败时复制后删源 */
async function moveFile(ctx, src, dest) {
  try {
    fs.renameSync(src, dest);
    return;
  } catch (err) {
    const fallback = ['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EBUSY'];
    if (!fallback.includes(err.code)) throw err;
  }
  fs.copyFileSync(src, dest);
  if (!sameFileSize(src, dest)) throw new Error(`移动校验失败（大小不一致）：${src}`);
  fs.unlinkSync(src);
}

/** 递归复制目录：逐文件「目标不存在才复制」，单个文件失败计入 skipped 并继续 */
async function copyTree(ctx, srcRoot, destRoot, part, entry) {
  async function walk(srcDir, destDir) {
    if (ctx.cancelRequested) return;
    let entries;
    try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch (err) {
      ctx.recordError(part, srcDir, err);
      return;
    }
    try { ensureDir(destDir); } catch (err) {
      ctx.recordError(part, destDir, err);
      return;
    }
    for (const ent of entries) {
      if (ctx.cancelRequested) return;
      const src = path.join(srcDir, ent.name);
      const dest = path.join(destDir, ent.name);
      if (ent.isDirectory()) {
        await walk(src, dest);
      } else if (ent.isFile()) {
        await copyOne(ctx, src, dest, part, entry);
      } else {
        // 符号链接等：跳过，不搬（避免环与系统文件）
        ctx.skipped++;
        entry.skipped++;
        ctx.current = ctx.rel(src);
        ctx.recordWarning(part, src, '跳过符号链接');
        ctx.noteFile();
      }
    }
    await ctx.maybeYield();
  }
  await walk(srcRoot, destRoot);
}

function pruneEmptyDirs(root, removeRoot) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return; }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const child = path.join(root, ent.name);
    pruneEmptyDirs(child, true);
  }
  if (removeRoot) {
    try { fs.rmdirSync(root); } catch (_) { /* 非空或占用则保留 */ }
  }
}

/** 生成迁移计划：先统计每个 part 的文件数/字节数，用于 onProgress.totalBytes 与已存在判断 */
async function buildPlan(ctx, mcDir, targetDir, requestedParts) {
  const plan = { parts: [], totalBytes: 0, totalFiles: 0, invalidParts: [], missingParts: [] };
  for (const part of requestedParts) {
    if (ctx.cancelRequested) break;
    if (part === 'versions') {
      const srcRoot = path.join(mcDir, 'versions');
      const ids = listDirs(srcRoot).sort((a, b) => a.localeCompare(b, 'zh-CN'));
      const items = [];
      let bytes = 0;
      let files = 0;
      for (const id of ids) {
        if (ctx.cancelRequested) break;
        const src = path.join(srcRoot, id);
        const dest = path.join(targetDir, 'versions', id);
        const st = await walkStats(src, { shouldStop: () => ctx.cancelRequested, yieldEvery: 256 });
        if (st.cancelled) break;
        const skip = fs.existsSync(dest);
        items.push({ id, src, dest, bytes: st.bytes, files: st.files, skip });
        bytes += st.bytes;
        files += st.files;
        await ctx.maybeYield();
      }
      if (!ids.length) plan.missingParts.push(part);
      plan.parts.push({ part, kind: 'versions', src: srcRoot, items, bytes, files });
      plan.totalBytes += bytes;
      plan.totalFiles += files;
    } else if (DIR_PARTS[part]) {
      const dirName = DIR_PARTS[part];
      const src = path.join(mcDir, dirName);
      const st = await walkStats(src, { shouldStop: () => ctx.cancelRequested, yieldEvery: 256 });
      if (st.cancelled) break;
      if (!st.exists) plan.missingParts.push(part);
      plan.parts.push({ part, kind: 'tree', src, dest: path.join(targetDir, dirName), bytes: st.bytes, files: st.files, exists: st.exists });
      plan.totalBytes += st.bytes;
      plan.totalFiles += st.files;
    } else if (FILE_PARTS[part]) {
      const fileName = FILE_PARTS[part];
      const src = path.join(mcDir, fileName);
      const dest = path.join(targetDir, fileName);
      let bytes = 0;
      let exists = false;
      try {
        const st = fs.statSync(src);
        exists = st.isFile();
        if (exists) bytes = st.size;
      } catch (_) { exists = false; }
      if (!exists) plan.missingParts.push(part);
      plan.parts.push({ part, kind: 'file', src, dest, bytes, files: exists ? 1 : 0, exists });
      plan.totalBytes += bytes;
      plan.totalFiles += exists ? 1 : 0;
    }
  }
  return plan;
}

function makeProgress(ctx) {
  const percent = () => {
    if (ctx.totalBytes > 0) {
      const p = (ctx.processedBytes / ctx.totalBytes) * 100;
      return Math.max(0, Math.min(100, p));
    }
    if (ctx.totalParts > 0) return Math.max(0, Math.min(100, (ctx.partsDone / ctx.totalParts) * 100));
    return 0;
  };
  return percent;
}

/** 迁移上下文：计数、节流推送、取消标记 */
function createContext(options) {
  const ctx = {
    sourceDir: options.mcDir,
    targetDir: options.targetDir,
    archiveSource: !!options.archiveSource,
    onProgress: typeof options.onProgress === 'function' ? options.onProgress : null,
    task: options.task && typeof options.task.update === 'function' ? options.task : null,
    cancelRequested: false,
    copied: 0,
    skipped: 0,
    moved: 0,
    bytes: 0,
    processedBytes: 0,
    totalBytes: 0,
    totalParts: 0,
    partsDone: 0,
    part: '',
    current: '',
    report: new Map(),
    errors: [],
    warnings: [],
    lastEmit: 0,
    lastYield: Date.now(),
    filesSinceYield: 0,
    filesSinceBatch: 0,
    batchMode: false,
    percent: () => 0,
    rel(p) {
      try {
        const r = path.relative(ctx.sourceDir, p);
        return r && !r.startsWith('..') ? r : p;
      } catch (_) { return p; }
    },
    recordError(part, file, err) {
      if (ctx.errors.length >= 200) return;
      ctx.errors.push({ part, file, error: (err && err.message) || String(err) });
    },
    recordWarning(part, file, message) {
      if (ctx.warnings.length >= 200) return;
      ctx.warnings.push({ part, file, message });
    },
    skip(part, file, err) {
      ctx.skipped++;
      ctx.recordError(part, file, err);
    },
    async maybeYield() {
      ctx.filesSinceYield++;
      if (ctx.filesSinceYield >= 32 || Date.now() - ctx.lastYield >= 50) {
        ctx.filesSinceYield = 0;
        ctx.lastYield = Date.now();
        await yieldNow();
      }
    },
    /** 每处理完一个文件调用：普通 part 逐文件（节流后）汇报；assets/libraries 每 500 个一批汇报 */
    noteFile() {
      ctx.filesSinceBatch++;
      if (ctx.batchMode) {
        if (ctx.filesSinceBatch >= BATCH_FILES) {
          ctx.filesSinceBatch = 0;
          ctx.emit();
        }
      } else {
        ctx.filesSinceBatch = 0;
        ctx.emit();
      }
    },
    emit(force) {
      const now = Date.now();
      if (!force && now - ctx.lastEmit < PROGRESS_INTERVAL) return;
      ctx.lastEmit = now;
      const payload = {
        part: ctx.part,
        percent: ctx.percent(),
        copied: ctx.copied,
        skipped: ctx.skipped,
        bytes: ctx.bytes,
        totalBytes: ctx.totalBytes,
        current: ctx.current
      };
      if (force) payload.percent = ctx.cancelRequested ? payload.percent : 100;
      if (ctx.onProgress) {
        try { ctx.onProgress(payload); } catch (_) { /* 回调异常不影响迁移 */ }
      }
      if (ctx.task) {
        try {
          const label = PART_LABEL[ctx.part] || ctx.part || '准备中';
          ctx.task.update({ percent: Math.round(payload.percent), detail: `${label} · ${ctx.current || ''}`.trim() });
        } catch (_) { /* ignore */ }
      }
    }
  };
  ctx.percent = makeProgress(ctx);
  return ctx;
}

async function runPlan(ctx, plan) {
  for (let i = 0; i < plan.parts.length; i++) {
    if (ctx.cancelRequested) break;
    const item = plan.parts[i];
    ctx.part = item.part;
    ctx.current = '';
    if (!ctx.report.has(item.part)) ctx.report.set(item.part, { part: item.part, count: 0, bytes: 0, skipped: 0 });
    const entry = ctx.report.get(item.part);
    if (item.kind === 'versions' && entry.versions === undefined) { entry.versions = 0; entry.skippedVersions = 0; }
    ctx.batchMode = item.part === 'assets' || item.part === 'libraries';
    ctx.filesSinceBatch = 0;
    if (item.kind === 'versions') {
      for (const version of item.items) {
        if (ctx.cancelRequested) break;
        ctx.current = `versions/${version.id}`;
        if (version.skip) {
          // 目标已存在同名版本：整个版本跳过，并在 report 里记录（文档/文件数都记）
          ctx.skipped += version.files;
          ctx.processedBytes += version.bytes;
          entry.skipped += version.files;
          entry.skippedVersions++;
          ctx.emit();
          await ctx.maybeYield();
          continue;
        }
        entry.versions++;
        if (version.files === 0) {
          try { ensureDir(version.dest); } catch (err) { ctx.recordError(item.part, version.dest, err); }
          continue;
        }
        await copyTree(ctx, version.src, version.dest, item.part, entry);
        if (ctx.archiveSource && !ctx.cancelRequested) pruneEmptyDirs(version.src, true);
        await ctx.maybeYield();
      }
    } else if (item.kind === 'tree') {
      ctx.current = item.part;
      if (item.exists) {
        await copyTree(ctx, item.src, item.dest, item.part, entry);
        if (ctx.archiveSource && !ctx.cancelRequested) pruneEmptyDirs(item.src, false);
      }
      ctx.emit();
    } else {
      ctx.current = item.part === 'options' ? 'options.txt' : 'servers.dat';
      if (item.files) {
        if (fs.existsSync(item.dest)) {
          ctx.skipped++;
          ctx.processedBytes += item.bytes;
          entry.skipped++;
          ctx.emit();
        } else {
          ensureDir(path.dirname(item.dest));
          await copyOne(ctx, item.src, item.dest, item.part, entry);
        }
      }
      ctx.emit();
    }
    ctx.partsDone++;
    ctx.current = '';
    ctx.emit();
    await ctx.maybeYield();
  }
}

/**
 * 迁移 PCL2 数据。默认复制；parts 为空时迁移全部（除明确缺省的）。
 * @param {object} options { sourceDir, targetDir, parts, onProgress, archiveSource, task }
 */
async function migrate(options = {}) {
  if (currentRun) throw new Error('已有迁移任务正在进行，请先完成或取消');
  const sourceInput = options.sourceDir;
  if (!sourceInput) throw new Error('缺少 sourceDir（PCL2 的 .minecraft 目录）');
  const mcDir = resolveMinecraftDir(sourceInput);
  if (!mcDir) throw new Error(`无法识别 .minecraft 目录：${sourceInput}`);

  let targetDir = options.targetDir;
  if (!targetDir) {
    // 未指定目标时用启动器当前游戏目录
    const store = require('./store');
    const paths = require('./paths');
    targetDir = paths.minecraftDir(store.get());
  }
  targetDir = normPath(targetDir);
  if (samePath(mcDir, targetDir)) throw new Error('源目录与目标目录相同，无需迁移');
  if (isInside(targetDir, mcDir)) throw new Error('目标目录不能位于源目录内部，否则会复制自身');
  ensureDir(targetDir);

  // 规范化 parts
  let parts = options.parts;
  if (typeof parts === 'string') parts = parts.split(',');
  if (!Array.isArray(parts) || !parts.length) parts = ALL_PARTS.slice();
  const validParts = [];
  const invalidParts = [];
  for (const raw of parts) {
    const p = String(raw || '').trim();
    if (!p) continue;
    if (!ALL_PARTS.includes(p)) { if (!invalidParts.includes(p)) invalidParts.push(p); continue; }
    if (!validParts.includes(p)) validParts.push(p);
  }
  if (!validParts.length) throw new Error(`没有可迁移的内容（parts=${JSON.stringify(parts)}，可用：${ALL_PARTS.join(',')}）`);

  const task = options.task === false ? null : (options.task || require('./tasks').createTask({
    id: 'migrate-pcl2',
    title: options.title || '迁移 PCL2 数据',
    total: 0
  }));
  // 「归档源目录」高级模式：只有显式传了才移动；别名兼容 archive / moveSource
  const archiveSource = !!(options.archiveSource || options.archive || options.moveSource);
  const ctx = createContext({ mcDir, targetDir, archiveSource, onProgress: options.onProgress, task });
  currentRun = ctx;
  const startedAt = Date.now();
  let plan = null;
  try {
    plan = await buildPlan(ctx, mcDir, targetDir, validParts);
    ctx.totalBytes = plan.totalBytes;
    ctx.totalParts = plan.parts.length;
    if (ctx.cancelRequested) {
      const result = finishResult(ctx, plan, invalidParts, startedAt);
      ctx.emit(true);
      if (task) { try { task.done({ detail: '已取消' }); } catch (_) { /* ignore */ } }
      return { ...result, cancelled: true };
    }
    await runPlan(ctx, plan);
    const result = finishResult(ctx, plan, invalidParts, startedAt);
    if (ctx.cancelRequested) {
      ctx.emit(true);
      if (task) { try { task.done({ detail: '已取消' }); } catch (_) { /* ignore */ } }
      return { ...result, cancelled: true };
    }
    ctx.emit(true); // 完成：100%
    if (task) {
      try { task.done({ detail: `${result.copied} 个文件，${result.bytes} 字节` }); } catch (_) { /* ignore */ }
    }
    return result;
  } catch (err) {
    if (task) { try { task.fail(err); } catch (_) { /* ignore */ } }
    throw err;
  } finally {
    currentRun = null;
  }
}

function finishResult(ctx, plan, invalidParts, startedAt) {
  const report = [];
  if (plan) {
    for (const p of plan.parts) {
      const entry = ctx.report.get(p.part) || { part: p.part, count: 0, bytes: 0, skipped: 0 };
      // count/bytes/skipped 的单位都是「文件」；versions 额外带版本目录计数 versions / skippedVersions
      report.push({ ...entry });
    }
  }
  return {
    cancelled: false,
    copied: ctx.copied,
    skipped: ctx.skipped,
    moved: ctx.moved,
    bytes: ctx.bytes,
    report,
    sourceDir: ctx.sourceDir,
    targetDir: ctx.targetDir,
    archiveSource: ctx.archiveSource,
    invalidParts,
    missingParts: plan ? plan.missingParts.slice() : [],
    elapsedMs: Date.now() - startedAt,
    errors: ctx.errors.slice(),
    warnings: ctx.warnings.slice()
  };
}

/** 取消当前迁移（尽快停止，返回 { cancelled: true } 形式的结果由 migrate 给出） */
function cancel() {
  if (!currentRun) return false;
  currentRun.cancelRequested = true;
  return true;
}

module.exports = { detect, scan, migrate, cancel, resolveMinecraftDir, ALL_PARTS };
