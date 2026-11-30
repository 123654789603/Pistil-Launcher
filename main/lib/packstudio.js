'use strict';
/* 自制资源包（Pack Studio）
 * 在当前选中版本的 resourcepacks 下新建资源包：pack.mcmeta + pack.png + 常用贴图目录，
 * 支持「导入原版贴图」（从客户端 jar 解出 assets/minecraft/textures）、打包成 zip、打开目录、删除。
 * 纯 Node，可在 tools 下单独调用。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const store = require('./store');
const paths = require('./paths');
const zip = require('./zip');

/* ---------------- 基础 ---------------- */

function gameDir() {
  return paths.minecraftDir(store.get());
}

function selectedVersion() {
  const cfg = store.get();
  return cfg.selectedVersion || '';
}

/** 版本隔离时资源包也要放进版本目录 */
function versionGameDir(versionId) {
  const cfg = store.get();
  const id = versionId || selectedVersion();
  if (!id) return gameDir();
  return path.join(gameDir(), 'versions', id);
}

function packRoot(versionId) {
  const cfg = store.get();
  const isolated = !!(cfg.launch && cfg.launch.isolation);
  const base = isolated ? versionGameDir(versionId) : gameDir();
  return path.join(base, 'resourcepacks');
}

function safeName(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 48);
}

/** 常见版本的 pack_format 表（不认识就按 15 兜底，UI 里可以改） */
const FORMAT_TABLE = [
  [/^1\.21\.(?:5|6|7|8)/, 63],
  [/^1\.21\.4/, 46],
  [/^1\.21\.(?:2|3)/, 42],
  [/^1\.21(?:\.[01])?$/, 34],
  [/^1\.20\.(?:5|6)/, 32],
  [/^1\.20\.(?:3|4)/, 22],
  [/^1\.20\.2/, 18],
  [/^1\.20(?:\.[01])?$/, 15],
  [/^1\.19\.4/, 13],
  [/^1\.19\.3/, 12],
  [/^1\.19\.(?:0|1|2)/, 9],
  [/^1\.18/, 8],
  [/^1\.17/, 7],
  [/^1\.16\.(?:2|3|4|5)/, 6],
  [/^1\.16/, 5],
  [/^1\.15/, 5],
  [/^1\.(?:13|14)/, 4],
  [/^1\.(?:9|10|11|12)/, 3],
  [/^1\.(?:6|7|8)/, 1]
];

function packFormatFor(versionId) {
  const v = String(versionId || selectedVersion() || '');
  for (const [re, fmt] of FORMAT_TABLE) if (re.test(v)) return fmt;
  return 15;
}

function formats() {
  return { selected: selectedVersion(), packFormat: packFormatFor(selectedVersion()), table: FORMAT_TABLE.length };
}

/* ---------------- 列表 ---------------- */

function dirSize(dir) {
  let files = 0;
  let bytes = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      try { files++; bytes += fs.statSync(p).size; } catch (_) { /* ignore */ }
    }
  };
  walk(dir);
  return { files, bytes };
}

function readMeta(packDir) {
  try { return JSON.parse(fs.readFileSync(path.join(packDir, '.packstudio.json'), 'utf8')); } catch (_) { return null; }
}

function list() {
  const root = packRoot();
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return { packs: [], root }; }
  const packs = [];
  for (const e of entries) {
    const p = path.join(root, e.name);
    try {
      const st = fs.statSync(p);
      if (e.isDirectory()) {
        const { files, bytes } = dirSize(p);
        let desc = '';
        let fmt = null;
        try {
          const mcmeta = JSON.parse(fs.readFileSync(path.join(p, 'pack.mcmeta'), 'utf8'));
          desc = (mcmeta.pack && mcmeta.pack.description) || '';
          fmt = (mcmeta.pack && mcmeta.pack.pack_format) || null;
        } catch (_) { /* ignore */ }
        const meta = readMeta(p) || {};
        packs.push({ name: e.name, kind: 'dir', desc, packFormat: fmt, files, bytes, mtime: st.mtimeMs, created: meta.created || null, hasIcon: fs.existsSync(path.join(p, 'pack.png')) });
      } else if (/\.zip$/i.test(e.name)) {
        packs.push({ name: e.name.replace(/\.zip$/i, ''), kind: 'zip', desc: '', packFormat: null, files: 0, bytes: st.size, mtime: st.mtimeMs });
      }
    } catch (_) { /* ignore */ }
  }
  packs.sort((a, b) => b.mtime - a.mtime);
  return { packs, root };
}

/* ---------------- 新建 ---------------- */

const TEXTURE_SUBDIRS = [
  'assets/minecraft/textures/block',
  'assets/minecraft/textures/item',
  'assets/minecraft/textures/gui',
  'assets/minecraft/textures/font',
  'assets/minecraft/textures/environment',
  'assets/minecraft/textures/entity',
  'assets/minecraft/textures/misc'
];

function writeIcon(packDir, iconDataUrl) {
  try {
    if (iconDataUrl && /^data:image\/png;base64,/.test(iconDataUrl)) {
      fs.writeFileSync(path.join(packDir, 'pack.png'), Buffer.from(iconDataUrl.split(',')[1], 'base64'));
      return true;
    }
  } catch (_) { /* ignore */ }
  return false;
}

function create({ name, description, versionId, packFormat, iconDataUrl, withDirs = true } = {}) {
  const clean = safeName(name);
  if (!clean) throw new Error('资源包名称不能为空（不要包含 \\ / : * ? " < > |）');
  const root = packRoot(versionId);
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, clean);
  if (fs.existsSync(dir)) throw new Error('已经存在同名资源包：' + clean);
  fs.mkdirSync(dir, { recursive: true });
  const fmt = Number(packFormat) || packFormatFor(versionId);
  const desc = String(description || '').slice(0, 200) || clean;
  fs.writeFileSync(path.join(dir, 'pack.mcmeta'), JSON.stringify({ pack: { pack_format: fmt, description: desc } }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, '.packstudio.json'), JSON.stringify({ name: clean, created: Date.now(), version: versionId || selectedVersion() }, null, 2), 'utf8');
  if (withDirs) for (const sub of TEXTURE_SUBDIRS) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  writeIcon(dir, iconDataUrl);
  return { name: clean, dir, packFormat: fmt, desc };
}

/* ---------------- 导入原版贴图 ---------------- */

function clientJar(versionId) {
  const id = versionId || selectedVersion();
  if (!id) throw new Error('还没有选中版本');
  const jar = path.join(gameDir(), 'versions', id, id + '.jar');
  if (!fs.existsSync(jar)) throw new Error('找不到客户端 jar：' + jar + '（先启动/安装一次该版本）');
  return jar;
}

async function importVanilla({ name, versionId } = {}) {
  const clean = safeName(name);
  if (!clean) throw new Error('缺少资源包名称');
  const dir = path.join(packRoot(versionId), clean);
  if (!fs.existsSync(dir)) throw new Error('资源包不存在：' + clean);
  const jar = clientJar(versionId);
  const res = await zip.unzip(jar, dir, {
    filter: (n) => /^assets\/minecraft\/(textures|font)\//.test(n) && !n.endsWith('/')
  });
  return { name: clean, jar, files: res.files, dir };
}

/* ---------------- 打包成 zip ---------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosTime(d) {
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  return { date, time };
}

/** 把目录打成 zip（deflate，失败退回 store） */
function zipDir(dir, outFile) {
  const files = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.name !== '.packstudio.json') files.push({ rel: r, full: p });
    }
  };
  walk(dir, '');
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = fs.readFileSync(f.full);
    const crc = crc32(data);
    let comp = data;
    let method = 0;
    if (data.length > 64) {
      try {
        const z = zlib.deflateRawSync(data, { level: 6 });
        if (z.length < data.length) { comp = z; method = 8; }
      } catch (_) { /* store */ }
    }
    const nameBuf = Buffer.from(f.rel, 'utf8');
    const { date, time } = dosTime(fs.statSync(f.full).mtime);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);
    offset += local.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  fs.writeFileSync(outFile, Buffer.concat([...chunks, cdBuf, eocd]));
  return { files: files.length, bytes: fs.statSync(outFile).size };
}

function packZip({ name } = {}) {
  const clean = safeName(name);
  if (!clean) throw new Error('缺少资源包名称');
  const dir = path.join(packRoot(), clean);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('资源包目录不存在：' + clean);
  const out = path.join(packRoot(), clean + '.zip');
  const res = zipDir(dir, out);
  return { name: clean, zip: out, ...res };
}

/* ---------------- 其它 ---------------- */

function readMcmeta({ name } = {}) {
  const clean = safeName(name);
  const dir = path.join(packRoot(), clean);
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'pack.mcmeta'), 'utf8')); } catch (_) { return null; }
}

function writeMcmeta({ name, packFormat, description } = {}) {
  const clean = safeName(name);
  const dir = path.join(packRoot(), clean);
  if (!fs.existsSync(dir)) throw new Error('资源包目录不存在：' + clean);
  const fmt = Number(packFormat) || packFormatFor(selectedVersion());
  const desc = String(description || '').slice(0, 200) || clean;
  fs.writeFileSync(path.join(dir, 'pack.mcmeta'), JSON.stringify({ pack: { pack_format: fmt, description: desc } }, null, 2), 'utf8');
  return { name: clean, packFormat: fmt, desc };
}

function remove({ name } = {}) {
  const clean = safeName(name);
  if (!clean) throw new Error('缺少资源包名称');
  const root = packRoot();
  const dir = path.join(root, clean);
  const zipped = path.join(root, clean + '.zip');
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  if (fs.existsSync(zipped)) fs.rmSync(zipped, { force: true });
  return { name: clean, removed: true };
}

module.exports = {
  list, create, importVanilla, packZip, readMcmeta, writeMcmeta, remove,
  packRoot, packFormatFor, formats, safeName
};
