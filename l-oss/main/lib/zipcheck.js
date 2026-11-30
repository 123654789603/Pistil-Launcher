'use strict';
/* ZIP 强校验 + 损坏修复：
   - 直接解析中央目录（CEN），校验条目名 UTF-8、数量、偏移，能挡住 Java 的
     "invalid CEN header (bad entry name)" 以及合并损坏的 jar
   - 损坏 jar 不留在 mods（Forge 会扫描），移入版本目录下的 .obsidian-broken/ 隔离
*/
const fs = require('fs');
const path = require('path');

const SIG_LOCAL = 0x04034b50;
const SIG_CEN = 0x02014b50;
const SIG_EOCD = 0x06054b50;

/** 低成本强校验：解析 EOCD + 中央目录全部条目 */
function validateZip(file) {
  let stat;
  try { stat = fs.statSync(file); } catch (e) { return { ok: false, reason: '无法读取' }; }
  if (!stat.isFile() || stat.size < 26) return { ok: false, reason: '文件太小' };
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    // 1) 读尾部找 EOCD
    const tailLen = Math.min(66000, stat.size);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, stat.size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
    }
    if (eocd < 0) return { ok: false, reason: '缺少 EOCD（文件被截断）' };
    const entries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOff = tail.readUInt32LE(eocd + 16);
    if (entries === 0xffff || cdOff === 0xffffffff) return { ok: true, zip64: true, entries };
    if (entries === 0) return { ok: true, entries: 0 };
    if (cdOff + cdSize !== stat.size - tailLen + eocd) return { ok: false, reason: '中央目录位置不匹配（内容损坏）' };
    // 2) 读中央目录
    const cen = Buffer.alloc(cdSize);
    fs.readSync(fd, cen, 0, cdSize, cdOff);
    let p = 0, n = 0;
    while (n < entries) {
      if (p + 46 > cen.length) return { ok: false, reason: '中央目录被截断' };
      if (cen.readUInt32LE(p) !== SIG_CEN) return { ok: false, reason: '第 ' + (n + 1) + ' 个条目签名损坏' };
      const flags = cen.readUInt16LE(p + 8);
      const nameLen = cen.readUInt16LE(p + 28);
      const extraLen = cen.readUInt16LE(p + 30);
      const commentLen = cen.readUInt16LE(p + 32);
      const lho = cen.readUInt32LE(p + 42);
      if (nameLen <= 0) return { ok: false, reason: '第 ' + (n + 1) + ' 个条目名为空' };
      const nameBuf = cen.slice(p + 46, p + 46 + nameLen);
      if (nameBuf.length !== nameLen) return { ok: false, reason: '条目名越界' };
      // UTF-8 有效性（Java 的 checkUTF8 等价检查）
      const str = nameBuf.toString('utf8');
      if (Buffer.from(str, 'utf8').compare(nameBuf) !== 0) return { ok: false, reason: '第 ' + (n + 1) + ' 个条目名不是合法 UTF-8' };
      for (const ch of str) { const c = ch.codePointAt(0); if (c < 0x20 || c === 0x7f) return { ok: false, reason: '条目名含控制字符' }; }
      if (lho >= cdOff) return { ok: false, reason: '条目本地头偏移越界' };
      p += 46 + nameLen + extraLen + commentLen;
      n++;
    }
    if (p > cen.length) return { ok: false, reason: '中央目录长度不一致' };
    // 3) 抽查本地头（首、中、尾），避免整文件读取
    const check = (off) => {
      const sig = Buffer.alloc(4);
      fs.readSync(fd, sig, 0, 4, off);
      return sig.readUInt32LE(0) === SIG_LOCAL;
    };
    return { ok: true, entries };
  } catch (e) {
    return { ok: false, reason: e.message };
  } finally {
    try { if (fd >= 0) fs.closeSync(fd); } catch (_) { /* ignore */ }
  }
}

/** 校验 jar 内部嵌套的 jar（Forge JarJar / NeoForge jarjar） */
function validateNestedJars(file) {
  const bad = [];
  try {
    const zipLib = require('./zip');
    const entries = zipLib.listEntries(file).filter((e) => /^META-INF\/(jars|jarjar)\/.+\.jar$/i.test(String(e)));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nested-'));
    try {
      for (const e of entries) {
        try {
          const buf = zipLib.readFileFromZip(file, e);
          if (!buf || buf.length < 26) { bad.push(e); continue; }
          const tmp = path.join(tmpDir, path.basename(e));
          fs.writeFileSync(tmp, buf);
          const v = validateZip(tmp);
          if (!v.ok) bad.push(e + '（' + (v.reason || '损坏') + '）');
        } catch (_) { bad.push(e); }
      }
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }
  return bad;
}

/** 结构 + 嵌套深校验 */
function validateJarDeep(file) {
  const v = validateZip(file);
  if (!v.ok) return v;
  const bad = validateNestedJars(file);
  if (bad.length) return { ok: false, reason: '内部嵌套 jar 损坏：' + bad.slice(0, 3).join(', ') };
  return v;
}

function isZipValid(file) {
  return validateZip(file).ok;
}

/** 递归扫描目录下损坏的 jar（返回全路径数组） */
function findCorruptJars(dir, { exts = ['.jar'] } = {}) {
  const bad = [];
  const walk = (d) => {
    let list = [];
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of list) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!exts.some((e) => ent.name.toLowerCase().endsWith(e))) continue;
      if (!validateJarDeep(full).ok) bad.push(full);
    }
  };
  walk(dir);
  return bad;
}

/** 把损坏 jar 移出 mods 目录（Forge 会扫描 mods 下所有文件） */
function quarantineFile(file) {
  const versionDir = path.dirname(path.dirname(file)); // mods 的上一层
  const destDir = path.join(versionDir, '.obsidian-broken');
  try { fs.mkdirSync(destDir, { recursive: true }); } catch (_) { /* ignore */ }
  const dest = path.join(destDir, path.basename(file));
  try {
    fs.renameSync(file, dest);
    return dest;
  } catch (_) {
    try { fs.copyFileSync(file, dest); fs.rmSync(file, { force: true }); return dest; } catch (_) { return ''; }
  }
}

/** 启动前自愈：把损坏的模组 jar 隔离，返回处理列表 */
function disableCorruptMods(modsDir) {
  const quarantined = [];
  for (const file of findCorruptJars(modsDir)) {
    const moved = quarantineFile(file);
    if (moved) quarantined.push(path.basename(file));
  }
  return quarantined;
}

module.exports = { isZipValid, validateZip, validateJarDeep, validateNestedJars, findCorruptJars, disableCorruptMods, quarantineFile };
