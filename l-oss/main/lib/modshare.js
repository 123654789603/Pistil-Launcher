'use strict';
/* 房间模组共享：房主把当前版本的 mods 列表和 jar 通过局域网 HTTP 提供给同房玩家。
 * 只读当前版本 mods，不允许路径穿越；下载端只写入当前版本 mods。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const instances = require('./instances');
const netplay = require('./netplay');
const util = require('./util');

let server = null;
let info = null;
let cache = new Map();

function modsDir(versionId) {
  return path.join(instances.dirFor(versionId), 'mods');
}

function scan(versionId) {
  const dir = modsDir(versionId);
  let list = [];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.jar$/i.test(e.name))
      .map((e) => ({ name: e.name, size: fs.statSync(path.join(dir, e.name)).size }));
  } catch (_) { }
  return list;
}

function start(versionId) {
  if (!versionId) throw new Error('缺少版本 id');
  if (server && info && info.versionId === versionId) return Promise.resolve(info);
  stop();
  const files = scan(versionId);
  if (!files.length) throw new Error('当前版本 mods 文件夹里没有可同步的模组');
  const byName = new Map(files.map((f) => [f.name, f]));
  cache = byName;
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/manifest.json') {
          const body = JSON.stringify({ versionId, files, count: files.length });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
          res.end(body);
          return;
        }
        if (url.pathname.startsWith('/mods/')) {
          const name = decodeURIComponent(url.pathname.slice('/mods/'.length));
          if (path.basename(name) !== name || !byName.has(name)) { res.writeHead(404); res.end('not found'); return; }
          const file = path.join(modsDir(versionId), name);
          const st = fs.statSync(file);
          res.writeHead(200, { 'Content-Type': 'application/java-archive', 'Content-Length': st.size, 'Access-Control-Allow-Origin': '*' });
          fs.createReadStream(file).pipe(res);
          return;
        }
        res.writeHead(404); res.end('not found');
      } catch (err) {
        try { res.writeHead(500); res.end(err.message); } catch (_) { }
      }
    });
    server.on('error', (err) => { server = null; info = null; reject(err); });
    server.listen(0, '0.0.0.0', () => {
      const port = server.address().port;
      info = { ok: true, versionId, port, count: files.length, url: 'http://' + netplay.lanAddress() + ':' + port, files };
      resolve(info);
    });
  });
}

function status() {
  return info || { ok: false };
}

function stop() {
  if (server) { try { server.close(); } catch (_) { } }
  server = null;
  info = null;
  cache = new Map();
  return { ok: true };
}

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const lib = /^https:/i.test(url) ? require('https') : http;
    const req = lib.get(url, { timeout: 12000, headers: { 'user-agent': 'PistilLauncher/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve(s));
    });
    req.on('timeout', () => req.destroy(new Error('连接超时')));
    req.on('error', reject);
  });
}

function download(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const lib = /^https:/i.test(url) ? require('https') : http;
    const req = lib.get(url, { timeout: 60000, headers: { 'user-agent': 'PistilLauncher/1.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const total = Number(res.headers['content-length']) || 0;
      let got = 0;
      const out = fs.createWriteStream(dest + '.part');
      res.on('data', (d) => {
        got += d.length;
        if (onProgress) { try { onProgress({ received: got, total }); } catch (_) { } }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => {
        try { fs.renameSync(dest + '.part', dest); resolve(dest); } catch (err) { reject(err); }
      }));
      out.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

async function sync({ url, versionId, onProgress } = {}) {
  if (!url || !versionId) throw new Error('缺少共享地址或版本');
  const base = String(url).replace(/\/+$/, '');
  const manifest = JSON.parse(await fetchText(base + '/manifest.json'));
  if (!manifest || !Array.isArray(manifest.files)) throw new Error('共享清单无效');
  const dir = modsDir(versionId);
  util.ensureDir(dir);
  let added = 0;
  let skipped = 0;
  let totalBytes = 0;
  for (const f of manifest.files) {
    const name = path.basename(String(f.name || ''));
    if (!name || !/\.jar$/i.test(name)) continue;
    const dest = path.join(dir, name);
    if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) { skipped++; continue; }
    await download(base + '/mods/' + encodeURIComponent(name), dest, (p) => {
      if (onProgress) { try { onProgress({ file: name, received: p.received, total: p.total, added, skipped }); } catch (_) { } }
    });
    added++;
    totalBytes += f.size || 0;
  }
  return { ok: true, added, skipped, totalBytes, manifest };
}

module.exports = { start, stop, status, sync };
