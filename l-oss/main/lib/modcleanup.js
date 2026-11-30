'use strict';
/* 清理 mods 目录里的未完成下载残留（.part/.p0/.tmp …）——Forge 会扫描这些文件导致
   cpw.mods.niofs.union.UnionFileSystem$NoSuchFileException 启动崩溃 */
const fs = require('fs');
const path = require('path');

const PARTIAL_RE = /\.(part|partial|tmp|download|crdownload|p\d+|pt|seg|piece)$/i;

/** 递归清理目录中的下载残留，返回被删除的文件路径 */
function cleanupPartialFiles(dir) {
  const removed = [];
  const walk = (d) => {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const ent of list) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (PARTIAL_RE.test(ent.name) || /\.jar\.(part|p\d+|tmp)$/i.test(ent.name)) {
        // 只清理 10 分钟以上的陈旧残留，避免误删正在下载的分段文件
        try {
          const st = fs.statSync(full);
          if (Date.now() - st.mtimeMs < 10 * 60 * 1000) continue;
        } catch (_) { continue; }
        try { fs.rmSync(full, { force: true }); removed.push(full); } catch (_) { /* ignore */ }
      }
    }
  };
  walk(dir);
  return removed;
}

/** 判断是否 Forge 文件系统因残留/损坏导致的启动崩溃 */
function isUnionFsCrash(logText) {
  return /UnionFileSystem\$NoSuchFileException|UnionFileSystem\$NoSuchFileException|cpw\.mods\.niofs\.union/i.test(String(logText || ''));
}

module.exports = { cleanupPartialFiles, isUnionFsCrash, PARTIAL_RE };
