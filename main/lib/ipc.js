'use strict';
/* IPC 注册：主进程能力的唯一入口 */
const fs = require('fs');
const path = require('path');
const { ipcMain, dialog, shell, app, nativeImage } = require('electron');
const store = require('./store');
const paths = require('./paths');
const util = require('./util');
const net = require('./net');
const mcmeta = require('./mcmeta');
const launch = require('./launch');
const java = require('./java');
const auth = require('./auth');
const modrinth = require('./modrinth');
const loaders = require('./loaders');
const server = require('./server');
const netplay = require('./netplay');
const bedrock = require('./bedrock');
const feed = require('./feed');
const instances = require('./instances');
const { send, log, toast, getWindow } = require('./bus');

function ok(data) { return { ok: true, ...(data || {}) }; }
function fail(err) { return { ok: false, error: (err && err.message) || String(err) }; }

function handle(channel, fn) {
  ipcMain.handle(channel, async (_evt, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log('ipc', `${channel} 失败：${err.message}`, 'error');
      return fail(err);
    }
  });
}

/* ---------- 独立音乐窗口（模块级：供 register 与 --music 启动参数复用） ---------- */
let musicWin = null;
  function openMusicWindow() {
    if (musicWin && !musicWin.isDestroyed()) { musicWin.show(); musicWin.focus(); return; }
    const { BrowserWindow } = require('electron');
    musicWin = new BrowserWindow({
      width: 1180, height: 760, frame: false, transparent: true, resizable: true,
      minWidth: 980, minHeight: 620, show: false, backgroundColor: '#00000000', skipTaskbar: true,
      hasShadow: true, roundedCorners: true,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, spellcheck: false }
    });
    musicWin.setMenuBarVisibility(false);
    musicWin.loadFile(path.join(__dirname, '..', '..', 'renderer', 'music-window.html')).catch(() => { });
    musicWin.once('ready-to-show', () => { try { musicWin.show(); } catch (_) { /* ignore */ } });
    musicWin.on('closed', () => { musicWin = null; });
  }

function register() {
  const mainWindow = getWindow();
  /* ---------- 应用与系统 ---------- */
  const ipcPingCache = new Map();

  const yuanqiCache = { at: 0, items: [] };
  handle('wallpaper:yuanqi', async () => {
    const https = require('https');
    if (yuanqiCache.items.length && Date.now() - yuanqiCache.at < 20 * 60 * 1000) return ok({ items: yuanqiCache.items });
    const pageUrl = 'https://www.yuanqidesk.com/kernel/wallpaper.html?softid=585&tid1=5&tid2=1004&tod1=11';
    const html = await new Promise((resolve, reject) => {
      const req = https.get(pageUrl, { timeout: 20000, headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' } }, (res) => {
        let s = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { s += d; });
        res.on('end', () => resolve(s));
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('元气壁纸请求超时')));
    });
    const items = [];
    const re = /\{wid:(\d+),name:"((?:\\.|[^"\\])*)",res:"([^"]*)",cat:"([^"]*)",tag:"([^"]*)",pc:"([^"]*)",pcVideo:"([^"]*)",mb:"([^"]*)",mbVideo:"([^"]*)",dl:(\d+)\}/g;
    let m;
    while ((m = re.exec(String(html || '')))) {
      const video = m[7] || m[9];
      if (!video) continue;
      let name = m[2];
      try { name = JSON.parse('"' + name + '"'); } catch (_) { /* ignore */ }
      items.push({
        id: m[1],
        name: name || '元气壁纸',
        res: m[3],
        cat: m[4],
        tag: m[5],
        cover: m[6] || m[8] || '',
        video,
        page: pageUrl
      });
    }
    if (!items.length) throw new Error('元气壁纸没有解析到可用壁纸');
    yuanqiCache.at = Date.now();
    yuanqiCache.items = items;
    return ok({ items });
  });
  handle('app:info', () => ok({
    version: app.getVersion ? app.getVersion() : '1.0.0',
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    dataRoot: paths.root(),
    minecraftDir: paths.minecraftDir(store.get()),
    home: app.getPath('home'),
    lanIp: netplay.lanAddress(),
    totalMem: require('os').totalmem(),
    cpus: require('os').cpus().length
  }));

  handle('net:upnpMap', ({ port, externalPort } = {}) => require('./upnp').mapPort({ port, externalPort }));
  handle('net:upnpUnmap', ({ port, externalPort } = {}) => require('./upnp').unmapPort({ port, externalPort }));
  handle('net:publicIp', async () => {
    const urls = ['https://myip.ipip.net/', 'https://ifconfig.me/ip', 'https://api.ip.sb/ip', 'https://api.ipify.org'];
    for (const u of urls) {
      try {
        const text = String(await net.getText(u, { timeout: 8000, retries: 0 }) || '').trim();
        const m = text.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
        if (m) return ok({ ip: m[1] });
      } catch (_) { /* try next */ }
    }
    throw new Error('无法获取公网 IP，请检查网络');
  });
  handle('net:ipv6', () => {
    const os = require('os');
    const out = [];
    const ifaces = os.networkInterfaces();
    for (const list of Object.values(ifaces)) {
      for (const it of list || []) {
        if (!it || it.family !== 'IPv6' && it.family !== 6) continue;
        const addr = String(it.address || '').split('%')[0];
        if (!addr || addr === '::1' || /^fe80:/i.test(addr) || /^fc|^fd/i.test(addr)) continue;
        if (!out.includes(addr)) out.push(addr);
      }
    }
    return ok({ ip: out[0] || '', all: out });
  });
  handle('app:createShortcut', async () => {
    if (!app.isPackaged) throw new Error('开发模式不创建桌面快捷方式');
    const target = process.execPath;
    const desktop = app.getPath('desktop');
    const shortcut = path.join(desktop, 'Pistil Launcher.lnk');
    try { if (fs.existsSync(shortcut)) fs.unlinkSync(shortcut); } catch (_) { /* ignore */ }
    const created = shell.writeShortcutLink(shortcut, 'create', {
      target,
      cwd: path.dirname(target),
      icon: target,
      iconIndex: 0,
      description: 'Pistil Launcher'
    });
    if (!created) throw new Error('创建快捷方式失败');
    return ok({ path: shortcut });
  });

  ipcMain.on('window:action', (evt, action) => {
    const win = getWindow();
    if (!win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') { win.isMaximized() ? win.unmaximize() : win.maximize(); }
    else if (action === 'close') win.close();
    else if (action === 'restart') { app.relaunch(); app.exit(0); }
  });

  /* 其他窗口（音乐台 / 一起听）请求主窗口切页 */
  handle('app:navigate', ({ page } = {}) => {
    const win = getWindow();
    const target = String(page || '');
    if (!win || win.isDestroyed() || !target) return ok({});
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } catch (_) { /* ignore */ }
    win.webContents.send('app:navigate', { page: target });
    return ok({});
  });

  handle('sys:openPath', async (p) => {
    if (!p) throw new Error('路径为空');
    util.ensureDir(p);
    await shell.openPath(p);
    return ok();
  });
  handle('sys:openExternal', async (url) => { await shell.openExternal(url); return ok(); });
  handle('sys:openWindow', async ({ url, title } = {}) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) throw new Error('只支持 http/https 链接');
    const { BrowserWindow } = require('electron');
    const win = new BrowserWindow({
      width: 1120, height: 780, minWidth: 720, minHeight: 480,
      title: title || '资源网站',
      autoHideMenuBar: true, backgroundColor: '#0b0f16',
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false }
    });
    win.setMenuBarVisibility(false);
    win.loadURL(target).catch(() => { });
    return ok();
  });
  handle('sys:pickFile', async ({ filters, multiple = false } = {}) => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters });
    return ok({ paths: res.canceled ? [] : res.filePaths });
  });
  handle('sys:pickFolder', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openDirectory', 'createDirectory'] });
    return ok({ path: res.canceled ? '' : res.filePaths[0] });
  });
  handle('sys:writeText', ({ path: file, text } = {}) => {
    if (!file) throw new Error('缺少保存路径');
    require('fs').writeFileSync(file, String(text || ''), 'utf8');
    return ok({ path: file });
  });
  handle('sys:saveFile', async ({ defaultPath } = {}) => {
    const res = await dialog.showSaveDialog(getWindow(), { defaultPath });
    return ok({ path: res.canceled ? '' : res.filePath });
  });

  ipcMain.on('music:lyric-line', (_e, data) => {
    try {
      const w = getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('music:lyric-line', data || {});
    } catch (_) { }
  });

  handle('music:open', () => { openMusicWindow(); return ok(); });
  handle('music:eval', async ({ code } = {}) => {
    try {
      if (!musicWin || musicWin.isDestroyed()) return fail(new Error('音乐窗口未打开'));
      const out = await musicWin.webContents.executeJavaScript(String(code || '0'), true);
      return ok({ out });
    } catch (e) { return fail(e); }
  });
  handle('music:close', () => { try { if (musicWin) musicWin.close(); } catch (_) { /* ignore */ } return ok(); });
  handle('music:minimize', () => { try { if (musicWin) musicWin.minimize(); } catch (_) { /* ignore */ } return ok(); });
  handle('music:alwaysOnTop', ({ on } = {}) => { try { if (musicWin) musicWin.setAlwaysOnTop(!!on); } catch (_) { /* ignore */ } return ok(); });


  /* ---------- 全球曲库（iTunes 公开接口） ---------- */
  const itunesCache = new Map();
  const httpGetJson = (url, timeout = 20000) => new Promise((resolve, reject) => {
    const https = require('https');
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    const r = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'GET', timeout,
      headers: { 'user-agent': 'Mozilla/5.0 Chrome/131.0', accept: 'application/json' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); return httpGetJson(new URL(res.headers.location, url).toString(), timeout).then(resolve, reject);
      }
      const chunks = []; res.on('data', (c) => chunks.push(c));
      const end = () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } };
      res.on('end', end); res.on('close', end);
    });
    r.on('error', reject); r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); }); r.end();
  });
  const mapItunes = (it) => ({
    id: 'itunes:' + it.trackId,
    name: it.trackName || '',
    artist: it.artistName || '',
    album: it.collectionName || '',
    genre: it.primaryGenreName || '',
    artwork: (it.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    preview: it.previewUrl || '',
    duration: Math.round((it.trackTimeMillis || 0) / 1000),
    online: true
  });
  handle('music:itunesSearch', async ({ term, limit, country } = {}) => {
    const q = String(term || '').trim();
    if (!q) return ok({ items: [] });
    const key = 's:' + (country || 'us') + ':' + q + ':' + (limit || 25);
    if (itunesCache.has(key)) return ok({ items: itunesCache.get(key) });
    const url = 'https://itunes.apple.com/search?term=' + encodeURIComponent(q) + '&media=music&entity=song&limit=' + (limit || 25) + '&country=' + (country || 'us');
    try {
      const j = await httpGetJson(url);
      const items = (j.results || []).filter((x) => x.kind === 'song' && x.previewUrl).map(mapItunes);
      itunesCache.set(key, items);
      if (itunesCache.size > 80) itunesCache.delete(itunesCache.keys().next().value);
      return ok({ items });
    } catch (e) { return fail(e); }
  });
  handle('music:itunesCharts', async ({ genres } = {}) => {
    const list = (genres && genres.length ? genres : ['pop', 'hip-hop', 'electronic', 'rock', 'jazz', 'classical']);
    const out = {};
    for (const g of list) {
      try {
        const j = await httpGetJson('https://itunes.apple.com/search?term=' + encodeURIComponent(g) + '&media=music&entity=song&limit=20&country=us');
        out[g] = (j.results || []).filter((x) => x.kind === 'song' && x.previewUrl).map(mapItunes);
      } catch (_) { out[g] = []; }
    }
    return ok({ charts: out });
  });
  handle('music:lyricOnline', async ({ artist, title } = {}) => {
    try {
      const url = 'https://api.lyrics.ovh/v1/' + encodeURIComponent(artist || '') + '/' + encodeURIComponent(title || '');
      const j = await httpGetJson(url, 15000);
      return ok({ lyrics: (j && j.lyrics) || '' });
    } catch (e) { return ok({ lyrics: '' }); }
  });
  const httpsDownload = (url, timeout = 60000, extraHeaders) => new Promise((resolve, reject) => {
    const https = require('https');
    let u; try { u = new URL(url); } catch (e) { return reject(e); }
    const r = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'GET', timeout,
      headers: Object.assign({ 'user-agent': 'Mozilla/5.0 Chrome/131.0' }, extraHeaders || {}) }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); return httpsDownload(new URL(res.headers.location, url).toString(), timeout, extraHeaders).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = []; res.on('data', (c) => chunks.push(c));
      const end = () => resolve(Buffer.concat(chunks));
      res.on('end', end); res.on('close', end);
    });
    r.on('error', reject); r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); }); r.end();
  });
  handle('music:cachePreview', async ({ url } = {}) => {
    try {
      const crypto = require('crypto');
      const h = crypto.createHash('sha1').update(String(url || '')).digest('hex');
      const dir = util.ensureDir(path.join(paths.dirs.music(), 'preview'));
      const dest = path.join(dir, h + '.m4a');
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 20000) {
        const buf = await httpsDownload(String(url), 90000);
        fs.writeFileSync(dest, buf);
      }
      return ok({ url: musicFileUrl(dest) });
    } catch (e) { return fail(e); }
  });
  handle('music:cacheArtwork', async ({ url } = {}) => {
    try {
      const crypto = require('crypto');
      const h = crypto.createHash('sha1').update(String(url || '')).digest('hex');
      const dir = util.ensureDir(path.join(paths.dirs.music(), 'covers'));
      const dest = path.join(dir, h + '.jpg');
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 2000) {
        const buf = await httpsDownload(String(url), 30000);
        fs.writeFileSync(dest, buf);
      }
      return ok({ url: musicFileUrl(dest) });
    } catch (e) { return fail(e); }
  });

  /* ---------- 智能歌词（网易云 + lyrics.ovh） ---------- */
  const normName = (s) => String(s || '').toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|remix|version|official|lyrics?|mv|live|remaster(ed)?)\b/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const neteaseSearch = async (query) => {
    const j = await httpGetJson('https://music.163.com/api/search/get/web?s=' + encodeURIComponent(query) + '&type=1&limit=10&offset=0');
    return ((j && j.result && j.result.songs) || []);
  };
  const neteaseLyric = async (id) => {
    const j = await httpGetJson('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(id) + '&lv=1&kv=1&tv=-1');
    const lrc = (j && j.lrc && j.lrc.lyric) || '';
    const tlyric = (j && j.tlyric && j.tlyric.lyric) || '';
    return { lrc, tlyric };
  };
  const pickNetease = (songs, title, artist) => {
    const nt = normName(title);
    const na = normName(artist);
    let best = null, bestScore = -1;
    for (const s of songs || []) {
      const st = normName(s.name);
      const sa = normName((s.artists || []).map((a) => a.name).join(' '));
      let score = 0;
      if (st === nt) score += 3; else if (st && nt && (st.includes(nt) || nt.includes(st))) score += 2;
      if (sa && na && (sa.includes(na) || na.includes(sa))) score += 2;
      if (s.album && s.album.name) score += 0;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return bestScore > 0 ? best : null;
  };
  const lyricCache = new Map();
  const neteaseJson = (pathAndQuery, timeout = 12000) => new Promise((resolve, reject) => {
    const https = require('https');
    const r = https.request({
      hostname: 'music.163.com', path: pathAndQuery, method: 'GET', timeout,
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
        accept: 'application/json, text/plain, */*',
        referer: 'https://music.163.com/',
        cookie: 'appver=2.0.2; os=pc; NMTID=obsidian'
      }
    }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      const end = () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { reject(e); }
      };
      res.on('end', end); res.on('close', end);
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.end();
  });
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const cleanTitle2 = (x) => String(x || '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|remix|edit|bootleg|mashup|mix|version|official|lyric(s)?|mv|live|remaster(ed)?|prod)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const normName2 = (s) => String(s || '').toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(feat|ft|featuring|remix|version|official|lyric(s)?|mv|live|remaster(ed)?)\b/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const neteaseTry = async (query, title, artist) => {
    const j = await neteaseJson('/api/search/get/web?s=' + encodeURIComponent(query) + '&type=1&limit=10&offset=0');
    const songs = (j && j.result && j.result.songs) || [];
    if (!songs.length) return null;
    const nt = normName2(title);
    const na = normName2(artist);
    let best = null, bestScore = -1;
    for (const s of songs) {
      const st = normName2(s.name);
      const sa = normName2((s.artists || []).map((a) => a.name).join(' '));
      let score = 0;
      if (st === nt) score += 3;
      else if (st && nt && (st.includes(nt) || nt.includes(st))) score += 2;
      if (sa && na && (sa.includes(na) || na.includes(sa))) score += 2;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    if (bestScore <= 0) return null;
    const lj = await neteaseJson('/api/song/lyric?id=' + encodeURIComponent(best.id) + '&lv=1&kv=1&tv=-1');
    const lrc = (lj && lj.lrc && lj.lrc.lyric) || '';
    const tlyric = (lj && lj.tlyric && lj.tlyric.lyric) || '';
    const text = lrc || tlyric;
    if (!text || text.replace(/\[[^\]]*\]/g, '').trim().length < 10) return null;
    return { text, synced: /\[\d{1,2}:\d{1,2}/.test(text), source: '网易云音乐', name: best.name, artist: (best.artists || []).map((x) => x.name).join('/') };
  };
  handle('music:lyricSmart', async ({ artist, title, duration } = {}) => {
    const a = String(artist || '').trim();
    const ti = String(title || '').trim();
    const dur = Number(duration) || 0;
    const ck = normName2(a + '|' + ti);
    if (lyricCache.has(ck)) return ok(lyricCache.get(ck));
    const norm = (x) => normName2(x);
    const nt = norm(ti);
    // ---- 1) LRCLIB 全球歌词库（无需 Key，覆盖全球歌曲） ----
    const pickLrc = (list) => {
      let best = null, bestScore = -1;
      for (const it of list || []) {
        const name = norm(it.trackName || it.name || '');
        const art = norm(it.artistName || '');
        let score = 0;
        if (name === nt) score += 3; else if (name && nt && (name.includes(nt) || nt.includes(name))) score += 2;
        if (art && a && (art.includes(norm(a)) || norm(a).includes(art))) score += 2;
        if (dur && it.duration && Math.abs(Number(it.duration) - dur) <= Math.max(4, dur * 0.03)) score += 2;
        if (score > bestScore) { bestScore = score; best = it; }
      }
      return bestScore > 0 ? best : (list && list[0]) || null;
    };
    const toHit = (it) => {
      if (!it) return null;
      const synced = it.syncedLyrics || '';
      const plain = it.plainLyrics || '';
      const text = synced || plain;
      if (!text || text.trim().length < 8) return null;
      return { text, synced: !!synced, instrumental: !!it.instrumental, source: 'LRCLIB', name: it.trackName || it.name, artist: it.artistName };
    };
    if (ti && dur > 0) {
      try {
        const q = 'https://lrclib.net/api/get?artist_name=' + encodeURIComponent(a) + '&track_name=' + encodeURIComponent(ti) + '&duration=' + Math.round(dur);
        const j = await httpGetJson(q, 12000);
        const hit = toHit(j);
        if (hit && hit.synced) { lyricCache.set(ck, hit); return ok(hit); }
      } catch (_) { /* ignore */ }
    }
    for (const q of [ti + (a ? ' ' + a : ''), ti].filter(Boolean)) {
      try {
        const list = await httpGetJson('https://lrclib.net/api/search?q=' + encodeURIComponent(q), 12000);
        const hit = toHit(pickLrc(Array.isArray(list) ? list : []));
        if (hit) { lyricCache.set(ck, hit); return ok(hit); }
      } catch (_) { /* ignore */ }
    }
    // ---- 2) 网易云歌词库（LRCLIB 没有时兜底） ----
    const artistMain = ((a.split(/[,，&/]|\bfeat\.?\b/i)[0] || '').trim());
    const cleanT = cleanTitle2(ti);
    const segs = String(ti || '').split(/\s+-\s+/).map((s) => cleanTitle2(s)).filter((s) => s && s.length > 1);
    const queries = [];
    const pushQ = (x) => { const q = String(x || '').trim(); if (q && !queries.includes(q) && queries.length < 3) queries.push(q); };
    if (cleanT && artistMain) pushQ(cleanT + ' ' + artistMain);
    if (cleanT) pushQ(cleanT);
    for (const s of segs) { if (artistMain) pushQ(s + ' ' + artistMain); pushQ(s); if (queries.length >= 3) break; }
    for (const q of queries) {
      try {
        const hit = await neteaseTry(q, ti, a);
        if (hit) { lyricCache.set(ck, hit); return ok(hit); }
      } catch (_) { /* ignore */ }
      await sleepMs(300);
    }
    // ---- 3) lyrics.ovh 兜底 ----
    if (ti && a) {
      try {
        const url = 'https://api.lyrics.ovh/v1/' + encodeURIComponent(a) + '/' + encodeURIComponent(ti);
        const j = await httpGetJson(url, 12000);
        const text = (j && j.lyrics) || '';
        if (text.trim().length > 10) {
          const hit = { text, synced: false, instrumental: false, source: 'lyrics.ovh' };
          lyricCache.set(ck, hit);
          return ok(hit);
        }
      } catch (_) { /* ignore */ }
    }
    const miss = { text: '', synced: false, instrumental: false, source: '' };
    lyricCache.set(ck, miss);
    return ok(miss);
  });
  /* ---------- Audius 全球曲库（完整歌曲） ---------- */
  const AUDIUS_BASE = 'https://api.audius.co';
  const AUDIUS_APP = 'obsidian';
  const audiusCache = new Map();
  const mapAudius = (tr) => ({
    id: 'audius:' + tr.id,
    rawsrc: tr.id,
    name: tr.title || '未命名',
    artist: (tr.user && (tr.user.name || tr.user.handle)) || 'Audius 创作者',
    album: (tr.user && tr.user.handle) || '',
    genre: tr.genre || '',
    mood: tr.mood || '',
    duration: tr.duration || 0,
    artwork: (tr.artwork && (tr.artwork['480x480'] || tr.artwork['150x150'])) || '',
    playCount: tr.play_count || 0,
    online: true
  });
  handle('music:audiusTrending', async ({ genre, limit, time } = {}) => {
    const key = 'tr:' + (genre || '') + ':' + (limit || 30) + ':' + (time || 'week');
    if (audiusCache.has(key)) return ok({ items: audiusCache.get(key) });
    const q = '/v1/tracks/trending?app_name=' + AUDIUS_APP + '&limit=' + (limit || 30) + '&time=' + (time || 'week');
    try {
      let j = await httpGetJson(AUDIUS_BASE + q + (genre ? '&genre=' + encodeURIComponent(genre) : ''));
      let items = (j.data || []).map(mapAudius);
      if (!items.length && genre) {
        j = await httpGetJson(AUDIUS_BASE + '/v1/tracks/search?app_name=' + AUDIUS_APP + '&limit=' + (limit || 30) + '&query=' + encodeURIComponent(genre));
        items = (j.data || []).map(mapAudius);
      }
      audiusCache.set(key, items);
      if (audiusCache.size > 60) audiusCache.delete(audiusCache.keys().next().value);
      return ok({ items });
    } catch (e) { return fail(e); }
  });
  handle('music:audiusSearch', async ({ query, limit } = {}) => {
    const qq = String(query || '').trim();
    if (!qq) return ok({ items: [] });
    const key = 's:' + qq + ':' + (limit || 30);
    if (audiusCache.has(key)) return ok({ items: audiusCache.get(key) });
    try {
      const j = await httpGetJson(AUDIUS_BASE + '/v1/tracks/search?app_name=' + AUDIUS_APP + '&limit=' + (limit || 30) + '&query=' + encodeURIComponent(qq));
      const items = (j.data || []).map(mapAudius);
      audiusCache.set(key, items);
      return ok({ items });
    } catch (e) { return fail(e); }
  });
  handle('music:audiusGenres', () => ok({ genres: ['Electronic', 'Hip-Hop/Rap', 'Pop', 'Rock', 'R&B/Soul', 'Alternative', 'Classical', 'Jazz', 'Lo-Fi', 'Ambient', 'Soundtrack', 'Dance', 'House', 'Techno', 'Dubstep', 'Trap', 'Drum & Bass', 'Reggae', 'Latin', 'Metal', 'Country', 'Folk', 'World'] }));
  handle('music:audiusStream', async ({ id } = {}) => {
    try {
      const rid = String(id || '').replace(/^audius:/, '');
      const dir = util.ensureDir(path.join(paths.dirs.music(), 'audius'));
      const dest = path.join(dir, rid.replace(/[^A-Za-z0-9_-]/g, '_') + '.mp3');
      if (fs.existsSync(dest) && fs.statSync(dest).size < 1.6 * 1024 * 1024) { try { fs.rmSync(dest, { force: true }); } catch (_) { } }
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 50000) {
        const url = AUDIUS_BASE + '/v1/tracks/' + encodeURIComponent(rid) + '/stream?app_name=' + AUDIUS_APP;
        const buf = await httpsDownload(url, 120000);
        if (!buf || buf.length < 50000) throw new Error('歌曲下载失败');
        fs.writeFileSync(dest, buf);
      }
      return ok({ url: musicFileUrl(dest), size: fs.statSync(dest).size });
    } catch (e) { return fail(e); }
  });

  /* ---------- 网易云音乐接口（官方接口直连） ---------- */
  const NETEASE_CHARTS = [
    3778678, 3779629, 19723756, 2884035, 1978921795, 71385702,
    71384707, 75805777, 745956260, 71384017, 71385903, 71383960,
    991319590, 2809513713, 2809577409, 60198, 60131,
    3001835560, 3001890046, 5059644681
  ];
  const NETEASE_CACHE_VERSION = 3;
  const neteaseReq = (pathname, timeout, binary) => new Promise((resolve, reject) => {
    const https = require('https');
    const r = https.request({
      hostname: 'music.163.com', path: pathname, method: 'GET', timeout: timeout || 20000,
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0',
        referer: 'https://music.163.com/',
        cookie: 'appver=2.0.2; os=pc; NMTID=obsidian',
        accept: '*/*'
      }
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return neteaseReq(new URL(res.headers.location, 'https://music.163.com').pathname + new URL(res.headers.location, 'https://music.163.com').search, timeout, binary).then(resolve, reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        if (binary) return resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body });
        try { resolve(JSON.parse(body.toString('utf8'))); } catch (err) { reject(err); }
      });
    });
    r.on('error', reject);
    r.on('timeout', () => { r.destroy(); reject(new Error('timeout')); });
    r.end();
  });
  const neteaseCacheFile = () => path.join(util.ensureDir(paths.dirs.music()), 'netease-chart.json');
  const mapNeteaseTrack = (tr) => ({
    id: 'netease:' + tr.id,
    neteaseId: String(tr.id),
    name: tr.name || '',
    artist: ((tr.ar || tr.artists || []).map((a) => a.name).join('/')) || '',
    coverUrl: String((tr.al && tr.al.picUrl) || (tr.album && tr.album.picUrl) || '').replace(/^http:/, 'https:'),
    artwork: String((tr.al && tr.al.picUrl) || (tr.album && tr.album.picUrl) || '').replace(/^http:/, 'https:'),
    duration: Math.round((tr.dt || 0) / 1000),
    online: true,
    netease: true
  });
  function readNeteaseCache() {
    try {
      const cf = neteaseCacheFile();
      if (!fs.existsSync(cf)) return null;
      const data = JSON.parse(fs.readFileSync(cf, 'utf8'));
      if (Array.isArray(data)) return { version: 1, at: fs.statSync(cf).mtimeMs, items: data };
      if (data && Array.isArray(data.items)) return { version: Number(data.version) || 1, at: Number(data.at) || fs.statSync(cf).mtimeMs, items: data.items };
    } catch (_) { /* ignore */ }
    return null;
  }
  handle('music:neteaseHot', async () => {
    const cached = readNeteaseCache();
    if (cached && cached.version >= NETEASE_CACHE_VERSION && Date.now() - cached.at < 6 * 3600 * 1000 && cached.items.length) {
      return ok({ items: cached.items, cached: true });
    }
    const seen = new Set();
    const out = [];
    let chartIds = NETEASE_CHARTS.slice();
    try {
      const top = await neteaseReq('/api/toplist', 15000);
      for (const it of (top && top.list) || []) {
        const id = Number(it && it.id);
        if (id && !chartIds.includes(id)) chartIds.push(id);
      }
    } catch (_) { /* 用内置榜单 */ }
    chartIds = chartIds.slice(0, 32);
    // 并发抓取，每批 4 个榜单；同一首歌（track id 相同）只保留一次
    for (let i = 0; i < chartIds.length; i += 4) {
      const batch = chartIds.slice(i, i + 4);
      const results = await Promise.all(batch.map(async (id) => {
        try {
          const j = await neteaseReq('/api/v6/playlist/detail?id=' + id + '&n=1000', 30000);
          return (j && j.playlist && j.playlist.tracks) || [];
        } catch (_) { return []; }
      }));
      for (const tracks of results) {
        for (const tr of tracks) {
          if (!tr || !tr.id || seen.has(String(tr.id))) continue;
          seen.add(String(tr.id));
          out.push(mapNeteaseTrack(tr));
        }
      }
    }
    if (out.length) {
      try { fs.writeFileSync(neteaseCacheFile(), JSON.stringify({ version: NETEASE_CACHE_VERSION, at: Date.now(), items: out }), 'utf8'); } catch (_) { /* ignore */ }
      return ok({ items: out, cached: false });
    }
    if (cached && cached.items.length) return ok({ items: cached.items, cached: true });
    return ok({ items: [] });
  });
  handle('music:neteaseSearch', async ({ query, limit } = {}) => {
    const q = String(query || '').trim();
    if (!q) return ok({ items: [] });
    try {
      const j = await httpGetJson('https://puduoduo.top/api.php?act=searchmusic&word=' + encodeURIComponent(q) + '&limit=' + (limit || 30), 20000);
      const songs = (j && j.data && j.data.songs) || [];
      const items = [];
      for (const s2 of songs) {
        const id = String(s2.id || s2.songid || s2.song_id || '').trim();
        if (!id || !/^\d+$/.test(id)) continue;
        items.push({ id: 'netease:' + id, neteaseId: id, name: s2.name || '', artist: s2.artist || '', coverUrl: '', duration: 0, online: true, netease: true });
      }
      return ok({ items });
    } catch (e) { return fail(e); }
  });
  const downloadOuter = async (rid) => {
    const r = await neteaseReq('/song/media/outer/url?id=' + rid, 120000, true);
    const buf = r.body;
    if (!buf || buf.length < 1.6 * 1024 * 1024) return null;
    if ((r.type || '').indexOf('html') >= 0) return null;
    return buf;
  };
  handle('music:neteaseStream', async ({ id, name } = {}) => {
    try {
      const rid = String(id || '').replace(/^netease:/, '');
      if (!rid) return fail(new Error('缺少 id'));
      const dir = util.ensureDir(path.join(paths.dirs.music(), 'netease'));
      const dest = path.join(dir, rid + '.mp3');
      if (fs.existsSync(dest) && fs.statSync(dest).size < 1.6 * 1024 * 1024) { try { fs.rmSync(dest, { force: true }); } catch (_) { } }
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 50000) {
        let okDown = false;
        const first = await downloadOuter(rid).catch(() => null);
        if (first) { fs.writeFileSync(dest, first); okDown = true; }
        if (!okDown && name) {
          try {
            const j = await httpGetJson('https://puduoduo.top/api.php?act=searchmusic&word=' + encodeURIComponent(name) + '&limit=20', 20000);
            const songs = (j && j.data && j.data.songs) || [];
            for (const s2 of songs) {
              const alt = String(s2.id || s2.songid || s2.song_id || '').trim();
              if (!alt || alt === rid || !/^\d+$/.test(alt)) continue;
              const buf = await downloadOuter(alt).catch(() => null);
              if (buf) { fs.writeFileSync(dest, buf); okDown = true; break; }
            }
          } catch (_) { }
        }
        if (!okDown) throw new Error('该曲暂无完整音源');
      }
      return ok({ url: musicFileUrl(dest), size: fs.statSync(dest).size });
    } catch (e) { return fail(e); }
  });
  handle('music:neteaseLyric', async ({ id } = {}) => {
    try {
      const rid = String(id || '').replace(/^netease:/, '');
      const j = await neteaseReq('/api/song/lyric?id=' + rid + '&lv=1&kv=1&tv=-1', 15000);
      const text = (j && j.lrc && j.lrc.lyric) || '';
      return ok({ text, source: '网易云歌词' });
    } catch (e) { return ok({ text: '', source: '' }); }
  });
  /* ---------- dsdiss 歌曲宝歌单 ---------- */
  handle('music:dsdiss', () => {
    try {
      const dir = path.join(__dirname, '..', '..', 'assets', 'music', 'dsdiss');
      const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      const items = (Array.isArray(man) ? man : []).map((m, i) => {
        const full = path.join(dir, String(m.file || ''));
        if (!fs.existsSync(full)) return null;
        const cover = m.cover ? path.join(dir, String(m.cover)) : '';

        const lrc = m.lrc ? path.join(dir, String(m.lrc)) : '';
        return {
          id: 'dsdiss:' + (m.file || i),
          name: m.name || String(m.file || '').replace(/\.[^.]+$/, ''),
          artist: m.artist || '',
          duration: Number(m.duration) || 0,
          url: musicFileUrl(full),
          coverUrl: cover && fs.existsSync(cover) ? musicFileUrl(cover) : '',
          lrcPath: lrc && fs.existsSync(lrc) ? lrc : '',
          lrcText: lrc && fs.existsSync(lrc) ? fs.readFileSync(lrc, 'utf8') : '',
          file: full
        };
      }).filter(Boolean);
      return ok({ items });
    } catch (e) { return ok({ items: [] }); }
  });
  /* ---------- 屏幕共享授权（getDisplayMedia） ---------- */
  try {
    const { session: electronSession, desktopCapturer } = require('electron');
    const ses = electronSession.defaultSession;
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        const screen = sources.find((s) => String(s.id).indexOf('screen:') === 0) || sources[0];
        if (!screen) return callback({});
        callback({ video: screen });
      } catch (e) {
        callback({});
      }
    }, { useSystemPicker: true });
  } catch (e) {
    try { log('[screen] setDisplayMediaRequestHandler 失败: ' + e.message); } catch (_) { }
  }

  /* ---------- 游戏内语音悬浮层（谁在说话） ---------- */
  let voiceOverlayWin = null;
  let gameRunning = false;
  const speakers = new Map();
  function ensureVoiceOverlay() {
    if (voiceOverlayWin && !voiceOverlayWin.isDestroyed()) return voiceOverlayWin;
    const { BrowserWindow } = require('electron');
    const { screen } = require('electron');
    let bx = 24, by = 80;
    try { const b = screen.getPrimaryDisplay(); bx = 24; by = Math.round(b.workAreaSize ? 80 : 80); } catch (_) { }
    voiceOverlayWin = new BrowserWindow({
      width: 300, height: 240, x: bx, y: by, frame: false, transparent: true,
      resizable: false, movable: true, skipTaskbar: true, focusable: false,
      alwaysOnTop: true, hasShadow: false, show: false,
      backgroundColor: '#00000000',
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
    });
    try { voiceOverlayWin.setAlwaysOnTop(true, 'screen-saver'); } catch (_) { }
    try { voiceOverlayWin.setIgnoreMouseEvents(true, { forward: true }); } catch (_) { }
    voiceOverlayWin.loadFile(path.join(__dirname, '..', '..', 'renderer', 'voice-overlay.html')).catch(() => { });
    voiceOverlayWin.on('closed', () => { voiceOverlayWin = null; });
    return voiceOverlayWin;
  }
  function sendSpeakers() {
    try {
      if (!voiceOverlayWin || voiceOverlayWin.isDestroyed()) return;
      const now = Date.now();
      const list = [];
      for (const [name, info] of speakers) {
        const ts = info && info.ts ? info.ts : 0;
        if (now - ts > 1500) speakers.delete(name);
        else list.push({ name, skin: (info && info.skin) || '' });
      }
      voiceOverlayWin.webContents.send('voice-overlay:speakers', list);
    } catch (_) { }
  }
  const applySpeaking = (payload) => {
    const name = String(payload && payload.name || '').trim();
    if (!name) return;
    if (payload && payload.speaking) speakers.set(name, { ts: Date.now(), skin: String(payload.skin || '') });
    else speakers.delete(name);
    sendSpeakers();
  };
  ipcMain.on('party:speaking', (_e, payload) => {
    try { applySpeaking(payload); } catch (_) { /* ignore */ }
  });
  ipcMain.on('together:speaking', (_e, payload) => {
    try { applySpeaking(payload); } catch (_) { /* ignore */ }
  });
  const clearSpeakers = () => {
    try { speakers.clear(); if (voiceOverlayWin && !voiceOverlayWin.isDestroyed()) voiceOverlayWin.hide(); } catch (_) { /* ignore */ }
  };
  ipcMain.on('party:voice-close', clearSpeakers);
  ipcMain.on('together:voice-close', clearSpeakers);
  ipcMain.on('voice-overlay:game', (_e, payload) => {
    try {
      gameRunning = !!(payload && payload.running);
      const w = ensureVoiceOverlay();
      if (gameRunning) { try { w.showInactive(); } catch (_) { try { w.show(); } catch (_) { } } }
      else { try { w.hide(); } catch (_) { } speakers.clear(); }
      if (gameRunning) sendSpeakers();
    } catch (_) { }
  });
  handle('voice-overlay:state', () => ok({ running: gameRunning, speakers: [...speakers.keys()] }));

  /* ---------- 一起听独立窗口（不进任务栏） ---------- */
  let togetherWin = null;
  function openTogetherWindow() {
    if (togetherWin && !togetherWin.isDestroyed()) { togetherWin.show(); togetherWin.focus(); return; }
    const { BrowserWindow } = require('electron');
    togetherWin = new BrowserWindow({
      width: 720, height: 480, frame: false, transparent: true, resizable: true,
      minWidth: 620, minHeight: 420, show: false, skipTaskbar: true,
      backgroundColor: '#00000000', hasShadow: true, roundedCorners: true,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, spellcheck: false }
    });
    togetherWin.setMenuBarVisibility(false);
    togetherWin.loadFile(path.join(__dirname, '..', '..', 'renderer', 'together.html')).catch(() => { });
    togetherWin.once('ready-to-show', () => { try { togetherWin.show(); } catch (_) { } });
    togetherWin.on('closed', () => { togetherWin = null; });
  }
  handle('together:open', () => { openTogetherWindow(); return ok({}); });
  handle('together:eval', async ({ code } = {}) => {
    try {
      if (!togetherWin || togetherWin.isDestroyed()) return fail(new Error('一起听窗口未打开'));
      const out = await togetherWin.webContents.executeJavaScript(String(code || '0'), true);
      return ok({ out });
    } catch (e) { return fail(e); }
  });
  handle('together:close', () => { try { if (togetherWin) togetherWin.close(); } catch (_) { } return ok({}); });
  handle('together:minimize', () => { try { if (togetherWin) togetherWin.minimize(); } catch (_) { } return ok({}); });
  handle('together:alwaysOnTop', ({ on } = {}) => { try { if (togetherWin) togetherWin.setAlwaysOnTop(!!on); } catch (_) { } return ok({}); });
  ipcMain.on('together:audio-state', (_e, data) => {
    try { if (togetherWin && !togetherWin.isDestroyed()) togetherWin.webContents.send('together:audio-state', data || {}); } catch (_) { }
  });
  ipcMain.on('together:cmd', (_e, cmd) => {
    try {
      const w = getWindow();
      if (w && !w.isDestroyed()) w.webContents.send('together:cmd', cmd || {});
    } catch (_) { }
  });

  /* ---------- 一起听（局域网房间） ---------- */
  let togetherRoom = null;
  const togetherLocalIps = () => {
    const os = require('os');
    const out = [];
    for (const list of Object.values(os.networkInterfaces())) {
      for (const it of list || []) {
        if (it && it.family === 'IPv4' && !it.internal) out.push(it.address);
      }
    }
    return out;
  };
  handle('music:togetherCreate', async () => {
    try {
      if (togetherRoom) { try { togetherRoom.server.close(); } catch (_) { } togetherRoom = null; }
      const crypto = require('crypto');
      const http = require('http');
      const token = crypto.randomBytes(8).toString('hex');
      const room = { token, data: null };
      const server = http.createServer((req, res) => {
        try {
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'content-type');
          if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
          if (req.method === 'GET' && req.url.indexOf('/state') === 0) {
            res.setHeader('content-type', 'application/json; charset=utf-8');
            return res.end(JSON.stringify(room.data || {}));
          }
          if (req.method === 'POST' && req.url.indexOf('/state') === 0) {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
              try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                if (body.token !== token) { res.statusCode = 403; return res.end('forbidden'); }
                room.data = body.data || null;
                res.end('ok');
              } catch (e) { res.statusCode = 400; res.end('bad'); }
            });
            return;
          }
          res.statusCode = 404; res.end('not found');
        } catch (e) { try { res.statusCode = 500; res.end('err'); } catch (_) { } }
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '0.0.0.0', () => resolve());
      });
      const port = server.address().port;
      togetherRoom = { server, token, port };
      const ips = togetherLocalIps();
      const host = ips[0] || '127.0.0.1';
      return ok({ port, token, ips, url: 'http://' + host + ':' + port });
    } catch (e) { return fail(e); }
  });
  handle('music:togetherStop', () => {
    try { if (togetherRoom) togetherRoom.server.close(); } catch (_) { }
    togetherRoom = null;
    return ok({});
  });

  /* ---------- 内置歌单（直接打包在 assets/music/builtin） ---------- */
  handle('music:builtin', () => {
    try {
      const dir = path.join(__dirname, '..', '..', 'assets', 'music', 'builtin');
      const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
      const items = (Array.isArray(man) ? man : []).map((m, i) => {
        const full = path.join(dir, String(m.file || ''));
        if (!fs.existsSync(full)) return null;
        const cover = m.cover ? path.join(dir, String(m.cover)) : '';
        return {
          id: 'builtin:' + (m.file || i),
          name: m.name || String(m.file || '').replace(/\.[^.]+$/, ''),
          artist: m.artist || '花蕊精选',
          duration: Number(m.duration) || 0,
          url: musicFileUrl(full),
          coverUrl: cover && fs.existsSync(cover) ? musicFileUrl(cover) : '',
          lrcPath: m.lrc && fs.existsSync(path.join(dir, String(m.lrc))) ? path.join(dir, String(m.lrc)) : '',
          file: full
        };
      }).filter(Boolean);
      return ok({ items });
    } catch (e) { return ok({ items: [] }); }
  });
  /* ---------- 酷狗曲库（Mineradio 同源接口） ---------- */
  const kg = require('./mineradio-kugou');
  const kgCache = new Map();
  handle('music:kgSearch', async ({ query, limit } = {}) => {
    const q = String(query || '').trim();
    if (!q) return ok({ items: [] });
    const key = q + ':' + (limit || 20);
    if (kgCache.has(key)) return ok({ items: kgCache.get(key) });
    try {
      const items = await kg.search(q, limit || 20);
      kgCache.set(key, items);
      if (kgCache.size > 80) kgCache.delete(kgCache.keys().next().value);
      return ok({ items });
    } catch (e) { return fail(e); }
  });
  handle('music:smartStream', async ({ hash, albumId, name, artist, duration } = {}) => {
    try {
      if (hash) {
        const r = await kg.songUrl({ hash, albumId });
        if (r && r.url) return ok({ url: r.url, source: 'kugou' });
      }
      // 酷狗无免费音源 → 回退 Audius 同名歌曲
      const q = String(name || '') + ' ' + String(artist || '');
      const j = await httpGetJson('https://api.audius.co/v1/tracks/search?app_name=obsidian&limit=5&query=' + encodeURIComponent(q.trim()), 15000);
      const tr = ((j && j.data) || [])[0];
      if (tr && tr.id) {
        const dir = util.ensureDir(path.join(paths.dirs.music(), 'audius'));
        const rid = String(tr.id).replace(/[^A-Za-z0-9_-]/g, '_');
        const dest = path.join(dir, rid + '.mp3');
        if (!fs.existsSync(dest) || fs.statSync(dest).size < 50000) {
          const aurl = 'https://api.audius.co/v1/tracks/' + encodeURIComponent(tr.id) + '/stream?app_name=obsidian';
          const abuf = await httpsDownload(aurl, 120000);
          if (!abuf || abuf.length < 50000) throw new Error('歌曲下载失败');
          fs.writeFileSync(dest, abuf);
        }
        const s = musicFileUrl(dest);
        return ok({ url: s, source: 'audius', matched: tr.title });
      }
      return ok({ url: '', source: '' });
    } catch (e) { return fail(e); }
  });
  handle('music:kgLyric', async ({ hash, duration, keyword } = {}) => {
    try {
      const text = await kg.lyric(hash, duration, keyword);
      return ok({ text: text || '', synced: /\[\d{1,2}:\d{1,2}/.test(text || ''), source: '酷狗歌词' });
    } catch (e) { return ok({ text: '', synced: false, source: '' }); }
  });
  handle('music:cacheUrl', async ({ url, referer } = {}) => {
    try {
      const crypto = require('crypto');
      const h = crypto.createHash('sha1').update(String(url || '') + (referer || '')).digest('hex');
      const dir = util.ensureDir(path.join(paths.dirs.music(), 'stream'));
      const dest = path.join(dir, h + '.mp3');
      if (!fs.existsSync(dest) || fs.statSync(dest).size < 20000) {
        const buf = await httpsDownload(String(url), 120000, referer ? { referer } : {});
        fs.writeFileSync(dest, buf);
      }
      return ok({ url: musicFileUrl(dest) });
    } catch (e) { return fail(e); }
  });
  /* ---------- 音乐 ---------- */
  let MUSIC_MANIFEST = null;
  function musicManifest() {
    if (MUSIC_MANIFEST) return MUSIC_MANIFEST;
    try {
      const f = path.join(__dirname, '..', '..', 'assets', 'music', 'manifest.json');
      MUSIC_MANIFEST = JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (_) { MUSIC_MANIFEST = {}; }
    return MUSIC_MANIFEST;
  }
  const musicFileUrl = (p) => 'file:///' + p.replace(/\\/g, '/').replace(/#/g, '%23') + '?t=' + Date.now();
  handle('sys:lyricFor', ({ file } = {}) => {
    try {
      const base = path.basename(String(file || '')).replace(/\.[^.]+$/, '');
      const cands = [];
      if (file) cands.push(path.join(path.dirname(String(file)), base + '.lrc'));
      cands.push(path.join(paths.dirs.music(), 'lyrics', base + '.lrc'));
      for (const c of cands) {
        try { if (fs.existsSync(c)) return ok({ path: c, text: fs.readFileSync(c, 'utf8') }); } catch (_) { /* ignore */ }
      }
      return ok({ path: '', text: '' });
    } catch (e) { return ok({ path: '', text: '' }); }
  });
  handle('sys:importLyrics', async ({ trackFile } = {}) => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '歌词', extensions: ['lrc', 'txt'] }] });
    if (res.canceled || !res.filePaths[0]) return ok({ path: '', text: '' });
    const src = res.filePaths[0];
    const dir = util.ensureDir(path.join(paths.dirs.music(), 'lyrics'));
    const base = path.basename(String(trackFile || 'lyric')).replace(/\.[^.]+$/, '');
    const dest = path.join(dir, base + '.lrc');
    fs.copyFileSync(src, dest);
    return ok({ path: dest, text: fs.readFileSync(dest, 'utf8') });
  });
  handle('sys:musicList', () => {
    const builtinDir = path.join(__dirname, '..', '..', 'assets', 'music');
    const userDir = util.ensureDir(paths.dirs.music());
    const items = [];
    const scan = (dir, builtin) => {
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!/\.(mp3|ogg|wav|m4a|flac)$/i.test(f)) continue;
          const full = path.join(dir, f);
          const base = f.replace(/\.[^.]+$/, '');
          const meta = builtin ? (musicManifest()[base + '.mp3'] || musicManifest()[base] || null) : null;
          items.push({ id: (builtin ? 'bgm:' : 'user:') + base, name: builtin ? (meta && meta.name ? meta.name : base) : base, genre: (meta && meta.genre) || '', file: full, builtin, url: musicFileUrl(full) });
        }
      } catch (_) { /* ignore */ }
    };
    scan(builtinDir, true);
    scan(userDir, false);
    return ok({ items, dir: userDir });
  });
  handle('sys:importMusic', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '音频', extensions: ['mp3', 'ogg', 'wav', 'm4a', 'flac'] }] });
    if (res.canceled || !res.filePaths[0]) return ok({ item: null });
    const src = res.filePaths[0];
    const dir = util.ensureDir(paths.dirs.music());
    const ext = path.extname(src) || '.mp3';
    const name = util.safeName(path.basename(src, ext)) + ext;
    const dest = path.join(dir, name);
    fs.copyFileSync(src, dest);
    return ok({ item: { id: 'user:' + path.basename(name, ext), name: path.basename(name, ext), file: dest, builtin: false, url: musicFileUrl(dest) } });
  });

  handle('sys:wallpapers', () => {
    const dir = util.ensureDir(paths.dirs.wallpapers());
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f)); } catch (_) { /* ignore */ }
    return ok({
      dir,
      items: files.map((f) => ({ name: f.replace(/\.[^.]+$/, ''), file: f, url: 'file:///' + path.join(dir, f).replace(/\\/g, '/').replace(/#/g, '%23') + '?t=' + Math.floor(fs.statSync(path.join(dir, f)).mtimeMs) }))
    });
  });

  handle('sys:importWallpaper', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }] });
    if (res.canceled || !res.filePaths[0]) return ok({ path: '' });
    const src = res.filePaths[0];
    const dir = util.ensureDir(paths.dirs.wallpapers());
    const ext = path.extname(src) || '.png';
    const name = util.safeName(path.basename(src, ext)) + '-' + util.uid(4) + ext;
    const dest = path.join(dir, name);
    fs.copyFileSync(src, dest);
    return ok({ path: dest, name, url: 'file:///' + dest.replace(/\\/g, '/') + '?t=' + Date.now() });
  });

  /** 从网络链接下载壁纸（mp4/webm/gif/webp/png/jpg），按内容识别真实类型 */
  handle('sys:importWallpaperUrl', async ({ url, name } = {}) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('请填写 http(s) 开头的图片或视频直链');
    const dir = util.ensureDir(paths.dirs.wallpapers());
    const base = util.safeName(name || decodeURIComponent((u.split('?')[0].split('/').pop() || 'wallpaper')).replace(/\.[^.]+$/, ''));
    const tmp = path.join(dir, `${base}-${util.uid(4)}.download`);
    await net.downloadFile(tmp, { url: u, source: 'official', timeout: 120000 });
    // 按文件头判断真实格式（Unsplash 之类的链接没有扩展名）
    let ext = '.jpg';
    try {
      const fd = fs.openSync(tmp, 'r');
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      fs.closeSync(fd);
      if (head[0] === 0x89 && head[1] === 0x50) ext = '.png';
      else if (head.slice(0, 3).toString('ascii') === 'GIF') ext = '.gif';
      else if (head.slice(0, 4).toString('ascii') === 'RIFF' && head.slice(8, 12).toString('ascii') === 'WEBP') ext = '.webp';
      else if (head[0] === 0xff && head[1] === 0xd8) ext = '.jpg';
      else if (head.slice(4, 8).toString('ascii') === 'ftyp') ext = '.mp4';
      else if (head[0] === 0x1a && head[1] === 0x45) ext = '.webm';
    } catch (_) { /* 保底 jpg */ }
    const dest = path.join(dir, `${base}-${util.uid(4)}${ext}`);
    fs.renameSync(tmp, dest);
    const url2 = 'file:///' + dest.replace(/\\/g, '/') + '?t=' + Date.now();
    return ok({ path: dest, name: path.basename(dest), url: url2, kind: ext === '.mp4' || ext === '.webm' ? 'video' : 'image' });
  });

  /** 拉取在线壁纸清单（JSON：数组或 {items:[...]}） */
  handle('sys:wallpaperManifest', async ({ url } = {}) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('请填写壁纸清单的 http(s) 地址');
    const data = await net.getJson(u, { source: 'official', timeout: 20000, retries: 1 });
    const items = Array.isArray(data) ? data : (data && data.items) || [];
    return ok({
      items: items.map((it) => ({
        title: String(it.title || it.name || '未命名'),
        type: it.type || (/\.(mp4|webm)$/i.test(it.url || '') ? 'video' : 'image'),
        url: it.url || it.src || '',
        thumb: it.thumb || it.thumbnail || it.url || ''
      })).filter((it) => /^https?:\/\//i.test(it.url)).slice(0, 60)
    });
  });

  /* ---------- 配置 ---------- */
  handle('config:get', () => ok({ config: store.get() }));
  handle('config:patch', (patch) => ok({ config: store.patch(patch || {}) }));
  handle('config:reset', () => ok({ config: store.reset() }));
  handle('config:paths', () => ok({
    dataRoot: paths.root(),
    minecraftDir: paths.minecraftDir(store.get()),
    downloadDir: store.get().download.dir || paths.minecraftDir(store.get()),
    cacheDir: paths.dirs.cache(),
    logs: paths.dirs.logs()
  }));

  /* ---------- 账号 ---------- */
  /** 启动一次性取回所有轻量数据，减少 IPC 往返 */
  handle('app:bootstrap', () => ok({
    info: {
      version: app.getVersion ? app.getVersion() : '1.0.0',
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      dataDir: paths.root(),
      minecraftDir: paths.minecraftDir(store.get())
    },
    config: store.get(),
    accounts: store.getAccounts(),
    current: store.currentAccount()
  }));

  handle('account:list', () => ok({ accounts: store.getAccounts(), current: store.currentAccount() }));
  handle('account:checkSession', () => auth.checkSession());
  handle('account:loginOffline', (name) => {
    const acc = auth.offline(name);
    store.setAccount(acc);
    return ok({ account: acc });
  });
  handle('account:loginLegacy', async ({ username, password }) => {
    const acc = await auth.legacyLogin(username, password);
    store.setAccount(acc);
    return ok({ account: acc });
  });
  handle('account:loginYggdrasil', async ({ server, username, password }) => {
    const acc = await auth.yggdrasilLogin(server, username, password);
    store.setAccount(acc);
    return ok({ account: acc });
  });
  handle('account:msStart', () => auth.msDeviceStart());
  handle('account:msPoll', async ({ deviceCode }) => {
    const res = await auth.msDevicePoll(deviceCode);
    if (res.pending) return ok({ pending: true });
    store.setAccount(res.account);
    return ok({ account: res.account });
  });
  handle('account:set', (account) => { store.setAccount(account); return ok({ account }); });
  handle('account:switch', (id) => {
    const acc = store.getAccounts().find((a) => a.id === id);
    if (!acc) throw new Error('账号不存在');
    store.patch({ currentAccountId: acc.id, account: acc });
    return ok({ account: acc });
  });
  handle('account:remove', (id) => { store.removeAccount(id); return ok({ accounts: store.getAccounts() }); });

  handle('skin:fetch', async (nameOrUuid) => {
    const who = String(nameOrUuid || '').trim();
    if (!who) throw new Error('请填写玩家名');
    const toDataUrl = (buf, mime = 'image/png') => `data:${mime};base64,` + Buffer.from(buf).toString('base64');
    const tryMojang = async () => {
      let uuid = who;
      if (!/^[0-9a-f]{32}$/i.test(who.replace(/-/g, ''))) {
        const prof = await net.getJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(who)}`, { source: 'official', timeout: 8000, retries: 0 });
        if (!prof || !prof.id) throw new Error('玩家不存在');
        uuid = prof.id;
      }
      const session = await net.getJson(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid.replace(/-/g, '')}`, { source: 'official', timeout: 8000, retries: 0 });
      const prop = (session.properties || []).find((p) => p.name === 'textures');
      if (!prop) throw new Error('该玩家未设置皮肤');
      const decoded = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8'));
      const url = decoded.textures && decoded.textures.SKIN && decoded.textures.SKIN.url;
      if (!url) throw new Error('未找到皮肤');
      const { buf } = await net.fetchBuffer(url, { timeout: 12000 });
      return { dataUrl: toDataUrl(buf), model: (decoded.textures.SKIN.metadata && decoded.textures.SKIN.metadata.model) || 'classic', source: 'mojang', uuid };
    };
    try {
      return ok(await tryMojang());
    } catch (err) {
      try {
        const { buf } = await net.fetchBuffer(`https://mc-heads.net/skin/${encodeURIComponent(who)}`, { timeout: 12000 });
        return ok({ dataUrl: toDataUrl(buf), model: 'classic', source: 'mc-heads', warning: err.message });
      } catch (err2) {
        throw new Error(`获取皮肤失败：${err.message}`);
      }
    }
  });

  handle('skin:save', ({ dataUrl, kind = 'skin', name = 'player' } = {}) => {
    const m = String(dataUrl || '').match(/^data:image\/png;base64,(.+)$/);
    if (!m) throw new Error('不是有效的 PNG 数据');
    const dir = path.join(app.getPath('userData'), 'skins');
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name).replace(/[^a-z0-9_-]+/gi, '_').slice(0, 24) || 'player';
    const file = path.join(dir, kind + '-' + safe + '-' + Date.now() + '.png');
    fs.writeFileSync(file, Buffer.from(m[1], 'base64'));
    return ok({ path: file, url: 'file:///' + file.replace(/\\/g, '/') + '?t=' + Date.now() });
  });
  handle('skin:local', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '皮肤', extensions: ['png'] }] });
    if (res.canceled || !res.filePaths[0]) return ok({ path: '' });
    const buf = fs.readFileSync(res.filePaths[0]);
    return ok({ dataUrl: 'data:image/png;base64,' + buf.toString('base64'), path: res.filePaths[0], model: 'classic' });
  });

  /* ---------- 版本 ---------- */
  handle('versions:list', () => ok({ versions: mcmeta.scanVersionsCached(), selected: store.get().selectedVersion }));
  handle('versions:installable', (opts) => mcmeta.listInstallable(opts || {}));
  handle('versions:install', async ({ id, skipAssets }) => {
    await mcmeta.installVersion(id, { skipAssets });
    store.patch({ selectedVersion: id });
    return ok({ id, versions: mcmeta.scanVersions() });
  });
  handle('versions:delete', async ({ id, removeFiles }) => {
    await mcmeta.deleteVersion(id, { removeFiles });
    return ok({ versions: mcmeta.scanVersions() });
  });
  handle('versions:open', async ({ id }) => {
    const dir = id ? mcmeta.versionDirById(id) : paths.minecraftDir(store.get());
    util.ensureDir(dir);
    await shell.openPath(dir);
    return ok({ dir });
  });
  handle('versions:select', (id) => ok({ config: store.patch({ selectedVersion: id }) }));
  handle('versions:edition', (edition) => ok({ config: store.patch({ edition }) }));
  handle('versions:resolve', ({ id }) => {
    const resolved = mcmeta.resolveVersion(id);
    return ok({
      version: {
        id: resolved.id,
        type: resolved.type,
        mainClass: resolved.mainClass,
        javaMajor: mcmeta.javaMajorFor(resolved),
        libraries: resolved.libraries.length,
        jarId: resolved.jarId,
        chain: resolved.chainIds,
        isolated: instances.isIsolated(id),
        gameDir: instances.dirFor(id)
      }
    });
  });
  handle('versions:settings:get', ({ id }) => ok({
    id,
    settings: (store.get().versionSettings || {})[id] || {},
    gameDir: instances.dirFor(id),
    worlds: instances.listWorlds(id),
    resolved: (() => { try { const r = mcmeta.resolveVersion(id); return { javaMajor: mcmeta.javaMajorFor(r), loader: mcmeta.detectLoader(r) }; } catch (_) { return null; } })()
  }));
  handle('versions:settings:set', ({ id, settings }) => {
    const all = { ...(store.get().versionSettings || {}) };
    all[id] = { ...(all[id] || {}), ...(settings || {}) };
    store.patch({ versionSettings: all });
    return ok({ settings: all[id] });
  });
  handle('versions:loaders', ({ kind, mcVersion }) => loaders.listVersionsFor(kind, mcVersion));
  handle('versions:installLoader', async ({ kind, mcVersion, loaderVersion }) => {
    const res = await loaders.install(kind, mcVersion, loaderVersion);
    store.patch({ selectedVersion: res.id });
    return ok({ ...res, versions: mcmeta.scanVersions() });
  });
  handle('versions:installGame', async ({ mcVersion, kind = 'vanilla', loaderVersion }) => {
    if (kind === 'vanilla') {
      await mcmeta.installVersion(mcVersion);
      store.patch({ selectedVersion: mcVersion });
      return ok({ id: mcVersion, versions: mcmeta.scanVersions() });
    }
    const res = await loaders.install(kind, mcVersion, loaderVersion);
    store.patch({ selectedVersion: res.id });
    return ok({ ...res, versions: mcmeta.scanVersions() });
  });

  /* ---------- 启动 ---------- */
  handle('launch:start', async ({ versionId, server: srv } = {}) => {
    const result = await launch.launch({ versionId, server: srv, account: store.currentAccount() });
    return ok(result);
  });
  handle('launch:stop', () => launch.stop());
  handle('launch:status', () => ok(launch.status()));
  handle('launch:logs', () => {
    const dir = paths.dirs.logs();
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => ({ name: f, at: fs.statSync(path.join(dir, f)).mtimeMs, size: fs.statSync(path.join(dir, f)).size })).sort((a, b) => b.at - a.at).slice(0, 40); } catch (_) { /* ignore */ }
    return ok({ dir, files });
  });
  handle('launch:logContent', ({ name, lines = 400 }) => {
    const file = path.join(paths.dirs.logs(), util.safeName(name));
    if (!fs.existsSync(file)) throw new Error('日志不存在');
    const text = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    return ok({ content: text.slice(-lines).join('\n') });
  });
  handle('launch:crashReports', () => {
    const dir = path.join(paths.minecraftDir(store.get()), 'crash-reports');
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => ({ name: f, at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at).slice(0, 20); } catch (_) { /* ignore */ }
    return ok({ dir, files });
  });
  handle('launch:openCrash', async ({ name }) => {
    const file = path.join(paths.minecraftDir(store.get()), 'crash-reports', util.safeName(name));
    if (!fs.existsSync(file)) throw new Error('文件不存在');
    const content = fs.readFileSync(file, 'utf8');
    await shell.openPath(file);
    return ok({ content: content.split(/\r?\n/).slice(0, 200).join('\n') });
  });

  /* ---------- Java ---------- */
  handle('java:status', () => ok(java.status(store.get().java.autoMajor || 21)));
  handle('plugins:list', () => ok(require('./plugins').list()));
  handle('plugins:install', () => require('./plugins').install());
  handle('plugins:installSpec', (params) => require('./plugins').installSpec(params || {}));
  handle('plugins:setEnabled', ({ id, enabled } = {}) => ok(require('./plugins').setEnabled(id, enabled)));
  handle('plugins:remove', ({ id } = {}) => ok(require('./plugins').remove(id)));
  handle('speech:start', (opts) => { const r = require('./speech').start(opts || {}); if (r.ok === false) throw new Error(r.error); return ok(r); });
  handle('speech:stop', () => ok(require('./speech').stop()));
  handle('plugins:create', (params) => ok(require('./plugins').create(params || {})));
  handle('plugins:code', ({ id } = {}) => ok(require('./plugins').code(id)));
  handle('builtin:structures', () => ok(require('./pluginbuiltins').scanStructures()));
  handle('builtin:modDoctor', () => ok(require('./pluginbuiltins').modDoctor()));
  handle('builtin:saves', () => ok(require('./pluginbuiltins').listSaves()));
  handle('builtin:backup', ({ name } = {}) => ok(require('./pluginbuiltins').backupSave(name)));
  handle('builtin:backups', () => ok({ backups: require('./pluginbuiltins').listBackups() }));
  handle('builtin:restoreBackup', ({ path: p, name } = {}) => ok(require('./pluginbuiltins').restoreBackup(p, name)));
  handle('plugins:openDir', () => ok(require('./plugins').openDir()));
  handle('java:list', () => ok({ installed: java.listInstalled() }));
  handle('java:remove', ({ exe } = {}) => ok(java.removeInstalled(exe)));
  handle('java:available', () => java.availableReleases());
  handle('java:download', ({ major }) => java.downloadMajor(major));
  handle('java:browse', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: 'Java', extensions: ['exe'] }] });
    if (res.canceled || !res.filePaths[0]) return ok({ path: '' });
    const p = res.filePaths[0];
    const info = java.runJavaVersion(p);
    store.patch({ java: { mode: 'manual', path: p } });
    return ok({ path: p, info });
  });
  handle('java:test', ({ path: p }) => ok({ info: java.runJavaVersion(p) }));

  /* ---------- 下载中心 ---------- */
  handle('download:search', (params) => modrinth.search(params || {}));
  handle('download:project', ({ id }) => modrinth.getProject(id));
  handle('download:versions', async ({ id, gameVersion, loader }) => ok({ versions: await modrinth.getVersions(id, { gameVersion, loader }) }));
  handle('download:install', (params) => modrinth.install(params || {}));
  handle('download:check', (params) => modrinth.checkDeps(params || {}));
  handle('download:deps', (params) => modrinth.dependencyInfo(params || {}));
  handle('download:categories', () => modrinth.getCategories());
  handle('download:pack', (params) => modrinth.installPack(params || {}));
  handle('import:inspectFiles', ({ paths } = {}) => require('./dropimport').inspectFiles(paths));
  handle('import:installFiles', (params) => require('./dropimport').installFiles(params || {}));
  handle('download:importPack', ({ filePath, baseVersionId, title } = {}) => modrinth.importLocalPack(filePath, { baseVersionId, title }));
  handle('download:featured', () => modrinth.featured());
  handle('translate:texts', ({ texts } = {}) => require('./translate').translateBatch(texts));
  handle('cf:search', (params) => require('./curseforge').search(params || {}));
  handle('cf:project', ({ id }) => require('./curseforge').getProject(id));
  handle('cf:files', (params) => require('./curseforge').getFiles(params.id, params));
  handle('cf:install', (params) => require('./curseforge').install(params || {}));
  handle('download:openDir', async ({ kind = 'mod', versionId } = {}) => {
    const sub = { mod: 'mods', shader: 'shaderpacks', resourcepack: 'resourcepacks', datapack: 'datapacks' }[kind] || 'mods';
    const dir = instances.subdir(versionId || store.get().selectedVersion, sub);
    await shell.openPath(dir);
    return ok({ dir });
  });

  /* ---------- 首页服务器 / 房间 ---------- */
  handle('servers:list', async () => {
    const data = await feed.fetchPublicServers();
    return ok(data);
  });
  const serverlist = require('./serverlist');
  handle('serverlist:add', ({ name, address } = {}) => ok(serverlist.add({ name, address })));
  handle('serverlist:list', () => ok({ servers: serverlist.list() }));
  handle('servers:ping', async ({ address, edition = 'java' } = {}) => {
    const pingKey = edition + '|' + String(address || '');
    const cached = (ipcPingCache.get(pingKey) || null);
    if (cached && Date.now() - cached.at < 15000) return ok(cached.value);
    const raw = String(address || '').trim();
    if (!raw) throw new Error('地址为空');
    const [host, portRaw] = raw.split(':');
    const port = Number(portRaw) || (edition === 'bedrock' ? 19132 : 25565);
    const res = edition === 'bedrock' ? await netplay.bedrockPing(host, port) : await netplay.mcPing(host, port);
    const value = { ...res, motd: netplay.motdToText(res.motd) };
    ipcPingCache.set(pingKey, { at: Date.now(), value });
    if (ipcPingCache.size > 200) { const first = ipcPingCache.keys().next().value; if (first !== undefined) ipcPingCache.delete(first); }
    return ok(value);
  });
  handle('servers:add', ({ name, address, edition }) => {
    const cfg = store.get();
    const list = (cfg.servers || []).filter((s) => s.address !== address);
    list.push({ name: name || address, address, edition: edition || 'java', custom: true, addedAt: Date.now() });
    store.patch({ servers: list });
    return ok({ servers: list });
  });
  handle('servers:remove', ({ address }) => {
    const list = (store.get().servers || []).filter((s) => s.address !== address);
    store.patch({ servers: list });
    return ok({ servers: list });
  });
  handle('feed:news', () => ok({ news: feed.NEWS }));
  handle('feed:update', () => feed.checkLauncherUpdate());

  handle('modshare:start', ({ versionId } = {}) => require('./modshare').start(versionId || store.get().selectedVersion));
  handle('modshare:status', () => ok(require('./modshare').status()));
  handle('modshare:stop', () => ok(require('./modshare').stop()));
  handle('modshare:sync', async ({ url, versionId } = {}) => {
    const r = await require('./modshare').sync({
      url, versionId: versionId || store.get().selectedVersion,
      onProgress: (p) => send('modshare:progress', p)
    });
    return ok(r);
  });
  handle('rooms:health', () => netplay.relayHealth());
  handle('rooms:list', () => netplay.listRooms());
  handle('pistil:lan', () => ({ ok: true, ...require('./lanwatch').status() }));
  handle('pistil:guestStart', (opts) => require('./lanannounce').start(opts || {}));
  handle('pistil:guestStop', () => require('./lanannounce').stop());
  handle('pistil:guestStatus', () => require('./lanannounce').status());
  handle('net:portCheck', ({ port } = {}) => new Promise((resolve) => {
    const p = Number(port);
    if (!p) return resolve({ ok: true, open: false });
    const s = require('net').connect({ host: '127.0.0.1', port: p });
    let done = false;
    const finish = (open) => { if (done) return; done = true; try { s.destroy(); } catch (_) {} resolve({ ok: true, open }); };
    s.setTimeout(1200, () => finish(false));
    s.on('connect', () => finish(true));
    s.on('error', () => finish(false));
  }));
  handle('rooms:players', () => netplay.roomPlayers());
  handle('rooms:moderate', (opts) => netplay.roomModerate(opts || {}));
  handle('rooms:status', () => ok(netplay.status()));
  handle('rooms:create', (opts) => netplay.createRoom(opts || {}));
  handle('rooms:attach', (opts) => netplay.attachRoom(opts || {}));
  handle('rooms:join', ({ id }) => netplay.joinInfo(id));
  handle('rooms:rebind', ({ port }) => netplay.rebind(port));
  handle('rooms:leave', ({ deleteRemote } = {}) => netplay.leaveRoom({ deleteRemote: !!deleteRemote }));
  handle('rooms:delete', ({ id }) => netplay.deleteLocalRoom(id));
  handle('rooms:relayConfig', () => ok(netplay.relayConfig()));
  handle('rooms:terracotta', () => ok({ path: netplay.detectTerracotta() }));
  handle('rooms:launchTerracotta', () => netplay.launchTerracotta());
  handle('terracotta:start', () => require('./terracotta').start());
  handle('terracotta:status', () => require('./terracotta').status());
  handle('terracotta:exportGuest', () => require('./terracotta').exportGuestPackage());
  handle('terracotta:host', ({ player, nodes } = {}) => require('./terracotta').host(player, nodes));
  handle('terracotta:join', ({ room, player, nodes } = {}) => require('./terracotta').join(room, player, nodes));
  handle('terracotta:reset', () => require('./terracotta').reset());
  handle('terracotta:stop', () => require('./terracotta').stop());
  handle('rooms:startRelay', () => netplay.startLocalRelay());
  handle('rooms:stopRelay', () => netplay.stopLocalRelay());

  /* ---------- 一键开服 ---------- */
  handle('server:list', () => ok({ servers: server.listServers() }));
  handle('server:setOffline', () => ok(server.setAllOffline()));
  handle('server:install', (opts) => server.installServer(opts || {}));
  handle('server:start', ({ id }) => server.startServer(id));
  handle('server:stop', ({ id }) => server.stopServer(id));
  handle('server:command', ({ id, cmd }) => server.sendCommand(id, cmd));
  handle('server:delete', ({ id }) => { server.deleteServer(id); return ok(); });
  handle('server:open', async ({ id }) => { await shell.openPath(server.serverDir(id)); return ok({ dir: server.serverDir(id) }); });

  /* ---------- 基岩版 ---------- */
  handle('bedrock:status', () => bedrock.status());
  handle('bedrock:launch', () => bedrock.launch());
  handle('bedrock:packs', () => ok(bedrock.listPacks()));
  handle('bedrock:installPack', async () => {
    const res = await dialog.showOpenDialog(getWindow(), { properties: ['openFile', 'multiSelections'], filters: [{ name: '基岩版内容包', extensions: ['mcpack', 'mcaddon', 'zip'] }] });
    if (res.canceled || !res.filePaths.length) return ok({ skipped: true });
    const results = [];
    for (const file of res.filePaths) {
      try { results.push(await bedrock.installPack(file)); } catch (err) { results.push({ ok: false, file, error: err.message }); }
    }
    return ok({ results });
  });
  handle('bedrock:openDir', async () => {
    const dir = bedrock.comMojang();
    if (!dir) throw new Error('未找到基岩版游戏目录');
    await shell.openPath(dir);
    return ok({ dir });
  });

  /* ---------- 其它 ---------- */
  handle('misc:mods', ({ versionId }) => {
    const dir = instances.subdir(versionId || store.get().selectedVersion, 'mods');
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.jar') || f.endsWith('.jar.disabled')).map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, size: st.size, disabled: f.endsWith('.disabled'), at: st.mtimeMs };
      });
    } catch (_) { /* ignore */ }
    return ok({ dir, files });
  });
  handle('misc:toggleMod', ({ versionId, name, enabled }) => {
    const dir = instances.subdir(versionId || store.get().selectedVersion, 'mods');
    const from = path.join(dir, name);
    const to = path.join(dir, enabled ? name.replace(/\.disabled$/, '') : name + '.disabled');
    if (fs.existsSync(from)) fs.renameSync(from, to);
    return ok({ name: path.basename(to) });
  });
  handle('misc:deleteMod', ({ versionId, name }) => {
    const dir = instances.subdir(versionId || store.get().selectedVersion, 'mods');
    fs.rmSync(path.join(dir, name), { force: true });
    return ok();
  });
  handle('misc:diagnose', async () => {
    const checks = [];
    const mcDir = paths.minecraftDir(store.get());
    checks.push({ id: 'minecraftDir', label: '.minecraft 目录', status: fs.existsSync(mcDir) ? 'ok' : 'warn', detail: mcDir });
    const versions = mcmeta.scanVersions();
    checks.push({ id: 'versions', label: '已安装版本', status: versions.length ? 'ok' : 'warn', detail: `${versions.length} 个` });
    const javas = java.listInstalled();
    checks.push({ id: 'java', label: 'Java 运行时', status: javas.length ? 'ok' : 'error', detail: javas.map((j) => j.version).join(' / ') || '未检测到' });
    const probe = await net.ping('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', 6000);
    checks.push({ id: 'network', label: 'Mojang 元数据', status: probe.ok ? 'ok' : 'error', detail: probe.ok ? `${probe.ms}ms` : probe.error });
    const relay = await netplay.relayHealth();
    checks.push({ id: 'relay', label: '联机服务', status: relay.ok ? 'ok' : 'warn', detail: relay.ok ? relay.relay || netplay.relayConfig().url : (relay.error || '无法连接') });
    const packs = bedrock.detectPackages ? await bedrock.detectPackages() : [];
    checks.push({ id: 'bedrock', label: '基岩版', status: packs.length ? 'ok' : 'warn', detail: packs.length ? packs[0].version : '未检测到' });
    return ok({ checks });
  });
  handle('misc:stats', () => ok({
    launches: store.get().stats.launches || 0,
    totalMs: store.get().stats.totalMs || 0,
    versions: mcmeta.scanVersions().length,
    dataRoot: paths.root()
  }));
  handle('misc:exportConfig', async () => {
    const res = await dialog.showSaveDialog(getWindow(), { defaultPath: path.join(paths.root(), 'obsidian-config.json') });
    if (res.canceled) return ok({});
    util.writeJson(res.filePath, store.get());
    return ok({ path: res.filePath });
  });
  handle('misc:sortRooms', () => ok());

  /* ---------- 任务进度 / 取消 ---------- */
  const tasks = require('./tasks');
  handle('task:list', () => ok({ tasks: tasks.listTasks() }));
  handle('task:cancel', ({ id } = {}) => ok({ cancelled: tasks.cancelTask(id) }));

  /* ---------- AI 大模型（OpenAI 兼容） ---------- */
  const llm = require('./llm');
  handle('ai:llmPresets', () => ok({ presets: llm.DEFAULT_PRESETS }));
  handle('ai:llmDetect', () => llm.detectExisting());
  handle('ai:llmTest', (params) => llm.test(params || {}));
  handle('ai:llmPlan', (params) => llm.plan(params || {}));

  /* ---------- AI 助手（内置对话） ---------- */
  const assistant = require('./assistant');
  handle('assistant:chat', ({ messages, withContext, model } = {}) => assistant.chat({ messages, withContext: withContext !== false, model }));
  handle('assistant:status', () => { const o = assistant.llmOptions(); return ok({ provider: o.provider, model: o.model, source: o.source }); });
  handle('assistant:context', () => ok({ text: assistant.buildContext() }));

  /* ---------- AI 造 Mod ---------- */
  const modfactory = require('./modfactory');
  handle('modfactory:generate', (p) => modfactory.generate(p || {}));
  handle('modfactory:test', ({ folder } = {}) => modfactory.testProject(folder));
  handle('modfactory:open', async ({ folder, file } = {}) => {
    const target = folder || file;
    if (!target || !require('fs').existsSync(target)) throw new Error('工程目录不存在');
    if (folder) await shell.openPath(folder);
    else shell.showItemInFolder(file);
    return ok({});
  });

  /* ---------- 自制资源包（Pack Studio） ---------- */
  const packstudio = require('./packstudio');
  handle('packstudio:list', () => ok(packstudio.list()));
  handle('packstudio:formats', () => ok(packstudio.formats()));
  handle('packstudio:create', (p) => ok(packstudio.create(p || {})));
  handle('packstudio:importVanilla', (p) => packstudio.importVanilla(p || {}).then((r) => ok(r)));
  handle('packstudio:pack', (p) => ok(packstudio.packZip(p || {})));
  handle('packstudio:writeMeta', (p) => ok(packstudio.writeMcmeta(p || {})));
  handle('packstudio:remove', (p) => ok(packstudio.remove(p || {})));
  handle('packstudio:open', async ({ name } = {}) => {
    if (!name) throw new Error('缺少资源包名称');
    const dir = path.join(packstudio.packRoot(), packstudio.safeName(name));
    const target = fs.existsSync(dir) ? dir : packstudio.packRoot();
    const err = await shell.openPath(target);
    return err ? fail(new Error(err)) : ok({ path: target });
  });

  /* ---------- 全球 TOP10 资源榜 ---------- */
  const toplist = require('./toplist');
  handle('sites:probe', ({ urls, timeout } = {}) => require('./sites').probe(urls, { timeout: Number(timeout) || 7000 }));
  handle('top:types', () => ok({ types: toplist.types() }));
  handle('top:list', (p) => toplist.list(p || {}));
  handle('top:file', ({ id } = {}) => toplist.file(id));
  handle('top:categories', ({ type } = {}) => toplist.categories(type || 'mod'));

  /* ---------- 中文资源站（BBSMC / MC百科） ---------- */
  const zh = require('./zhsites');
  handle('zh:bbsmcSearch', (p) => zh.bbsmcSearch(p || {}));
  handle('zh:bbsmcIcons', ({ slugs, items } = {}) => zh.bbsmcIcons(items || slugs || []));
  handle('zh:bbsmcProject', ({ id } = {}) => zh.bbsmcProject(id));
  handle('zh:bbsmcVersions', async ({ id, gameVersion, loader } = {}) => ok({ versions: await zh.bbsmcVersions(id, { gameVersion, loader }) }));
  handle('zh:bbsmcInstall', (p) => zh.bbsmcInstall(p || {}));
  handle('zh:mcmodSections', () => ok({ sections: zh.mcmodSections() }));
  handle('zh:mcmodDetail', ({ url } = {}) => zh.mcmodDetail(url));
  handle('zh:mcmodInstall', (p) => zh.mcmodInstall(p || {}));
  handle('zh:mcmodList', (p) => zh.mcmodList(p || {}));
  handle('zh:mcmodCrawl', async ({ section = 'mods', pages = 20 } = {}) => {
    const task = require('./tasks').createTask({ title: '抓取 MC百科 ' + section });
    try {
      const r = await zh.mcmodCrawl({ section, pages, onProgress: (p) => task.update({ percent: Math.min(99, (p.page / Math.max(1, p.endPage)) * 100), detail: '第 ' + p.page + '/' + p.endPage + ' 页 · 已收 ' + p.items + ' 条' }) });
      task.done({ detail: '索引 ' + r.items + ' 条' });
      return ok(r);
    } catch (e) { task.fail(e); throw e; }
  });

  /* ---------- AI 伙伴（mineflayer 机器人，模块可选） ---------- */
  const aiPath = path.join(__dirname, 'aiplayer.js');
  let aiBot = null;
  handle('ai:detectPort', () => {
    try { return ok(require('./lanport').detectLanPort()); } catch (e) { return ok({ port: 0, source: '' }); }
  });
  handle('ai:start', async (opts) => {
    if (!fs.existsSync(aiPath)) throw new Error('AI 玩家模块缺失（main/lib/aiplayer.js）');
    // 重模组包不要把 AI 玩家再塞进去：177 个模组时 AI 进服会直接拖慢客户端和集成服
    try {
      const vid = store.get().selectedVersion;
      if (vid) {
        const modsDir = path.join(instances.dirFor(vid), 'mods');
        const count = fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)).length;
        if (count > 60) {
          throw new Error('当前整合包有 ' + count + ' 个模组，AI 玩家进服会明显卡顿。请先使用精简包，或关闭 AI 玩家。');
        }
      }
    } catch (e) {
      if (/AI 玩家进服会明显卡顿/.test(String(e.message))) throw e;
    }
    const { createAIPlayer } = require('./aiplayer');
    const lanport = require('./lanport');
    if (aiBot) { try { await aiBot.stop(); } catch (_) { /* ignore */ } aiBot = null; }
    const o = { ...(opts || {}) };
    // 端口没填：自动用最近一次「对局域网开放」的端口
    if (!o.port) { const d = lanport.detectLanPort(); if (d.port) { o.port = d.port; send('ai:log', { line: '自动检测到局域网端口 ' + d.port, level: 'info' }); } }
    const make = (extra) => createAIPlayer({
      ...o, ...(extra || {}),
      onLog: (line, level) => send('ai:log', { line, level }),
      onState: (state) => send('ai:state', state)
    });
    aiBot = make();
    try {
      await aiBot.start();
    } catch (err) {
      const msg = String((err && err.message) || '');
      const detected = lanport.detectLanPort();
      if (/ECONNREFUSED|连接被拒绝|connection refused/i.test(msg) && detected.port && detected.port !== o.port) {
        try { await aiBot.stop(); } catch (_) { /* ignore */ }
        send('ai:log', { line: '连接 ' + o.port + ' 被拒绝，改用检测到的局域网端口 ' + detected.port + ' 重试…', level: 'info' });
        aiBot = make({ port: detected.port });
        await aiBot.start();
        send('ai:log', { line: '已通过自动检测端口 ' + detected.port + ' 连接成功', level: 'info' });
      } else {
        throw err;
      }
    }
    return ok({ started: true, port: o.port });
  });
  handle('ai:stop', async () => {
    if (aiBot) { try { await aiBot.stop(); } catch (_) { /* ignore */ } aiBot = null; }
    return ok({ stopped: true });
  });
  handle('ai:status', () => ok({ status: aiBot ? aiBot.status() : { running: false } }));
  handle('ai:chat', ({ text }) => { if (aiBot) aiBot.chat(text); return ok(); });
  handle('ai:behavior', ({ behavior, followTarget }) => { if (aiBot) aiBot.setBehavior(behavior, followTarget); return ok(); });

  /* ---------- PCL2 资源迁移（模块可选） ---------- */
  const migratePath = path.join(__dirname, 'migrate.js');
  const needMigrate = () => {
    if (!fs.existsSync(migratePath)) throw new Error('迁移模块缺失（main/lib/migrate.js）');
    return require('./migrate');
  };
  handle('pcl:detect', async () => {
    const m = needMigrate();
    return ok(await m.detect());
  });
  handle('pcl:scan', async ({ sourceDir }) => {
    const m = needMigrate();
    return ok({ scan: await m.scan(sourceDir) });
  });
  handle('pcl:migrate', async ({ sourceDir, targetDir, parts }) => {
    const m = needMigrate();
    const target = targetDir || paths.minecraftDir(store.get());
    const res = await m.migrate({
      sourceDir,
      targetDir: target,
      parts,
      onProgress: (p) => send('pcl:progress', p)
    });
    log('migrate', `PCL2 迁移完成：复制 ${res.copied} 个文件，跳过 ${res.skipped}`, 'ok');
    return ok(res);
  });
  handle('pcl:cancel', () => {
    const m = needMigrate();
    if (m.cancel) m.cancel();
    return ok();
  });

  /* ---------- 皮肤库（LittleSkin） ---------- */
  handle('skin:fetchUrl', ({ url } = {}) => require('./skins').fetchDataUrl(url).then((dataUrl) => ok({ dataUrl })));
  handle('skins:list', async ({ page, sort, filter } = {}) => require('./skins').list({ page, sort, filter }));
  handle('skins:cached', ({ page, pageSize, keyword } = {}) => ok(require('./skins').cached({ page, pageSize, keyword })));
  handle('skins:cache', ({ pages, sort } = {}) => require('./skins').cacheAll({ pages, sort }));
  handle('skins:cacheCancel', () => require('./skins').cancel());
  handle('skins:status', () => ok(require('./skins').status()));
  handle('skins:download', async ({ tid } = {}) => {
    const skins = require('./skins');
    const got = await skins.downloadOne(tid);
    const idx = util.readJson(path.join(skins.cacheDir(), 'index.json'), { items: [] }) || { items: [] };
    if (!idx.items.some((it) => String(it.tid) === String(tid))) {
      idx.items.push({ tid: Number(tid), name: '导入的皮肤', type: 'classic', likes: 0, cachedAt: Date.now() });
      util.writeJson(path.join(skins.cacheDir(), 'index.json'), idx);
    }
    return ok({ path: got.file, url: 'file:///' + got.file.replace(/\\/g, '/') });
  });

  /** 克隆一个版本为独立整合包实例（薄 JSON + inheritsFrom），名字自动去重 */
  handle('versions:clone', ({ baseId, name, title } = {}) => {
    const base = String(baseId || '').trim();
    if (!base) throw new Error('缺少基础版本，无法创建整合包');
    const root = path.join(paths.minecraftDir(store.get()), 'versions');
    const clean = util.safeName(String(name || 'AI 整合包')).slice(0, 60) || 'AI 整合包';
    let candidate = clean;
    let n = 1;
    while (fs.existsSync(path.join(root, candidate))) {
      n++;
      candidate = `${clean} #${n}`;
      if (n > 999) throw new Error('整合包名字生成失败');
    }
    const dir = path.join(root, candidate);
    util.ensureDir(dir);
    for (const sub of instances.SUBDIRS) util.ensureDir(path.join(dir, sub));
    util.writeJson(path.join(dir, candidate + '.json'), {
      id: candidate,
      inheritsFrom: base,
      type: 'release',
      time: new Date().toISOString()
    });
    util.writeJson(path.join(dir, '.obsidian-pack.json'), {
      source: 'ai-composer', base, title: String(title || candidate), createdAt: Date.now()
    });
    // 给新整合包一个默认头像（可在版本设置里更换）
    try {
      const tpl = path.join(__dirname, '..', '..', 'assets', 'pack-default.png');
      if (fs.existsSync(tpl)) fs.copyFileSync(tpl, path.join(dir, 'icon.png'));
    } catch (_) { /* 头像失败不影响创建 */ }
    store.patch({ selectedVersion: candidate });
    log('versions', `已创建整合包实例：${candidate}（基于 ${base}）`, 'ok');
    return ok({ id: candidate, versions: mcmeta.scanVersions() });
  });

  /** 从直链下载地图 zip 并安装到当前版本的存档目录 */
  handle('maps:installUrl', async ({ url, name, versionId } = {}) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('请填写 http(s) 开头的地图压缩包直链');
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('请先在启动页选择一个版本');
    const savesDir = util.ensureDir(path.join(instances.dirFor(id), 'saves'));
    const tmpDir = util.ensureDir(path.join(paths.dirs.cache(), 'maps', util.uid(6)));
    const zipFile = path.join(tmpDir, 'map.zip');
    await net.downloadFile(zipFile, { url: u, source: 'official', timeout: 300000 });
    const { unzip } = require('./zip');
    await unzip(zipFile, tmpDir);
    let root = tmpDir;
    const entries = fs.readdirSync(tmpDir, { withFileTypes: true }).filter((e) => e.name !== 'map.zip');
    if (entries.length === 1 && entries[0].isDirectory()) {
      const inner = path.join(tmpDir, entries[0].name);
      if (fs.existsSync(path.join(inner, 'level.dat'))) root = inner;
    }
    const base = util.safeName(String(name || '').trim() || path.basename(u.split('?')[0], '.zip') || '地图');
    let folder = base;
    let n = 1;
    while (fs.existsSync(path.join(savesDir, folder))) { n++; folder = `${base} #${n}`; }
    fs.cpSync(root, path.join(savesDir, folder), { recursive: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return ok({ folder, dir: savesDir });
  });

  /* ---------- 内置浏览器（地图站浏览 + 下载自动装进存档） ---------- */
  handle('web:open', async ({ url } = {}) => {
    const target = String(url || '').trim();
    if (target && !/^https?:\/\//i.test(target)) throw new Error('只支持 http(s) 链接');
    return ok(require('./webbrowse').open(target || undefined, getWindow()));
  });
  handle('web:close', () => { require('./webbrowse').close(); return ok(); });
  handle('web:installZip', async ({ filePath, name } = {}) => {
    const res = await require('./webbrowse').installZip(filePath, name);
    return ok(res);
  });

  /* ---------- 全球地图（GitHub 世界包，启动器内下载安装） ---------- */
  handle('maps:search', async ({ query, page } = {}) => ok(await require('./mapsource').search({ query, page })));
  handle('maps:catalogImport', async () => {
    const pick = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '地图清单 JSON', extensions: ['json'] }] });
    if (pick.canceled || !pick.filePaths[0]) return ok({ skipped: true });
    const data = util.readJson(pick.filePaths[0], null);
    if (!data) throw new Error('清单不是有效的 JSON');
    const items = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(items)) throw new Error('清单格式不对：需要 {"items":[{"name","url"}]}');
    const clean = items
      .filter((it) => it && it.name && /^https?:\/\//i.test(String(it.url || '')))
      .map((it) => ({ name: String(it.name).slice(0, 80), url: String(it.url), desc: it.desc ? String(it.desc).slice(0, 200) : '', thumb: it.thumb || '', size: Number(it.size) || 0 }));
    if (!clean.length) throw new Error('清单里没有有效的 {name, url} 条目');
    const cacheFile = path.join(paths.dirs.cache(), 'maps-catalog.json');
    util.writeJson(cacheFile, { items: clean, source: 'local:' + pick.filePaths[0], fetchedAt: Date.now() });
    return ok({ items: clean.length });
  });

  /* ---------- 地图清单（内置 + 可在线更新） ---------- */
  handle('maps:catalog', async ({ refresh, url } = {}) => {
    const cacheFile = path.join(paths.dirs.cache(), 'maps-catalog.json');
    const cfg = store.get();
    const src = url || (cfg.maps && cfg.maps.catalogUrl) || '';
    if (refresh && src) {
      const tmp = cacheFile + '.tmp';
      await net.downloadFile(tmp, { url: src, source: 'official', timeout: 60000 });
      const data = util.readJson(tmp, null);
      if (!data || !Array.isArray(data.items)) throw new Error('清单格式不对：需要 {"items":[{"name","url"}]}');
      util.writeJson(cacheFile, { ...data, fetchedAt: Date.now(), source: src });
      util.writeJson(tmp, {});
      fs.rmSync(tmp, { force: true });
    }
    const cached = util.readJson(cacheFile, null);
    if (cached && Array.isArray(cached.items)) return ok({ items: cached.items, source: cached.source || src, fetchedAt: cached.fetchedAt || 0, builtin: false });
    // 内置清单
    const builtin = util.readJson(path.join(__dirname, '..', '..', 'assets', 'maps.json'), { items: [] });
    return ok({ items: builtin.items || [], source: src, fetchedAt: 0, builtin: true });
  });
  handle('maps:installWorld', async ({ url, name, versionId } = {}) => ok(await require('./mapsource').installFromUrl(url, name, versionId)));

  /* ---------- 版本内容（模组/光影/资源包/数据包/存档） ---------- */
  handle('versions:aiAnalyze', ({ versionId } = {}) => ok(require('./aifix').analyze(versionId || store.get().selectedVersion)));
  handle('versions:aiFix', ({ versionId } = {}) => require('./aifix').repair(versionId || store.get().selectedVersion));

  handle('versions:fixPack', async ({ versionId } = {}) => {
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('缺少版本 id');
    const packfix = require('./packfix');
    let added = [];
    try { added = await packfix.autoInstallDeps(id); } catch (e) { added = []; }
    let report = packfix.fixPack(id);
    if (added && added.length) report = Object.assign(report, { autoInstalled: added });
    return ok(report);
  });

  /** 只分析崩溃日志、不改文件：给「启动失败」弹窗/诊断面板用 */
  handle('versions:analyzeCrash', ({ versionId, logFile } = {}) => {
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('缺少版本 id');
    return ok(require('./packfix').analyzeStartupFailure(id, logFile));
  });

  /** 崩溃自动修复：禁用日志点名的根因模组（只改名，不删除） */
  handle('versions:autoRepairCrash', ({ versionId, logFile } = {}) => {
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('缺少版本 id');
    return ok(require('./packfix').autoRepairStartup(id, logFile));
  });

  /** 进世界/联机瞬间崩溃的分析与自动修复（只读 / 只改名禁用） */
  handle('versions:analyzeRuntimeCrash', ({ versionId, logFile } = {}) => {
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('缺少版本 id');
    return ok(require('./packfix').analyzeRuntimeFailure(id, logFile));
  });
  handle('versions:autoRepairRuntimeCrash', ({ versionId, logFile } = {}) => {
    const id = versionId || store.get().selectedVersion;
    if (!id) throw new Error('缺少版本 id');
    return ok(require('./packfix').autoRepairRuntime(id, logFile));
  });

  handle('misc:modIcons', async ({ versionId, names, kind = 'mod' } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const base = instances.dirFor(id);
    const modicons = require('./modicons');
    if (kind === 'mod') {
      const icons = await modicons.batchOnline(base, names || []);
      return ok({ icons });
    }
    const sub = { shader: 'shaderpacks', resourcepack: 'resourcepacks', datapack: 'datapacks' }[kind] || 'mods';
    const dir = path.join(base, sub);
    const out = {};
    for (const name of names || []) out[name] = modicons.getIcon(path.join(dir, util.safeName(name)));
    return ok({ icons: out });
  });

  /** 给版本换头像（复制成本地 icon.png，版本列表直接显示） */
  handle('versions:setIcon', ({ id, filePath } = {}) => {
    const vid = id || store.get().selectedVersion;
    if (!vid) throw new Error('缺少版本 id');
    const src = String(filePath || '').trim();
    if (!src || !fs.existsSync(src)) throw new Error('图片文件不存在');
    const dir = mcmeta.versionDirById(vid);
    util.ensureDir(dir);
    const ext = path.extname(src).toLowerCase() || '.png';
    const dest = path.join(dir, 'icon' + (['.png', '.jpg', '.jpeg', '.webp'].includes(ext) ? ext : '.png'));
    fs.copyFileSync(src, dest);
    return ok({ icon: 'file:///' + dest.replace(/\\/g, '/') + '?t=' + Date.now() });
  });

  handle('misc:contents', ({ versionId } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const instDir = instances.dirFor(id);
    const read = (sub, exts) => {
      const dir = path.join(instDir, sub);
      let items = [];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isFile() && (!exts || exts.some((x) => e.name.toLowerCase().endsWith(x))))
          .map((e) => {
            const st = fs.statSync(path.join(dir, e.name));
            return { name: e.name, size: st.size, at: st.mtimeMs, disabled: e.name.endsWith('.disabled') };
          });
      } catch (_) { /* ignore */ }
      return items.sort((a, b) => a.name.localeCompare(b.name));
    };
    let worlds = [];
    try {
      worlds = fs.readdirSync(path.join(instDir, 'saves'), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => ({ name: e.name, at: fs.statSync(path.join(instDir, 'saves', e.name)).mtimeMs }));
    } catch (_) { /* ignore */ }
    const packMeta = util.readJson(path.join(instDir, '.obsidian-pack.json'), null);
    return ok({
      versionId: id,
      dir: instDir,
      pack: packMeta,
      mods: read('mods', ['.jar', '.jar.disabled']),
      shaders: read('shaderpacks', ['.zip', '.zip.disabled']),
      resourcepacks: read('resourcepacks', ['.zip', '.zip.disabled']),
      datapacks: read('datapacks', ['.zip', '.zip.disabled']),
      worlds,
      counts: { mods: read('mods', ['.jar']).length, shaders: read('shaderpacks', ['.zip']).length, resourcepacks: read('resourcepacks', ['.zip']).length, datapacks: read('datapacks', ['.zip']).length, worlds: worlds.length },
    disabledCounts: { mods: read('mods', ['.jar.disabled']).length, shaders: read('shaderpacks', ['.zip.disabled']).length, resourcepacks: read('resourcepacks', ['.zip.disabled']).length, datapacks: read('datapacks', ['.zip.disabled']).length }
    });
  });
  handle('misc:deleteContent', ({ versionId, kind, name } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const sub = { mods: 'mods', shaders: 'shaderpacks', resourcepacks: 'resourcepacks', datapacks: 'datapacks', worlds: 'saves' }[kind] || 'mods';
    const target = path.join(instances.dirFor(id), sub, util.safeName(name));
    fs.rmSync(target, { recursive: true, force: true });
    return ok({ removed: name });
  });
  handle('misc:toggleAllContent', ({ versionId, kind, enabled = true } = {}) => {
    const sid = versionId || store.get().selectedVersion;
    const sub = { mods: 'mods', shaders: 'shaderpacks', resourcepacks: 'resourcepacks', datapacks: 'datapacks' }[kind] || 'mods';
    const dir = path.join(instances.dirFor(sid), sub);
    const exts = { mods: '.jar', shaders: '.zip', resourcepacks: '.zip', datapacks: '.zip' }[kind] || '.jar';
    let n = 0;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (enabled && f.endsWith(exts + '.disabled')) {
          fs.renameSync(path.join(dir, f), path.join(dir, f.slice(0, -'.disabled'.length)));
          n++;
        }
      }
    } catch (_) { /* ignore */ }
    return ok({ changed: n });
  });
  handle('misc:toggleContent', ({ versionId, kind, name, enabled } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const sub = { mods: 'mods', shaders: 'shaderpacks', resourcepacks: 'resourcepacks', datapacks: 'datapacks' }[kind] || 'mods';
    const dir = path.join(instances.dirFor(id), sub);
    const from = path.join(dir, util.safeName(name));
    const to = path.join(dir, enabled ? String(name).replace(/\.disabled$/, '') : String(name) + '.disabled');
    if (fs.existsSync(from)) fs.renameSync(from, to);
    return ok({ name: path.basename(to) });
  });

  /* ---------- 地图（存档） ---------- */
  handle('maps:list', ({ versionId } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const dir = path.join(instances.dirFor(id), 'saves');
    let worlds = [];
    try {
      worlds = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => {
        let title = e.name;
        try { title = fs.readFileSync(path.join(dir, e.name, 'levelname.txt'), 'utf8').trim() || e.name; } catch (_) { /* ignore */ }
        let size = 0;
        try {
          const walk = (p) => fs.readdirSync(p, { withFileTypes: true }).forEach((x) => {
            const f = path.join(p, x.name);
            if (x.isDirectory()) walk(f); else size += fs.statSync(f).size;
          });
          walk(path.join(dir, e.name));
        } catch (_) { /* ignore */ }
        return { folder: e.name, title, size };
      });
    } catch (_) { /* ignore */ }
    return ok({ dir, worlds });
  });
  handle('maps:import', async ({ versionId } = {}) => {
    const id = versionId || store.get().selectedVersion;
    const pick = await dialog.showOpenDialog(getWindow(), { properties: ['openFile'], filters: [{ name: '地图压缩包', extensions: ['zip'] }] });
    if (pick.canceled || !pick.filePaths[0]) return ok({ skipped: true });
    const zipFile = pick.filePaths[0];
    const savesDir = util.ensureDir(path.join(instances.dirFor(id), 'saves'));
    const tmp = path.join(paths.dirs.cache(), 'maps', util.uid(6));
    util.ensureDir(tmp);
    const { unzip } = require('./zip');
    await unzip(zipFile, tmp);
    // 若压缩包内只有一层目录且含 level.dat，则把该目录作为存档
    let root = tmp;
    const entries = fs.readdirSync(tmp, { withFileTypes: true });
    if (entries.length === 1 && entries[0].isDirectory()) {
      const inner = path.join(tmp, entries[0].name);
      if (fs.existsSync(path.join(inner, 'level.dat'))) root = inner;
    }
    const name = util.safeName(path.basename(zipFile, path.extname(zipFile)));
    const dest = path.join(savesDir, name);
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(root, dest, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    log('maps', `已导入地图：${name}`, 'ok');
    return ok({ ok: true, folder: name, dir: savesDir });
  });
  handle('maps:delete', ({ versionId, folder } = {}) => {
    const id = versionId || store.get().selectedVersion;
    fs.rmSync(path.join(instances.dirFor(id), 'saves', util.safeName(folder)), { recursive: true, force: true });
    return ok();
  });

  log('ipc', '主进程 IPC 已注册', 'ok');
}

module.exports = { register, openMusicWindow };
