'use strict';
/* 花蕊一起听：独立小窗（同步听歌 / 成员列表）
 * 麦克风与共享屏幕已迁到「联机 → 开黑房」，这里只负责音乐同步。 */
const { ipcRenderer } = require('electron');

const $ = (id) => document.getElementById(id);
const SERVERS = [
  'https://ntfy.sh/',
  'https://ntfy.mzte.de/',
  'https://ntfy.envs.net/'
];
const rand = (n) => { const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < n; i++) s += abc[Math.floor(Math.random() * abc.length)]; return s; };
function serverIndexForTopic(topic) {
  let h = 0;
  for (const ch of String(topic || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % SERVERS.length;
}
function serverUrlForTopic(topic) { return SERVERS[serverIndexForTopic(topic)]; }

let ACCOUNT = { name: '', skin: '', type: '' };
try {
  ipcRenderer.invoke('app:bootstrap').then((b) => {
    const a = (b && b.current) || (b && b.config && b.config.account) || {};
    ACCOUNT = { name: a.name || '', skin: a.skin || '', type: a.type || '' };
  }).catch(() => { });
} catch (_) { /* ignore */ }

const st = {
  mode: '', topic: '', peerId: rand(8), name: '',
  es: null, members: new Map(), audio: null,
  musicTimer: 0, heartbeat: 0, pruneTimer: 0, joinedAt: 0,
  limited: new Set(), creating: false,
  statusText: '', statusKind: ''
};

/* ---------------- 头像 ---------------- */
const headCache = new Map();
function drawHeadFromSkin(img, canvas) {
  const ctx = canvas.getContext('2d');
  const W = img.naturalWidth || 64;
  const k = Math.max(1, Math.round(W / 64));
  canvas.width = 48; canvas.height = 48;
  ctx.imageSmoothingEnabled = false;
  try {
    ctx.drawImage(img, 8 * k, 8 * k, 8 * k, 8 * k, 0, 0, 48, 48);
    try { ctx.drawImage(img, 40 * k, 8 * k, 8 * k, 8 * k, 0, 0, 48, 48); } catch (_) { /* ignore */ }
  } catch (_) { /* ignore */ }
}
function steveCanvas() {
  const c = document.createElement('canvas');
  c.width = 48; c.height = 48;
  const x = c.getContext('2d');
  x.fillStyle = '#8a6a4f'; x.fillRect(0, 0, 48, 48);
  x.fillStyle = '#5c4432'; x.fillRect(0, 0, 48, 8);
  x.fillStyle = '#b08a6a'; x.fillRect(10, 12, 8, 8); x.fillRect(30, 12, 8, 8);
  x.fillStyle = '#ffffff'; x.fillRect(12, 20, 8, 6); x.fillRect(28, 20, 8, 6);
  x.fillStyle = '#2b5cff'; x.fillRect(16, 20, 4, 6); x.fillRect(28, 20, 4, 6);
  x.fillStyle = '#4a3526'; x.fillRect(20, 32, 8, 6);
  return c;
}
async function ownSkinData() {
  const url = ACCOUNT.skin || '';
  if (!url) return '';
  if (!/^https?:/i.test(url)) return url;
  try {
    const r = await ipcRenderer.invoke('skin:fetchUrl', { url });
    return (r && r.dataUrl) || '';
  } catch (_) { return ''; }
}
async function resolveAvatar(name) {
  const key = String(name || 'Steve');
  // 启动器里选中的皮肤优先（和首页 3D 展示、账号头像一致）
  if (key === ACCOUNT.name && ACCOUNT.skin) {
    const own = await ownSkinData();
    if (own) return own;
  }
  try {
    const r = await ipcRenderer.invoke('skin:fetch', key);
    if (r && r.dataUrl) return r.dataUrl;
  } catch (_) { /* ignore */ }
  return '';
}
function avatarInto(container, name) {
  const key = String(name || 'Steve');
  container.className = 'ava';
  const show = (c) => { container.innerHTML = ''; container.appendChild(c); };
  show(steveCanvas());
  const paint = (dataUrl) => {
    const img = new Image();
    img.onload = () => { const cv = document.createElement('canvas'); drawHeadFromSkin(img, cv); show(cv); };
    img.src = dataUrl;
  };
  const cached = headCache.get(key);
  if (cached) { paint(cached); return; }
  resolveAvatar(key).then((dataUrl) => {
    if (!dataUrl) return;
    headCache.set(key, dataUrl);
    paint(dataUrl);
  }).catch(() => { });
}

/* ---------------- 状态 ---------------- */
function status(text, cls) {
  st.statusText = text || '';
  st.statusKind = cls || '';
  const el = $('netState');
  if (!el) return;
  el.textContent = st.statusText;
  el.className = 'status' + (st.statusKind ? ' ' + st.statusKind : '');
}
function joinStatus(text, cls) {
  const el = $('joinStatus');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'status' + (cls ? ' ' + cls : '');
}

/* ---------------- 信令 ---------------- */
function send(msg) {
  if (!st.topic) return;
  try {
    fetch(serverUrlForTopic(st.topic) + encodeURIComponent(st.topic), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(Object.assign({ from: st.peerId, ts: Date.now(), name: st.name }, msg))
    }).catch(() => { });
  } catch (_) { /* ignore */ }
}
function startSignaling() {
  if (st.es) { try { st.es.close(); } catch (_) { /* ignore */ } }
  let es = null;
  try { es = new EventSource(serverUrlForTopic(st.topic) + encodeURIComponent(st.topic) + '/sse'); } catch (_) { status('信令不可用', 'err'); return; }
  st.es = es;
  es.onopen = () => {
    send({ type: 'join' });
    status('已连接同步服务', 'ok');
  };
  es.onmessage = (ev) => {
    let d = null;
    try { d = JSON.parse(ev.data || '{}'); } catch (_) { return; }
    // ntfy SSE 外层是通知 JSON，真正的内容在 message 字段里
    if (d && typeof d.message === 'string') {
      try { d = JSON.parse(d.message); } catch (_) { return; }
    }
    if (!d || !d.from || d.from === st.peerId) return;
    if (d.ts && Date.now() - d.ts > 120000) return;
    if (d.to && d.to !== st.peerId) return;
    handle(d);
  };
  es.onerror = () => status('信令重连中…', 'err');
}
function touch(d) {
  if (!d || !d.from || d.from === st.peerId) return;
  const prev = st.members.get(d.from) || {};
  const isNew = !st.members.has(d.from);
  st.members.set(d.from, { name: d.name || prev.name || '听众', lastSeen: Date.now() });
  if (isNew && Date.now() - st.joinedAt > 2200) status((d.name || '有人') + ' 加入了房间', 'ok');
  renderMembers();
}
function handle(d) {
  if (d.type !== 'leave') touch(d);
  switch (d.type) {
    case 'join':
      send({ type: 'hello', to: d.from });
      break;
    case 'hello':
    case 'ping':
      break;
    case 'leave':
      st.members.delete(d.from);
      renderMembers();
      break;
    case 'music':
      if (st.mode === 'client') {
        showSong(d.data);
        try { ipcRenderer.send('together:cmd', { type: 'sync', data: d.data }); } catch (_) { /* ignore */ }
      }
      break;
    default:
      break;
  }
}

/* ---------------- 成员 / 歌曲 ---------------- */
function renderMembers() {
  const box = $('members');
  if (!box) return;
  box.innerHTML = '';
  const me = document.createElement('div');
  me.className = 'member';
  const meAva = document.createElement('div'); avatarInto(meAva, st.name || ACCOUNT.name || '我');
  const meName = document.createElement('span'); meName.className = 'mname'; meName.textContent = (st.name || '我') + '（我）';
  const meTag = document.createElement('span'); meTag.className = 'tag'; meTag.textContent = '在听';
  me.appendChild(meAva); me.appendChild(meName); me.appendChild(meTag);
  box.appendChild(me);
  const list = [...st.members.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-Hans-CN'));
  for (const m of list) {
    const el = document.createElement('div');
    el.className = 'member';
    const av = document.createElement('div'); avatarInto(av, m.name || '?');
    const nm = document.createElement('span'); nm.className = 'mname'; nm.textContent = m.name || '听众';
    const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = '在听';
    el.appendChild(av); el.appendChild(nm); el.appendChild(tag);
    box.appendChild(el);
  }
  const count = $('memberCount');
  if (count) count.textContent = String(st.members.size + 1);
}
function showSong(data) {
  st.audio = data || {};
  const d = data || {};
  const name = $('songName'); if (name) name.textContent = d.name || '未在播放';
  const sub = $('songSub');
  if (sub) sub.textContent = (d.artist || '') + (d.playing ? ' · 播放中' : ' · 暂停') + (d.cur ? ' · ' + fmtTime(d.cur) : '');
  const state = $('songState');
  if (state) state.textContent = d.playing ? '同步中' : '已暂停';
  const cover = $('songCover');
  if (cover) cover.style.backgroundImage = d.cover ? 'url("' + d.cover + '")' : '';
}
function fmtTime(s) { s = Math.max(0, Number(s) || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); }

/* ---------------- 房间 ---------------- */
function showRoom() {
  $('joinView').style.display = 'none';
  $('roomView').classList.add('show');
  $('roomCode').textContent = st.topic;
  $('roomState').textContent = st.mode === 'host' ? '我是房主 · 正在广播' : '已加入 · 跟随房主';
  renderMembers();
}
async function probeServer(index) {
  const base = SERVERS[index];
  if (!base) return false;
  const topic = 'PROBE' + rand(10);
  let timer = 0;
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctrl) timer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, 4500);
    const r = await fetch(base + encodeURIComponent(topic), {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ probe: 1, ts: Date.now() }),
      signal: ctrl ? ctrl.signal : undefined
    });
    if (r.status === 429) { st.limited.add(index); return false; }
    if (r.ok) { st.limited.delete(index); return true; }
  } catch (_) { /* ignore */ } finally {
    clearTimeout(timer);
  }
  return false;
}
async function ensureHealthyServer() {
  for (let i = 0; i < SERVERS.length; i++) {
    if (st.limited.has(i)) continue;
    if (await probeServer(i)) return i;
    st.limited.add(i);
  }
  for (let i = 0; i < SERVERS.length; i++) {
    if (await probeServer(i)) return i;
  }
  return -1;
}
function newTopicForServer(index) {
  for (let i = 0; i < 120; i++) {
    const topic = 'OBS' + rand(6);
    if (serverIndexForTopic(topic) === index) return topic;
  }
  return 'OBS' + rand(6);
}
function startTimers() {  clearInterval(st.heartbeat);
  clearInterval(st.pruneTimer);
  st.heartbeat = setInterval(() => { if (st.topic) send({ type: 'ping' }); }, 15000);
  st.pruneTimer = setInterval(() => {
    const now = Date.now();
    let dirty = false;
    for (const [pid, m] of [...st.members]) {
      if (now - (m.lastSeen || 0) > 60000) { st.members.delete(pid); dirty = true; }
    }
    if (dirty) renderMembers();
  }, 5000);
}
async function createRoom() {
  if (st.creating) return;
  st.creating = true;
  try {
    joinStatus('正在选择同步通道…');
    const serverIndex = await ensureHealthyServer();
    if (serverIndex < 0) { joinStatus('同步通道暂不可用，请稍后重试', 'err'); return; }
    joinStatus('');
    st.mode = 'host';
    st.topic = newTopicForServer(serverIndex);
    st.name = ACCOUNT.name || ('房主' + rand(2));
    st.joinedAt = Date.now();
    startSignaling();
    startTimers();
    showRoom();
    status('房间已创建，把房间号发给朋友', 'ok');
    clearInterval(st.musicTimer);
    st.musicTimer = setInterval(() => { if (st.audio) send({ type: 'music', data: st.audio }); }, 2000);
  } finally {
    st.creating = false;
  }
}
function joinRoom(code) {
  code = String(code || '').trim().toUpperCase();
  if (!code) { joinStatus('请输入房间号', 'err'); return; }
  st.mode = 'client';
  st.topic = code;
  st.name = ACCOUNT.name || ('听众' + rand(2));
  st.joinedAt = Date.now();
  startSignaling();
  startTimers();
  showRoom();
  status('已加入房间 ' + code + '，等待房主播放', 'ok');
}
function leaveRoom() {
  send({ type: 'leave' });
  if (st.es) { try { st.es.close(); } catch (_) { /* ignore */ } st.es = null; }
  clearInterval(st.musicTimer);
  st.musicTimer = 0;
  clearInterval(st.heartbeat);
  clearInterval(st.pruneTimer);
  st.heartbeat = 0;
  st.pruneTimer = 0;
  st.mode = '';
  st.topic = '';
  st.members.clear();
  st.audio = null;
  $('roomView').classList.remove('show');
  $('joinView').style.display = '';
  status('已退出房间', '');
  showSong({});
}

/* ---------------- 音乐状态 ---------------- */
ipcRenderer.on('together:audio-state', (_e, data) => {
  st.audio = data || {};
  showSong(st.audio);
  if (st.mode === 'host' && st.topic) send({ type: 'music', data: st.audio });
});

/* ---------------- 事件 ---------------- */
function goParty() {
  try { ipcRenderer.invoke('app:navigate', { page: 'netplay' }); } catch (_) { /* ignore */ }
  try { ipcRenderer.invoke('together:close'); } catch (_) { /* ignore */ }
}
function initEvents() {
  $('btnCreate').addEventListener('click', () => { createRoom().catch((e) => joinStatus((e && e.message) || '创建失败', 'err')); });
  $('btnJoin').addEventListener('click', () => joinRoom($('roomInput').value));
  $('roomInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom($('roomInput').value); });
  $('btnCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(st.topic); status('已复制房间号', 'ok'); } catch (_) { /* ignore */ } });
  $('btnLeave').addEventListener('click', leaveRoom);
  $('btnParty').addEventListener('click', goParty);
  $('btnClose').addEventListener('click', () => ipcRenderer.invoke('together:close'));
  $('btnMin').addEventListener('click', () => ipcRenderer.invoke('together:minimize'));
  let onTop = false;
  $('btnTop').addEventListener('click', async () => { onTop = !onTop; await ipcRenderer.invoke('together:alwaysOnTop', { on: onTop }); $('btnTop').classList.toggle('on', onTop); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (st.mode) leaveRoom(); else ipcRenderer.invoke('together:close'); }
  });
}

initEvents();
showSong({});
status('等待创建或加入房间');
