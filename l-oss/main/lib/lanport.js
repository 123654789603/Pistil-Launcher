'use strict';
/* 局域网端口自动检测：从游戏日志/启动日志里找「对局域网开放」的端口 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const store = require('./store');
const mcmeta = require('./mcmeta');

const PATTERNS = [
  /Started serving on\s+(\d{2,5})/i,
  /Local game hosted on port\s+(\d{2,5})/i,
  /Started server on\s+[^\s:]*:(\d{2,5})/i,
  /LAN server.*?port\s+(\d{2,5})/i,
  /hosting.*?port\s+(\d{2,5})/i
];

function scanFile(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 12 * 1024 * 1024) return null;
    const text = fs.readFileSync(file, 'utf8');
    for (const re of PATTERNS) {
      const matches = [...text.matchAll(new RegExp(re.source, re.flags + 'g'))];
      if (!matches.length) continue;
      const last = matches[matches.length - 1];
      const port = Number(last[1]);
      if (port >= 1 && port <= 65535) return { port, file, at: st.mtimeMs };
    }
  } catch (_) { /* ignore */ }
  return null;
}

function recentFiles(dir, depth = 0) {
  let out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'crash-reports' || e.name === 'debug') continue;
      const full = path.join(dir, e.name);
      if (e.isFile() && /\.log$/i.test(e.name)) out.push(full);
      else if (e.isDirectory() && depth < 1) out = out.concat(recentFiles(full, depth + 1));
    }
  } catch (_) { /* ignore */ }
  return out;
}

/** 检测最近一次「对局域网开放」的端口 */
function detectLanPort() {
  const cfg = store.get() || {};
  const candidates = [];
  // 启动器自己的日志目录（启动输出也写这里）
  try { candidates.push(...recentFiles(paths.dirs.logs())); } catch (_) { /* ignore */ }
  // 游戏日志（非隔离模式在 .minecraft/logs，隔离模式在版本目录里）
  try { candidates.push(...recentFiles(path.join(paths.minecraftDir(cfg), 'logs'))); } catch (_) { /* ignore */ }
  const versionId = cfg.selectedVersion;
  if (versionId) {
    try { candidates.push(...recentFiles(path.join(mcmeta.versionDirById(versionId), 'logs'))); } catch (_) { /* ignore */ }
  }
  let best = null;
  for (const file of candidates) {
    const hit = scanFile(file);
    if (!hit) continue;
    if (!best || hit.at > best.at) best = hit;
  }
  if (!best) return { port: 0, source: '' };
  return { port: best.port, source: path.basename(best.file), at: best.at };
}

module.exports = { detectLanPort };
