'use strict';
/* 轻量工具：读写 JSON、哈希、并发池、字节格式化 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function ensureDir(p) {
  if (!p) return p;
  fs.mkdirSync(p, { recursive: true });
  return p;
}

function readJson(file, fallback = null) {
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); // 去掉 BOM，允许用户手改的 JSON
    return JSON.parse(text);
  } catch (_) { return fallback; }
}

function writeJson(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch (_) { return 0; }
}

function sha1File(file) {
  return new Promise((resolve) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', () => resolve(null));
  });
}

function sha1Text(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function uid(len = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const buf = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
  return out;
}

/** 有限并发执行器；onProgress 每次任务完成后回调 */
async function pool(items, limit, worker, onProgress) {
  const list = items.slice();
  let index = 0;
  let done = 0;
  let failed = 0;
  const total = list.length;
  const errors = [];
  const runners = new Array(Math.min(limit || 4, total || 1)).fill(0).map(async () => {
    while (true) {
      const i = index++;
      if (i >= total) return;
      const item = list[i];
      try {
        await worker(item, i);
      } catch (err) {
        failed++;
        errors.push({ item, error: err && err.message ? err.message : String(err) });
      } finally {
        done++;
        if (onProgress) {
          try { onProgress({ done, total, failed, item, error: errors[errors.length - 1] && errors[errors.length - 1].item === item ? errors[errors.length - 1].error : null }); } catch (_) { /* ignore */ }
        }
      }
    }
  });
  await Promise.all(runners);
  return { total, done, failed, errors };
}

function formatBytes(n) {
  if (!n || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

/** 把 Windows 路径里的反斜杠转为 URL 可用的正斜杠 */
function toUrlPath(p) { return p.split(path.sep).join('/'); }

function safeName(name) {
  return String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim() || 'unnamed';
}

module.exports = { ensureDir, readJson, writeJson, fileSize, sha1File, sha1Text, uid, pool, formatBytes, sleep, clamp, toUrlPath, safeName };
