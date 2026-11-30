'use strict';
/* 联机页 · 开黑房：房间号加入 / 自由麦 / 共享屏幕 / 成员麦位
 * 信令走公共 ntfy 中继（SSE 订阅 + POST 发布），媒体走 WebRTC 网状连接。
 * 一起听只保留同步听歌；麦克风与共享屏幕集中在这里。 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;
  const { ipcRenderer } = require('electron');

  /* 公共信令按房间号固定到某一条通道：所有加入者用同一个号码必然连到同一台服务器。
     主通道被限流时，房主（还没人进房）会自动换到备用通道并生成新房间号。 */
  const SERVERS = [
    { url: 'https://ntfy.sh/', name: '主通道' },
    { url: 'https://ntfy.mzte.de/', name: '备用通道 A' },
    { url: 'https://ntfy.envs.net/', name: '备用通道 B' }
  ];
  const STUN = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.miwifi.com:3478' }];
  const TOPIC_PREFIX = 'HRPARTY';
  const ICE_TIMEOUT = 180000;
  const MAX_ROOM = 16;

  const rand = (n) => {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < n; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return s;
  };
  const code6 = () => String(Math.floor(100000 + Math.random() * 900000));
  const cleanCode = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(0, 6);
  const fmtCode = (v) => {
    const c = cleanCode(v);
    return c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c;
  };
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

  /* 房间号前两位决定信令通道（0-39 主通道 / 40-69 备用 A / 70-99 备用 B），
     这样只要拿到同一个 6 位号码，双方一定连到同一台信令服务器。 */
  function serverIndexForCode(code) {
    const c = cleanCode(code);
    const n = Number(c.slice(0, 2)) || 0;
    if (n < 40) return 0;
    if (n < 70) return 1;
    return 2;
  }
  function serverUrlForCode(code) {
    const i = serverIndexForCode(code);
    return (SERVERS[i] || SERVERS[0]).url;
  }
  function newCodeForServer(index, exclude) {
    for (let i = 0; i < 120; i++) {
      const c = code6();
      if (serverIndexForCode(c) === index && c !== exclude) return c;
    }
    return code6();
  }
  function pickServerIndex() {
    // 默认走官方 ntfy.sh（最稳），只有它被限流时才换备用通道
    if (!st.limited.has(0)) return 0;
    if (!st.limited.has(1)) return 1;
    if (!st.limited.has(2)) return 2;
    return 0;
  }
  async function probeServer(index) {
    const server = SERVERS[index];
    if (!server) return false;
    const topic = 'HRPROBE' + rand(10);
    let timer = 0;
    try {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl) timer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, 4500);
      const r = await fetch(server.url + encodeURIComponent(topic), {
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
    // 全部被标记过：再各试一次，避免一次临时网络错误永久放弃
    for (let i = 0; i < SERVERS.length; i++) {
      if (await probeServer(i)) return i;
    }
    return -1;
  }

  let ACCOUNT = { name: '', skin: '', type: '' };
  try {
    ipcRenderer.invoke('app:bootstrap').then((b) => {
      const a = (b && b.current) || (b && b.config && b.config.account) || {};
      ACCOUNT = { name: a.name || '', skin: a.skin || '', type: a.type || '' };
      if (!st.name && !st.code) st.name = ACCOUNT.name || '';
      scheduleUI();
    }).catch(() => { });
  } catch (_) { /* ignore */ }

  function localAccount() {
    const cur = (O.state && O.state.current) || {};
    return {
      name: ACCOUNT.name || cur.name || '',
      skin: ACCOUNT.skin || cur.skin || '',
      type: ACCOUNT.type || cur.type || ''
    };
  }
  function localSkin() { return localAccount().skin || ''; }
  // 只把短的 http(s) 皮肤地址发给房间；data URL 可能十几 KB，不能进公共信令
  function shareSkin() {
    const skin = localSkin();
    if (!skin) return '';
    if (/^https?:\/\//i.test(skin) && skin.length <= 512) return skin;
    return '';
  }
  // 头像缓存 / DOM dataset 用短签名，避免把整张 data URL 塞进节点属性
  function skinSig(skin) {
    const s = String(skin || '');
    if (!s) return '';
    if (s.length < 96) return s;
    let h = 0;
    for (let i = 0; i < s.length; i += 7) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return s.length + ':' + h.toString(36);
  }

  const baseName = () => {
    const fromState = O.state && O.state.current && O.state.current.name;
    return String(ACCOUNT.name || fromState || (O.state && O.state.config && O.state.config.account && O.state.config.account.name) || '玩家');
  };

  const st = {
    mode: '', code: '', roomName: '', max: 8, name: '',
    peerId: rand(8), hostName: '',
    es: null, signal: '', errors: 0, joinedAt: 0, lastRecvAt: 0,
    limited: new Set(), rerolling: false, creating: false,
    members: new Map(), links: new Map(), earlyIce: new Map(),
    screenStreams: new Map(), rowNodes: new Map(),
    localStream: null, localWatcher: null, micOn: false, muted: false, deviceId: '',
    localScreen: null, screenOn: false, screenAt: 0, activeScreen: '',
    selfSpeaking: false, meter: 0,
    audioSink: null, audioCtx: null, speakingSent: new Map(),
    statusText: '', statusKind: '',
    heartbeat: 0, pruneTimer: 0, noPeerTimer: 0, reconnectTimer: 0,
    changed: new Set(), lastNotify: 0,
    mounted: null, view: '', lastStage: null, lastThumbs: ''
  };

  /* ---------------- 小工具 ---------------- */
  let uiScheduled = false;
  function scheduleUI() {
    if (uiScheduled) return;
    uiScheduled = true;
    requestAnimationFrame(() => { uiScheduled = false; refreshUI(); });
  }
  function notifyChanged() {
    const now = Date.now();
    if (now - st.lastNotify < 260) return;
    st.lastNotify = now;
    for (const fn of st.changed) { try { fn(); } catch (_) { /* ignore */ } }
  }
  function setStatus(text, kind) {
    st.statusText = text || '';
    st.statusKind = kind || '';
    const node = st.mounted && st.mounted.status;
    if (node) {
      node.textContent = st.statusText;
      node.className = 'party-status' + (st.statusKind ? ' ' + st.statusKind : '');
    }
  }
  function setView(view) {
    if (st.view === view) return;
    st.view = view;
    if (st.mounted) renderView();
  }
  function nameOf(peerId) {
    if (peerId === st.peerId) return st.name || '我';
    const m = st.members.get(peerId);
    return (m && m.name) || '成员';
  }

  /* ---------------- 头像 ---------------- */
  const headCache = new Map();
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
  function headFromSkin(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const W = img.naturalWidth || 64;
          const k = Math.max(1, Math.round(W / 64));
          const c = document.createElement('canvas');
          c.width = 48; c.height = 48;
          const x = c.getContext('2d');
          x.imageSmoothingEnabled = false;
          x.drawImage(img, 8 * k, 8 * k, 8 * k, 8 * k, 0, 0, 48, 48);
          try { x.drawImage(img, 40 * k, 8 * k, 8 * k, 8 * k, 0, 0, 48, 48); } catch (_) { /* ignore */ }
          resolve(c.toDataURL());
        } catch (_) { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }
  async function headUrlFor(skinUrl) {
    if (!skinUrl) return '';
    // 优先用皮肤查看器：远程皮肤会经主进程抓成 data URL，避免 canvas 跨域污染，并支持 HD/帽子层
    try {
      if (O.skinViewer && O.skinViewer.head3D) {
        const canvas = await O.skinViewer.head3D(skinUrl, 48);
        if (canvas) {
          try { return canvas.toDataURL('image/png'); } catch (_) { /* fallback */ }
        }
      }
    } catch (_) { /* fallback */ }
    return await headFromSkin(skinUrl);
  }
  async function fetchHead(name, skinUrl) {
    const direct = skinUrl || (name === localAccount().name ? localSkin() : '');
    // 启动器里选中的皮肤优先（和首页 3D 展示、账号头像保持一致）
    if (direct) {
      const url = await headUrlFor(direct);
      if (url) return url;
    }
    try {
      const r = await ipcRenderer.invoke('skin:fetch', name);
      if (r && r.dataUrl) return await headUrlFor(r.dataUrl);
    } catch (_) { /* ignore */ }
    return '';
  }
  function avatarNode(name, skinUrl) {
    const box = el('div', { class: 'party-ava' });
    if (skinUrl) box.dataset.skin = skinUrl;
    const key = name + '|' + skinSig(skinUrl);
    const cached = headCache.get(key);
    if (cached) {
      box.appendChild(el('img', { src: cached, alt: '' }));
      return box;
    }
    box.appendChild(steveCanvas());
    headCache.set(key, '');
    fetchHead(name, skinUrl).then((url) => {
      if (!url) return;
      headCache.set(key, url);
      if (box.isConnected) { box.innerHTML = ''; box.appendChild(el('img', { src: url, alt: '' })); }
    }).catch(() => { });
    return box;
  }

  /* ---------------- 声音分析 ---------------- */
  function ensureAudioCtx() {
    if (!st.audioCtx) {
      try { st.audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { st.audioCtx = null; }
    }
    if (st.audioCtx && st.audioCtx.state === 'suspended') { try { st.audioCtx.resume(); } catch (_) { /* ignore */ } }
    return st.audioCtx;
  }
  function watchAudio(stream, opts = {}) {
    const ctx = ensureAudioCtx();
    if (!ctx || !stream) return { stop() { } };
    let src = null, an = null, timer = 0, stopped = false, speaking = false, count = 0;
    try {
      src = ctx.createMediaStreamSource(stream);
      an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
    } catch (_) { return { stop() { } }; }
    const buf = new Uint8Array(an.frequencyBinCount);
    timer = setInterval(() => {
      if (stopped) return;
      let rms = 0;
      try {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        rms = Math.sqrt(sum / buf.length);
      } catch (_) { return; }
      if (opts.onLevel) { try { opts.onLevel(rms); } catch (_) { /* ignore */ } }
      if (rms > 0.035) count = Math.min(3, count + 1);
      else count = Math.max(0, count - 1);
      const next = count >= 2;
      if (next !== speaking) {
        speaking = next;
        if (opts.onSpeaking) { try { opts.onSpeaking(next); } catch (_) { /* ignore */ } }
      }
    }, 160);
    return {
      stop() {
        stopped = true;
        clearInterval(timer);
        try { if (src) src.disconnect(); } catch (_) { /* ignore */ }
      }
    };
  }
  function notifyOverlay(name, speaking, skin) {
    if (!name) return;
    const nextSkin = skin || '';
    const prev = st.speakingSent.get(name);
    if (prev && prev.speaking === !!speaking && prev.skin === nextSkin) return;
    st.speakingSent.set(name, { speaking: !!speaking, skin: nextSkin });
    try { ipcRenderer.send('party:speaking', { name, speaking: !!speaking, skin: nextSkin }); } catch (_) { /* ignore */ }
  }

  /* ---------------- 信令（ntfy） ---------------- */
  function handleRateLimited(si, code) {
    if (code !== st.code) return;
    st.limited.add(si);
    if (st.mode === 'host' && !st.members.size && !st.rerolling) {
      const alt = pickServerIndex();
      if (alt !== si) {
        st.rerolling = true;
        st.code = newCodeForServer(alt, code);
        startSignal();
        setStatus('公共信令繁忙，已自动切到备用通道；新房间号 ' + fmtCode(st.code), 'warn');
        ui.toast('信令通道繁忙，已自动换到备用通道：' + fmtCode(st.code), 'warn', 7000);
        scheduleUI();
        notifyChanged();
        setTimeout(() => { st.rerolling = false; }, 1800);
        return;
      }
    }
    setStatus('信令通道被限流，消息可能发不出去；请稍后重试' + (st.mode === 'host' ? '，或退出后重新创建房间' : '，或让房主换个房间号'), 'err');
  }
  function postText(text) {
    if (!st.code) return;
    const code = st.code;
    const si = serverIndexForCode(code);
    const base = serverUrlForCode(code);
    try {
      fetch(base + encodeURIComponent(TOPIC_PREFIX + code), {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: text
      }).then((r) => {
        if (r.status === 429) { handleRateLimited(si, code); return; }
        if (!r.ok && window.__partyDebug) console.error('[party-post] ' + r.status + ' ' + text.slice(0, 140));
      }).catch((e) => {
        if (window.__partyDebug) console.error('[party-post-err] ' + (e && e.message));
      });
    } catch (_) { /* ignore */ }
  }
  function baseMessage() {
    const msg = {
      from: st.peerId,
      ts: Date.now(),
      name: st.name || '玩家',
      skin: shareSkin(),
      mic: !!(st.micOn && !st.muted),
      screen: !!st.screenOn,
      screenAt: st.screenAt || 0
    };
    if (st.mode === 'host') {
      msg.host = true;
      msg.room = { name: st.roomName, max: st.max };
    }
    return msg;
  }
  function send(msg) {
    if (!st.code) return;
    const full = Object.assign(baseMessage(), msg);
    const text = JSON.stringify(full);
    if (text.length <= 3200) { postText(text); return; }
    if (!msg.sdp) return;
    const sdp = String(msg.sdp);
    const parts = sdp.match(/[\s\S]{1,2400}/g) || [];
    const id = rand(6);
    for (let i = 0; i < parts.length; i++) {
      postText(JSON.stringify(Object.assign(baseMessage(), {
        type: msg.type,
        to: msg.to,
        chunk: { id, i, n: parts.length, data: parts[i] }
      })));
    }
  }
  function parseEvent(ev) {
    let o = null;
    try { o = JSON.parse(ev && ev.data ? ev.data : '{}'); } catch (_) { return null; }
    // ntfy SSE 外层是通知 JSON，真正的内容在 message 字段里
    if (o && typeof o.message === 'string') {
      try { o = JSON.parse(o.message); } catch (_) { return null; }
    }
    return o && typeof o === 'object' ? o : null;
  }
  const chunks = new Map();
  function handleChunk(d) {
    const c = d.chunk;
    if (!c || !c.id) return;
    const key = d.from + ':' + c.id;
    let box = chunks.get(key);
    if (!box) { box = { type: d.type, to: d.to, n: c.n, parts: [], at: Date.now() }; chunks.set(key, box); }
    box.parts[c.i] = c.data;
    if (box.parts.filter((x) => typeof x === 'string').length === box.n) {
      chunks.delete(key);
      const sdp = box.parts.join('');
      dispatch(Object.assign({}, d, { type: box.type, to: box.to, sdp, chunk: null }));
    }
  }
  function startSignal() {
    stopSignal();
    if (!st.code) return;
    st.signal = 'connecting';
    let es = null;
    try {
      es = new EventSource(serverUrlForCode(st.code) + encodeURIComponent(TOPIC_PREFIX + st.code) + '/sse');
    } catch (_) {
      setStatus('信令服务不可用', 'err');
      return;
    }
    st.es = es;
    es.onopen = () => {
      if (st.es !== es) return;
      st.signal = 'open';
      st.errors = 0;
      st.lastRecvAt = Date.now();
      if (window.__partyDebug) console.error('[party-open] pid=' + process.pid + ' code=' + st.code);
      send({ type: 'join' });
      scheduleUI();
    };
    es.onmessage = (ev) => {
      if (st.es !== es) return;
      st.lastRecvAt = Date.now();
      const d = parseEvent(ev);
      if (!d || !d.from || d.from === st.peerId) return;
      if (d.ts && Date.now() - d.ts > ICE_TIMEOUT) return;
      if (d.to && d.to !== st.peerId) return;
      if (d.chunk) { handleChunk(d); return; }
      dispatch(d);
    };
    es.onerror = () => {
      if (st.es !== es) return;
      st.signal = 'error';
      st.errors++;
      try { es.close(); } catch (_) { /* ignore */ }
      st.es = null;
      // EventSource 在部分网络/限流下不会自己重连，这里手动退避重连
      if (!st.reconnectTimer && st.code) {
        const delay = Math.min(15000, 2000 * Math.pow(1.7, Math.min(4, st.errors - 1)));
        st.reconnectTimer = setTimeout(() => {
          st.reconnectTimer = 0;
          if (st.code) startSignal();
        }, delay);
      }
      setStatus('信令连接断开，正在重连…', 'err');
      scheduleUI();
    };
  }
  function stopSignal() {
    clearTimeout(st.reconnectTimer);
    st.reconnectTimer = 0;
    if (!st.es) return;
    const es = st.es;
    st.es = null;
    try { es.close(); } catch (_) { /* ignore */ }
    st.signal = '';
  }

  function touch(d) {
    if (!d || !d.from || d.from === st.peerId) return;
    const prev = st.members.get(d.from) || {};
    const isNew = !st.members.has(d.from);
    const next = Object.assign({}, prev, {
      id: d.from,
      name: d.name || prev.name || '成员',
      skin: d.skin !== undefined ? String(d.skin || '') : (prev.skin || ''),
      mic: d.mic !== undefined ? !!d.mic : !!prev.mic,
      screen: d.screen !== undefined ? !!d.screen : !!prev.screen,
      screenAt: d.screenAt || prev.screenAt || 0,
      host: d.host !== undefined ? !!d.host : !!prev.host,
      lastSeen: Date.now()
    });
    if (d.type === 'speaking') next.speaking = !!d.speaking;
    st.members.set(d.from, next);
    if (prev.screen && !next.screen) dropRemoteScreen(d.from);
    if (d.room && d.room.name) {
      if (!st.roomName || st.mode === 'client') st.roomName = d.room.name;
      if (d.room.max) st.max = clamp(Number(d.room.max) || 8, 2, MAX_ROOM);
    }
    if (next.host) st.hostName = next.name;
    if (isNew && Date.now() - st.joinedAt > 2200) ui.toast(next.name + ' 加入了开黑房', 'ok', 1800);
    scheduleUI();
    notifyChanged();
  }

  function dispatch(d) {
    if (!d || !d.type) return;
    if (window.__partyDebug) console.error('[party-recv] pid=' + process.pid + ' type=' + d.type + ' from=' + d.from + ' to=' + (d.to || '*'));
    if (d.type === 'join' || d.type === 'hello' || d.type === 'ping' || d.type === 'mic' || d.type === 'screen' || d.type === 'speaking') {
      touch(d);
      // 即便 join/hello 丢了，心跳/状态消息也能把漏掉的音频/屏幕链路补起来
      maybeConnect(d.from);
    }
    switch (d.type) {
      case 'join': {
        if (st.mode === 'host' && st.members.size + 1 > st.max) {
          send({ type: 'full', to: d.from });
          removeMember(d.from);
          break;
        }
        send({ type: 'hello', to: d.from });
        maybeConnect(d.from);
        break;
      }
      case 'hello':
        maybeConnect(d.from);
        break;
      case 'ping':
        break;
      case 'mic':
      case 'speaking':
      case 'screen':
        if (d.type === 'screen') {
          if (d.screen) {
            if (st.screenOn && st.screenAt && d.screenAt && (d.screenAt < st.screenAt || (d.screenAt === st.screenAt && d.from > st.peerId))) {
              stopScreen({ reason: nameOf(d.from) + ' 也在共享屏幕，你的共享已停止', quiet: true });
            }
          } else {
            dropRemoteScreen(d.from);
          }
        }
        break;
      case 'leave': {
        const wasHost = !!(st.members.get(d.from) && st.members.get(d.from).host);
        removeMember(d.from);
        if (wasHost && st.mode === 'client') leaveRoom({ reason: '房主离开了，房间已解散', silent: true });
        break;
      }
      case 'close':
        if (st.mode === 'client') leaveRoom({ reason: (d.name || '房主') + ' 解散了房间', silent: true });
        break;
      case 'full':
        if (d.to === st.peerId) leaveRoom({ reason: '房间人数已满', silent: true });
        break;
      case 'kick':
        if (d.target === st.peerId) leaveRoom({ reason: '你已被房主移出房间', silent: true });
        else if (d.target) removeMember(d.target);
        break;
      case 'audio-offer':
      case 'audio-answer': {
        const link = ensureLink(d.from, 'audio');
        if (link) onSignal(link, d.type === 'audio-offer' ? 'offer' : 'answer', d.sdp);
        break;
      }
      case 'screen-offer':
      case 'screen-answer': {
        const link = ensureLink(d.from, 'screen');
        if (link) onSignal(link, d.type === 'screen-offer' ? 'offer' : 'answer', d.sdp);
        break;
      }
      case 'candidate':
        addIce(d.from, d.kind === 'screen' ? 'screen' : 'audio', d.candidate);
        break;
      case 'candidates':
        for (const cand of (Array.isArray(d.list) ? d.list : [])) {
          addIce(d.from, d.kind === 'screen' ? 'screen' : 'audio', cand);
        }
        break;
      default:
        break;
    }
  }

  /* ---------------- WebRTC ---------------- */
  function localAudioTrack() {
    return st.localStream && st.localStream.getAudioTracks ? st.localStream.getAudioTracks()[0] || null : null;
  }
  function ensureLink(peerId, kind) {
    if (!peerId || peerId === st.peerId) return null;
    let rec = st.links.get(peerId);
    if (!rec) { rec = {}; st.links.set(peerId, rec); }
    if (rec[kind]) return rec[kind];
    let pc = null;
    try { pc = new RTCPeerConnection({ iceServers: STUN, bundlePolicy: 'max-bundle' }); } catch (_) { return null; }
    const link = {
      peerId, kind, pc, polite: st.peerId > peerId,
      makingOffer: false, ignoreOffer: false, remoteSet: false,
      candidates: [], closed: false, transceiver: null, watcher: null, started: false, remoteStream: null,
      outgoing: false, createdAt: Date.now(), pendingCands: [], candTimer: 0
    };
    pc.onnegotiationneeded = async () => {
      if (link.closed) return;
      try {
        link.makingOffer = true;
        await pc.setLocalDescription();
        send({ type: kind + '-offer', to: peerId, sdp: pc.localDescription.sdp });
      } catch (_) { /* ignore */ } finally { link.makingOffer = false; }
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate || link.closed) return;
      let cand = e.candidate;
      try { if (cand.toJSON) cand = cand.toJSON(); } catch (_) { /* ignore */ }
      link.pendingCands.push(cand);
      if (link.candTimer) return;
      link.candTimer = setTimeout(() => {
        link.candTimer = 0;
        if (link.closed) return;
        const list = link.pendingCands.splice(0);
        if (list.length) send({ type: 'candidates', kind, to: peerId, list });
      }, 140);
    };
    pc.ontrack = (e) => onTrack(link, e);
    pc.onconnectionstatechange = () => {
      if (link.closed) return;
      if (pc.connectionState === 'failed') { try { pc.restartIce(); } catch (_) { /* ignore */ } }
      scheduleUI();
    };
    rec[kind] = link;
    const early = st.earlyIce.get(peerId + ':' + kind);
    if (early) { link.candidates.push(...early); st.earlyIce.delete(peerId + ':' + kind); }
    return link;
  }
  function createAudioLink(peerId) {
    const link = ensureLink(peerId, 'audio');
    if (!link || link.started) return link;
    link.started = true;
    try {
      link.transceiver = link.pc.addTransceiver('audio', { direction: 'sendrecv' });
    } catch (_) { /* ignore */ }
    attachLocalAudio(link);
    return link;
  }
  function attachLocalAudio(link) {
    if (!link || link.closed) return;
    let tr = link.transceiver;
    if (!tr) {
      try {
        tr = (link.pc.getTransceivers() || []).find((t) => {
          try { return t.receiver && t.receiver.track && t.receiver.track.kind === 'audio'; } catch (_) { return false; }
        });
      } catch (_) { tr = null; }
    }
    if (!tr) return;
    link.transceiver = tr;
    const track = localAudioTrack();
    if (!track) return;
    try { tr.sender.replaceTrack(track); } catch (_) { /* ignore */ }
    try { if (tr.direction !== 'sendrecv' && tr.direction !== 'sendonly') tr.direction = 'sendrecv'; } catch (_) { /* ignore */ }
  }
  async function flushCandidates(link) {
    const list = link.candidates.splice(0);
    for (const cand of list) {
      try { await link.pc.addIceCandidate(cand); } catch (_) { /* ignore */ }
    }
  }
  function addIce(peerId, kind, cand) {
    if (!cand) return;
    const rec = st.links.get(peerId);
    const link = rec && rec[kind];
    if (!link) {
      const key = peerId + ':' + kind;
      if (!st.earlyIce.has(key)) st.earlyIce.set(key, []);
      st.earlyIce.get(key).push(cand);
      return;
    }
    if (!link.remoteSet) { link.candidates.push(cand); return; }
    link.pc.addIceCandidate(cand).catch(() => { });
  }
  async function onSignal(link, type, sdp) {
    if (!link || link.closed || !sdp) return;
    const pc = link.pc;
    if (type === 'offer') {
      const collision = link.makingOffer || pc.signalingState !== 'stable';
      link.ignoreOffer = !link.polite && collision;
      if (link.ignoreOffer) return;
      try {
        if (collision) { try { await pc.setLocalDescription({ type: 'rollback' }); } catch (_) { /* ignore */ } }
        await pc.setRemoteDescription({ type: 'offer', sdp });
        link.remoteSet = true;
        if (link.kind === 'audio') attachLocalAudio(link);
        await flushCandidates(link);
        await pc.setLocalDescription();
        send({ type: link.kind + '-answer', to: link.peerId, sdp: pc.localDescription.sdp });
      } catch (_) { /* ignore */ }
      return;
    }
    if (type === 'answer') {
      try {
        await pc.setRemoteDescription({ type: 'answer', sdp });
        link.remoteSet = true;
        await flushCandidates(link);
      } catch (_) { /* ignore */ }
    }
  }
  function onTrack(link, event) {
    const stream = event && event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track]);
    if (link.kind === 'audio') {
      link.remoteStream = stream;
      playRemoteAudio(link.peerId, stream);
      if (link.watcher) link.watcher.stop();
      const name = nameOf(link.peerId);
      link.watcher = watchAudio(stream, {
        onSpeaking: (sp) => {
          const m = st.members.get(link.peerId);
          if (m) m.speaking = sp;
          notifyOverlay(name, sp, m ? m.skin : '');
          scheduleUI();
        }
      });
    } else {
      st.screenStreams.set(link.peerId, stream);
      if (!st.activeScreen) st.activeScreen = link.peerId;
      const m = st.members.get(link.peerId);
      if (m) m.screen = true;
      scheduleUI();
      notifyChanged();
    }
  }
  function maybeConnect(peerId) {
    if (!peerId || peerId === st.peerId || !st.members.has(peerId)) return;
    const rec = st.links.get(peerId) || {};
    if (st.peerId < peerId && !rec.audio) createAudioLink(peerId);
    if (st.screenOn && st.localScreen && !rec.screen) createScreenLink(peerId);
  }
  function closeLink(peerId, kind) {
    const rec = st.links.get(peerId);
    const link = rec && rec[kind];
    if (!link) return;
    link.closed = true;
    clearTimeout(link.candTimer);
    link.candTimer = 0;
    try { link.pc.close(); } catch (_) { /* ignore */ }
    if (link.watcher) { try { link.watcher.stop(); } catch (_) { /* ignore */ } }
    delete rec[kind];
    if (!Object.keys(rec).length) st.links.delete(peerId);
    if (kind === 'audio') stopRemoteAudio(peerId);
    if (kind === 'screen') st.screenStreams.delete(peerId);
  }
  function closePeer(peerId) {
    closeLink(peerId, 'audio');
    closeLink(peerId, 'screen');
    st.earlyIce.delete(peerId + ':audio');
    st.earlyIce.delete(peerId + ':screen');
    st.screenStreams.delete(peerId);
    if (st.activeScreen === peerId) st.activeScreen = '';
    stopRemoteAudio(peerId);
  }
  function removeMember(peerId) {
    if (!peerId) return;
    closePeer(peerId);
    st.members.delete(peerId);
    const row = st.rowNodes.get(peerId);
    if (row && row.parentNode) row.parentNode.removeChild(row);
    st.rowNodes.delete(peerId);
    scheduleUI();
    notifyChanged();
  }

  /* ---------------- 远端音频 ---------------- */
  function audioSink() {
    if (!st.audioSink) {
      st.audioSink = el('div', { id: 'party-audio-sink', style: { display: 'none' } });
      document.body.appendChild(st.audioSink);
    }
    return st.audioSink;
  }
  function playRemoteAudio(peerId, stream) {
    const sink = audioSink();
    let node = sink.querySelector('audio[data-peer="' + peerId + '"]');
    if (!node) {
      node = el('audio', { autoplay: true, 'data-peer': peerId });
      sink.appendChild(node);
    }
    node.srcObject = stream;
    node.play().catch(() => {
      const retry = () => { try { node.play().catch(() => { }); } catch (_) { /* ignore */ } };
      try { document.addEventListener('click', retry, { once: true }); } catch (_) { /* ignore */ }
    });
  }
  function stopRemoteAudio(peerId) {
    if (!st.audioSink) return;
    const node = st.audioSink.querySelector('audio[data-peer="' + peerId + '"]');
    if (node) { try { node.srcObject = null; } catch (_) { /* ignore */ } node.remove(); }
  }

  /* ---------------- 麦克风 / 自由麦 ---------------- */
  async function enableMic(opts = {}) {
    if (st.localStream && localAudioTrack()) {
      if (st.muted) { st.muted = false; localAudioTrack().enabled = true; send({ type: 'mic', mic: true }); }
      st.micOn = true;
      scheduleUI();
      return st.localStream;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const err = new Error('当前环境不支持麦克风');
      throw err;
    }
    const constraints = {
      audio: Object.assign({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }, st.deviceId ? { deviceId: { exact: st.deviceId } } : {}),
      video: false
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    st.localStream = stream;
    st.micOn = true;
    st.muted = false;
    const track = localAudioTrack();
    if (track) {
      track.enabled = true;
      try { track.addEventListener('ended', onMicEnded); } catch (_) { /* ignore */ }
    }
    watchLocal(stream);
    for (const link of audioLinks()) attachLocalAudio(link);
    send({ type: 'mic', mic: true });
    setStatus('自由麦已开，直接说话就行', 'ok');
    scheduleUI();
    notifyChanged();
    if (!opts.silent) ui.toast('麦克风已开（自由麦）', 'ok', 1800);
    return stream;
  }
  function audioLinks() {
    const out = [];
    for (const rec of st.links.values()) {
      if (rec.audio && !rec.audio.closed) out.push(rec.audio);
    }
    return out;
  }
  function watchLocal(stream) {
    if (st.localWatcher) { try { st.localWatcher.stop(); } catch (_) { /* ignore */ } }
    st.localWatcher = watchAudio(stream, {
      onLevel: (v) => { st.meter = v; updateMeter(); },
      onSpeaking: (sp) => {
        const on = !!sp && st.micOn && !st.muted;
        if (st.selfSpeaking !== on) {
          st.selfSpeaking = on;
          notifyOverlay(st.name || '我', on, localSkin());
          scheduleUI();
        }
      }
    });
  }
  function onMicEnded(ev) {
    // 切换设备时会主动 stop 旧轨道，只有当前轨道的 ended 才算麦克风断开
    const track = ev && ev.target;
    if (track && st.localStream) {
      const cur = st.localStream.getAudioTracks()[0];
      if (track !== cur) return;
    }
    st.micOn = false;
    st.muted = false;
    st.localStream = null;
    if (st.localWatcher) { st.localWatcher.stop(); st.localWatcher = null; }
    send({ type: 'mic', mic: false });
    setStatus('麦克风已断开，点「开麦」重连', 'warn');
    scheduleUI();
    notifyChanged();
  }
  async function toggleMic() {
    if (!st.code) return;
    if (!st.localStream) {
      try { await enableMic(); }
      catch (e) {
        const msg = e && (e.name === 'NotAllowedError' ? '麦克风权限被拒绝' : (e.message || e.name || '麦克风不可用'));
        setStatus(msg + '，可继续用共享屏幕和文字', 'err');
        ui.toast(msg, 'error', 4000);
      }
      return;
    }
    st.muted = !st.muted;
    const track = localAudioTrack();
    if (track) track.enabled = !st.muted;
    if (st.muted) {
      st.selfSpeaking = false;
      notifyOverlay(st.name || '我', false, localSkin());
    }
    send({ type: 'mic', mic: !st.muted });
    setStatus(st.muted ? '已静音，再点一次恢复自由麦' : '自由麦已开，直接说话就行', st.muted ? '' : 'ok');
    scheduleUI();
    notifyChanged();
  }
  async function pickMicDevice() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) { ui.toast('当前环境不支持设备选择', 'warn'); return; }
    let devices = [];
    try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (_) { /* ignore */ }
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    if (!inputs.length) { ui.toast('没有找到麦克风', 'warn'); return; }
    const body = el('div', { class: 'col party-devices' },
      el('div', { class: 'tiny faint', text: '选择开黑房使用的麦克风；切换会立即对其他成员生效。' }),
      ...inputs.map((d, i) => el('button', {
        class: 'party-device-item' + ((st.deviceId && st.deviceId === d.deviceId) ? ' active' : ''),
        onclick: async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true;
          try {
            await switchMicDevice(d.deviceId);
            ui.toast('已切换到：' + (d.label || ('麦克风 ' + (i + 1))), 'ok');
            try { document.getElementById('layer-modal').classList.remove('show'); document.getElementById('layer-modal').innerHTML = ''; } catch (_) { /* ignore */ }
          } catch (err) {
            btn.disabled = false;
            ui.toast('切换失败：' + (err.message || err.name), 'error', 4000);
          }
        }
      },
        el('span', { class: 'party-device-icon', text: '🎙' }),
        el('span', { class: 'party-device-name', text: d.label || ('麦克风 ' + (i + 1)) }),
        st.deviceId === d.deviceId ? el('span', { class: 'chip ok', text: '当前' }) : null
      )),
      el('div', { class: 'tiny faint', text: '提示：首次开麦后，系统才会显示设备名称。' })
    );
    ui.modal({ title: '麦克风设备', body, width: 460 });
  }
  async function switchMicDevice(deviceId) {
    const old = st.localStream;
    const constraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: true, noiseSuppression: true, autoGainControl: true
      },
      video: false
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const track = stream.getAudioTracks()[0];
    if (!track) throw new Error('设备没有音频轨道');
    track.enabled = !st.muted;
    st.localStream = stream;
    st.localStream.getAudioTracks().forEach((t) => { try { t.addEventListener('ended', onMicEnded); } catch (_) { /* ignore */ } });
    st.deviceId = deviceId || '';
    st.micOn = true;
    for (const link of audioLinks()) {
      const tr = link.transceiver;
      if (tr) { try { tr.sender.replaceTrack(track); } catch (_) { /* ignore */ } }
      attachLocalAudio(link);
    }
    watchLocal(stream);
    if (old) { try { old.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ } }
    send({ type: 'mic', mic: !st.muted });
    scheduleUI();
    notifyChanged();
  }

  /* ---------------- 共享屏幕 ---------------- */
  function tuneSender(sender, maxBitrate) {
    if (!sender) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = maxBitrate;
      sender.setParameters(params).catch(() => { });
    } catch (_) { /* ignore */ }
  }
  function createScreenLink(peerId) {
    if (!st.localScreen) return null;
    const link = ensureLink(peerId, 'screen');
    if (!link || link.started) return link;
    link.started = true;
    link.outgoing = true;
    const track = st.localScreen.getVideoTracks()[0];
    if (track) {
      try {
        const sender = link.pc.addTrack(track, st.localScreen);
        tuneSender(sender, 2500000);
      } catch (_) { /* ignore */ }
    }
    return link;
  }
  function startScreenWithStream(stream) {
    if (!stream || !st.code) return;
    if (st.screenOn) return;
    if (window.__partyDebug) console.error('[party-share] pid=' + process.pid + ' code=' + st.code);
    st.localScreen = stream;
    st.screenOn = true;
    st.screenAt = Date.now();
    st.activeScreen = 'local';
    const track = stream.getVideoTracks()[0];
    if (track) {
      try { track.contentHint = 'detail'; } catch (_) { /* ignore */ }
      try { track.addEventListener('ended', () => stopScreen({ fromTrack: true })); } catch (_) { /* ignore */ }
    }
    send({ type: 'screen', screen: true, screenAt: st.screenAt });
    for (const pid of st.members.keys()) createScreenLink(pid);
    setStatus('正在共享屏幕', 'ok');
    scheduleUI();
    notifyChanged();
  }
  async function toggleScreen(ev) {
    if (window.__partyNoClicks) return;
    if (!st.code) return;
    if (st.screenOn) { stopScreen(); return; }
    const sharer = [...st.members.values()].find((m) => m.screen);
    if (sharer) { ui.toast(sharer.name + ' 正在共享屏幕，等 TA 停下再试', 'warn', 3000); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      ui.toast('当前环境不支持共享屏幕', 'error');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 24, max: 30 }, width: { max: 1920 }, height: { max: 1080 } },
        audio: false
      });
      startScreenWithStream(stream);
    } catch (e) {
      const name = (e && e.name) || '';
      if (name === 'NotAllowedError' || name === 'AbortError') setStatus('已取消共享屏幕', '');
      else setStatus('共享屏幕失败：' + (e.message || name || '未知错误'), 'err');
    }
  }
  function stopScreen(opts = {}) {
    const was = st.screenOn;
    st.screenOn = false;
    st.screenAt = 0;
    if (st.localScreen) {
      try { st.localScreen.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ }
      st.localScreen = null;
    }
    for (const pid of [...st.links.keys()]) {
      const rec = st.links.get(pid);
      if (rec && rec.screen && rec.screen.outgoing) closeLink(pid, 'screen');
    }
    if (st.activeScreen === 'local') st.activeScreen = '';
    if (was) send({ type: 'screen', screen: false, screenAt: 0 });
    if (opts.reason) ui.toast(opts.reason, 'warn', 3200);
    setStatus(was ? '已停止共享屏幕' : st.statusText, was ? '' : st.statusKind);
    scheduleUI();
    notifyChanged();
  }
  function dropRemoteScreen(peerId) {
    closeLink(peerId, 'screen');
    st.screenStreams.delete(peerId);
    if (st.activeScreen === peerId) st.activeScreen = '';
    scheduleUI();
  }

  /* ---------------- 房间生命周期 ---------------- */
  function resetRoomState() {
    stopSignal();
    for (const pid of [...st.links.keys()]) closePeer(pid);
    st.links.clear();
    st.earlyIce.clear();
    st.screenStreams.clear();
    st.members.clear();
    st.rowNodes.clear();
    if (st.localWatcher) { try { st.localWatcher.stop(); } catch (_) { /* ignore */ } st.localWatcher = null; }
    if (st.localStream) { try { st.localStream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ } st.localStream = null; }
    if (st.localScreen) { try { st.localScreen.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ } st.localScreen = null; }
    if (st.audioSink) st.audioSink.innerHTML = '';
    for (const name of st.speakingSent.keys()) notifyOverlay(name, false);
    st.speakingSent.clear();
    clearInterval(st.heartbeat);
    clearInterval(st.pruneTimer);
    clearTimeout(st.noPeerTimer);
    st.heartbeat = 0;
    st.pruneTimer = 0;
    st.noPeerTimer = 0;
    st.micOn = false;
    st.muted = false;
    st.screenOn = false;
    st.screenAt = 0;
    st.activeScreen = '';
    st.selfSpeaking = false;
    st.meter = 0;
    st.hostName = '';
  }
  function ensureLinkHealth() {
    const now = Date.now();
    for (const [pid, rec] of [...st.links]) {
      for (const kind of ['audio', 'screen']) {
        const link = rec[kind];
        if (!link || link.closed) continue;
        let state = '';
        try { state = link.pc.connectionState; } catch (_) { state = ''; }
        if (state !== 'new' && state !== 'connecting' && state !== 'failed') continue;
        if (now - (link.createdAt || 0) < 8000) continue;
        const responsible = kind === 'audio' ? st.peerId < pid : (link.outgoing && st.screenOn);
        if (!responsible) continue;
        closeLink(pid, kind);
        if (kind === 'audio') createAudioLink(pid);
        else createScreenLink(pid);
      }
    }
  }
  function startTimers() {
    clearInterval(st.heartbeat);
    clearInterval(st.pruneTimer);
    st.heartbeat = setInterval(() => {
      if (!st.code) return;
      send({ type: 'ping' });
      ensureLinkHealth();
    }, 15000);
    st.pruneTimer = setInterval(() => {
      ensureLinkHealth();
      const now = Date.now();
      // 半开连接自愈：有成员时 22 秒收不到任何消息，就主动重连 SSE
      if (st.code && st.signal === 'open' && st.lastRecvAt) {
        const limit = st.members.size ? 22000 : 45000;
        if (now - st.lastRecvAt > limit) {
          st.lastRecvAt = now;
          setStatus('信令连接静默，正在重连…', 'warn');
          startSignal();
        }
      }
      for (const [pid, m] of [...st.members]) {
        if (now - (m.lastSeen || 0) > 60000) {
          const wasHost = !!m.host;
          removeMember(pid);
          if (wasHost && st.mode === 'client') {
            leaveRoom({ reason: '房主已离线，房间已解散', silent: true });
            break;
          }
        }
      }
      for (const [key, box] of [...chunks]) {
        if (now - box.at > 30000) chunks.delete(key);
      }
    }, 5000);
    clearTimeout(st.noPeerTimer);
    st.noPeerTimer = setTimeout(() => {
      if (st.code && st.mode === 'client' && !st.members.size) {
        setStatus('还没有收到房主响应：确认房间号是否正确，或让房主先进房', 'warn');
      }
    }, 9000);
  }
  function leaveRoom(opts = {}) {
    if (!st.code) return;
    const code = st.code;
    const host = st.mode === 'host';
    if (!opts.silent) {
      if (host) send({ type: 'close' });
      send({ type: 'leave' });
    }
    resetRoomState();
    st.code = '';
    st.mode = '';
    st.roomName = '';
    st.name = baseName();
    st.joinedAt = 0;
    st.signal = '';
    st.statusText = '';
    st.statusKind = '';
    st.view = '';
    try { ipcRenderer.send('party:voice-close'); } catch (_) { /* ignore */ }
    if (st.mounted) renderView();
    notifyChanged();
    if (opts.reason) ui.toast(opts.reason, opts.warn === false ? 'info' : 'warn', 3800);
    if (!opts.silent && !opts.reason && !opts.noToast) ui.toast('已退出开黑房 ' + fmtCode(code), 'ok', 2000);
  }
  async function createRoom(opts = {}) {
    if (st.creating) return snapshot();
    st.creating = true;
    setTimeout(() => { st.creating = false; }, 4000);
    if (st.code) leaveRoom({ noToast: true });
    setStatus('正在选择可用的信令通道…', '');
    const si = await ensureHealthyServer();
    if (si < 0) {
      setStatus('公共信令通道暂不可用，请稍后重试', 'err');
      throw new Error('公共信令通道暂不可用，请稍后重试');
    }
    st.mode = 'host';
    st.code = newCodeForServer(si);
    st.name = String(opts.name || baseName()).slice(0, 24) || '玩家';
    st.roomName = String(opts.roomName || (st.name + ' 的开黑房')).slice(0, 30);
    st.max = clamp(Number(opts.max) || 8, 2, MAX_ROOM);
    st.hostName = st.name;
    st.joinedAt = Date.now();
    st.deviceId = opts.deviceId || st.deviceId || '';
    try { localStorage.setItem('pistil.party.roomName', st.roomName); } catch (_) { /* ignore */ }
    startSignal();
    startTimers();
    setStatus('房间已创建，把房间号发给朋友', 'ok');
    setView('room');
    if (st.mounted) renderView();
    if (opts.mic !== false) {
      enableMic({ silent: true }).catch((e) => {
        setStatus('麦克风不可用（' + ((e && (e.name || e.message)) || '未知') + '），已静音进房', 'warn');
        scheduleUI();
      });
    } else {
      send({ type: 'mic', mic: false });
    }
    notifyChanged();
    return snapshot();
  }
  async function joinRoom(input, opts = {}) {
    const code = cleanCode(input);
    if (code.length !== 6) {
      setStatus('房间号是 6 位数字', 'err');
      throw new Error('房间号是 6 位数字');
    }
    if (st.code) leaveRoom({ noToast: true });
    st.mode = 'client';
    st.code = code;
    st.name = String(opts.name || baseName()).slice(0, 24) || '玩家';
    st.roomName = '开黑房';
    st.max = 8;
    st.joinedAt = Date.now();
    st.deviceId = opts.deviceId || st.deviceId || '';
    startSignal();
    startTimers();
    setStatus('正在连接房间 ' + fmtCode(code) + '…', '');
    setView('room');
    if (st.mounted) renderView();
    if (opts.mic !== false) {
      enableMic({ silent: true }).catch((e) => {
        setStatus('麦克风不可用（' + ((e && (e.name || e.message)) || '未知') + '），已静音进房', 'warn');
        scheduleUI();
      });
    } else {
      send({ type: 'mic', mic: false });
    }
    notifyChanged();
    return snapshot();
  }
  function kickMember(peerId) {
    if (st.mode !== 'host' || !peerId) return;
    const name = nameOf(peerId);
    send({ type: 'kick', target: peerId });
    removeMember(peerId);
    ui.toast('已把 ' + name + ' 移出房间', 'ok', 2400);
  }

  /* ---------------- UI ---------------- */
  function buildCard() {
    const card = el('div', { class: 'card party-card', id: 'np-party-card' });
    const headChip = el('span', { class: 'chip accent', id: 'partyHeadChip', text: '房间号加入 · 自由麦' });
    const headHint = el('span', { class: 'tiny faint', id: 'partyHeadHint', text: '语音和共享屏幕都在这里' });
    card.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('wave', 13), el('span', { text: '开黑房' }), headChip),
      el('div', { class: 'spacer' }),
      headHint
    ));
    const body = el('div', { class: 'card-body party-body' });
    card.appendChild(body);
    if (st.mounted && st.mounted.body && st.mounted.body.isConnected) {
      try { st.mounted.body.innerHTML = ''; } catch (_) { /* ignore */ }
    }
    st.mounted = { card, body, status: null, headChip, headHint };
    renderView();
    return card;
  }
  function renderView() {
    const m = st.mounted;
    if (!m || !m.body) return;
    m.body.innerHTML = '';
    m.status = null;
    m.members = null;
    m.stageVideo = null;
    m.stageEmpty = null;
    m.stageTag = null;
    m.thumbs = null;
    m.micBtn = null;
    m.screenBtn = null;
    m.deviceBtn = null;
    m.meter = null;
    m.count = null;
    m.codeText = null;
    m.roomTitle = null;
    m.signal = null;
    m.sideTip = null;
    st.rowNodes.clear();
    st.lastStage = null;
    st.lastThumbs = '';
    if (m.headChip) {
      m.headChip.textContent = st.code ? (st.members.size + 1) + ' 人在房间' : '房间号加入 · 自由麦';
      m.headChip.className = 'chip ' + (st.code ? 'ok' : 'accent');
    }
    if (m.headHint) m.headHint.textContent = st.code ? fmtCode(st.code) : '语音和共享屏幕都在这里';
    if (!st.code) { renderIdle(m.body); return; }
    renderRoom(m.body);
    refreshUI();
  }
  function renderIdle(body) {
    const hero = el('div', { class: 'party-idle' },
      el('div', { class: 'party-hero' },
        el('div', { class: 'party-hero-icon', text: '🎧' }),
        el('div', { class: 'party-hero-text' },
          el('div', { class: 'party-hero-title', text: '开好房，一起玩' }),
          el('div', { class: 'party-hero-sub', text: '输入 6 位房间号加入，或自己开一间；进房自动开麦（自由麦），随时静音；点一下就能共享屏幕。' })
        )
      ),
      el('div', { class: 'party-idle-actions' },
        el('button', { class: 'btn primary party-create', onclick: openCreateModal },
          icon('plus', 13), el('span', { text: '创建开黑房' })),
        el('div', { class: 'party-join-box' },
          el('input', { class: 'field party-code-field', placeholder: '输入 6 位房间号', maxlength: '9', autocomplete: 'off', spellcheck: 'false' }),
          el('button', { class: 'btn soft party-join-btn', onclick: (ev) => {
            const input = ev.currentTarget.parentNode.querySelector('.party-code-field');
            doJoin(input && input.value);
          } }, el('span', { text: '加入房间' }))
        )
      ),
      el('div', { class: 'party-hint', text: '创建后把房间号发给朋友；房间号即口令，朋友装同一个启动器即可加入。' }),
      el('div', { class: 'party-status' + (st.statusKind ? ' ' + st.statusKind : ''), text: st.statusText || '' })
    );
    body.appendChild(hero);
    const stNode = hero.querySelector('.party-status');
    if (stNode) { stNode.textContent = st.statusText || ''; stNode.className = 'party-status' + (st.statusKind ? ' ' + st.statusKind : ''); st.mounted.status = stNode; }
    const input = hero.querySelector('.party-code-field');
    if (input) {
      input.addEventListener('input', () => {
        const pos = input.selectionStart;
        const v = cleanCode(input.value);
        input.value = v.length === 6 ? fmtCode(v) : v;
        try { input.setSelectionRange(pos, pos); } catch (_) { /* ignore */ }
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(input.value); });
    }
  }
  function renderRoom(body) {
    const room = el('div', { class: 'party-room' });
    const head = el('div', { class: 'party-room-head' },
      el('div', { class: 'party-code' },
        el('span', { class: 'party-code-label', text: '房间号' }),
        el('b', { class: 'party-code-text', text: fmtCode(st.code) }),
        el('button', { class: 'btn sm soft', title: '复制房间号', onclick: () => ui.copy(st.code) }, icon('copy', 12), el('span', { text: '复制' }))
      ),
      el('div', { class: 'party-room-title', text: st.roomName || '开黑房' }),
      el('span', { class: 'chip ' + (st.mode === 'host' ? 'accent' : ''), text: st.mode === 'host' ? '我是房主' : '已加入' }),
      el('span', { class: 'chip', text: (st.members.size + 1) + ' / ' + st.max + ' 人' }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm danger', onclick: () => leaveRoom() }, el('span', { text: '退出房间' }))
    );
    room.appendChild(head);

    const main = el('div', { class: 'party-main' });
    const stageWrap = el('div', { class: 'party-stage-wrap' });
    const stage = el('div', { class: 'party-stage' });
    const video = el('video', { class: 'party-video', autoplay: true, playsinline: true, muted: true });
    video.style.display = 'none';
    const empty = el('div', { class: 'party-stage-empty' },
      el('div', { class: 'party-stage-empty-title', text: '还没有人共享屏幕' }),
      el('div', { class: 'party-stage-empty-sub', text: '点下方「共享屏幕」，把游戏或桌面投给大家' })
    );
    const tag = el('div', { class: 'party-stage-tag', text: '' });
    const full = el('button', { class: 'party-fullscreen', title: '全屏观看', text: '⛶', onclick: () => {
      try {
        if (document.fullscreenElement) document.exitFullscreen();
        else stage.requestFullscreen();
      } catch (_) { /* ignore */ }
    } });
    stage.appendChild(video);
    stage.appendChild(empty);
    stage.appendChild(tag);
    stage.appendChild(full);
    const thumbs = el('div', { class: 'party-thumbs' });
    stageWrap.appendChild(stage);
    stageWrap.appendChild(thumbs);

    const side = el('aside', { class: 'party-side' },
      el('div', { class: 'party-side-head' },
        el('span', { text: '房间成员' }),
        el('span', { class: 'party-count', text: String(st.members.size + 1) })
      ),
      el('div', { class: 'party-members' }),
      el('div', { class: 'party-side-tip', text: st.micOn && !st.muted ? '自由麦已开：直接说话就行' : '麦克风静音中，点下方「开麦」' })
    );
    main.appendChild(stageWrap);
    main.appendChild(side);
    room.appendChild(main);

    const controls = el('div', { class: 'party-controls' },
      el('button', { class: 'btn party-mic-btn', onclick: toggleMic }),
      el('button', { class: 'btn party-screen-btn', onclick: toggleScreen }),
      el('button', { class: 'btn ghost party-device-btn', onclick: pickMicDevice }, el('span', { text: '🎧 设备' })),
      el('div', { class: 'party-meter', title: '麦克风音量' }, el('i', { class: 'party-meter-fill' })),
      el('div', { class: 'party-status', text: st.statusText || '' }),
      el('div', { class: 'spacer' }),
      el('span', { class: 'party-signal', text: st.signal === 'open' ? '● 已连接' : '● 连接中' })
    );
    room.appendChild(controls);
    body.appendChild(room);

    st.mounted.members = side.querySelector('.party-members');
    st.mounted.count = side.querySelector('.party-count');
    st.mounted.sideTip = side.querySelector('.party-side-tip');
    st.mounted.stageVideo = video;
    st.mounted.stageEmpty = empty;
    st.mounted.stageTag = tag;
    st.mounted.thumbs = thumbs;
    st.mounted.micBtn = controls.querySelector('.party-mic-btn');
    st.mounted.screenBtn = controls.querySelector('.party-screen-btn');
    st.mounted.meter = controls.querySelector('.party-meter-fill');
    st.mounted.status = controls.querySelector('.party-status');
    st.mounted.signal = controls.querySelector('.party-signal');
    st.mounted.codeText = head.querySelector('.party-code-text');
    st.mounted.roomTitle = head.querySelector('.party-room-title');
    st.mounted.status.textContent = st.statusText || '';
    st.mounted.status.className = 'party-status' + (st.statusKind ? ' ' + st.statusKind : '');
  }

  function activeStream() {
    if (st.activeScreen === 'local' && st.localScreen) return { key: 'local', stream: st.localScreen };
    if (st.activeScreen && st.screenStreams.has(st.activeScreen)) return { key: st.activeScreen, stream: st.screenStreams.get(st.activeScreen) };
    if (st.localScreen) { st.activeScreen = 'local'; return { key: 'local', stream: st.localScreen }; }
    for (const [pid, stream] of st.screenStreams) { st.activeScreen = pid; return { key: pid, stream }; }
    st.activeScreen = '';
    return { key: '', stream: null };
  }
  function paintStage() {
    const m = st.mounted;
    if (!m || !m.stageVideo) return;
    const active = activeStream();
    const key = active.key || '';
    if (st.lastStage !== key || m.stageVideo.srcObject !== active.stream) {
      st.lastStage = key;
      if (active.stream) {
        try { m.stageVideo.srcObject = active.stream; m.stageVideo.play().catch(() => { }); } catch (_) { /* ignore */ }
      } else {
        try { m.stageVideo.srcObject = null; } catch (_) { /* ignore */ }
      }
    }
    m.stageVideo.style.display = active.stream ? 'block' : 'none';
    m.stageEmpty.style.display = active.stream ? 'none' : '';
    m.stageTag.textContent = active.stream ? (key === 'local' ? '我的屏幕' : nameOf(key) + ' 的屏幕') : '';
    m.stageTag.style.display = active.stream ? '' : 'none';
  }
  function paintThumbs() {
    const m = st.mounted;
    if (!m || !m.thumbs) return;
    const items = [];
    if (st.localScreen) items.push({ key: 'local', name: '我的屏幕', stream: st.localScreen });
    for (const [pid, stream] of st.screenStreams) items.push({ key: pid, name: nameOf(pid), stream });
    const sig = items.map((i) => i.key).join('|');
    if (sig === st.lastThumbs) return;
    st.lastThumbs = sig;
    m.thumbs.innerHTML = '';
    m.thumbs.style.display = items.length > 1 ? 'flex' : 'none';
    for (const item of items) {
      const btn = el('button', { class: 'party-thumb' + (st.activeScreen === item.key ? ' active' : ''), onclick: () => { st.activeScreen = item.key; st.lastThumbs = ''; refreshUI(); } });
      const v = el('video', { autoplay: true, playsinline: true, muted: true });
      try { v.srcObject = item.stream; v.play().catch(() => { }); } catch (_) { /* ignore */ }
      btn.appendChild(v);
      btn.appendChild(el('span', { class: 'party-thumb-name', text: item.name }));
      m.thumbs.appendChild(btn);
    }
  }
  function micLabel() {
    if (!st.localStream) return '🎙 开麦';
    if (st.muted) return '🔇 已静音';
    return '🎙 自由麦';
  }
  function paintMembers() {
    const m = st.mounted;
    if (!m || !m.members) return;
    const rows = [];
    rows.push({ id: st.peerId, self: true, name: st.name || '我', skin: localSkin(), mic: !!(st.micOn && !st.muted), speaking: !!st.selfSpeaking, screen: !!st.screenOn, host: st.mode === 'host' });
    for (const [id, mem] of st.members) {
      rows.push({ id, self: false, name: mem.name || '成员', skin: mem.skin || '', mic: !!mem.mic, speaking: !!mem.speaking, screen: !!mem.screen, host: !!mem.host });
    }
    rows.sort((a, b) => {
      if (a.host !== b.host) return a.host ? -1 : 1;
      if (a.self !== b.self) return a.self ? -1 : 1;
      return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
    });
    const alive = new Set(rows.map((r) => r.id));
    for (const [id, node] of [...st.rowNodes]) {
      if (!alive.has(id)) { node.remove(); st.rowNodes.delete(id); }
    }
    for (const r of rows) {
      let node = st.rowNodes.get(r.id);
      if (!node) {
        node = el('div', { class: 'party-member', 'data-peer': r.id, onclick: () => {
          const target = st.members.get(r.id);
          if (r.self) { if (st.localScreen) { st.activeScreen = 'local'; refreshUI(); } return; }
          if (target && target.screen) { st.activeScreen = r.id; refreshUI(); }
        } });
        node.dataset.avatar = r.name + '|' + skinSig(r.skin);
        node.appendChild(avatarNode(r.name, r.skin));
        node.appendChild(el('span', { class: 'party-member-name', text: r.name + (r.self ? '（我）' : '') }));
        node.appendChild(el('span', { class: 'party-member-tags' }));
        if (st.mode === 'host') {
          node.appendChild(el('button', { class: 'party-kick', title: '移出房间', text: '✕', onclick: (ev) => { ev.stopPropagation(); kickMember(r.id); } }));
        }
        st.rowNodes.set(r.id, node);
      }
      const avatarKey = r.name + '|' + skinSig(r.skin);
      if (node.dataset.avatar !== avatarKey) {
        const old = node.querySelector('.party-ava');
        const next = avatarNode(r.name, r.skin);
        if (old) old.replaceWith(next);
        else node.insertBefore(next, node.firstChild);
        node.dataset.avatar = avatarKey;
      }
      const nameNode = node.querySelector('.party-member-name');
      if (nameNode) nameNode.textContent = r.name + (r.self ? '（我）' : '');
      node.classList.toggle('speaking', !!r.speaking);
      node.classList.toggle('sharing', !!r.screen);
      const tags = node.querySelector('.party-member-tags');
      if (tags) {
        tags.innerHTML = '';
        if (r.host) tags.appendChild(el('span', { class: 'party-tag host', text: '房主' }));
        if (r.mic) tags.appendChild(el('span', { class: 'party-tag mic', text: '🎙' }));
        else tags.appendChild(el('span', { class: 'party-tag muted', text: '🔇' }));
        if (r.screen) tags.appendChild(el('span', { class: 'party-tag screen', text: '🖥' }));
      }
      const kick = node.querySelector('.party-kick');
      if (kick) kick.style.display = r.self ? 'none' : '';
      m.members.appendChild(node);
    }
    if (m.count) m.count.textContent = String(rows.length);
    if (m.sideTip) m.sideTip.textContent = st.micOn && !st.muted ? '自由麦已开：直接说话就行' : '麦克风静音中，点下方「开麦」';
    if (m.headChip) { m.headChip.textContent = rows.length + ' 人在房间'; m.headChip.className = 'chip ok'; }
  }
  function updateMeter() {
    const m = st.mounted;
    if (!m || !m.meter) return;
    const level = st.muted ? 0 : Math.min(1, st.meter * 5.5);
    m.meter.style.width = Math.round(level * 100) + '%';
    m.meter.parentNode.classList.toggle('live', level > 0.12);
  }
  function refreshUI() {
    const m = st.mounted;
    if (!m || !m.body || !m.body.isConnected) return;
    if (m.status) {
      m.status.textContent = st.statusText || '';
      m.status.className = 'party-status' + (st.statusKind ? ' ' + st.statusKind : '');
    }
    if (m.codeText) m.codeText.textContent = fmtCode(st.code);
    if (m.roomTitle) m.roomTitle.textContent = st.roomName || '开黑房';
    if (m.headHint) m.headHint.textContent = st.code ? fmtCode(st.code) : '语音和共享屏幕都在这里';
    if (m.micBtn) {
      m.micBtn.textContent = micLabel();
      m.micBtn.classList.toggle('on', !!st.localStream && !st.muted);
      m.micBtn.classList.toggle('muted', !!st.localStream && st.muted);
    }
    if (m.screenBtn) {
      m.screenBtn.textContent = st.screenOn ? '⏹ 停止共享' : '🖥 共享屏幕';
      m.screenBtn.classList.toggle('on', st.screenOn);
    }
    if (m.signal) {
      const open = st.signal === 'open';
      m.signal.textContent = open ? '● 房间已连接' : (st.signal === 'error' ? '● 重连中' : '● 连接中');
      m.signal.className = 'party-signal ' + (open ? 'ok' : (st.signal === 'error' ? 'err' : ''));
    }
    paintMembers();
    paintStage();
    paintThumbs();
    updateMeter();
  }

  function doJoin(value) {
    const code = cleanCode(value);
    if (code.length !== 6) { setStatus('请输入 6 位数字房间号', 'err'); return; }
    joinRoom(code).catch((e) => setStatus(e.message, 'err'));
  }
  function openCreateModal() {
    let lastRoom = '';
    try { lastRoom = localStorage.getItem('pistil.party.roomName') || ''; } catch (_) { /* ignore */ }
    const nameInput = el('input', { class: 'field', value: ACCOUNT.name || baseName(), placeholder: '你的昵称' });
    const roomInput = el('input', { class: 'field', value: lastRoom || ((ACCOUNT.name || baseName()) + ' 的开黑房'), placeholder: '房间名' });
    const maxInput = el('input', { class: 'field', type: 'number', value: '8', min: '2', max: String(MAX_ROOM) });
    let autoMic = true;
    const micSwitch = ui.switchEl(true, (v) => { autoMic = v; });
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '创建后会生成 6 位房间号，把号码发给朋友即可加入。' }),
      el('div', { class: 'tiny faint', text: '昵称' }), nameInput,
      el('div', { class: 'tiny faint', text: '房间名' }), roomInput,
      el('div', { class: 'row', style: { gap: '8px' } },
        el('div', { style: { flex: '1' } }, el('div', { class: 'tiny faint', text: '人数上限' }), maxInput),
        el('div', { style: { flex: '1' } }, el('div', { class: 'tiny faint', text: '进房自动开麦（自由麦）' }), micSwitch)
      ),
      el('div', { class: 'party-modal-note', text: '没麦克风也能进房，可以只用共享屏幕；麦克风随时可静音。' })
    );
    ui.modal({
      title: '创建开黑房',
      body,
      width: 460,
      actions: [
        { label: '取消' },
        { label: '创建', kind: 'primary', onClick: async () => {
          const nickname = nameInput.value.trim();
          if (!nickname) { ui.toast('请填写昵称', 'warn'); return false; }
          try {
            await createRoom({ name: nickname, roomName: roomInput.value.trim(), max: Number(maxInput.value) || 8, mic: autoMic });
            ui.toast('开黑房已创建：' + fmtCode(st.code), 'ok', 4000);
          } catch (err) { ui.toast(err.message, 'error', 5000); return false; }
        } }
      ]
    });
  }

  /* ---------------- 对外接口 ---------------- */
  function onChange(fn) {
    if (typeof fn !== 'function') return () => { };
    st.changed.add(fn);
    return () => st.changed.delete(fn);
  }
  function snapshot() {
    const links = [];
    for (const [pid, rec] of st.links) {
      for (const kind of ['audio', 'screen']) {
        if (!rec[kind]) continue;
        const link = rec[kind];
        links.push({
          peer: pid, kind, state: link.pc.connectionState,
          remoteTracks: (() => { try { return link.pc.getReceivers().filter((r) => r.track).length; } catch (_) { return 0; } })()
        });
      }
    }
    return {
      code: st.code, mode: st.mode, name: st.name, roomName: st.roomName, max: st.max,
      signal: st.signal, micOn: st.micOn, muted: st.muted, hasStream: !!st.localStream,
      screenOn: st.screenOn, activeScreen: st.activeScreen,
      selfSpeaking: st.selfSpeaking,
      members: [...st.members.values()].map((m) => ({ id: m.id, name: m.name, mic: m.mic, screen: m.screen, speaking: !!m.speaking, host: !!m.host })),
      links
    };
  }
  function isActive() { return !!st.code; }
  function summary() {
    if (!st.code) return '';
    return (st.members.size + 1) + ' 人 · ' + fmtCode(st.code);
  }

  O.party = {
    buildCard,
    createRoom,
    joinRoom,
    leaveRoom,
    toggleMic,
    toggleScreen,
    pickMicDevice,
    isActive,
    summary,
    snapshot,
    onChange,
    /* 测试/自动化钩子：直接用一条已有视频流共享（跳过系统选择器） */
    __test: {
      shareStream(stream) { startScreenWithStream(stream); },
      stopShare() { stopScreen(); },
      state: snapshot,
      render() { if (st.mounted) renderView(); }
    }
  };

  window.addEventListener('beforeunload', () => {
    if (!st.code) return;
    try { send({ type: 'leave' }); } catch (_) { /* ignore */ }
  });
  document.addEventListener('click', () => { ensureAudioCtx(); }, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scheduleUI();
  });
})();
