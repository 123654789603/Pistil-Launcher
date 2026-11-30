'use strict';
/* LittleSkin 皮肤库：浏览 / 下载 / 整库缓存到本机（不再分发到安装包） */
const fs = require('fs');
const path = require('path');
const https = require('https');
const paths = require('./paths');
const util = require('./util');
const net = require('./net');
const { log, send } = require('./bus');
const { createTask } = require('./tasks');

const BASE = 'https://littleskin.cn';

function cacheDir() { return util.ensureDir(path.join(paths.root(), 'skins', 'littleskin')); }
function indexFile() { return path.join(cacheDir(), 'index.json'); }

function httpJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: 20000,
      headers: { 'user-agent': 'ObsidianLauncher/1.0 (skin library)', accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' }
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`LittleSkin 接口返回 ${res.statusCode}`));
        try { resolve(JSON.parse(text)); } catch (err) { reject(new Error('LittleSkin 返回的不是 JSON')); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('连接 LittleSkin 超时')); });
    req.on('error', (err) => reject(new Error('连接 LittleSkin 失败：' + err.message)));
  });
}

/** 列出皮肤（每页 20 条，站点固定） */
async function list({ page = 1, sort = 'time', filter = 'skin' } = {}) {
  const url = `${BASE}/skinlib/list?filter=${encodeURIComponent(filter)}&sort=${encodeURIComponent(sort)}&page=${Number(page) || 1}`;
  const data = await httpJson(url);
  const items = (data.data || []).map((it) => ({
    tid: it.tid,
    name: it.name || '未命名',
    type: it.type === 'alex' ? 'slim' : 'classic',
    likes: it.likes || 0,
    nickname: it.nickname || '',
    uploader: it.uploader || 0,
    thumb: `${BASE}/raw/${it.tid}`,
    page: Number(page) || 1
  }));
  return {
    page: Number(data.current_page) || Number(page) || 1,
    perPage: Number(data.per_page) || 20,
    items,
    hasNext: !!data.next_page_url,
    hasPrev: !!data.prev_page_url
  };
}

/** 缓存一张皮肤到本机，返回文件名 */
async function downloadOne(tid) {
  const dir = cacheDir();
  const file = path.join(dir, `${tid}.png`);
  if (fs.existsSync(file) && fs.statSync(file).size > 200) return { file, skipped: true };
  await net.downloadFile(file, { url: `${BASE}/raw/${tid}`, source: 'official', timeout: 60000 });
  return { file, skipped: false };
}

function loadIndex() {
  const data = util.readJson(indexFile(), { items: [], updatedAt: 0 });
  if (!data || !Array.isArray(data.items)) return { items: [], updatedAt: 0 };
  return data;
}

function saveIndex(items) {
  util.writeJson(indexFile(), { items, updatedAt: Date.now() });
}

/** 已缓存列表（本机皮肤库） */
function cached({ page = 1, pageSize = 24, keyword = '' } = {}) {
  const idx = loadIndex();
  const kw = String(keyword || '').trim().toLowerCase();
  let items = idx.items;
  if (kw) items = items.filter((it) => String(it.name || '').toLowerCase().includes(kw) || String(it.tid).includes(kw));
  const total = items.length;
  const start = (Math.max(1, page) - 1) * pageSize;
  return {
    total,
    updatedAt: idx.updatedAt,
    items: items.slice(start, start + pageSize).map((it) => {
      const file = path.join(cacheDir(), `${it.tid}.png`);
      let data = '';
      try { data = 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'); } catch (_) { /* ignore */ }
      return {
        ...it,
        thumb: 'file:///' + file.replace(/\\/g, '/'),
        data
      };
    })
  };
}

let cacheState = { running: false, cancelled: false };

/**
 * 把皮肤库缓存到本机
 * @param {{pages?: number, sort?: string, onProgress?: Function}} opts pages=抓取页数（每页 20 条）
 */
async function cacheAll({ pages = 50, sort = 'time' } = {}) {
  if (cacheState.running) throw new Error('已经在缓存中');
  cacheState = { running: true, cancelled: false };
  const task = createTask({ title: '缓存 LittleSkin 皮肤库', scope: 'skin' });
  const maxPages = Math.max(1, Math.min(500, Number(pages) || 50));
  const idx = loadIndex();
  const known = new Set(idx.items.map((it) => String(it.tid)));
  let added = 0;
  let scanned = 0;
  let skipped = 0;
  try {
    for (let p = 1; p <= maxPages; p++) {
      if (cacheState.cancelled) break;
      task.update({ percent: Math.round((p / maxPages) * 100), detail: `第 ${p}/${maxPages} 页…` });
      let res;
      try {
        res = await list({ page: p, sort });
      } catch (err) {
        log('skin', `第 ${p} 页拉取失败：${err.message}`, 'warn');
        break;
      }
      for (const it of res.items) {
        if (cacheState.cancelled) break;
        scanned++;
        if (known.has(String(it.tid))) { skipped++; continue; }
        try {
          const got = await downloadOne(it.tid);
          if (got.skipped) { skipped++; }
          else {
            added++;
            idx.items.push({
              tid: it.tid, name: it.name, type: it.type, likes: it.likes,
              nickname: it.nickname, uploader: it.uploader, cachedAt: Date.now()
            });
          }
        } catch (_) { skipped++; }
        task.update({
          percent: Math.round((p / maxPages) * 100),
          detail: `第 ${p} 页 · 新增 ${added} · 跳过 ${skipped}`
        });
        // 温和限速，避免给站点压力
        await new Promise((r) => setTimeout(r, 120));
      }
      if (!res.hasNext) break;
    }
    saveIndex(idx.items);
    task.done({ detail: `已缓存 ${idx.items.length} 张（本次新增 ${added}）` });
    send('skin:changed', { total: idx.items.length });
    return { ok: true, added, skipped, scanned, total: idx.items.length, cancelled: cacheState.cancelled };
  } catch (err) {
    task.fail(err);
    throw err;
  } finally {
    cacheState.running = false;
  }
}

function cancel() {
  if (!cacheState.running) return { ok: false };
  cacheState.cancelled = true;
  return { ok: true };
}

function status() {
  const idx = loadIndex();
  return { total: idx.items.length, updatedAt: idx.updatedAt, running: cacheState.running, dir: cacheDir() };
}

const dataUrlCache = new Map();

function httpBuffer(url, { timeout = 30000, redirects = 4 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout,
      headers: { 'user-agent': 'ObsidianLauncher/1.0 (skin)', accept: 'image/png,image/*,*/*' }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        httpBuffer(next, { timeout, redirects: redirects - 1 }).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const bufs = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > 8 * 1024 * 1024) { try { req.destroy(); } catch (_) { /* ignore */ } return reject(new Error('皮肤文件过大')); }
        bufs.push(c);
      });
      res.on('end', () => resolve({ buffer: Buffer.concat(bufs), type: res.headers['content-type'] || 'image/png' }));
    });
    req.on('error', (e) => reject(e));
    req.on('timeout', () => { req.destroy(new Error('连接超时')); });
  });
}

/** 把远程皮肤地址转成 data URL（无 CORS 问题，渲染层可自由 canvas 处理） */
async function fetchDataUrl(url, { fresh = false } = {}) {
  const key = String(url || '');
  if (!key) throw new Error('缺少皮肤地址');
  if (!/^https?:/i.test(key)) return key; // data:/file: 直接用
  if (!fresh && dataUrlCache.has(key)) return dataUrlCache.get(key);
  const { buffer, type } = await httpBuffer(key);
  const mime = /image\/(png|jpe?g|webp)/i.test(type) ? type.split(';')[0] : 'image/png';
  const result = 'data:' + mime + ';base64,' + buffer.toString('base64');
  dataUrlCache.set(key, result);
  if (dataUrlCache.size > 200) {
    const first = dataUrlCache.keys().next().value;
    if (first !== undefined) dataUrlCache.delete(first);
  }
  return result;
}

module.exports = { BASE, list, downloadOne, cached, cacheAll, cancel, status, cacheDir, fetchDataUrl };
