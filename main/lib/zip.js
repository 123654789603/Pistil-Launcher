'use strict';
/* 极简 ZIP 读取/解压（无第三方依赖）——用于 natives、JDK、整合包 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function findEocd(buf) {
  // EOCD 结构至少 22 字节，注释最长 65535
  const maxScan = Math.min(buf.length, 22 + 65535);
  for (let i = buf.length - 22; i >= buf.length - maxScan && i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/** 读取 zip 中央目录 */
function readEntries(zipPath) {
  const fd = fs.openSync(zipPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const tailSize = Math.min(stat.size, 22 + 65535);
    const tail = Buffer.alloc(tailSize);
    fs.readSync(fd, tail, 0, tailSize, stat.size - tailSize);
    const eocd = findEocd(tail);
    if (eocd < 0) throw new Error('不是有效的 ZIP 文件');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 格式');
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compSize = cd.readUInt32LE(p + 20);
      const size = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      entries.push({ name, method, compSize, size, localOffset, crc });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { fd, entries, size: stat.size };
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}

function extractEntry(zipPath, fd, entry) {
  const header = Buffer.alloc(30);
  fs.readSync(fd, header, 0, 30, entry.localOffset);
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('ZIP 局部头损坏');
  const nameLen = header.readUInt16LE(26);
  const extraLen = header.readUInt16LE(28);
  const dataStart = entry.localOffset + 30 + nameLen + extraLen;
  const raw = Buffer.alloc(entry.compSize);
  fs.readSync(fd, raw, 0, entry.compSize, dataStart);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw);
  throw new Error('不支持的压缩方式：' + entry.method);
}

/**
 * 解压 zip 到目录
 * @param {string} zipPath
 * @param {string} destDir
 * @param {{filter?: (name:string)=>boolean, onProgress?: Function, flatten?: boolean}} opts
 */
async function unzip(zipPath, destDir, opts = {}) {
  const { filter, onProgress, flatten } = opts;
  const { fd, entries } = readEntries(zipPath);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  let files = 0;
  try {
    for (const entry of entries) {
      if (filter && !filter(entry.name)) continue;
      let rel = entry.name.replace(/\\/g, '/');
      if (flatten && !rel.endsWith('/')) rel = path.posix.basename(rel);
      const target = path.resolve(root, rel);
      if (!target.startsWith(root)) continue; // 防目录穿越
      if (entry.name.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, extractEntry(zipPath, fd, entry));
      files++;
      if (onProgress && files % 24 === 0) onProgress({ files, total: entries.length, name: entry.name });
    }
  } finally {
    fs.closeSync(fd);
  }
  if (onProgress) onProgress({ files, total: entries.length, done: true });
  return { files };
}

/** 只读取单个文件内容（用于配置文件） */
function readFileFromZip(zipPath, name) {
  const { fd, entries } = readEntries(zipPath);
  try {
    const entry = entries.find((e) => e.name === name);
    if (!entry) return null;
    return extractEntry(zipPath, fd, entry);
  } finally {
    fs.closeSync(fd);
  }
}

function listEntries(zipPath) {
  const { fd, entries } = readEntries(zipPath);
  fs.closeSync(fd);
  return entries.map((e) => e.name);
}

module.exports = { unzip, readFileFromZip, listEntries };
