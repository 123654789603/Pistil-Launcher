'use strict';
/* 花蕊音乐：滚轮切歌 · 左侧漂浮专辑卡 · 顶部推荐/排行榜/每日推荐/我的歌单/一起听 · 右侧歌词 */
const { ipcRenderer } = require('electron');

const $ = (id) => document.getElementById(id);
const audio = new Audio();
let actx = null, analyser = null, freqData = null, smooth = null, lastBass = 0, sourceNode = null, lastBeatAt = 0;
let lastVocal = 0, lastEnergy = 0;
const WALLS = ['mc-net-01.jpg', 'mc-net-05.jpg', 'mc-net-08.jpg', 'mc-net-12.jpg', 'mc-net-18.jpg', 'mc-net-22.jpg', 'mc-net-24.jpg', 'mc-net-30.jpg', 'mc-daylight.jpg', 'mc-night.jpg'];
const wallFallback = (id) => '../assets/wallpapers/mc/' + WALLS[hash(id) % WALLS.length];
const has = (id) => !!document.getElementById(id);

function hash(s) { let h = 0; for (const c of String(s || '')) h = (h * 31 + c.charCodeAt(0)) % 99991; return h; }
const fmt = (s) => { if (!isFinite(s) || s < 0) s = 0; return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
function mediaDuration() {
  const d = audio.duration;
  if (isFinite(d) && d > 0) return d;
  const t = songs[idx];
  if (t && isFinite(t.duration) && t.duration > 0) return t.duration;
  return 0;
}

let cfg = { music: { volume: 55, favorites: [], history: [] } };
let songs = [];
let idx = -1;
let activeCardIdx = -1;
let cardsReady = false;
const CARD_CHUNK = 120;
let cardRendered = 0;
let libraryList = [];
let libraryQuery = '';
let foliaLayoutKey = '';
let foliaItems = [];
let foliaLastActive = -1;
let foliaResizeTimer = 0;
let foliaProgressActive = -1;
let foliaProgressCutoff = -1;
let foliaSyncRaf = 0;
let foliaSyncOn = false;
const FUME_FONT_STACK = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif';
let fumeCanvas = null;
let fumeCtx = null;
let fumeDpr = 1;
let fumeLayoutKey = '';
let fumeBlocks = [];
const fumeByLine = new Map();
const fumeCam = { x: 0, y: 0, scale: 1, ready: false };
let fumeRaf = 0;
let fumeLastTs = 0;
let fumeLastDraw = 0;
let fumePopState = null;
let fumeParticles = null;
let fumeBokeh = null;
let fumeMeteors = [];
let fumeLastMeteor = 0;
let fumeBeatRings = [];
let fumeLastRing = 0;
let fumeLastParticleTs = 0;
let fumeLastBurst = 0;
let fumeCharRate = 4.8;
let fumeRipples = [];
let fumeGhosts = [];
let fumeOnsets = [];
let fumeVocalPrev = 0;
let fumeVocalAvg = 0;
let fumeLastOnsetAt = -1;
let fumeVocalBins = null;
let fumeVocalPrevBins = null;
let fumeVocalFlux = 0;
let fumeSpectrum = null;
let fumeHistory = [];
const FUME_VIZ_META = {
  terrain: { name: '音浪地形', short: '地形', desc: '频谱山峰向远处延伸' },
  tunnel: { name: '音浪隧道', short: '隧道', desc: '穿越一圈圈频谱光环' },
  city: { name: '频谱城市', short: '城市', desc: '3D 频谱天际线' },
  orbit: { name: '音频星球', short: '星球', desc: '环绕星球的音频光环' },
  ribbon: { name: '音浪银河', short: '银河', desc: '多层 3D 音浪丝带' },
  vortex: { name: '音频漩涡', short: '漩涡', desc: '粒子随低音旋转爆发' },
};
let fumeVizMode = 'terrain';
let fumeVizChangedAt = 0;
let fumeVortex = null;
const FUME_STYLES = {
  gold: { name: '浮名金', sung: '#ffe4ac', unsung: 'rgba(255,220,150,.58)', side: [151, 99, 43], glow: 'rgba(255,230,170,.9)', stroke: 'rgba(255,238,195,.16)', chromaA: 'rgba(255,78,122,.10)', chromaB: 'rgba(74,220,255,.10)', accent: '#f3d49a', soft: 'rgba(243,212,154,.45)' },
  cyber: { name: '赛博青', sung: '#a7fbff', unsung: 'rgba(150,242,255,.56)', side: [27, 92, 118], glow: 'rgba(154,246,255,.92)', stroke: 'rgba(205,250,255,.2)', chromaA: 'rgba(255,90,180,.10)', chromaB: 'rgba(80,255,220,.10)', accent: '#7ae7ff', soft: 'rgba(122,231,255,.45)' },
  sunset: { name: '赤霞', sung: '#ffd2a3', unsung: 'rgba(255,172,140,.56)', side: [126, 51, 27], glow: 'rgba(255,174,122,.9)', stroke: 'rgba(255,220,190,.18)', chromaA: 'rgba(255,70,90,.10)', chromaB: 'rgba(255,190,80,.10)', accent: '#ff9a7a', soft: 'rgba(255,154,122,.45)' },
  violet: { name: '极光紫', sung: '#e9d8ff', unsung: 'rgba(214,184,255,.56)', side: [76, 47, 118], glow: 'rgba(216,184,255,.9)', stroke: 'rgba(238,220,255,.18)', chromaA: 'rgba(255,80,220,.09)', chromaB: 'rgba(90,190,255,.09)', accent: '#caa7ff', soft: 'rgba(202,167,255,.45)' },
  moon: { name: '月白', sung: '#edf4ff', unsung: 'rgba(212,228,255,.55)', side: [54, 73, 102], glow: 'rgba(222,236,255,.9)', stroke: 'rgba(235,245,255,.18)', chromaA: 'rgba(120,170,255,.08)', chromaB: 'rgba(220,240,255,.08)', accent: '#dfe9ff', soft: 'rgba(223,233,255,.45)' },
};
let fumeStyle = 'gold';
const FUME_MOODS = {
  warm: {
    label: 'WARM', name: '温暖', sung: '#ffe0bd', unsung: 'rgba(255,202,160,.55)', side: [142, 72, 30],
    glow: 'rgba(255,186,128,.9)', stroke: 'rgba(255,230,205,.18)',
    chromaA: 'rgba(255,96,70,.10)', chromaB: 'rgba(255,216,110,.10)',
    accent: '#ffb37a', soft: 'rgba(255,179,122,.45)',
    particle: ['255,190,140', '255,222,176', '255,150,120']
  },
  sad: {
    label: 'MELANCHOLY', name: '忧郁', sung: '#c9e2ff', unsung: 'rgba(174,204,244,.52)', side: [32, 60, 106],
    glow: 'rgba(150,196,255,.9)', stroke: 'rgba(214,232,255,.18)',
    chromaA: 'rgba(96,140,255,.10)', chromaB: 'rgba(140,230,255,.10)',
    accent: '#8fb8ff', soft: 'rgba(143,184,255,.45)',
    particle: ['150,190,255', '190,220,255', '120,160,230']
  },
  energy: {
    label: 'ENERGY', name: '燃', sung: '#ffe0c2', unsung: 'rgba(255,160,120,.56)', side: [136, 42, 20],
    glow: 'rgba(255,126,82,.92)', stroke: 'rgba(255,220,190,.2)',
    chromaA: 'rgba(255,50,50,.12)', chromaB: 'rgba(255,190,60,.12)',
    accent: '#ff855c', soft: 'rgba(255,133,92,.46)',
    particle: ['255,130,90', '255,200,100', '255,90,70']
  },
  calm: {
    label: 'CALM', name: '静谧', sung: '#d8f6ff', unsung: 'rgba(176,226,238,.52)', side: [28, 74, 88],
    glow: 'rgba(150,236,255,.9)', stroke: 'rgba(214,246,255,.18)',
    chromaA: 'rgba(70,210,255,.10)', chromaB: 'rgba(140,255,235,.10)',
    accent: '#8fe7ff', soft: 'rgba(143,231,255,.44)',
    particle: ['150,228,255', '205,246,255', '110,190,230']
  },
  dark: {
    label: 'DARK', name: '暗涌', sung: '#d8c4ff', unsung: 'rgba(168,142,210,.5)', side: [50, 30, 76],
    glow: 'rgba(170,120,255,.9)', stroke: 'rgba(226,206,255,.16)',
    chromaA: 'rgba(150,60,255,.12)', chromaB: 'rgba(255,70,170,.10)',
    accent: '#b68cff', soft: 'rgba(182,140,255,.44)',
    particle: ['170,130,255', '120,90,190', '210,170,255']
  },
  dream: {
    label: 'DREAM', name: '幻梦', sung: '#ffd8f3', unsung: 'rgba(232,184,222,.54)', side: [84, 40, 82],
    glow: 'rgba(255,150,220,.9)', stroke: 'rgba(255,224,244,.18)',
    chromaA: 'rgba(255,90,200,.10)', chromaB: 'rgba(120,190,255,.10)',
    accent: '#f3a8d8', soft: 'rgba(243,168,216,.45)',
    particle: ['245,170,220', '190,170,255', '255,220,240']
  }
};
const FUME_MOOD_WORDS = {
  warm: /温暖|阳光|夏|甜|爱|心动|拥抱|微笑|暖|sun|warm|love|smile|summer/i,
  sad: /泪|哭|离开|别|孤独|遗憾|错过|失去|痛|雨|夜|blue|sad|lonely|tears|miss|rain/i,
  energy: /燃|火|冲|狂|雷|爆|跳|奔跑|战斗|摇滚|rock|fire|energy|fight|run|thunder/i,
  calm: /静|海|风|月|梦|呼吸|慢|温柔|睡|calm|ocean|moon|slow|breathe|sleep/i,
  dark: /暗|黑|深渊|血|影|夜|沉|寂|shadow|dark|black|void/i,
  dream: /星|云|幻|极光|光年|银河|仙境|dream|star|cloud|aurora|galaxy/i
};
let fumeMood = 'calm';
let fumeMoodAt = 0;
let fumePalette = null;
let fumePaletteKey = '';
let fumeLyricAnim = '';
let fumeFontAnim = 'static';
const FUME_ENTRANCES = [
  'fade', 'rise', 'drop', 'left', 'right', 'zoom', 'blur', 'spin',
  'flip', 'bounce', 'sway', 'glitch', 'drift', 'pulse',
];
function fumeEntranceFor(idx, text) {
  let h = (idx + 1) * 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return FUME_ENTRANCES[Math.abs(h) % FUME_ENTRANCES.length];
}
function fumeSpatialFor(idx, text) {
  let h = (idx + 7) * 2654435761;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 2246822519);
  }
  h >>>= 0;
  const near = ((h >>> 16) & 1023) / 1023;
  return {
    x: 0.34 + ((h & 1023) / 1023) * 0.32,
    y: 0.36 + (((h >>> 10) & 1023) / 1023) * 0.20,
    scale: 0.74 + near * 0.46,
    alpha: 0.58 + near * 0.42,
    blur: near < 0.36 ? (0.36 - near) * 7.5 : 0,
    near,
  };
}
const FUME_FONT_ANIMS = [
  { id: 'static', label: '静止', move: 'none' },
  { id: 'breathe', label: '呼吸', move: 'pulse', scale: 0.035, speed: 1.1 },
  { id: 'float', label: '浮动', move: 'float', amp: 2.6, speed: 1 },
  { id: 'wave', label: '波浪', move: 'wave', amp: 3.4, speed: 1.4 },
  { id: 'bounce', label: '弹跳', move: 'bounce', amp: 2.8, speed: 2.2 },
  { id: 'sway', label: '摇摆', move: 'swing', amp: 0.07, speed: 1.3 },
  { id: 'spin', label: '旋转', move: 'spin', speed: 0.9 },
  { id: 'type', label: '打字机', reveal: 'type' },
  { id: 'pulse', label: '脉冲', move: 'pulse', scale: 0.06, speed: 1.8 },
  { id: 'stair', label: '阶梯', move: 'stair', amp: 2 },
  { id: 'drift', label: '漂移', move: 'drift', amp: 2.4, speed: 0.8 },
  { id: 'shake', label: '抖动', move: 'shake', amp: 2, speed: 10 },
  { id: 'sweep', label: '扫光', glow: 'sweep' },
  { id: 'neon', label: '霓虹', glow: 'neon' },
  { id: 'dissolve', label: '溶解', reveal: 'dissolve' },
  { id: 'echo', label: '重影', glow: 'echo' },
  { id: 'rain', label: '雨落', move: 'rain', amp: 4 },
  { id: 'wind', label: '风吹', move: 'wind', amp: 3.2 },
  { id: 'heartbeat', label: '心跳', move: 'pulse', scale: 0.1, speed: 2.2 },
  { id: 'orbit', label: '环绕', move: 'orbit', amp: 3 },
  { id: 'flip', label: '翻转', move: 'flip', speed: 1.4 },
  { id: 'glitch', label: '故障', move: 'glitch', amp: 3.5, speed: 12 },
  { id: 'rise', label: '上升', move: 'rise', amp: 8 },
  { id: 'fall', label: '下沉', move: 'fall', amp: 8 },
];
const FUME_FONT_SPEC = Object.fromEntries(FUME_FONT_ANIMS.map((s) => [s.id, Object.assign({ ghost: 0, ghostAlpha: 0.14, blur: 0, alpha: 1, color: 'base', glow: 'soft' }, s)]));
const LYRIC_STYLE_DEFAULTS = { move: 'none', amp: 0, speed: 0, phase: 0, glow: 'soft', reveal: 'none', color: 'base', scale: 0, alpha: 1, glyph: '', scene: '', tilt: 0, ghost: 0, ghostAlpha: 0.14, blur: 0 };
function LS(id, label, cat, opt) { return Object.assign({ id, label, cat }, LYRIC_STYLE_DEFAULTS, opt || {}); }
const FUME_LYRIC_STYLES = [
  LS('sonnet', '商籁', 'Folia', { reveal: 'type', color: 'mono', glyph: 'quote', scene: 'paper', tilt: -0.055, ghost: 2, ghostAlpha: 0.18 }),
  LS('condense', '凝彩', 'Folia', { reveal: 'dissolve', color: 'rainbow', glow: 'aurora', glyph: 'dots', scene: 'paperRing', tilt: -0.06, ghost: 1, ghostAlpha: 0.2 }),
  LS('paintlight', '绘光', 'Folia', { move: 'flow', amp: 2.2, speed: 0.8, glow: 'sweep', color: 'fire', glyph: 'streak', scene: 'trail', tilt: -0.02 }),
  LS('firework', '花火', 'Folia', { glow: 'star', glyph: 'spark', scene: 'firework', tilt: -0.085 }),
  LS('town', '町景', 'Folia', { move: 'flicker', amp: 1.6, speed: 6, glow: 'neon', color: 'cyber', glyph: 'window', scene: 'window', tilt: -0.015 }),
  LS('fogletter', '雾笺', 'Folia', { reveal: 'dissolve', glow: 'frost', color: 'frost', glyph: 'fog', scene: 'paper', tilt: -0.05, blur: 1.6 }),
  LS('metaphor', '隐喻', 'Folia', { move: 'drift', amp: 2.2, speed: 0.7, glow: 'echo', glyph: 'overlap', scene: 'echo', tilt: 0.02, ghost: 3, ghostAlpha: 0.2 }),
  LS('flowlight', '流光', 'Folia', { move: 'flow', amp: 3, speed: 1.2, glow: 'sweep', color: 'rainbow', glyph: 'line', scene: 'ring' }),
  LS('heartimage', '心象', 'Folia', { move: 'pulse', scale: 0.08, speed: 1.6, glow: 'outer', glyph: 'heart', scene: 'heart' }),
  LS('cloudstair', '云阶', 'Folia', { move: 'stair', amp: 2, reveal: 'stagger', glyph: 'steps', scene: 'stairs', tilt: -0.02 }),
  LS('floatname', '浮名', 'Folia', { move: 'float', amp: 2.2, speed: 0.8, glyph: 'dash', scene: 'float' }),
  LS('confess', '倾述', 'Folia', { reveal: 'type', glyph: 'speech', scene: 'speech' }),
  LS('loop', '回环', 'Folia', { move: 'orbit', amp: 2.5, speed: 1.1, glyph: 'loop', scene: 'ring' }),
  LS('monet', '莫奈', 'Folia', { move: 'wave', amp: 4, speed: 0.5, glow: 'aurora', color: 'rainbow', glyph: 'wave', scene: 'paint', tilt: -0.03, ghost: 2, ghostAlpha: 0.12, blur: 0.6 }),
];
const FUME_LYRIC_ANIMS = Object.fromEntries(FUME_LYRIC_STYLES.map((s) => [s.id, s.label]));
const FUME_LYRIC_SPEC = Object.fromEntries(FUME_LYRIC_STYLES.map((s) => [s.id, s]));
const FUME_LYRIC_CATS = ['全部', 'Folia'];
let fumeLyricCat = '全部';

let playing = false;
let favs = [];
let lyrics = [];
let lastWheel = 0;
let playToken = 0;
let shortSkips = 0;
let skipTimer = 0;
let playStartedAt = 0;
let tab = 'recommend';
let banner = null; // records per tab

const sendNowLine = (line) => {
  try {
    const cur = songs[idx] || {};
    ipcRenderer.send('music:lyric-line', { line: line || '', title: cur.name || '', artist: cur.artist || '' });
  } catch (_) { }
};
const coverOf = (t) => (t && t.coverUrl) ? t.coverUrl : wallFallback(t ? t.id : 'x');
const saveMusic = (part) => { cfg.music = Object.assign({}, cfg.music, part); ipcRenderer.invoke('config:patch', { settings: { music: cfg.music } }).catch(() => { }); };
const isFav = (t) => !!t && favs.some((x) => (typeof x === 'string' ? x === t.id : x.id === t.id));

/* ---------------- 星轨背景 ---------------- */
const cv = $('orbit');
const ctx = cv.getContext('2d');
let W = 0, H = 0, dpr = 1, stars = [], shards = [], cubes = [], ribbons = [], lastDrawAt = 0;
function fit() {
  dpr = Math.min(1.5, window.devicePixelRatio || 1);
  W = innerWidth; H = innerHeight;
  cv.width = Math.floor(W * dpr); cv.height = Math.floor(H * dpr);
  cv.style.width = W + 'px'; cv.style.height = H + 'px';
  stars = Array.from({ length: 170 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: 0.4 + Math.random() * 1.4, a: 0.12 + Math.random() * 0.5, tw: Math.random() * 6.28, vx: (Math.random() - 0.5) * 0.04, vy: (Math.random() - 0.5) * 0.04 }));
  shards = Array.from({ length: 20 }, () => ({ ang: Math.random() * 6.28, rad: 0.24 + Math.random() * 0.5, sp: 0.05 + Math.random() * 0.13, size: 3 + Math.random() * 6, a: 0.14 + Math.random() * 0.4, rot: Math.random() * 6.28, rs: (Math.random() - 0.5) * 0.5 }));
  cubes = Array.from({ length: 8 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: 9 + Math.random() * 16, rot: Math.random() * 6.28, sp: (Math.random() - 0.5) * 0.22, vy: -0.05 - Math.random() * 0.1, a: 0.05 + Math.random() * 0.09 }));
  ribbons = [
    { y: H * 0.32, amp: H * 0.055, len: W * 0.0022, speed: 0.25, color: '243, 212, 154', alpha: 0.14 },
    { y: H * 0.62, amp: H * 0.045, len: W * 0.0017, speed: -0.2, color: '143, 230, 196', alpha: 0.09 }
  ];
  try { lyricOnResize(); } catch (_) { }
}
window.addEventListener('resize', fit);
window.addEventListener('resize', () => {
  clearTimeout(foliaResizeTimer);
  foliaResizeTimer = setTimeout(() => {
    if (!lyricReady) return;
    foliaLayoutKey = '';
    fumeLayoutKey = '';
    fumeCam.ready = false;
    try { foliaRender(); } catch (_) { /* ignore */ }
  }, 240);
});
function draw(now) {
  requestAnimationFrame(draw);
  if (document.body.classList.contains('folia-mode')) return;
  // 背景动画限到 30fps：切歌/切歌词时不再和主线程抢帧
  if (typeof now !== 'number') now = performance.now();
  if (now - lastDrawAt < 33) return;
  lastDrawAt = now;
  if (document.hidden) return;
  const t = now / 1000, w = cv.width, h = cv.height;
  const cx = w * 0.42, cy = h * 0.48;
  const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.85);
  bg.addColorStop(0, '#14120d'); bg.addColorStop(0.42, '#0a0b0f'); bg.addColorStop(1, '#05060a');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  for (const rb of ribbons) {
    const g = ctx.createLinearGradient(0, rb.y - rb.amp * 2, 0, rb.y + rb.amp * 2);
    g.addColorStop(0, 'rgba(' + rb.color + ',0)'); g.addColorStop(0.5, 'rgba(' + rb.color + ',' + rb.alpha + ')'); g.addColorStop(1, 'rgba(' + rb.color + ',0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    for (let x = 0; x <= W; x += 8) { const y = rb.y + Math.sin(x * rb.len + t * rb.speed) * rb.amp; ctx.lineTo(x * dpr, y * dpr); }
    for (let x = W; x >= 0; x -= 8) { const y = rb.y + Math.sin(x * rb.len + t * rb.speed) * rb.amp + 24; ctx.lineTo(x * dpr, y * dpr); }
    ctx.closePath(); ctx.fill();
  }
  for (const s of stars) {
    s.x += s.vx; s.y += s.vy;
    if (s.x < 0) s.x = W; else if (s.x > W) s.x = 0;
    if (s.y < 0) s.y = H; else if (s.y > H) s.y = 0;
    const tw = 0.55 + 0.45 * Math.sin(t * 1.5 + s.tw);
    ctx.beginPath(); ctx.fillStyle = 'rgba(250,244,226,' + (s.a * tw).toFixed(3) + ')';
    ctx.arc(s.x * dpr, s.y * dpr, s.r * dpr, 0, 6.283); ctx.fill();
  }
  // 中央六边形装饰已移除，保留星轨/光带背景

  // 律动光环（随低音扩散）
  if (lastBass > 0.02) {
    for (let k = 0; k < 2; k++) {
      const rr = Math.min(w, h) * (0.13 + lastBass * (0.16 + k * 0.1)) * dpr;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(243,212,154,' + (lastBass * (0.5 - k * 0.18)).toFixed(3) + ')';
      ctx.lineWidth = (2 - k * 0.6) * dpr;
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // 泛光（bloom）
  if (lastBass > 0.02) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 0; k < 2; k++) {
      const rr = Math.min(w, h) * (0.16 + k * 0.05) * (1 + lastBass * 0.25);
      const g = ctx.createRadialGradient(cx, cy, rr * 0.25, cx, cy, rr * 1.6);
      g.addColorStop(0, 'rgba(255,225,170,' + (lastBass * (0.16 - k * 0.05)).toFixed(3) + ')');
      g.addColorStop(1, 'rgba(255,180,90,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(cx, cy, rr * 1.6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  for (const s of shards) {
    s.ang += s.sp * 0.02; s.rot += s.rs * 0.01;
    const rr = Math.min(w, h) * 0.3 * (1 + s.rad * 0.7);
    const x = cx + Math.cos(s.ang) * rr, y = cy + Math.sin(s.ang) * rr * 0.55;
    ctx.save(); ctx.translate(x, y); ctx.rotate(s.rot);
    ctx.strokeStyle = 'rgba(243,212,154,' + (s.a * (0.7 + lastBass * 0.8)).toFixed(3) + ')'; ctx.lineWidth = (1.2 + lastBass * 1.4) * dpr;
    const z = s.size * dpr;
    ctx.beginPath(); ctx.moveTo(0, -z); ctx.lineTo(z * 0.7, 0); ctx.lineTo(0, z); ctx.lineTo(-z * 0.7, 0); ctx.closePath(); ctx.stroke();
    ctx.restore();
  }
  for (const c of cubes) {
    c.y += c.vy; c.rot += c.sp * (1 + lastBass * 2.5) * 0.01;
    if (c.y < -40) { c.y = H + 40; c.x = Math.random() * W; }
    const s = c.s * dpr * (1 + lastBass * 0.45);
    ctx.save(); ctx.translate(c.x * dpr, c.y * dpr); ctx.rotate(c.rot);
    ctx.strokeStyle = 'rgba(243,212,154,' + (c.a * (0.6 + lastBass * 1.2)).toFixed(3) + ')'; ctx.lineWidth = (1 + lastBass * 1.6);
    ctx.beginPath();
    ctx.moveTo(-s * 0.5, -s * 0.28); ctx.lineTo(0, -s * 0.5); ctx.lineTo(s * 0.5, -s * 0.28);
    ctx.lineTo(s * 0.5, s * 0.28); ctx.lineTo(0, s * 0.5); ctx.lineTo(-s * 0.5, s * 0.28); ctx.closePath();
    ctx.moveTo(-s * 0.5, -s * 0.28); ctx.lineTo(0, -s * 0.06); ctx.lineTo(s * 0.5, -s * 0.28);
    ctx.moveTo(0, -s * 0.06); ctx.lineTo(0, s * 0.5);
    ctx.stroke(); ctx.restore();
  }
}

/* ---------------- 歌单 ---------------- */
async function loadSongs() {
  let builtin = [];
  try { const r = await ipcRenderer.invoke('music:builtin'); builtin = (r && r.items) || []; } catch (_) { builtin = []; }
  let dsdiss = [];
  try { const rd = await ipcRenderer.invoke('music:dsdiss'); dsdiss = (rd && rd.items) || []; } catch (_) { dsdiss = []; }
  let local = [];
  try {
    const r2 = await ipcRenderer.invoke('sys:musicList');
    local = ((r2 && r2.items) || []).map((x) => ({ id: x.id, name: x.name, artist: '本地曲库', duration: 0, url: x.url, coverUrl: '', file: x.file, local: true }));
  } catch (_) { local = []; }
  let netease = [];
  try {
    const rn = await ipcRenderer.invoke('music:neteaseHot');
    netease = (rn && rn.items) || [];
  } catch (_) { netease = []; }
  const normText = (s) => String(s || '').toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/（[^）]*）|【[^】]*】/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  // 曲库按「歌名」唯一：同名只留一条（优先本地完整音频，其次网易云），保证列表里不出现重复歌名
  const seenNames = new Set();
  const seenIds = new Set();
  const deduped = [];
  for (const src of [dsdiss, local, netease, builtin]) {
    for (const s of src) {
      const n = normText(s.name);
      if (!n) continue;
      const idk = s.netease ? 'netease:' + s.neteaseId : (s.file ? 'file:' + String(s.file).toLowerCase() : '');
      if (idk && seenIds.has(idk)) continue;
      if (seenNames.has(n)) continue;
      seenNames.add(n);
      if (idk) seenIds.add(idk);
      deduped.push(s);
    }
  }
  songs = deduped;
}
/* ---------------- 音乐台个性化 / 动态壁纸 ---------------- */
let mpItems = [];
let mpShown = 24;
let mpLoaded = false;
let mpCurrent = null;
let mWpApplied = false;
let mWpFocusPaused = false;
function setMWpPaused(paused) {
  const v = $('mWp');
  if (!v || !mWpApplied) return;
  if (paused) { mWpFocusPaused = true; try { v.pause(); } catch (_) { } }
  else if (mWpFocusPaused) { mWpFocusPaused = false; try { v.play().catch(() => { }); } catch (_) { } }
}
window.addEventListener('blur', () => setMWpPaused(true));
window.addEventListener('focus', () => setMWpPaused(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) setMWpPaused(true); else if (document.hasFocus()) setMWpPaused(false); });
let musicVizFade = 1;
let musicVizTarget = 1;
function applyMusicWp(item) {
  const v = $('mWp');
  if (!v) return;
  musicVizTarget = item && item.video ? 0 : 1;
  if (!item || !item.video) {
    mWpApplied = false;
    mWpFocusPaused = false;
    try { v.pause(); } catch (_) { }
    v.removeAttribute('src');
    try { v.load(); } catch (_) { }
    document.body.classList.remove('has-mwp');
    return;
  }
  mWpApplied = true;
  v.src = item.video;
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  document.body.classList.add('has-mwp');
  const p = v.play();
  if (p && p.catch) p.catch(() => { });
}
function mpRender() {
  const grid = $('mpGrid');
  if (!grid) return;
  grid.innerHTML = '';
  if (!mpItems.length) {
    grid.appendChild((() => { const d = document.createElement('div'); d.className = 'mp-empty'; d.textContent = '没有可用的动态壁纸'; return d; })());
    return;
  }
  for (const it of mpItems.slice(0, mpShown)) {
    const card = document.createElement('div');
    card.className = 'mp-card' + (mpCurrent && String(mpCurrent.id) === String(it.id) ? ' active' : '');
    card.title = it.name + ' · ' + it.cat;
    const cover = document.createElement('div');
    cover.className = 'mc';
    const img = document.createElement('img');
    img.loading = 'lazy'; img.src = it.cover; img.alt = it.name;
    img.onerror = () => { img.style.display = 'none'; };
    cover.appendChild(img);
    const name = document.createElement('b'); name.textContent = it.name;
    const cat = document.createElement('small'); cat.textContent = it.cat;
    card.append(cover, name, cat);
    card.onclick = () => {
      mpCurrent = it;
      applyMusicWp(it);
      mpRender();
      if ($('mpStatus')) $('mpStatus').textContent = '已应用到音乐台背景：' + it.name;
      saveMusic({ background: it, backgroundEnabled: true });
    };
    grid.appendChild(card);
  }
  if ($('mpStatus')) $('mpStatus').textContent = `共 ${mpItems.length} 张 · 当前显示 ${Math.min(mpShown, mpItems.length)} 张`;
  if ($('mpMore')) $('mpMore').style.display = mpShown < mpItems.length ? '' : 'none';
}
async function mpOpen() {
  const panel = $('mpPanel');
  if (!panel) return;
  panel.classList.add('open');
  panel.style.display = 'flex';
  panel.setAttribute('aria-hidden', 'false');
  if ($('mpBtn')) $('mpBtn').classList.add('active');
  if (mpLoaded) return;
  mpLoaded = true;
  if ($('mpStatus')) $('mpStatus').textContent = '正在读取动态壁纸…';
  try {
    const r = await ipcRenderer.invoke('wallpaper:yuanqi');
    mpItems = (r && r.items) || [];
    mpRender();
  } catch (err) {
    if ($('mpStatus')) $('mpStatus').textContent = '读取失败：' + (err && err.message ? err.message : err);
  }
}
function mpClose() {
  const panel = $('mpPanel');
  if (panel) { panel.classList.remove('open'); panel.style.display = 'none'; panel.setAttribute('aria-hidden', 'true'); }
  if ($('mpBtn')) $('mpBtn').classList.remove('active');
}

function songsForTab(t) {
  if (t === 'rank') return songs.slice(0, Math.min(20, songs.length));
  if (t === 'daily') return songs.filter((s) => !s.local).concat(songs.filter((s) => s.local)).slice(0, 15);
  if (t === 'mine') {
    const seen = new Set();
    return favs.map((x) => songs.find((s) => s.id === (typeof x === 'string' ? x : x.id))).filter((s) => {
      if (!s) return false;
      const k = s.id || s.name;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  if (t === 'recent') {
    const seen = new Set();
    return (cfg.music.history || []).map((h2) => songs.find((s) => s.id === (typeof h2 === 'string' ? h2 : h2.id)) || songs.find((s) => s.name === (h2 && h2.name))).filter((s) => {
      if (!s) return false;
      const k = s.id || s.name;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }
  return songs;
}
function appendCards(count) {
  const body = $("csBody");
  if (!body || cardRendered >= libraryList.length) return;
  const end = Math.min(libraryList.length, cardRendered + (count || CARD_CHUNK));
  const frag = document.createDocumentFragment();
  for (let i = cardRendered; i < end; i++) {
    const si = libraryList[i];
    const s = songs[si];
    if (!s) continue;
    const card = document.createElement("div");
    card.className = "cCard" + (si === idx ? " active" : "");
    card.dataset.song = String(si);
    card.style.animationDelay = (-(i % 6) * 1.2) + "s";
    const cov = document.createElement("div");
    cov.className = "cov";
    cov.style.backgroundImage = 'url("' + coverOf(s) + '")';
    const n = document.createElement("div"); n.className = "n"; n.textContent = s.name;
    const a = document.createElement("div"); a.className = "a"; a.textContent = s.artist || "";
    card.appendChild(cov); card.appendChild(n); card.appendChild(a);
    card.addEventListener("click", () => playIndex(si));
    frag.appendChild(card);
  }
  body.appendChild(frag);
  cardRendered = end;
}
function renderCards() {
  const body = $("csBody");
  if (!body) return;
  const q = String(libraryQuery || "").trim().toLowerCase();
  libraryList = [];
  for (let i = 0; i < songs.length; i++) {
    const s = songs[i];
    if (!s) continue;
    if (q) {
      const hay = ((s.name || "") + " " + (s.artist || "")).toLowerCase();
      if (!hay.includes(q)) continue;
    }
    libraryList.push(i);
  }
  body.innerHTML = "";
  cardRendered = 0;
  if ($("slCount")) $("slCount").textContent = libraryList.length + " 首";
  if (!libraryList.length) {
    const empty = document.createElement("div");
    empty.className = "cs-empty";
    empty.textContent = q ? "没有找到「" + libraryQuery.trim() + "」" : "曲库为空";
    body.appendChild(empty);
    activeCardIdx = idx;
    return;
  }
  appendCards(CARD_CHUNK);
  activeCardIdx = idx;
}

function tgSetStatus(text, cls) {
  const s = document.getElementById('tgStatus');
  if (!s) return;
  s.textContent = text || '';
  s.className = 'tg-status' + (cls ? ' ' + cls : '');
}
function renderTogether() {
  const body = $('tpBody');
  body.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'tg-wrap';
  const title = document.createElement('div');
  title.className = 'tg-row';
  title.innerHTML = '<span class="tg-title">一起听</span>';
  wrap.appendChild(title);
  const desc = document.createElement('div');
  desc.className = 'tg-desc';
  desc.textContent = '一起听是独立小窗：房主放歌，成员自动同步，成员列表显示谁在听。语音通话与共享屏幕已经移到「联机 → 开黑房」。';
  wrap.appendChild(desc);
  const row = document.createElement('div');
  row.className = 'tg-row';
  const btn = document.createElement('button');
  btn.className = 'mini';
  btn.textContent = '打开一起听房间';
  btn.addEventListener('click', () => ipcRenderer.invoke('together:open').then(() => closePanel()).catch((e) => tgSetStatus('打开失败：' + e.message, 'err')));
  row.appendChild(btn);
  const partyBtn = document.createElement('button');
  partyBtn.className = 'mini';
  partyBtn.textContent = '去开黑房（语音 / 共享屏幕）';
  partyBtn.addEventListener('click', () => ipcRenderer.invoke('app:navigate', { page: 'netplay' }).then(() => closePanel()).catch((e) => tgSetStatus('跳转失败：' + e.message, 'err')));
  row.appendChild(partyBtn);
  wrap.appendChild(row);
  const st = document.createElement('div'); st.id = 'tgStatus'; st.className = 'tg-status';
  wrap.appendChild(st);
  body.appendChild(wrap);
}
function tgStatePayload() {
  const cur = songs[idx] || {};
  return { idx: idx, id: cur.id || '', name: cur.name || '', artist: cur.artist || '', cover: cur.coverUrl || cur.cover || '', cur: audio.currentTime || 0, playing: !audio.paused, at: Date.now() };
}
function pushTogetherState() {
  try { ipcRenderer.send('together:audio-state', tgStatePayload()); } catch (_) { }
}
function startHostSync() { pushTogetherState(); }
function startClientSync() { ipcRenderer.invoke('together:open').catch(() => { }); }
function tgApplyMusic(d) {
  if (!d || !d.id) return;
  let target = songs.findIndex((s) => s.id === d.id);
  if (target < 0) target = songs.findIndex((s) => s.name === d.name);
  if (target < 0) return;
  if (target !== idx) {
    playIndex(target);
    setTimeout(() => {
      const expect = (Number(d.cur) || 0) + (d.playing ? (Date.now() - (Number(d.at) || Date.now())) / 1000 : 0);
      try { audio.currentTime = Math.max(0, expect); } catch (_) { }
      if (d.playing) audio.play().catch(() => { });
    }, 350);
  } else {
    const expect = (Number(d.cur) || 0) + (d.playing ? (Date.now() - (Number(d.at) || Date.now())) / 1000 : 0);
    if (Math.abs((audio.currentTime || 0) - expect) > 2.5) { try { audio.currentTime = Math.max(0, expect); } catch (_) { } }
    if (d.playing && audio.paused) audio.play().catch(() => { });
    if (!d.playing && !audio.paused) audio.pause();
  }
}
try {
  window.addEventListener('message', (ev) => {
    try {
      const cmd = ev && ev.data && ev.data.__dshTogetherCmd;
      if (cmd && cmd.type === 'sync') tgApplyMusic(cmd.data);
    } catch (_) { }
  });
  ipcRenderer.on('together:cmd', (_e, cmd) => {
    try { if (cmd && cmd.type === 'sync') tgApplyMusic(cmd.data); } catch (_) { }
  });
  setInterval(() => { try { ipcRenderer.send('together:audio-state', tgStatePayload()); } catch (_) { } }, 1500);
} catch (_) { }
function renderTabList() {
  const body = $('tpBody');
  body.innerHTML = '';
  $('tpTitle').textContent = ({ recommend: '推荐', rank: '排行榜', daily: '每日推荐', mine: '我的歌单', recent: '最近播放' })[tab] || '推荐';
  if (tab === 'together') { renderTogether(); return; }
  const list = songsForTab(tab);
  if (!list.length) { body.innerHTML = '<div class="empty">这里还没有内容</div>'; return; }
  list.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'row' + (songs.indexOf(t) === idx ? ' active' : '');
    const cov = document.createElement('div'); cov.className = 'cov'; cov.style.backgroundImage = 'url("' + coverOf(t) + '")';
    const box2 = document.createElement('div'); box2.className = 't';
    const n = document.createElement('div'); n.className = 'n'; n.textContent = t.name;
    const a = document.createElement('div'); a.className = 'a'; a.textContent = (tab === 'rank' ? ('#' + (i + 1) + ' · ') : '') + (t.artist || '');
    box2.appendChild(n); box2.appendChild(a);
    row.appendChild(cov); row.appendChild(box2);
    if (t.duration) { const d = document.createElement('div'); d.className = 'dur'; d.textContent = fmt(t.duration); row.appendChild(d); }
    row.addEventListener('click', () => { playIndex(songs.indexOf(t)); closeTab(); });
    body.appendChild(row);
  });
}
function openTab(t) {
  tab = t;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  renderTabList();
  $('tabPanel').classList.add('show');
}
function closeTab() { $('tabPanel').classList.remove('show'); }

function ensureGraph() {
  if (actx) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    actx = new AC();
    analyser = actx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.72;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    smooth = new Float32Array(20);
    sourceNode = actx.createMediaElementSource(audio);
    sourceNode.connect(analyser);
    analyser.connect(actx.destination);
  } catch (_) { actx = null; analyser = null; }
}
function fumeUpdateSpectrum() {
  if (!freqData || !actx || !analyser) return;
  if (!fumeSpectrum) fumeSpectrum = new Float32Array(64);
  const bins = fumeSpectrum.length;
  const nyq = actx.sampleRate / 2;
  const total = freqData.length;
  for (let i = 0; i < bins; i++) {
    const f0 = 42 * Math.pow(12000 / 42, i / bins);
    const f1 = 42 * Math.pow(12000 / 42, (i + 1) / bins);
    const a = Math.max(1, Math.floor((f0 / nyq) * total));
    const b = Math.max(a + 1, Math.ceil((f1 / nyq) * total));
    let v = 0, c = 0;
    for (let k = a; k < b && k < total; k++) { v += freqData[k]; c++; }
    const target = c ? Math.min(0.82, Math.pow(v / c / 255, 0.72)) : 0;
    fumeSpectrum[i] += (target - fumeSpectrum[i]) * 0.34;
  }
  fumeHistory.unshift(Float32Array.from(fumeSpectrum));
  if (fumeHistory.length > 30) fumeHistory.pop();
}
function beatLoop(ts) {
  requestAnimationFrame(beatLoop);
  if (!analyser || document.hidden) return;
  const now = typeof ts === 'number' ? ts : performance.now();
  if (now - lastBeatAt < 33) return;
  lastBeatAt = now;
  fumeMoodTick(now);
  if (audio.paused) {
    lastBass *= 0.94;
    lastVocal *= 0.94;
    lastEnergy *= 0.94;
    return;
  }
  analyser.getByteFrequencyData(freqData);
  fumeUpdateSpectrum();
  let bass = 0, energy = 0;
  for (let i = 0; i < smooth.length; i++) {
    const v = freqData[Math.floor((i / smooth.length) * freqData.length * 0.5)] / 255;
    smooth[i] += (v - smooth[i]) * 0.28;
    energy += smooth[i];
    if (i < 4) bass = Math.max(bass, smooth[i]);
  }
  energy = energy / smooth.length;
  lastBass += (bass - lastBass) * 0.3;
  lastEnergy += (energy - lastEnergy) * 0.3;
  let vocal = 0, vocalCount = 0;
  if (actx && actx.sampleRate) {
    const binHz = actx.sampleRate / analyser.fftSize;
    for (let i = 1; i < freqData.length; i++) {
      const f = i * binHz;
      if (f >= 280 && f <= 3600) { vocal += freqData[i]; vocalCount++; }
    }
  }
  if (vocalCount) lastVocal += ((vocal / vocalCount / 255) - lastVocal) * 0.26;
  const vocalNow = vocalCount ? vocal / vocalCount / 255 : 0;
  fumeVocalAvg += (vocalNow - fumeVocalAvg) * 0.03;
  if (!fumeVocalBins) {
    fumeVocalBins = new Float32Array(32);
    fumeVocalPrevBins = new Float32Array(32);
  }
  let specFlux = 0;
  if (actx && actx.sampleRate) {
    const binHz = actx.sampleRate / analyser.fftSize;
    for (let k = 0; k < 32; k++) {
      const f = 300 + (3600 - 300) * (k / 31);
      const bi = Math.max(1, Math.min(freqData.length - 1, Math.round(f / binHz)));
      const v = freqData[bi] / 255;
      const d = v - fumeVocalPrevBins[k];
      if (d > 0) specFlux += d;
      fumeVocalBins[k] += (v - fumeVocalBins[k]) * 0.35;
      fumeVocalPrevBins[k] = v;
    }
    specFlux /= 32;
  }
  fumeVocalFlux += (specFlux - fumeVocalFlux) * 0.45;
  const energyRise = vocalNow - fumeVocalPrev;
  if (vocalNow > 0.04 && energyRise > 0.009 && vocalNow > fumeVocalAvg + 0.005 && audio.currentTime - fumeLastOnsetAt > 0.16) {
    fumeOnsets.push(audio.currentTime);
    fumeLastOnsetAt = audio.currentTime;
    if (fumeOnsets.length > 700) fumeOnsets.splice(0, fumeOnsets.length - 700);
  }
  fumeVocalPrev = vocalNow;
  const glow = document.querySelector('.hero-glow');
  if (glow) {
    glow.style.transform = 'translateY(-6px) scale(' + (1 + lastBass * 0.28 + energy * 0.15).toFixed(3) + ')';
    glow.style.opacity = (0.45 + lastBass * 0.55).toFixed(3);
  }
  const bp = document.getElementById('bigPlay');
  if (bp) bp.style.boxShadow = '0 10px 30px -16px rgba(243,212,154,' + (0.4 + lastBass * 0.3).toFixed(2) + ')';
  const stars = document.getElementById('foliaStars');
  if (stars) {
    stars.style.transform = 'translateY(' + (-lastBass * 5).toFixed(2) + 'px) scale(' + (1 + lastBass * 0.018).toFixed(3) + ')';
    stars.style.opacity = (0.72 + lastBass * 0.24).toFixed(3);
  }
  document.documentElement.style.setProperty('--beat', lastBass.toFixed(3));
}

/* ---------------- 播放 ---------------- */
function updateFoliaMeta(t) {
  const title = (t && t.name) || lrcMeta.title || '花蕊音乐';
  const artist = (t && t.artist) || lrcMeta.artist || '未知歌手';
  const album = lrcMeta.album || (t && t.album) || '';
  const dur = t && t.duration ? fmt(t.duration) : '';
  if ($('foliaTitle')) $('foliaTitle').textContent = title;
  if ($('foliaArtist')) $('foliaArtist').textContent = [artist, album ? '《' + album + '》' : '', dur].filter(Boolean).join(' · ');
  const roles = [];
  if (lrcMeta.lyricist) roles.push('作词 ' + lrcMeta.lyricist);
  if (lrcMeta.composer) roles.push('作曲 ' + lrcMeta.composer);
  if (lrcMeta.arranger) roles.push('编曲 ' + lrcMeta.arranger);
  if (lrcMeta.producer) roles.push('制作 ' + lrcMeta.producer);
  if (lrcMeta.mixer) roles.push('混音 ' + lrcMeta.mixer);
  if (lrcMeta.mastering) roles.push('母带 ' + lrcMeta.mastering);
  if (t && t.lyricist && !lrcMeta.lyricist) roles.unshift('作词 ' + t.lyricist);
  if (t && t.composer && !lrcMeta.composer) roles.splice(Math.min(1, roles.length), 0, '作曲 ' + t.composer);
  if ($('foliaMeta')) {
    if (roles.length) {
      $('foliaMeta').textContent = roles.join(' · ');
    } else {
      // 没有词曲署名时也给出可读信息，所有歌都不再显示「词曲信息暂无」
      const bits = [];
      if (artist) bits.push('演唱 ' + artist);
      if (album) bits.push('专辑《' + album + '》');
      if (lrcMeta.by) bits.push('词 ' + lrcMeta.by);
      if (t && t.netease) bits.push('网易云音乐');
      else if (t && t.local) bits.push('本地曲库');
      if (dur) bits.push(dur);
      $('foliaMeta').textContent = bits.length ? bits.join(' · ') : '花蕊音乐';
    }
  }
}
function updateUI() {
  const t = songs[idx] || null;
  if (t) {
    $('heroTitle').textContent = t.name;
    $('heroArtist').textContent = (t.artist || '') + (t.duration ? ' · ' + fmt(t.duration) : '');
    $('barTitle').textContent = t.name;
    $('barArtist').textContent = (t.artist || '') + (t.duration ? ' · ' + fmt(t.duration) : '');
    $('miniCover').style.backgroundImage = 'url("' + coverOf(t) + '")';
    const foliaCover = $('foliaCover');
    if (foliaCover) {
      foliaCover.style.backgroundImage = 'url("' + coverOf(t) + '")';
      foliaCover.title = t.name || '';
    }
    $('btnFav').classList.toggle('on', isFav(t));
    updateFoliaMeta(t);
  }
  const icon = playing ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5l11 7-11 7z"/>';
  if ($('iconPlay')) $('iconPlay').innerHTML = icon;
  if ($('iconBigPlay')) $('iconBigPlay').innerHTML = icon;
  if ($('bigPlayText')) $('bigPlayText').textContent = playing ? '暂停' : '播放';
  updateCardHighlight();
}
function updateCardHighlight() {
  const body = $('csBody');
  if (!body) return;
  if (activeCardIdx === idx) return;
  body.querySelectorAll('.cCard.active').forEach((el) => el.classList.remove('active'));
  const current = body.querySelector('.cCard[data-song="' + idx + '"]');
  if (current) current.classList.add('active');
  activeCardIdx = idx;
}
function playIndex(i, auto) {
  if (i < 0 || i >= songs.length) return;
  if (document.body.classList.contains('lib-open')) {
    document.body.classList.remove('lib-open');
    const lb = $('foliaLibBtn');
    if (lb) lb.textContent = '曲库';
  }
  idx = i;
  const t = songs[i];
  if (!auto) shortSkips = 0;
  clearTimeout(skipTimer);
  skipTimer = 0;
  playing = true;
  updateUI();
  try { audio.pause(); } catch (_) { }
  const playSeq = ++playToken;
  if (t.netease) {
    if ($('heroArtist')) $('heroArtist').textContent = '正在获取音源…';
    ipcRenderer.invoke('music:neteaseStream', { id: t.neteaseId, name: t.name }).then((r) => {
      if (playSeq !== playToken) return;
      if (!r || !r.url) throw new Error((r && r.error) || '暂无音源');
      audio.src = r.url;
      try { audio.load(); } catch (_) { }
      audio.currentTime = 0;
      ensureGraph();
      if (actx && actx.state === 'suspended') actx.resume().catch(() => { });
      audio.play().then(() => {
        if (playSeq !== playToken) return;
        playing = true;
        updateUI();
      }).catch(() => { playing = false; updateUI(); });
      if ($('heroArtist')) $('heroArtist').textContent = (t.artist || '') + (t.duration ? ' · ' + fmt(t.duration) : '');
    }).catch((e) => {
      if (playSeq !== playToken) return;
      const msg = String(e && e.message || '暂无音源');
      playing = false;
      updateUI();
      if ($('heroArtist')) $('heroArtist').textContent = '暂无音源，已停止（不会自动切歌）：' + msg;
    });
    saveMusic({ track: t.id });
    pushRecent(t);
    loadLyrics(t);
    updateUI();
    return;
  }
  audio.src = t.url;
  try { audio.load(); } catch (_) { }
  audio.currentTime = 0;
  audio.volume = Math.max(0, Math.min(1, (cfg.music.volume != null ? cfg.music.volume : 55) / 100));
  ensureGraph();
  if (actx && actx.state === 'suspended') actx.resume().catch(() => { });
  const start = () => { if (playSeq !== playToken) return; try { audio.currentTime = 0; } catch (_) { } audio.play().then(() => { playing = true; updateUI(); }).catch(() => { playing = false; updateUI(); }); };
  if (audio.readyState >= 2) start(); else audio.addEventListener('canplay', start, { once: true });
  pushTogetherState();
  saveMusic({ track: t.id });
  pushRecent(t);
  loadLyrics(t);
  updateUI();
}
function togglePlay() {
  if (!songs.length) return;
  if (idx < 0) { playIndex(0); return; }
  if (audio.paused) {
    // 启动时只恢复了 idx，并没有把音频源装进 <audio>；直接 play() 不会响。
    // 没有源、源加载失败或源和当前曲目不一致时，先重新走一遍 playIndex。
    const t = songs[idx];
    const current = audio.getAttribute('src') || '';
    const stale = !current || audio.error || (t && t.url && current !== t.url);
    if (stale) { playIndex(idx); return; }
    ensureGraph();
    if (actx && actx.state === 'suspended') actx.resume().catch(() => { });
    audio.play().then(() => { playing = true; updateUI(); pushTogetherState(); }).catch(() => { playIndex(idx); });
  } else { audio.pause(); playing = false; updateUI(); pushTogetherState(); }
}
function step(dir, auto) {
  if (!songs.length) return;
  if (playMode === 'random' && songs.length > 1) {
    // 随机模式优先从本机可播放曲目里选，避免抽到没有音源的在线曲目后停住
    const playable = [];
    for (let i = 0; i < songs.length; i++) {
      if (i === idx) continue;
      const s = songs[i];
      if (s && s.url) playable.push(i);
    }
    let n;
    if (playable.length) {
      // 洗牌袋：一轮里每首只放一次，播完才重新洗牌，避免短时间内重复
      const allowed = new Set(playable);
      shuffleBag = shuffleBag.filter((i) => allowed.has(i) && i !== idx);
      if (!shuffleBag.length) {
        shuffleBag = playable.slice();
        for (let i = shuffleBag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = shuffleBag[i]; shuffleBag[i] = shuffleBag[j]; shuffleBag[j] = tmp;
        }
      }
      n = shuffleBag.pop();
    } else {
      n = idx;
      while (n === idx) n = Math.floor(Math.random() * songs.length);
    }
    playIndex(n, !!auto);
    return;
  }
  playIndex((idx + dir + songs.length) % songs.length, !!auto);
}
function updateModeBtn() {
  const b = $('btnMode');
  if (!b) return;
  if (playMode === 'one') { b.textContent = '🔂'; b.title = '播放模式：单曲循环'; }
  else if (playMode === 'random') { b.textContent = '🔀'; b.title = '播放模式：随机'; }
  else { b.textContent = '↻'; b.title = '播放模式：顺序'; }
}
function updateMuteBtn() {
  const b = $('btnMute');
  if (!b) return;
  b.textContent = muted ? '🔇' : '🔊';
  b.title = muted ? '取消静音' : '静音';
}
function pushRecent(t) {
  const recent = (cfg.music.history || []).filter((x) => (typeof x === 'string' ? x !== t.id : x.id !== t.id));
  recent.unshift({ id: t.id, name: t.name, artist: t.artist, duration: t.duration, cover: t.cover });
  saveMusic({ history: recent.slice(0, 50) });
}

/* ---------------- 歌词（逐句显示 · Canvas 粒子重组） ---------------- */
let lyricSeq = 0;
let playMode = 'order';
let shuffleBag = [];
let together = { mode: '', topic: '', timer: 0, es: null, sync: true };
let muted = false;
let lyricTimes = [];
let lyricPlain = false;
let lrcMeta = {};
let fumeLineSyncIdx = -1;
let fumeLineSyncCut = 0;
let fumeLineSyncT = -1;
let lyricActiveIdx = -1;

/* 粒子参数 */
const LYRIC_FONT = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif';
const LYRIC_MAX_PARTS = 9000;    // 单句粒子上限（够满但不把 CPU/GPU 打满）
const LYRIC_STEP = 1;           // 像素采样步长（1px：逐像素采样，字更清晰）
const LYRIC_FADE = 300;         // 上一句粒子向外飘散 / 淡出时长（ms）
const LYRIC_HOLD_MS = 700;      // 汇聚完成后继续渲染微光的时长，之后停帧省 CPU
const LYRIC_PLAIN_STEP = 4;     // 纯文本歌词（无时间轴）每句停留秒数
const LYRIC_FADE_MAX = 650;     // 切句瞬间最多保留多少上一句粒子
const LYRIC_MAIN = '#e9eef8';   // 主色
const LYRIC_ACCENT = 'rgba(150,196,255,1)'; // 强调色 #4f8cff 的亮化版（配 shadowBlur）
let lyricReady = false;         // 当前是否有一句可显示
let lyricW = 0, lyricH = 0, lyricDpr = 1;
let lyricCv = null, lyricCtx = null, lyricOff = null, lyricOffCtx = null;
const lyricParts = [];          // 活动粒子（对象复用）
const lyricPool = [];           // 回收池
let lyricRaf = 0, lyricLastNow = 0, lyricAnimUntil = 0, lyricPending = '';
let lyricRO = null;
let lyricSentIdx = -2;          // 已发送给主窗口的歌词行号

/* —— 画布与尺寸 —— */
function lyricEnsure() {
  if (lyricCtx) return true;
  const body = $('lyricSideBody');
  const cv = $('lyricCanvas');
  if (!body || !cv) return false;
  lyricCv = cv;
  lyricCtx = cv.getContext('2d');
  if (!lyricCtx) return false;
  lyricOff = document.createElement('canvas');
  lyricOffCtx = lyricOff.getContext('2d');
  if (typeof ResizeObserver !== 'undefined' && !lyricRO) {
    lyricRO = new ResizeObserver(() => { try { lyricOnResize(); } catch (_) { } });
    lyricRO.observe(body);
  }
  lyricOnResize();
  return true;
}
function lyricOnResize() {
  if (!lyricCtx || !lyricCv) return;
  const body = $('lyricSideBody');
  if (!body) return;
  const w = Math.round(body.clientWidth), h = Math.round(body.clientHeight);
  if (w < 8 || h < 8) return;
  const d = Math.min(1.75, window.devicePixelRatio || 1);
  if (w === lyricW && h === lyricH && lyricDpr === d && lyricCv.width === Math.round(w * d)) return;
  lyricW = w; lyricH = h; lyricDpr = d;
  lyricCv.width = Math.round(w * d);
  lyricCv.height = Math.round(h * d);
  lyricCv.style.width = w + 'px';
  lyricCv.style.height = h + 'px';
  lyricCtx.setTransform(d, 0, 0, d, 0, 0);
  // 尺寸变化：按归一化坐标重新锚定目标点，不重新采样文字
  for (let i = 0; i < lyricParts.length; i++) {
    const p = lyricParts[i];
    p.tx = p.nx * w; p.ty = p.ny * h;
    if (p.mode === 'hold') { p.x = p.tx; p.y = p.ty; }
  }
  lyricRender();
  // 面板从 0 尺寸变为可用（极端窗口高度）时补画当前句；延后一拍避免重入
  if (lyricReady && lyricActiveIdx >= 0 && !lyricParts.length) {
    const txt = lyricLineText(lyricActiveIdx);
    if (txt) setTimeout(() => { try { if (!lyricParts.length && !document.hidden) lyricShowLine(txt); } catch (_) { } }, 0);
  }
}

/* —— 文字排版与像素采样 —— */
function lyricWrap(ctx2, text, maxW) {
  const out = [];
  let line = '';
  for (const ch of String(text)) {
    if (ch === '\n') { out.push(line); line = ''; continue; }
    const next = line + ch;
    if (line && ctx2.measureText(next).width > maxW) { out.push(line); line = ch; }
    else line = next;
  }
  out.push(line);
  return out;
}
function lyricTrim2(ctx2, lines, maxW) {
  const keep = lines.length > 2 ? lines.slice(0, 2) : lines.slice();
  if (lines.length > 2) {
    let last = keep[1] || '';
    while (last && ctx2.measureText(last + '…').width > maxW) last = last.slice(0, -1);
    keep[1] = last + '…';
  }
  if (!keep.length) keep.push('');
  return keep;
}
function lyricLayout(text, w) {
  const maxW = Math.max(40, w - Math.max(18, Math.round(w * 0.07)));
  let size = Math.max(14, Math.min(26, Math.round(w / 13)));
  let lines = [];
  // 字号从大到小试：优先一行放下；两行时第二行不能只剩一两个字（避免看起来像重复）
  for (; size >= 12; size--) {
    lyricOffCtx.font = '700 ' + size + 'px ' + LYRIC_FONT;
    lines = lyricWrap(lyricOffCtx, text, maxW);
    if (lines.length <= 1) break;
    if (lines.length === 2 && [...(lines[1] || '')].length >= 4) break;
  }
  if (size < 12) size = 12;
  const font = '700 ' + size + 'px ' + LYRIC_FONT;
  lyricOffCtx.font = font;
  lines = lyricTrim2(lyricOffCtx, lines, maxW);
  return { font: font, lines: lines, size: size, lineH: Math.round(size * 1.34) };
}
function lyricSample(text) {
  const w = lyricW, h = lyricH;
  if (!w || !h || !lyricOffCtx) return [];
  if (lyricOff.width !== w || lyricOff.height !== h) { lyricOff.width = w; lyricOff.height = h; }
  const oc = lyricOffCtx;
  oc.setTransform(1, 0, 0, 1, 0, 0);
  oc.clearRect(0, 0, w, h);
  const lay = lyricLayout(text, w);
  oc.font = lay.font;
  oc.textAlign = 'center';
  oc.textBaseline = 'middle';
  oc.fillStyle = '#fff';
  const n = lay.lines.length;
  const firstY = (h - lay.lineH * n) / 2 + lay.lineH / 2;
  for (let i = 0; i < n; i++) oc.fillText(lay.lines[i], w / 2, firstY + i * lay.lineH);
  const y0 = Math.max(0, Math.floor(firstY - lay.lineH / 2 - 2));
  const y1 = Math.min(h, Math.ceil(firstY + (n - 1) * lay.lineH + lay.lineH / 2 + 2));
  const sh = Math.max(1, y1 - y0);
  let img;
  try { img = oc.getImageData(0, y0, w, sh); } catch (_) { return []; }
  const data = img.data, row = w * 4, step = LYRIC_STEP, budget = LYRIC_MAX_PARTS;
  const pts = [];
  for (let y = 0; y < sh; y += step) {
    const base = y * row;
    for (let x = 0; x < w; x += step) {
      if (data[base + x * 4 + 3] > 88) pts.push(x, y + y0);
    }
  }
  // 稀疏时补采 2px 网格漏掉的像素（仍受总数上限约束），避免单字/短句粒子太少
  if (pts.length / 2 < 260) {
    let filled = pts.length / 2;
    for (let y = 0; y < sh && filled < budget; y++) {
      const base = y * row;
      const yOn = (y % step) === 0;
      for (let x = 0; x < w && filled < budget; x++) {
        if (yOn && (x % step) === 0) continue;
        if (data[base + x * 4 + 3] > 88) { pts.push(x, y + y0); filled++; }
      }
    }
  }
  const total = pts.length / 2;
  if (total > budget) {
    const out = [];
    const stride = total / budget;
    for (let k = 0; k < budget; k++) { const s = Math.floor(k * stride) * 2; out.push(pts[s], pts[s + 1]); }
    return out;
  }
  return pts;
}

/* —— 粒子对象池 —— */
function lyricPartTake() {
  return lyricPool.length ? lyricPool.pop() : {
    mode: 'in', nx: 0, ny: 0, x: 0, y: 0, sx: 0, sy: 0, tx: 0, ty: 0,
    t0: 0, dur: 700, amp: 0, ph: 0, a: 0, a0: 1, aB: 1, s: 1, accent: false,
    vx: 0, vy: 0, f0: 0, fd: LYRIC_FADE
  };
}

/* —— 逐句渲染：新句粒子汇聚，旧句向外飘散 —— */
function lyricShowLineParticles(text) {
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (!text) { lyricSetStatus(''); lyricClearParts(); return; }
  if (!lyricEnsure()) { lyricSetStatus(text); return; }
  if (document.hidden) { lyricPending = text; return; }
  lyricPending = '';
  if (lyricW < 8) lyricOnResize();
  if (lyricW < 8) return;
  lyricSetStatus('');
  // 有时间轴时可点击面板重听本句
  const lyricBody = $('lyricSideBody');
  if (lyricBody) lyricBody.classList.toggle('can-seek', !lyricPlain);
  lyricFadeOut();
  const pts = lyricSample(text);
  const total = Math.min(Math.floor(pts.length / 2), LYRIC_MAX_PARTS);
  if (!total) { lyricSetStatus(text); return; }
  const now = performance.now();
  const cx = lyricW / 2, cy = lyricH / 2;
  const maxR = Math.max(1, Math.hypot(cx, cy));
  const cap = LYRIC_MAX_PARTS + LYRIC_FADE_MAX; // 新句满额 + 旧句消散余量
  let maxEnd = 0;
  for (let k = 0; k < total; k++) {
    if (lyricParts.length >= cap) break;
    const x = pts[k * 2], y = pts[k * 2 + 1];
    const p = lyricPartTake();
    p.mode = 'in';
    p.nx = x / lyricW; p.ny = y / lyricH;
    p.tx = x; p.ty = y;
    // 起点：62% 从面板四周外沿飞入，38% 在面板内随机散布
    if (Math.random() < 0.62) {
      const side = Math.floor(Math.random() * 4);
      const off = 26 + Math.random() * 76;
      if (side === 0) { p.sx = -off; p.sy = Math.random() * lyricH; }
      else if (side === 1) { p.sx = lyricW + off; p.sy = Math.random() * lyricH; }
      else if (side === 2) { p.sx = Math.random() * lyricW; p.sy = -off; }
      else { p.sx = Math.random() * lyricW; p.sy = lyricH + off; }
    } else {
      p.sx = Math.random() * lyricW; p.sy = Math.random() * lyricH;
    }
    p.x = p.sx; p.y = p.sy;
    p.ph = Math.random() * 6.28318;
    p.amp = 4 + Math.random() * 13;
    p.s = 1.0;   // 粒子更小 => 字形更锐利
    p.accent = Math.random() < 0.06; // 少量强调色粒子发光点缀
    p.a = 0;
    p.a0 = 1;
    p.aB = 0.72 + Math.random() * 0.28;
    p.vx = 0; p.vy = 0; p.f0 = 0; p.fd = LYRIC_FADE;
    // 由外向内依次出发：越靠外延迟越大；单粒子 520~800ms，ease-out 汇聚
    p.t0 = now + (Math.hypot(x - cx, y - cy) / maxR) * 170 + Math.random() * 90;
    p.dur = 520 + Math.random() * 280;
    lyricParts.push(p);
    const end = p.t0 + p.dur;
    if (end > maxEnd) maxEnd = end;
  }
  lyricAnimUntil = Math.max(lyricAnimUntil, maxEnd + LYRIC_HOLD_MS);
  lyricEnsureLoop();
}
/* —— Folia 浮名式：整首歌词散布在版面，镜头跟随当前句 —— */
function lyricDomClear() {
  for (const id of ['lyricPrev', 'lyricCur', 'lyricNext', 'lyricGhost']) {
    const n = $(id);
    if (!n) continue;
    n.textContent = '';
    if (id === 'lyricCur') n.classList.remove('enter');
  }
  const fl = $('foliaLines');
  if (fl) fl.innerHTML = '';
  const fg = $('foliaGhost');
  if (fg) fg.textContent = '';
  foliaItems = [];
  foliaLayoutKey = '';
  foliaLastActive = -1;
  foliaProgressActive = -1;
  foliaProgressCutoff = -1;
  fumeBlocks = [];
  fumeByLine.clear();
  fumeLayoutKey = '';
  fumeCam.ready = false;
}
function foliaRand(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
function foliaBuild() {
  const box = $('foliaLines');
  if (!box) return;
  const n = lyricPlain ? lyrics.length : lyricTimes.length;
  const vw = Math.max(innerWidth, 800);
  const vh = Math.max(innerHeight, 500);
  box.innerHTML = '<div id="foliaCamera"><div id="foliaArticle"></div></div>';
  const article = $('foliaArticle');
  if (!article) return;
  foliaItems = [];
  foliaLastActive = -1;
  foliaProgressActive = -1;
  foliaProgressCutoff = -1;
  if (!n) { foliaLayoutKey = ''; return; }

  const paperW = Math.max(vw * 1.55, 1180);
  const cols = paperW > 1580 ? 3 : 2;
  const marginX = Math.max(70, vw * 0.055);
  const gap = Math.max(36, vw * 0.032);
  const colW = (paperW - marginX * 2 - gap * (cols - 1)) / cols;
  const heights = new Array(cols).fill(110);

  for (let i = 0; i < n; i++) {
    const text = lyricLineText(i);
    if (!text) continue;
    const chars = Array.from(text).length;
    const r = foliaRand(i * 13.37 + chars * 2.11);
    const hero = chars <= 14 && (i % 6 === 0 || r > 0.82);
    const width = hero ? colW * 1.28 : colW * (0.62 + r * 0.3);
    const rawFont = hero
      ? (width / Math.max(chars, 6)) * 1.05
      : (width / Math.max(chars, 7)) * 1.0;
    const font = Math.round(Math.max(hero ? 24 : 17, Math.min(hero ? 40 : 29, rawFont)) * 10) / 10;
    const lineH = Math.round(font * 1.35);
    const rows = Math.max(1, Math.ceil((chars * font * 0.98) / width));
    const h = rows * lineH + 4;
    let col = i % cols;
    for (let c = 0; c < cols; c++) if (heights[c] < heights[col] - 1) col = c;
    const x = marginX + col * (colW + gap) + (hero ? 0 : Math.max(0, colW - width) * r * 0.8);
    const y = heights[col];
    const gapY = 24 + r * 26;
    if (hero) {
      const bottom = y + h + gapY;
      for (let c = 0; c < cols; c++) heights[c] = Math.max(heights[c], bottom);
    } else {
      heights[col] = y + h + gapY;
    }

    const el = document.createElement('div');
    el.className = 'al-line';
    const charsArr = Array.from(text);
    for (const ch of charsArr) {
      const sp = document.createElement('span');
      sp.className = 'al-ch';
      sp.textContent = ch;
      el.appendChild(sp);
    }
    el.style.left = Math.round(x) + 'px';
    el.style.top = Math.round(y) + 'px';
    el.style.width = Math.round(width) + 'px';
    el.style.fontSize = font + 'px';
    el.style.setProperty('--i', String(i));
    article.appendChild(el);
    foliaItems.push({ el, i, cx: x + width / 2, cy: y + h / 2, lineH, font, width, height: h });
  }

  article.style.width = paperW + 'px';
  article.style.height = (Math.max.apply(null, heights) + 80) + 'px';
  article.style.transition = 'none';
  foliaLayoutKey = lyricSeq + '|' + vw + 'x' + vh;
  const active = Math.max(0, Math.min(n - 1, lyricActiveIdx));
  foliaFocus(active, true);
  requestAnimationFrame(() => { article.style.transition = ''; });
}
function foliaFocus(active, instant) {
  const article = $('foliaArticle');
  if (!article || !foliaItems.length) return;
  let target = null;
  for (const item of foliaItems) if (item.i === active) target = item;
  if (!target) target = foliaItems[0];
  if (!target) return;
  const vw = innerWidth, vh = innerHeight;
  for (const item of foliaItems) {
    const dIndex = Math.abs(item.i - active);
    const dist = Math.hypot((item.cx - target.cx) / vw, (item.cy - target.cy) / vh);
    let op;
    if (item === target) op = 1;
    else if (dist < 0.26) op = 0.45;
    else if (dist < 0.5) op = 0.28;
    else if (dist < 0.82) op = 0.18;
    else if (dist < 1.2) op = 0.1;
    else op = 0.05;
    if (dIndex === 1) op = Math.max(op, 0.48);
    else if (dIndex === 2) op = Math.max(op, 0.26);
    if (item !== target && Math.abs(item.cy - target.cy) < 72) op = Math.min(op, 0.16);
    item.el.style.opacity = String(op);
    item.el.classList.toggle('active', item === target);
    item.el.classList.toggle('near', dist < 0.9 || dIndex <= 2);
    if (item !== target) {
      const old = item.el.querySelectorAll('.al-ch.sung, .al-ch.now');
      for (const s of old) s.classList.remove('sung', 'now');
    }
  }
  if (instant) article.style.transition = 'none';
  const minSide = Math.max(Math.min(vw, vh), 1);
  const targetLineH = Math.min(124, Math.max(64, minSide * 0.115));
  const baseLineH = Math.max(target.lineH || target.font * 1.35 || 40, 1);
  const camScale = Math.min(2.2, Math.max(0.88, targetLineH / baseLineH));
  article.style.transform = 'translate3d(' + Math.round(vw * 0.5 - target.cx * camScale) + 'px,' + Math.round(vh * 0.47 - target.cy * camScale) + 'px,0) scale(' + camScale.toFixed(3) + ')';
  if (active !== foliaLastActive) {
    const el = target.el;
    el.classList.remove('enter');
    void el.offsetWidth;
    el.classList.add('enter');
    foliaLastActive = active;
  }
  try { foliaProgress(); } catch (_) { /* ignore */ }
  if (instant) requestAnimationFrame(() => { article.style.transition = ''; });
}
function foliaProgress() {
  if (!foliaItems.length) return;
  const active = lyricActiveIdx;
  if (active !== foliaProgressActive) {
    foliaProgressActive = active;
    foliaProgressCutoff = -1;
  }
  let item = null;
  for (const it of foliaItems) if (it.i === active) { item = it; break; }
  if (!item) return;
  const spans = item.el.querySelectorAll('.al-ch');
  if (!spans.length) return;
  let cutoff = spans.length;
  if (!lyricPlain && lyricTimes[active]) {
    const start = lyricTimes[active].t;
    const next = lyricTimes[active + 1];
    const end = next ? next.t : start + 4;
    const p = Math.min(1, Math.max(0, ((audio.currentTime || 0) - start) / Math.max(0.4, end - start)));
    cutoff = Math.floor(p * spans.length);
  }
  while (cutoff < spans.length && !spans[cutoff].textContent.trim()) cutoff++;
  if (cutoff === foliaProgressCutoff) return;
  foliaProgressCutoff = cutoff;
  for (let i = 0; i < spans.length; i++) {
    spans[i].classList.toggle('sung', i < cutoff);
    spans[i].classList.toggle('now', !lyricPlain && i === cutoff && cutoff < spans.length);
  }
}
function foliaSyncFrame() {
  if (!lyricReady || audio.paused || document.hidden) {
    foliaSyncRaf = 0;
    foliaSyncOn = false;
    return;
  }
  foliaSyncRaf = requestAnimationFrame(foliaSyncFrame);
  try { updateLyricScroll(); } catch (_) { /* ignore */ }
}
function startFoliaSync() {
  if (foliaSyncOn || audio.paused || document.hidden || !lyricReady) return;
  foliaSyncOn = true;
  foliaSyncRaf = requestAnimationFrame(foliaSyncFrame);
}
function fumeClamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function fumeParseColor(c) {
  if (Array.isArray(c)) return [c[0] | 0, c[1] | 0, c[2] | 0, c.length > 3 ? c[3] : 1];
  const s = String(c || '').trim();
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0, 1];
  }
  const m = s.match(/rgba?\(([^)]+)\)/i);
  if (m) {
    const a = m[1].split(',').map((x) => Number(x.trim()));
    return [a[0] || 0, a[1] || 0, a[2] || 0, a.length > 3 ? (a[3] == null ? 1 : a[3]) : 1];
  }
  return [255, 255, 255, 1];
}
function fumeMixColor(a, b, t) {
  const A = fumeParseColor(a), B = fumeParseColor(b);
  const r = Math.round(A[0] + (B[0] - A[0]) * t);
  const g = Math.round(A[1] + (B[1] - A[1]) * t);
  const bl = Math.round(A[2] + (B[2] - A[2]) * t);
  const al = +(A[3] + (B[3] - A[3]) * t).toFixed(3);
  return 'rgba(' + r + ',' + g + ',' + bl + ',' + al + ')';
}
function fumeMixSide(a, b, t) {
  return [0, 1, 2].map((i) => Math.round((a[i] || 0) + ((b[i] || 0) - (a[i] || 0)) * t));
}
function fumeMixPalette(base, mood, t) {
  return {
    name: base.name,
    sung: fumeMixColor(base.sung, mood.sung, t),
    unsung: fumeMixColor(base.unsung, mood.unsung, t),
    side: fumeMixSide(base.side, mood.side, t),
    glow: fumeMixColor(base.glow, mood.glow, t),
    stroke: fumeMixColor(base.stroke, mood.stroke, t),
    chromaA: fumeMixColor(base.chromaA, mood.chromaA, t),
    chromaB: fumeMixColor(base.chromaB, mood.chromaB, t),
    accent: fumeMixColor(base.accent, mood.accent, t),
    soft: fumeMixColor(base.soft, mood.soft, t),
  };
}
function fumeActivePalette() {
  const key = fumeStyle + '|' + fumeMood;
  if (fumePalette && fumePaletteKey === key) return fumePalette;
  const base = FUME_STYLES[fumeStyle] || FUME_STYLES.gold;
  const mood = FUME_MOODS[fumeMood] || FUME_MOODS.calm;
  fumePalette = fumeMixPalette(base, mood, 0.56);
  fumePaletteKey = key;
  return fumePalette;
}
function fumeAccentRgb() {
  const c = fumeParseColor(fumeActivePalette().accent);
  return [c[0], c[1], c[2]];
}
function fumeAccentRgba(alpha) {
  const c = fumeAccentRgb();
  return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (+alpha).toFixed(3) + ')';
}
function fumeMoodParticleColors() {
  const mood = FUME_MOODS[fumeMood] || FUME_MOODS.calm;
  return mood.particle || ['243,212,154', '255,237,200', '143,230,196'];
}
function fumeRecolorParticles() {
  const colors = fumeMoodParticleColors();
  if (fumeParticles) fumeParticles.forEach((p, i) => { p.color = colors[i % colors.length]; });
  if (fumeBokeh) fumeBokeh.forEach((p, i) => { p.color = colors[i % colors.length]; });
}
function fumeGuessMood() {
  const t = songs[idx] || {};
  const line = (typeof lyricLineText === 'function' && lyricActiveIdx >= 0) ? lyricLineText(lyricActiveIdx) : '';
  const text = [t.name, t.artist, line].filter(Boolean).join(' ');
  const scores = { warm: 0, sad: 0, energy: 0, calm: 0, dark: 0, dream: 0 };
  for (const key of Object.keys(FUME_MOOD_WORDS)) {
    const re = FUME_MOOD_WORDS[key];
    const hits = String(text).match(re);
    if (hits) scores[key] += hits.length * 1.15;
  }
  const bass = Math.max(0, lastBass || 0);
  const energy = Math.max(0, lastEnergy || 0);
  const vocal = Math.max(0, lastVocal || 0);
  scores.energy += bass * 1.15 + energy * 1.8;
  scores.warm += vocal * 0.8;
  scores.dark += Math.max(0, bass - 0.58) * 0.8;
  scores.calm += Math.max(0, 0.38 - energy) * 1.4;
  scores.sad += Math.max(0, 0.34 - vocal) * 0.7;
  scores.dream += Math.max(0, vocal - 0.24) * 0.4;
  let best = 'calm';
  for (const key of Object.keys(scores)) if (scores[key] > scores[best]) best = key;
  return best;
}
function fumeSetMood(mood) {
  if (!FUME_MOODS[mood] || mood === fumeMood) return;
  fumeMood = mood;
  fumePaletteKey = '';
  fumeRecolorParticles();
  applyFumeStyle();
}
function fumeMoodTick(now) {
  if (now - fumeMoodAt < 1100) return;
  fumeMoodAt = now;
  fumeSetMood(fumeGuessMood());
}
function fumeHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function fumeFont(px) { return '600 ' + px + 'px ' + FUME_FONT_STACK; }
function fumeEnsureCanvas() {
  const cv = $('foliaCanvas');
  if (!cv) return null;
  const w = Math.max(1, innerWidth);
  const h = Math.max(1, innerHeight);
  const dpr = Math.min(1.25, window.devicePixelRatio || 1);
  if (fumeDpr !== dpr || cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    fumeDpr = dpr;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    fumeLayoutKey = '';
  }
  if (!fumeCtx) fumeCtx = cv.getContext('2d');
  fumeCanvas = cv;
  return fumeCtx;
}
function fumeWrap(ctx, text, maxW) {
  const chars = Array.from(text);
  const out = [];
  let cur = '', curW = 0, start = 0;
  for (let j = 0; j < chars.length; j++) {
    const ch = chars[j];
    const cw = ctx.measureText(ch).width;
    if (cur && curW + cw > maxW) {
      out.push({ text: cur, width: curW, start, end: j });
      cur = ch; curW = cw; start = j;
    } else {
      cur += ch; curW += cw;
    }
  }
  if (cur) out.push({ text: cur, width: curW, start, end: chars.length });
  return out;
}
function fumeCanvasBuild() {
  const ctx = fumeEnsureCanvas();
  if (!ctx) return;
  const n = lyricPlain ? lyrics.length : lyricTimes.length;
  const w = innerWidth, h = innerHeight;
  const entries = [];
  for (let i = 0; i < n; i++) {
    const text = lyricLineText(i);
    if (text) entries.push({ i, text, chars: Array.from(text) });
  }
  if (!entries.length) {
    fumeBlocks = [];
    fumeByLine.clear();
    fumeLayoutKey = lyricSeq + '|' + w + 'x' + h;
    fumeCam.ready = false;
    return;
  }
  entries.sort((a, b) => fumeHash(a.i + ':' + a.text) - fumeHash(b.i + ':' + b.text));
  const paperW = fumeClamp(Math.max(w * 1.95, w + 520), 920, 2400);
  const cols = paperW >= 1120 ? 4 : paperW >= 760 ? 3 : paperW >= 500 ? 2 : 1;
  const gap = fumeClamp(Math.round(paperW * (cols >= 4 ? 0.0065 : cols === 3 ? 0.0085 : 0.0115)), 6, 14);
  const marginX = Math.max(80, Math.round(w * 0.075));
  const marginY = 120;
  const colW = (paperW - marginX * 2 - gap * (cols - 1)) / cols;
  const heights = new Array(cols).fill(marginY);
  const blocks = [];
  for (const entry of entries) {
    const chars = entry.chars;
    const r = (fumeHash(entry.i + ':seed:' + entry.text) % 10000) / 10000;
    const hero = chars.length <= 14 && (entry.i % 5 === 0 || r > 0.86);
    const span = hero && cols >= 2 ? 2 : 1;
    const width = span === 2 ? colW * 2 + gap : colW;
    const density = Math.sqrt(chars.length + 1.4);
    const rawFont = hero ? width / (density * 1.5) : width / (density * 2.25);
    const font = Math.round(fumeClamp(rawFont, hero ? 24 : 14, hero ? 54 : 28) * 10) / 10;
    const lineH = Math.round(font * (hero ? 1.02 : 1.06));
    ctx.font = fumeFont(font);
    const lines = fumeWrap(ctx, entry.text, width - 10).map((L) => ({
      ...L,
      left: hero ? Math.max((width - L.width) * 0.08, 0) : 0,
    }));
    const height = Math.max(1, lines.length) * lineH + 4;
    const gapY = hero ? 52 : 28 + r * 24;
    let startCol = 0, y = 0;
    if (span === 2) {
      let best = Infinity;
      for (let c = 0; c <= cols - 2; c++) {
        const covered = Math.max(heights[c], heights[c + 1]);
        if (covered < best) { best = covered; startCol = c; }
      }
      y = best;
      const bottom = y + height + gapY;
      heights[startCol] = Math.max(heights[startCol], bottom);
      heights[startCol + 1] = Math.max(heights[startCol + 1], bottom);
    } else {
      let c = 0;
      for (let k = 1; k < cols; k++) if (heights[k] < heights[c]) c = k;
      startCol = c;
      y = heights[c];
      heights[c] = y + height + gapY;
    }
    const x = marginX + startCol * (colW + gap);
    blocks.push({
      i: entry.i,
      text: entry.text,
      variant: hero ? 'hero' : 'body',
      x, y, width, font, lineH, lines, height,
    });
  }
  fumeBlocks = blocks;
  fumeByLine.clear();
  for (const b of fumeBlocks) fumeByLine.set(b.i, b);
  fumeLayoutKey = lyricSeq + '|' + w + 'x' + h;
  fumeCam.ready = false;
}
function fumeComputeRate() {
  const rates = [];
  for (let i = 0; i < lyricTimes.length - 1; i++) {
    const line = lyricTimes[i], next = lyricTimes[i + 1];
    if (!line || !next) continue;
    const interval = next.t - line.t;
    const chars = Array.from(line.text || '').length;
    if (interval > 0.8 && interval < 15 && chars > 1) rates.push(chars / interval);
  }
  if (!rates.length) { fumeCharRate = 4.6; return; }
  rates.sort((a, b) => a - b);
  const q = rates[Math.floor((rates.length - 1) * 0.85)] || 4.6;
  fumeCharRate = Math.max(3.8, Math.min(8.5, q));
}
function fumeLineEnd(line, i) {
  const chars = Array.from(line.text || '').length;
  const natural = chars / Math.max(2.8, fumeCharRate || 4.6);
  let end = line.t + Math.max(0.65, natural);
  const next = lyricTimes[i + 1];
  if (next) {
    const interval = next.t - line.t;
    if (interval > 0.5) {
      if (interval <= natural * 1.55 + 0.22 && interval >= natural * 0.5) end = line.t + interval - 0.08;
      end = Math.min(end, next.t - 0.06);
    }
  }
  return Math.max(line.t + 0.45, end);
}
function fumeLineProgressP(i) {
  if (lyricPlain) return 0;
  const index = typeof i === 'number' ? i : lyricActiveIdx;
  const line = lyricTimes[index];
  if (!line) return 0;
  const end = fumeLineEnd(line, index);
  return Math.min(1, Math.max(0, ((audio.currentTime || 0) - line.t) / Math.max(0.4, end - line.t)));
}
function fumeLineCut(i) {
  const index = typeof i === 'number' ? i : lyricActiveIdx;
  if (index < 0) return 0;
  if (fumeLineSyncIdx !== index) {
    fumeLineSyncIdx = index;
    fumeLineSyncCut = 0;
    fumeLineSyncT = audio.currentTime || 0;
  } else {
    const line = lyricTimes[index];
    const now = audio.currentTime || 0;
    if (line && (now < fumeLineSyncT - 0.25 || now > fumeLineSyncT + 0.9)) fumeLineSyncCut = 0;
    fumeLineSyncT = now;
  }
  const target = fumeLineCutRaw(index);
  if (target >= 0) fumeLineSyncCut = Math.max(fumeLineSyncCut, target);
  return fumeLineSyncCut;
}
function fumeLineCutRaw(index) {
  const line = lyricTimes[index];
  if (!line) return 0;
  const chars = Array.from(line.text || '');
  const now = audio.currentTime || 0;
  if (line.words && line.words.length) {
    let acc = 0;
    for (let w = 0; w < line.words.length; w++) {
      const word = line.words[w];
      const nextT = w + 1 < line.words.length ? line.words[w + 1].t : fumeLineEnd(line, index);
      const wChars = Array.from(word.text || '');
      if (now < word.t) return Math.min(chars.length, acc);
      if (now < nextT) {
        const p = (now - word.t) / Math.max(0.05, nextT - word.t);
        return Math.min(chars.length, acc + Math.floor(p * wChars.length));
      }
      acc += wChars.length;
    }
    return Math.min(chars.length, acc);
  }
  const p = fumeLineProgressP(index);
  let cut = Math.floor(p * chars.length);
  // 起音只用来避免「前奏还没开口就抢白字」，不再把起音个数当成字数。
  if (analyser && !audio.paused && p < 0.18 && (lastVocal || 0) < 0.012) cut = 0;
  while (cut < chars.length && !chars[cut].trim()) cut++;
  return Math.min(cut, chars.length);
}
function fume3dColor(t, a) {
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(62 + 193 * k);
  const g = Math.round(205 + 2 * k);
  const b = Math.round(255 - 120 * k);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + Math.max(0, a).toFixed(3) + ')';
}
function fume3dProject(x, y, z, w, h, yaw, horizon) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rx = x * cy - z * sy;
  const rz = 3.6 + x * sy + z * cy;
  const s = 2.05 / rz;
  return { x: w * 0.5 + rx * s * w * 0.66, y: horizon + h * 0.54 * s - y * h * 0.42 * s, s, z: rz };
}
function fumeDrawTerrain(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  const yaw = Math.sin(now * 0.00017) * 0.13 + bass * 0.018;
  const horizon = h * (0.532 + Math.sin(now * 0.00085) * 0.006 - bass * 0.006);
  const shake = bass * 2.8 + vocal * 1.2;
  const sx = Math.sin(now * 0.011) * shake;
  const sy = Math.cos(now * 0.016) * shake;

  ctx.save();
  ctx.translate(sx, sy);
  fumeNebula(now);
  // 地平线光晕 / 落日
  const sun = ctx.createRadialGradient(w * 0.5, horizon - h * 0.01, 0, w * 0.5, horizon - h * 0.01, h * 0.46);
  sun.addColorStop(0, 'rgba(255,224,170,' + (0.10 + bass * 0.14 + vocal * 0.03).toFixed(3) + ')');
  sun.addColorStop(0.32, 'rgba(255,128,102,' + (0.045 + bass * 0.05).toFixed(3) + ')');
  sun.addColorStop(0.68, 'rgba(56,166,255,' + (0.026 + bass * 0.02).toFixed(3) + ')');
  sun.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);

  const hg = ctx.createLinearGradient(0, 0, w, 0);
  hg.addColorStop(0, 'rgba(68,205,255,0)');
  hg.addColorStop(0.22, 'rgba(68,205,255,' + (0.10 + bass * 0.08).toFixed(3) + ')');
  hg.addColorStop(0.5, 'rgba(255,222,165,' + (0.34 + bass * 0.35).toFixed(3) + ')');
  hg.addColorStop(0.78, 'rgba(68,205,255,' + (0.10 + bass * 0.08).toFixed(3) + ')');
  hg.addColorStop(1, 'rgba(68,205,255,0)');
  ctx.strokeStyle = hg;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  ctx.lineTo(w, horizon);
  ctx.stroke();

  ctx.globalCompositeOperation = 'lighter';
  // 极光带
  for (let k = 0; k < 3; k++) {
    const baseY = horizon - h * (0.16 + k * 0.065);
    ctx.beginPath();
    for (let x = -40; x <= w + 40; x += 26) {
      const y = baseY + Math.sin(x * 0.005 + now * 0.00045 + k * 1.9) * h * 0.028 + Math.sin(x * 0.0016 - now * 0.0003) * h * 0.018;
      if (x === -40) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = k === 1 ? 'rgba(255,145,190,.06)' : 'rgba(72,208,255,.055)';
    ctx.lineWidth = 26 + k * 11;
    ctx.stroke();
  }
  // 地平线上的音频星球
  const orbR = h * 0.125 * (1 + bass * 0.055);
  const orbY = horizon - h * 0.025;
  const orb = ctx.createRadialGradient(w * 0.5, orbY, 0, w * 0.5, orbY, orbR);
  orb.addColorStop(0, 'rgba(255,242,205,' + (0.46 + bass * 0.22).toFixed(3) + ')');
  orb.addColorStop(0.28, 'rgba(255,186,120,' + (0.22 + bass * 0.14).toFixed(3) + ')');
  orb.addColorStop(0.62, 'rgba(255,100,150,.06)');
  orb.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = orb;
  ctx.beginPath();
  ctx.arc(w * 0.5, orbY, orbR, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,224,170,' + (0.16 + bass * 0.2).toFixed(3) + ')';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(w * 0.5, orbY, orbR * 0.56, 0, Math.PI * 2);
  ctx.stroke();
  // 星球外的 3D 音浪光环
  for (let k = 0; k < 3; k++) {
    const R = orbR * (1.22 + k * 0.3) * (1 + bass * 0.07);
    ctx.beginPath();
    for (let a = 0; a <= Math.PI * 2 + 0.1; a += 0.11) {
      const bin = Math.min(63, Math.floor((a / (Math.PI * 2)) * 63));
      const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
      const rr = R + amp * h * 0.034 + Math.sin(a * 5 + now * 0.0012 + k) * h * 0.006;
      const x = w * 0.5 + Math.cos(a) * rr * 1.55;
      const y = orbY + Math.sin(a) * rr * 0.52;
      if (a === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = k === 0
      ? 'rgba(255,224,170,' + (0.14 + bass * 0.16).toFixed(3) + ')'
      : 'rgba(85,220,255,' + (0.08 + bass * 0.12).toFixed(3) + ')';
    ctx.lineWidth = 1.2 - k * 0.2;
    ctx.stroke();
  }
  // 横向镜头光
  const flare = ctx.createLinearGradient(w * 0.12, 0, w * 0.88, 0);
  flare.addColorStop(0, 'rgba(255,220,170,0)');
  flare.addColorStop(0.5, 'rgba(255,220,170,' + (0.14 + bass * 0.2).toFixed(3) + ')');
  flare.addColorStop(1, 'rgba(255,220,170,0)');
  ctx.fillStyle = flare;
  ctx.fillRect(w * 0.12, orbY - 1, w * 0.76, 2);
  // 从星球散出的体积光
  for (let k = 0; k < 7; k++) {
    const a = -Math.PI + 0.2 + k * (Math.PI - 0.4) / 6 + Math.sin(now * 0.00035 + k) * 0.025;
    const len = Math.max(w, h) * 0.95;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, orbY);
    ctx.lineTo(w * 0.5 + Math.cos(a) * len, orbY + Math.sin(a) * len);
    ctx.strokeStyle = k % 2 ? 'rgba(86,215,255,.020)' : 'rgba(255,205,140,.022)';
    ctx.lineWidth = 24 + k * 6;
    ctx.stroke();
  }
  // 3D 地面网格
  for (let gx = -3; gx <= 3; gx += 0.5) {
    const pts = [];
    for (let k = 0; k <= 12; k++) {
      const z = k * 0.26;
      const p = fume3dProject(gx, 0, z, w, h, yaw, horizon);
      pts.push(p);
    }
    ctx.beginPath();
    for (let k = 0; k < pts.length; k++) { if (k === 0) ctx.moveTo(pts[k].x, pts[k].y); else ctx.lineTo(pts[k].x, pts[k].y); }
    ctx.strokeStyle = 'rgba(62,160,255,.055)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  for (let gz = 0; gz <= 3.1; gz += 0.34) {
    const a = fume3dProject(-2.2, 0, gz, w, h, yaw, horizon);
    const b = fume3dProject(2.2, 0, gz, w, h, yaw, horizon);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(62,160,255,.05)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  // 3D 音频地形：频率是横轴，历史是纵深
  const bins = 52, rows = 26;
  const histLen = fumeHistory.length;
  const grid = [];
  for (let r = 0; r < rows; r++) {
    const z = 2.9 * (1 - r / (rows - 1)) + 0.1;
    const hi = Math.max(0, rows - 1 - r);
    const hist = histLen ? fumeHistory[Math.min(histLen - 1, hi)] : (fumeSpectrum || null);
    const row = [];
    for (let i = 0; i < bins; i++) {
      const X = (i / (bins - 1) * 2 - 1) * 1.16;
      const bin = Math.min(63, Math.floor(i / (bins - 1) * 63));
      const amp = Math.min(0.72, hist ? (hist[bin] || 0) : 0);
      const idle = 0.045 + 0.026 * Math.sin(i * 0.33 + now * 0.0012 + r * 0.38) + 0.018 * Math.sin(i * 0.13 - now * 0.0008 + r * 0.9);
      const Y = 0.04 + amp * (1.08 + bass * 0.10) + Math.max(0, idle);
      const p = fume3dProject(X, Y, z, w, h, yaw, horizon);
      p.amp = amp;
      p.X = X;
      p.Y = Y;
      p.z = z;
      row.push(p);
    }
    grid.push(row);
  }

  // 纵深线
  for (let i = 0; i < bins; i++) {
    for (let r = 0; r < rows - 1; r++) {
      const a = grid[r][i], b = grid[r + 1][i];
      const t = r / (rows - 1);
      const aa = 0.05 + 0.24 * t + 0.10 * (a.amp || 0);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = fume3dColor(t, aa);
      ctx.lineWidth = 0.7 + t * 1.25;
      ctx.stroke();
    }
  }
  // 横向线
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    ctx.beginPath();
    for (let i = 0; i < bins; i++) { if (i === 0) ctx.moveTo(grid[r][i].x, grid[r][i].y); else ctx.lineTo(grid[r][i].x, grid[r][i].y); }
    ctx.strokeStyle = fume3dColor(t, 0.08 + 0.34 * t);
    ctx.lineWidth = 0.9 + t * 1.45;
    ctx.stroke();
  }

  // 近处横线的辉光
  ctx.save();
  ctx.shadowBlur = 14;
  ctx.shadowColor = 'rgba(255,208,145,.35)';
  for (let r = Math.max(0, rows - 8); r < rows; r++) {
    const t = r / (rows - 1);
    ctx.beginPath();
    for (let i = 0; i < bins; i++) { if (i === 0) ctx.moveTo(grid[r][i].x, grid[r][i].y); else ctx.lineTo(grid[r][i].x, grid[r][i].y); }
    ctx.strokeStyle = fume3dColor(t, 0.06 + 0.10 * t);
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  ctx.restore();
  // 底部柔光地面：用渐变+雾光覆盖空白，不做切割面
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const floor = ctx.createLinearGradient(0, horizon, 0, h);
  floor.addColorStop(0, 'rgba(2,6,12,0)');
  floor.addColorStop(0.42, 'rgba(4,9,17,.24)');
  floor.addColorStop(1, 'rgba(2,4,9,.66)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, horizon, w, h - horizon);
  const floorGlow = ctx.createRadialGradient(w * 0.5, h * 0.86, 0, w * 0.5, h * 0.86, w * 0.62);
  floorGlow.addColorStop(0, 'rgba(243,180,96,' + (0.085 + bass * 0.06).toFixed(3) + ')');
  floorGlow.addColorStop(0.42, 'rgba(70,170,255,.028)');
  floorGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = floorGlow;
  ctx.fillRect(0, horizon, w, h - horizon);
  // 底部雾光，把空白处铺成连续的空气层
  ctx.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 3; k++) {
    const yy = h * (0.78 + k * 0.065);
    const fog = ctx.createLinearGradient(0, yy, 0, yy + h * 0.14);
    fog.addColorStop(0, 'rgba(255,205,145,0)');
    fog.addColorStop(0.45, k === 1 ? 'rgba(90,205,255,.018)' : 'rgba(255,205,145,.022)');
    fog.addColorStop(1, 'rgba(255,205,145,0)');
    ctx.fillStyle = fog;
    ctx.fillRect(0, yy, w, h * 0.14);
  }
  ctx.restore();

  // 悬浮的 3D 音浪丝带
  for (let k = 0; k < 3; k++) {
    const z = 0.65 + k * 0.58;
    const pts = [];
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const X = (i / steps * 2 - 1) * 1.2;
      const bin = Math.min(63, Math.floor(i / steps * 63));
      const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
      const Y = 0.74 + 0.1 * Math.sin(i * 0.16 + now * 0.0012 + k * 2.1) + amp * (0.5 + bass * 0.1) + k * 0.05;
      pts.push(fume3dProject(X, Y, z, w, h, yaw, horizon));
    }
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) { if (i === 0) ctx.moveTo(pts[i].x, pts[i].y); else ctx.lineTo(pts[i].x, pts[i].y); }
    ctx.strokeStyle = k === 1 ? 'rgba(255,224,168,' + (0.30 + bass * 0.28).toFixed(3) + ')' : 'rgba(92,224,255,' + (0.15 + bass * 0.22).toFixed(3) + ')';
    ctx.lineWidth = 1.3 + k * 0.4;
    ctx.stroke();
    if (k === 1) {
      ctx.save();
      ctx.shadowBlur = 16;
      ctx.shadowColor = 'rgba(255,220,160,.35)';
      ctx.strokeStyle = 'rgba(255,238,200,.28)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
  fumeDust(now, 0.75);

  // 压暗画面中央，保证金色歌词可读
  ctx.globalCompositeOperation = 'source-over';
  const vig = ctx.createRadialGradient(w * 0.5, h * 0.47, 0, w * 0.5, h * 0.47, h * 0.7);
  vig.addColorStop(0, 'rgba(2,4,9,.52)');
  vig.addColorStop(0.55, 'rgba(2,4,9,.22)');
  vig.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'source-over';
}
function fumeVignette(strength) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const s = typeof strength === 'number' ? strength : 0.5;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  const g = ctx.createRadialGradient(w * 0.5, h * 0.47, 0, w * 0.5, h * 0.47, h * 0.72);
  g.addColorStop(0, 'rgba(2,4,9,' + s.toFixed(3) + ')');
  g.addColorStop(0.55, 'rgba(2,4,9,' + (s * 0.42).toFixed(3) + ')');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
function fumeNebula(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const blobs = [
    { x: 0.18, y: 0.30, r: 0.42, c: '70,190,255', a: 0.045, sp: 0.00013 },
    { x: 0.80, y: 0.23, r: 0.38, c: '255,120,185', a: 0.038, sp: -0.00010 },
    { x: 0.62, y: 0.65, r: 0.46, c: '255,190,110', a: 0.033, sp: 0.00008 },
    { x: 0.28, y: 0.76, r: 0.34, c: '90,255,215', a: 0.028, sp: -0.00012 },
  ];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    const x = w * (b.x + Math.sin(now * b.sp + i * 1.8) * 0.045);
    const y = h * (b.y + Math.cos(now * b.sp * 0.8 + i) * 0.035);
    const rr = h * b.r * (1 + bass * 0.08);
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
    g.addColorStop(0, 'rgba(' + b.c + ',' + (b.a * (0.7 + bass * 1.4)).toFixed(3) + ')');
    g.addColorStop(0.55, 'rgba(' + b.c + ',' + (b.a * 0.42).toFixed(3) + ')');
    g.addColorStop(1, 'rgba(' + b.c + ',0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rr, y - rr, rr * 2, rr * 2);
  }
  ctx.restore();
}
function fumeCosmicSky(now) {
  const ctx = fumeCtx;
  const w = innerWidth, h = innerHeight;
  const g = ctx.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.46, h * 0.82);
  g.addColorStop(0, 'rgba(19,48,82,.46)');
  g.addColorStop(0.42, 'rgba(6,16,34,.3)');
  g.addColorStop(1, 'rgba(1,3,8,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  fumeNebula(now);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 3; k++) {
    const baseY = h * (0.24 + k * 0.075);
    ctx.beginPath();
    for (let x = -30; x <= w + 30; x += 24) {
      const y = baseY + Math.sin(x * 0.0048 + now * 0.0004 + k * 2.1) * h * 0.03 + Math.sin(x * 0.0015 - now * 0.00025) * h * 0.018;
      if (x === -30) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = k === 1 ? 'rgba(255,135,185,.05)' : 'rgba(70,205,255,.045)';
    ctx.lineWidth = 28 + k * 10;
    ctx.stroke();
  }
  // 体积光
  for (let k = 0; k < 6; k++) {
    const a = -Math.PI * 0.66 + k * (Math.PI * 1.32 / 5) + Math.sin(now * 0.0004 + k) * 0.035;
    const cx = w * 0.5, cy = h * 0.44;
    const len = Math.max(w, h) * 1.1;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
    ctx.strokeStyle = k % 2 ? 'rgba(90,215,255,.018)' : 'rgba(255,197,132,.02)';
    ctx.lineWidth = 34 + k * 7;
    ctx.stroke();
  }
  ctx.restore();
}
function fumeDust(now, scale) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const mul = typeof scale === 'number' ? scale : 0.55;
  fumeEnsureParticles();
  fumeEnsureBokeh();
  if (!fumeLastParticleTs) fumeLastParticleTs = now;
  const dt = Math.min(0.05, Math.max(0, (now - fumeLastParticleTs) / 1000));
  fumeLastParticleTs = now;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  if (bass > 0.5 && now - fumeLastBurst > 210) {
    fumeLastBurst = now;
    fumeSpawnSpark(5);
  }
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // 前景散景：大颗、慢速、低透明度，制造景深
  for (let i = 0; i < fumeBokeh.length; i++) {
    const b = fumeBokeh[i];
    b.x += (b.vx + Math.sin(now * 0.0004 + b.tw) * 5) * dt;
    b.y -= (b.vy + bass * 8) * dt;
    if (b.y < -40) { b.y = h + 30; b.x = Math.random() * w; }
    if (b.x < -40) b.x = w + 30; else if (b.x > w + 40) b.x = -30;
    const tw = 0.55 + 0.45 * Math.sin(now * 0.001 + b.tw);
    const aa = Math.min(0.12, b.a * (0.7 + bass * 1.8 + vocal * 0.5) * tw * mul);
    const rr = b.r * (1 + bass * 0.22);
    ctx.beginPath();
    ctx.fillStyle = 'rgba(' + b.color + ',' + aa.toFixed(3) + ')';
    ctx.arc(b.x, b.y, rr, 0, Math.PI * 2);
    ctx.fill();
    if (b.glow) {
      ctx.beginPath();
      ctx.fillStyle = 'rgba(' + b.color + ',' + (aa * 0.35).toFixed(3) + ')';
      ctx.arc(b.x, b.y, rr * 1.9, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 节拍冲击环
  if (bass > 0.5 && now - fumeLastRing > 260) {
    fumeLastRing = now;
    fumeBeatRings.push({ t: now });
  }
  fumeBeatRings = fumeBeatRings.filter((r) => now - r.t < 1500);
  for (const r of fumeBeatRings) {
    const age = (now - r.t) / 1500;
    const radius = age * Math.max(w, h) * 0.52;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(255,215,155,' + (0.13 * (1 - age) * (0.5 + bass)).toFixed(3) + ')';
    ctx.lineWidth = 1.2;
    ctx.arc(w * 0.5, h * 0.47, radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 带前后景深的小粒子
  for (let i = 0; i < fumeParticles.length; i++) {
    const p = fumeParticles[i];
    p.x += (p.vx + Math.sin(now * 0.0006 + p.tw) * 8) * dt;
    p.y -= (p.vy * 0.55 + bass * 14 + vocal * 5) * dt;
    if (p.y < -10) { p.y = h + 8; p.x = Math.random() * w; }
    if (p.x < -10) p.x = w + 8; else if (p.x > w + 10) p.x = -8;
    const z = typeof p.z === 'number' ? p.z : 0.5;
    const tw = 0.5 + 0.5 * Math.sin(now * 0.0015 + p.tw);
    const aa = Math.min(0.7, p.a * (0.3 + z * 0.75) * (0.35 + bass * 0.6 + vocal * 0.24) * tw * mul);
    const rr = Math.max(0.4, p.r * (0.35 + z * 1.65) * (1 + bass * 1.1));
    ctx.beginPath();
    ctx.fillStyle = 'rgba(' + p.color + ',' + aa.toFixed(3) + ')';
    ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
    ctx.fill();
    if (p.glow) {
      ctx.beginPath();
      ctx.fillStyle = 'rgba(' + p.color + ',' + (aa * 0.18).toFixed(3) + ')';
      ctx.arc(p.x, p.y, rr * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 偶尔划过的光迹
  if (now - fumeLastMeteor > 4200 && Math.random() < 0.22) {
    fumeLastMeteor = now;
    const n = 1 + (Math.random() < 0.35 ? 1 : 0);
    for (let i = 0; i < n; i++) {
      const fromLeft = Math.random() < 0.5;
      fumeMeteors.push({
        x: fromLeft ? -20 : w + 20,
        y: h * (0.08 + Math.random() * 0.34),
        vx: (fromLeft ? 1 : -1) * (240 + Math.random() * 260),
        vy: 70 + Math.random() * 90,
        life: 1.4 + Math.random() * 0.5,
        max: 1.9,
      });
    }
  }
  if (fumeMeteors.length) {
    for (const m of fumeMeteors) {
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.life -= dt;
      if (m.life <= 0) continue;
      const tail = 0.16 + (1 - m.life / m.max) * 0.3;
      const tx = m.x - m.vx * tail;
      const ty = m.y - m.vy * tail;
      const g = ctx.createLinearGradient(tx, ty, m.x, m.y);
      g.addColorStop(0, 'rgba(100,210,255,0)');
      g.addColorStop(0.55, 'rgba(190,238,255,.18)');
      g.addColorStop(1, 'rgba(255,240,205,.72)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(m.x, m.y);
      ctx.stroke();
    }
    fumeMeteors = fumeMeteors.filter((m) => m.life > 0);
  }
  ctx.restore();
}
function fumeDrawTunnel(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  fumeCosmicSky(now);
  const cx = w * 0.5, cy = h * 0.46;
  const shake = bass * 2.6 + vocal * 1.2;
  ctx.save();
  ctx.translate(Math.sin(now * 0.011) * shake, Math.cos(now * 0.016) * shake);
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 0.48);
  core.addColorStop(0, 'rgba(255,232,185,' + (0.12 + bass * 0.14).toFixed(3) + ')');
  core.addColorStop(0.36, 'rgba(72,205,255,.055)');
  core.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, w, h);

  const rings = 22;
  for (let k = 0; k < rings; k++) {
    const t = k / (rings - 1);
    const z = 2.9 * (1 - t) + 0.12;
    const s = 3.6 / (3.6 + z);
    const R = h * 0.33 * s * (1 + bass * 0.06);
    const rot = now * 0.00022 + (1 - t) * 0.7;
    ctx.beginPath();
    for (let a = 0; a <= Math.PI * 2 + 0.06; a += 0.055) {
      const bin = Math.min(63, Math.floor((a / (Math.PI * 2)) * 63));
      const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
      const rr = R * (1 + amp * 0.22) + Math.sin(a * 5 + now * 0.0012 + k) * h * 0.004;
      const x = cx + Math.cos(a + rot) * rr * 1.6;
      const y = cy + Math.sin(a + rot) * rr * 0.6;
      if (a === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = fume3dColor(t, 0.07 + 0.3 * t + bass * 0.05);
    ctx.lineWidth = 0.7 + 1.8 * t;
    ctx.stroke();
  }
  for (let q = 0; q < 16; q++) {
    const a = (q / 16) * Math.PI * 2 + now * 0.00008;
    const x0 = cx + Math.cos(a) * h * 0.07;
    const y0 = cy + Math.sin(a) * h * 0.026;
    const x1 = cx + Math.cos(a) * h * 0.38;
    const y1 = cy + Math.sin(a) * h * 0.145;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = q % 3 === 0 ? 'rgba(255,218,160,' + (0.035 + bass * 0.08).toFixed(3) + ')' : 'rgba(80,220,255,' + (0.025 + bass * 0.06).toFixed(3) + ')';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }
  ctx.restore();
  fumeDust(now, 0.5);
  fumeVignette(0.5);
}
function fumeDrawCity(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  fumeCosmicSky(now);
  const horizon = h * (0.55 + Math.sin(now * 0.0008) * 0.004);
  const yaw = Math.sin(now * 0.00015) * 0.11 + bass * 0.012;
  const shake = bass * 2.4 + vocal;
  ctx.save();
  ctx.translate(Math.sin(now * 0.011) * shake, Math.cos(now * 0.016) * shake);
  const sun = ctx.createRadialGradient(w * 0.5, horizon, 0, w * 0.5, horizon, h * 0.36);
  sun.addColorStop(0, 'rgba(255,224,170,' + (0.16 + bass * 0.16).toFixed(3) + ')');
  sun.addColorStop(0.5, 'rgba(65,190,255,.04)');
  sun.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  for (let gz = 0; gz <= 3.1; gz += 0.34) {
    const a = fume3dProject(-2.2, 0, gz, w, h, yaw, horizon);
    const b = fume3dProject(2.2, 0, gz, w, h, yaw, horizon);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(62,160,255,.06)'; ctx.lineWidth = 0.8; ctx.stroke();
  }
  for (let gx = -2.2; gx <= 2.2; gx += 0.4) {
    const a = fume3dProject(gx, 0, 0.1, w, h, yaw, horizon);
    const b = fume3dProject(gx, 0, 3.1, w, h, yaw, horizon);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = 'rgba(62,160,255,.045)'; ctx.lineWidth = 0.8; ctx.stroke();
  }
  const rows = 20, cols = 52;
  const grid = [];
  for (let r = 0; r < rows; r++) {
    const z = 2.9 * (1 - r / (rows - 1)) + 0.1;
    const hi = Math.max(0, rows - 1 - r);
    const hist = fumeHistory.length ? fumeHistory[Math.min(fumeHistory.length - 1, hi)] : (fumeSpectrum || null);
    const row = [];
    for (let i = 0; i < cols; i++) {
      const X = (i / (cols - 1) * 2 - 1) * 1.2;
      const bin = Math.min(63, Math.floor(i / (cols - 1) * 63));
      const amp = Math.min(0.72, hist ? (hist[bin] || 0) : 0);
      const Y = 0.10 + amp * 1.26 + 0.04 * Math.sin(i * 0.4 + now * 0.001 + r * 0.7);
      row.push({
        amp, X, Y, z,
        bl: fume3dProject(X - 0.02, 0, z, w, h, yaw, horizon),
        br: fume3dProject(X + 0.02, 0, z, w, h, yaw, horizon),
        tl: fume3dProject(X - 0.02, Y, z, w, h, yaw, horizon),
        tr: fume3dProject(X + 0.02, Y, z, w, h, yaw, horizon),
      });
    }
    grid.push(row);
  }
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let i = 0; i < cols; i++) {
      const b = grid[r][i];
      ctx.beginPath();
      ctx.moveTo(b.bl.x, b.bl.y);
      ctx.lineTo(b.tl.x, b.tl.y);
      ctx.lineTo(b.tr.x, b.tr.y);
      ctx.lineTo(b.br.x, b.br.y);
      ctx.closePath();
      ctx.fillStyle = fume3dColor(t, 0.025 + 0.06 * t + b.amp * 0.035);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(b.tl.x, b.tl.y);
      ctx.lineTo(b.tr.x, b.tr.y);
      ctx.strokeStyle = fume3dColor(t, 0.20 + 0.42 * t + b.amp * 0.12);
      ctx.lineWidth = 0.8 + t * 0.9;
      ctx.stroke();
      if (t > 0.72 && b.amp > 0.25) {
        ctx.beginPath();
        ctx.fillStyle = 'rgba(255,226,170,' + (0.2 + b.amp * 0.4).toFixed(3) + ')';
        ctx.arc((b.tl.x + b.tr.x) / 2, (b.tl.y + b.tr.y) / 2, 1 + b.amp * 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
  fumeDust(now, 0.45);
  fumeVignette(0.55);
}
function fumeDrawOrbit(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  fumeCosmicSky(now);
  const cx = w * 0.5, cy = h * 0.47;
  const base = h * 0.17;
  const shake = bass * 2.4 + vocal;
  ctx.save();
  ctx.translate(Math.sin(now * 0.011) * shake, Math.cos(now * 0.016) * shake);
  ctx.globalCompositeOperation = 'lighter';
  const orb = ctx.createRadialGradient(cx, cy, 0, cx, cy, base * 1.4);
  orb.addColorStop(0, 'rgba(255,232,190,' + (0.20 + bass * 0.18).toFixed(3) + ')');
  orb.addColorStop(0.3, 'rgba(255,166,100,.08)');
  orb.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = orb;
  ctx.beginPath(); ctx.arc(cx, cy, base * 1.4, 0, Math.PI * 2); ctx.fill();
  const n = 72;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + now * 0.00016;
    const bin = Math.min(63, Math.floor(i / n * 63));
    const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
    const r0 = base * 0.52;
    const r1 = base * (0.82 + amp * 0.72 + bass * 0.1);
    const x0 = cx + Math.cos(a) * r0 * 1.42;
    const y0 = cy + Math.sin(a) * r0 * 0.64;
    const x1 = cx + Math.cos(a) * r1 * 1.42;
    const y1 = cy + Math.sin(a) * r1 * 0.64;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.strokeStyle = fume3dColor(0.35 + amp * 0.55, 0.16 + amp * 0.3);
    ctx.lineWidth = 1 + amp * 1.3;
    ctx.stroke();
  }
  for (let q = 0; q < 4; q++) {
    const tilt = 0.16 + q * 0.19 + Math.sin(now * 0.0004 + q) * 0.03;
    const pts = [];
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * Math.PI * 2;
      const bin = Math.min(63, Math.floor(i / 120 * 63));
      const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
      const R = base * (1.18 + q * 0.16 + amp * 0.12);
      pts.push({
        x: cx + Math.cos(a) * R * 1.42,
        y: cy + Math.sin(a + tilt) * R * 0.62,
      });
    }
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) { if (i === 0) ctx.moveTo(pts[i].x, pts[i].y); else ctx.lineTo(pts[i].x, pts[i].y); }
    ctx.closePath();
    ctx.strokeStyle = q === 0 ? 'rgba(255,224,170,.22)' : 'rgba(86,220,255,.13)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }
  ctx.restore();
  fumeDust(now, 0.55);
  fumeVignette(0.45);
}
function fumeDrawRibbon(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  fumeCosmicSky(now);
  const horizon = h * 0.53;
  const yaw = Math.sin(now * 0.00017) * 0.16 + bass * 0.015;
  const shake = bass * 2.2 + vocal;
  ctx.save();
  ctx.translate(Math.sin(now * 0.011) * shake, Math.cos(now * 0.016) * shake);
  ctx.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 10; k++) {
    const z = 0.45 + k * 0.31;
    const pts = [];
    const steps = 110;
    for (let i = 0; i <= steps; i++) {
      const X = (i / steps * 2 - 1) * 1.3;
      const bin = Math.min(63, Math.floor(i / steps * 63));
      const amp = fumeSpectrum ? fumeSpectrum[bin] : 0;
      const Y = 0.10 + k * 0.078 + 0.12 * Math.sin(i * 0.13 + now * 0.0011 + k * 1.7) + amp * (0.5 + bass * 0.08);
      pts.push(fume3dProject(X, Y, z, w, h, yaw, horizon));
    }
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) { if (i === 0) ctx.moveTo(pts[i].x, pts[i].y); else ctx.lineTo(pts[i].x, pts[i].y); }
    const tt = k / 9;
    ctx.strokeStyle = k === 4 ? 'rgba(255,225,170,' + (0.28 + bass * 0.25).toFixed(3) + ')' : fume3dColor(tt, 0.09 + 0.14 * tt);
    ctx.lineWidth = k === 4 ? 1.7 : 1.1;
    ctx.stroke();
    if (k === 4) {
      ctx.save();
      ctx.shadowBlur = 18;
      ctx.shadowColor = 'rgba(255,218,150,.45)';
      ctx.strokeStyle = 'rgba(255,240,205,.24)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
  fumeDust(now, 0.6);
  fumeVignette(0.45);
}
function fumeEnsureVortex() {
  if (fumeVortex) return;
  fumeVortex = [];
  const colors = ['255,224,170', '90,220,255', '255,140,190', '255,245,220'];
  for (let i = 0; i < 400; i++) {
    const a = Math.random() * Math.PI * 2;
    fumeVortex.push({
      a, r: Math.sqrt(Math.random()), z: Math.random(),
      sz: 0.7 + Math.random() * 2.4, sp: 0.35 + Math.random() * 1.1,
      tw: Math.random() * 6.28, color: colors[i % colors.length],
    });
  }
}
function fumeDrawVortex(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  fumeCosmicSky(now);
  const cx = w * 0.5, cy = h * 0.47;
  const base = h * 0.3;
  const shake = bass * 2.8 + vocal;
  ctx.save();
  ctx.translate(Math.sin(now * 0.011) * shake, Math.cos(now * 0.016) * shake);
  ctx.globalCompositeOperation = 'lighter';
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, base * 0.9);
  core.addColorStop(0, 'rgba(255,230,180,' + (0.11 + bass * 0.16).toFixed(3) + ')');
  core.addColorStop(0.4, 'rgba(70,190,255,.04)');
  core.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, w, h);
  fumeEnsureVortex();
  for (let i = 0; i < fumeVortex.length; i++) {
    const p = fumeVortex[i];
    const a = p.a + now * 0.00032 * p.sp + bass * 0.02;
    const rr = base * (0.08 + p.r * 0.95) * (1 + bass * 0.18);
    const x = cx + Math.cos(a) * rr * (1.35 - p.z * 0.2);
    const y = cy + Math.sin(a) * rr * 0.56 + Math.sin(now * 0.001 + p.tw) * h * 0.018;
    const aa = (0.1 + (1 - p.z) * 0.38) * (0.5 + bass * 0.6 + vocal * 0.2);
    ctx.beginPath();
    ctx.fillStyle = 'rgba(' + p.color + ',' + aa.toFixed(3) + ')';
    ctx.arc(x, y, Math.max(0.5, p.sz * (1 + bass * 0.8)), 0, Math.PI * 2);
    ctx.fill();
    if (i % 7 === 0) {
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(' + p.color + ',' + (aa * 0.35).toFixed(3) + ')';
      ctx.lineWidth = 0.7;
      ctx.moveTo(cx + Math.cos(a - 0.08) * rr * 1.1, cy + Math.sin(a - 0.08) * rr * 0.45);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  }
  ctx.restore();
  fumeDust(now, 0.5);
  fumeVignette(0.45);
}
function fumeDraw3D(now) {
  const ctx = fumeCtx;
  if (!ctx || musicVizFade <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= musicVizFade;
  switch (fumeVizMode) {
    case 'tunnel': fumeDrawTunnel(now); break;
    case 'city': fumeDrawCity(now); break;
    case 'orbit': fumeDrawOrbit(now); break;
    case 'ribbon': fumeDrawRibbon(now); break;
    case 'vortex': fumeDrawVortex(now); break;
    default: fumeDrawTerrain(now); break;
  }
  if (fumeVizChangedAt && now - fumeVizChangedAt < 480) {
    const k = 1 - (now - fumeVizChangedAt) / 480;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(2,4,9,' + (0.6 * k).toFixed(3) + ')';
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.restore();
  }
  ctx.restore();
}
function updateVizUi() {
  const meta = FUME_VIZ_META[fumeVizMode] || FUME_VIZ_META.terrain;
  const btn = $('vizBtn');
  if (btn) btn.textContent = '音浪 · ' + meta.short;
  document.querySelectorAll('.viz-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.viz === fumeVizMode);
  });
}
function setVizMode(mode) {
  if (!FUME_VIZ_META[mode] || mode === fumeVizMode) return;
  fumeVizMode = mode;
  fumeVizChangedAt = performance.now();
  try { localStorage.setItem('folia_viz_mode', mode); } catch (_) { }
  updateVizUi();
}
function loadVizMode() {
  try {
    const saved = localStorage.getItem('folia_viz_mode');
    if (saved && FUME_VIZ_META[saved]) fumeVizMode = saved;
  } catch (_) { }
  updateVizUi();
}
function applyFumeStyle() {
  const base = FUME_STYLES[fumeStyle] || FUME_STYLES.gold;
  const pal = fumeActivePalette();
  const mood = FUME_MOODS[fumeMood] || FUME_MOODS.calm;
  document.documentElement.style.setProperty('--style-accent', pal.accent);
  document.documentElement.style.setProperty('--style-soft', pal.soft);
  document.documentElement.style.setProperty('--mood-accent', pal.accent);
  document.documentElement.style.setProperty('--mood-soft', pal.soft);
  document.documentElement.style.setProperty('--pd-color', pal.accent);
  document.documentElement.style.setProperty('--pd-glow', pal.glow);
  const btn = $('foliaStyleBtn');
  if (btn) btn.textContent = '歌曲风格 · ' + (base.name || '浮名金');
  const pdMood = $('pdMood');
  if (pdMood) pdMood.textContent = mood.label;
  document.querySelectorAll('.style-chip[data-style]').forEach((el) => {
    el.classList.toggle('active', el.dataset.style === fumeStyle);
  });
}
function setFumeStyle(id) {
  if (!FUME_STYLES[id] || id === fumeStyle) return;
  fumeStyle = id;
  try { localStorage.setItem('folia_style', id); } catch (_) { }
  applyFumeStyle();
}
function loadFumeStyle() {
  try {
    const saved = localStorage.getItem('folia_style');
    if (saved && FUME_STYLES[saved]) fumeStyle = saved;
  } catch (_) { }
  applyFumeStyle();
}
function fumeUiEl(tag, attrs, text) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === '') continue;
      if (k === 'class') n.className = v;
      else n.setAttribute(k, v);
    }
  }
  if (text != null) n.textContent = text;
  return n;
}
const LYRIC_GLYPH_PATHS = {
  quote: '<path d="M4 7V4.5h2.5M17.5 4.5H20V7M20 17v2.5h-2.5M6.5 19.5H4V17"/><path d="M8.5 12h7" opacity="0.6"/>',
  dots: '<rect x="4" y="4" width="16" height="6.5" rx="1"/><rect x="4" y="13.5" width="16" height="6.5" rx="1" opacity="0.45"/><path d="M4 12h16" opacity="0.7"/>',
  streak: '<path d="M10 3.5 6 15M14 3.5 18 15" opacity="0.5"/><path d="M6 19h12"/>',
  spark: '<path d="M12 21v-8" opacity="0.5"/><path d="M12 9V4M12 9l3.5-3.5M12 9l-3.5-3.5M12 9h5M12 9H7M12 9l3.5 3.5M12 9l-3.5 3.5"/>',
  window: '<path d="M4 20V11h11v9"/><path d="M6.5 11V8.5h6V11" opacity="0.6"/><path d="M9 20v-4.5h3V20" opacity="0.6"/><path d="M18 4l-1.2 3M21 6l-1.2 3M18.5 11l-1.2 3" opacity="0.5"/>',
  fog: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M7 14c2-3.5 4-3.5 5 0s3 3 5-1" opacity="0.6"/><path d="M8 8v1.5M15.5 7.5v2" opacity="0.5"/>',
  overlap: '<path d="M4.5 10.5a4 4 0 0 1 7.2-2.4c.9 1.1 1.9 1.1 2.8.3a3 3 0 1 1 1.2 5c-1.6-.5-2.7.2-3.4 1.4A4 4 0 0 1 4.5 10.5z"/><circle cx="19.5" cy="6" r="1" opacity="0.6"/><path d="M5 20h.01M9 20h.01M13 20h.01M17 20h.01" opacity="0.5"/>',
  line: '<path d="M6 7.5h9" opacity="0.3"/><path d="M1 12h22"/><path d="M9 16.5h9" opacity="0.3"/>',
  heart: '<circle cx="9.5" cy="12.5" r="3.5"/><path d="M4 6.5h3.5" opacity="0.45"/><path d="M16 8h4" opacity="0.45"/><path d="M15 17h4.5" opacity="0.45"/>',
  steps: '<path d="M4 7h7"/><path d="M8.5 12h7" opacity="0.7"/><path d="M13 17h7" opacity="0.45"/>',
  dash: '<path d="M6 7.5h9" opacity="0.3"/><path d="M1 12h22"/><path d="M9 16.5h9" opacity="0.3"/>',
  speech: '<rect x="3" y="5" width="12" height="6" rx="3"/><rect x="9" y="13.5" width="12" height="6" rx="3" opacity="0.5"/>',
  loop: '<ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(-18 12 12)"/><circle cx="18" cy="9" r="1.5" fill="currentColor" stroke="none"/>',
  wave: '<path d="M3 9.5h7"/><path d="M3 13.5h5" opacity="0.55"/><rect x="14" y="5" width="7" height="14" rx="1.5" opacity="0.55"/>'
};
const LYRIC_MOVE_GLYPH = {
  float: 'dash', wave: 'wave', bounce: 'spark', drift: 'overlap', swing: 'wave', spin: 'loop',
  pulse: 'heart', impact: 'spark', stair: 'steps', waterfall: 'fog', orbit: 'loop', glitch: 'spark',
  shake: 'line', flip: 'dash', flow: 'line', spark: 'spark', flicker: 'window', jitter: 'line'
};
function fumeLyricGlyph(spec) {
  const key = spec.glyph || LYRIC_MOVE_GLYPH[spec.move] || (spec.reveal === 'type' ? 'quote' : 'line');
  const inner = LYRIC_GLYPH_PATHS[key] || LYRIC_GLYPH_PATHS.line;
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + inner + '</svg>';
}
function updateLyricPreview() {
  const textEl = $('lyricPreviewText');
  if (!textEl) return;
  const spec = FUME_LYRIC_SPEC[fumeLyricAnim] || FUME_LYRIC_STYLES[0];
  const raw = (typeof lyricLineText === 'function' && lyricActiveIdx >= 0) ? lyricLineText(lyricActiveIdx) : '';
  const line = raw && raw.trim() ? raw.trim() : '';
  const sample = line || '时光匆匆\n却没有遗失过去';
  textEl.innerHTML = '';
  if (spec.scene === 'firework') {
    const colors = ['#e94f47', '#3f7ed8', '#f29232', '#2fa9b0', '#55a35a', '#d34a9c', '#f2c34e', '#6c5ce7'];
    [...sample.replace(/\s+/g, '')].forEach((ch, i) => {
      const b = document.createElement('span');
      b.className = 'pv-badge';
      b.textContent = ch;
      b.style.setProperty('--bc', colors[i % colors.length]);
      b.style.setProperty('--bd', (i * 0.045).toFixed(2) + 's');
      textEl.appendChild(b);
    });
  } else {
    textEl.textContent = sample;
  }
  textEl.dataset.move = spec.move || 'none';
  textEl.dataset.glow = spec.glow || 'soft';
  textEl.dataset.reveal = spec.reveal || 'none';
  textEl.dataset.color = spec.color || 'base';
  const preview = $('lyricPreview');
  if (preview) preview.dataset.scene = '';
  textEl.classList.toggle('is-badges', spec.scene === 'firework');
  textEl.style.setProperty('--ls-amp', Math.max(2, spec.amp || 4) + 'px');
  textEl.style.setProperty('--ls-dur', (2.8 / Math.max(0.35, spec.speed || 1)).toFixed(2) + 's');
  textEl.style.setProperty('--ls-scale', String(spec.scale || 0.06));
  const meta = $('lyricPreviewMeta');
  if (meta) meta.textContent = '歌词 · ' + spec.label + ' · ' + spec.cat;
}
function renderLyricMenu() {
  const cats = $('lyricCats');
  const grid = $('lyricGrid');
  const count = $('lyricAnimCount');
  if (count) count.textContent = String(FUME_LYRIC_STYLES.length);
  if (!cats || !grid) return;
  cats.innerHTML = '';
  for (const cat of FUME_LYRIC_CATS) {
    cats.appendChild(fumeUiEl('button', {
      class: 'lyric-cat' + (cat === fumeLyricCat ? ' active' : ''),
      type: 'button', 'data-lyric-cat': cat
    }, cat));
  }
  grid.innerHTML = '';
  const list = FUME_LYRIC_STYLES.filter((s) => fumeLyricCat === '全部' || s.cat === fumeLyricCat);
  for (const s of list) {
    const card = fumeUiEl('button', {
      class: 'lyric-style-card' + (s.id === fumeLyricAnim ? ' active' : ''),
      type: 'button', 'data-lyric': s.id, title: s.cat + ' · ' + s.label
    });
    const demo = fumeUiEl('span', { class: 'ls-glyph' });
    demo.dataset.move = s.move;
    demo.dataset.glow = s.glow;
    demo.dataset.reveal = s.reveal;
    demo.dataset.color = s.color;
    demo.style.setProperty('--ls-amp', Math.max(2, s.amp || 4) + 'px');
    demo.style.setProperty('--ls-dur', (2.8 / Math.max(0.35, s.speed || 1)).toFixed(2) + 's');
    demo.style.setProperty('--ls-scale', String(s.scale || 0.06));
    demo.innerHTML = fumeLyricGlyph(s);
    card.appendChild(demo);
    card.appendChild(fumeUiEl('span', { class: 'ls-name' }, s.label));
    grid.appendChild(card);
  }
}
function applyLyricAnim() {
  const btn = $('foliaLyricBtn');
  if (btn) btn.textContent = '歌词 · ' + (FUME_LYRIC_ANIMS[fumeLyricAnim] || '浮光');
  const grid = $('lyricGrid');
  if (!grid || !grid.childElementCount) renderLyricMenu();
  document.querySelectorAll('.lyric-style-card').forEach((el) => {
    el.classList.toggle('active', el.dataset.lyric === fumeLyricAnim);
  });
  updateLyricPreview();
}
function setLyricAnim(id) {
  if (!FUME_LYRIC_ANIMS[id] || id === fumeLyricAnim) return;
  fumeLyricAnim = id;
  try { localStorage.setItem('folia_lyric_anim', id); } catch (_) { }
  applyLyricAnim();
}
function loadLyricAnim() {
  try {
    const saved = localStorage.getItem('folia_lyric_anim');
    if (saved && FUME_LYRIC_ANIMS[saved]) fumeLyricAnim = saved;
  } catch (_) { }
  renderLyricMenu();
  applyLyricAnim();
}
function renderFontMenu() {
  const grid = $('fontGrid');
  const count = $('fontAnimCount');
  if (count) count.textContent = String(FUME_FONT_ANIMS.length);
  if (!grid) return;
  grid.innerHTML = '';
  for (const s of FUME_FONT_ANIMS) {
    grid.appendChild(fumeUiEl('button', {
      class: 'style-chip' + (s.id === fumeFontAnim ? ' active' : ''),
      type: 'button', 'data-font': s.id, title: s.label
    }, s.label));
  }
}
function applyFontAnim() {
  const btn = $('foliaFontBtn');
  const spec = FUME_FONT_SPEC[fumeFontAnim];
  if (btn) btn.textContent = '字体动画 · ' + (spec ? spec.label : '浮动');
  document.querySelectorAll('[data-font]').forEach((el) => {
    el.classList.toggle('active', el.dataset.font === fumeFontAnim);
  });
}
function setFontAnim(id) {
  if (!FUME_FONT_SPEC[id] || id === fumeFontAnim) return;
  fumeFontAnim = id;
  try { localStorage.setItem('folia_font_anim', id); } catch (_) { }
  applyFontAnim();
}
function loadFontAnim() {
  try {
    const saved = localStorage.getItem('folia_font_anim');
    if (saved && FUME_FONT_SPEC[saved]) fumeFontAnim = saved;
  } catch (_) { }
  renderFontMenu();
  applyFontAnim();
}
let pdWaveRaf = 0;
function initPdWave() {
  const cv = $('pdWave');
  if (!cv || pdWaveRaf) return;
  const ctx = cv.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  let w = 236, h = 46;
  const resize = () => {
    w = cv.clientWidth || 236;
    h = cv.clientHeight || 46;
    cv.width = Math.max(1, Math.round(w * dpr));
    cv.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  addEventListener('resize', resize);
  const draw = () => {
    if (document.body.classList.contains('has-mwp')) { pdWaveRaf = requestAnimationFrame(draw); return; }
    const pal = fumeActivePalette();
    const now = performance.now() * 0.001;
    const bass = Math.max(0, lastBass || 0);
    const vocal = Math.max(0, lastVocal || 0);
    const energy = Math.max(0, lastEnergy || 0);
    const amp = 2.5 + bass * 20 + energy * 9 + vocal * 7;
    ctx.clearRect(0, 0, w, h);
    ctx.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      for (let x = 0; x <= w; x += 3) {
        const t = x / w;
        const env = Math.sin(t * Math.PI);
        const y = h * 0.64 + Math.sin(t * Math.PI * (2 + k * 1.5) + now * (0.9 + k * 0.28) + k * 1.7) * amp * env;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.globalAlpha = (0.20 + k * 0.12) * (0.55 + bass * 0.45);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 1 + k * 0.5;
      ctx.stroke();
    }
    // 随低频扩散的水波环
    for (let k = 0; k < 3; k++) {
      const p = (now * 0.22 + k / 3) % 1;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.78, 12 + p * w * 0.34, 2.5 + p * 7, 0, 0, Math.PI * 2);
      ctx.globalAlpha = (1 - p) * (0.13 + bass * 0.28);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const brand = document.querySelector('#foliaPd b');
    if (brand) brand.style.transform = 'translateY(' + (-bass * 3.2).toFixed(2) + 'px) scale(' + (1 + bass * 0.025).toFixed(3) + ')';
    pdWaveRaf = requestAnimationFrame(draw);
  };
  draw();
}function initVizEvents() {
  const btn = $('vizBtn'), menu = $('vizMenu');
  const sbtn = $('foliaStyleBtn'), smenu = $('foliaStyleMenu');
  const closeMenus = () => {
    if (menu) menu.classList.remove('show');
    if (smenu) smenu.classList.remove('show');
  };
  if (btn && menu) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenus();
      menu.classList.add('show');
    });
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-viz]');
      if (item) {
        setVizMode(item.dataset.viz);
        menu.classList.remove('show');
      }
      e.stopPropagation();
    });
  }
  if (sbtn && smenu) {
    sbtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenus();
      smenu.classList.add('show');
    });
    smenu.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-style]');
      if (chip) {
        setFumeStyle(chip.dataset.style);
        smenu.classList.remove('show');
      }
      e.stopPropagation();
    });
  }

  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenus();
  });
}
function fumeEnsureParticles() {
  if (fumeParticles) return;
  const moodColors = fumeMoodParticleColors();
  const colors = [moodColors[0], moodColors[1], moodColors[2], moodColors[0]];
  fumeParticles = [];
  for (let i = 0; i < 96; i++) {
    fumeParticles.push({
      x: Math.random() * innerWidth, y: Math.random() * innerHeight,
      r: 0.4 + Math.random() * 2.2, vx: (Math.random() - 0.5) * 9,
      vy: 4 + Math.random() * 13, a: 0.12 + Math.random() * 0.5,
      tw: Math.random() * 6.28, color: colors[i % colors.length], glow: i % 7 === 0,
      z: Math.random(),
    });
  }
}
function fumeEnsureBokeh() {
  if (fumeBokeh) return;
  const moodColors = fumeMoodParticleColors();
  const colors = [moodColors[0], moodColors[1], moodColors[2], moodColors[0]];
  fumeBokeh = [];
  for (let i = 0; i < 28; i++) {
    fumeBokeh.push({
      x: Math.random() * innerWidth, y: Math.random() * innerHeight,
      r: 5 + Math.random() * 22, vx: (Math.random() - 0.5) * 11,
      vy: -(2 + Math.random() * 8), a: 0.025 + Math.random() * 0.055,
      tw: Math.random() * 6.28, color: colors[i % colors.length], glow: i % 5 === 0,
    });
  }
}
function fumeSpawnSpark(n) {
  fumeEnsureParticles();
  for (let i = 0; i < n; i++) {
    fumeParticles.push({
      x: innerWidth / 2 + (Math.random() - 0.5) * innerWidth * 0.34,
      y: innerHeight * 0.47 + (Math.random() - 0.5) * innerHeight * 0.22,
      r: 0.8 + Math.random() * 1.9, vx: (Math.random() - 0.5) * 70,
      vy: 24 + Math.random() * 60, a: 0.55 + Math.random() * 0.4,
      tw: Math.random() * 6.28, color: '255,226,165', glow: true, spark: 1,
    });
  }
  if (fumeParticles.length > 190) fumeParticles.splice(0, fumeParticles.length - 190);
}
function fumeDrawBackground(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  fumeEnsureParticles();
  if (!fumeLastParticleTs) fumeLastParticleTs = now;
  const dt = Math.min(0.05, Math.max(0, (now - fumeLastParticleTs) / 1000));
  fumeLastParticleTs = now;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  const shake = bass * 2.6 + vocal * 1.4;
  const sx = Math.sin(now * 0.011) * shake;
  const sy = Math.cos(now * 0.016) * shake;

  ctx.save();
  ctx.translate(sx, sy);
  const glow = ctx.createRadialGradient(w / 2, h * 0.47, 0, w / 2, h * 0.47, Math.max(w, h) * 0.62);
  glow.addColorStop(0, 'rgba(255,224,165,' + (0.035 + bass * 0.11 + vocal * 0.04).toFixed(3) + ')');
  glow.addColorStop(0.45, 'rgba(243,212,154,' + (0.018 + bass * 0.045).toFixed(3) + ')');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(-w * 0.25, -h * 0.25, w * 1.5, h * 1.5);

  if (bass > 0.5 && now - fumeLastBurst > 190) {
    fumeLastBurst = now;
    fumeRipples.push({ t: now });
    fumeSpawnSpark(6);
  }
  fumeRipples = fumeRipples.filter((r) => now - r.t < 1800);
  for (const r of fumeRipples) {
    const age = (now - r.t) / 1800;
    const radius = age * Math.max(w, h) * 0.55;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(243,212,154,' + (0.18 * (1 - age) * (0.45 + bass)).toFixed(3) + ')';
    ctx.lineWidth = 1.2;
    ctx.arc(w / 2, h * 0.47, radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'lighter';
  for (const p of fumeParticles) {
    p.x += (p.vx + Math.sin(now * 0.0006 + p.tw) * 10) * dt;
    p.y -= (p.vy + bass * 20 + vocal * 8) * dt;
    if (p.y < -12) { p.y = h + 10; p.x = Math.random() * w; }
    if (p.x < -12) p.x = w + 10;
    else if (p.x > w + 12) p.x = -10;
    const tw = 0.55 + 0.45 * Math.sin(now * 0.0015 + p.tw);
    const rr = p.r * (1 + bass * 1.45 + vocal * 0.45);
    const aa = Math.min(0.85, p.a * (0.55 + bass * 0.65 + vocal * 0.3) * tw);
    ctx.beginPath();
    ctx.fillStyle = 'rgba(' + p.color + ',' + aa.toFixed(3) + ')';
    ctx.arc(p.x, p.y, Math.max(0.4, rr), 0, Math.PI * 2);
    ctx.fill();
    if (p.glow) {
      ctx.beginPath();
      ctx.fillStyle = 'rgba(' + p.color + ',' + (aa * 0.16).toFixed(3) + ')';
      ctx.arc(p.x, p.y, Math.max(1.5, rr * 3.4), 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.restore();
}
function fumePopVariant(idx, text) {
  const n = Array.from(text || '').filter((c) => c.trim()).length;
  let v = (idx * 5 + n * 3 + (text || '').length) % 7;
  if ((v === 2 || v === 5) && n > 10) v = 3;
  return v;
}
function fumePopLayout(text, idx) {
  const ctx = fumeCtx;
  if (!ctx) return null;
  const variant = fumePopVariant(idx, text);
  const sizeScale = [0.86, 1.0, 1.16, 0.92, 1.08][Math.abs(idx) % 5];
  if (variant === 2 || variant === 5) {
    const chars = Array.from(text || '');
    const size = Math.round(Math.max(20, Math.min(64, (innerHeight * 0.46 / Math.max(1, chars.length * 1.12)) * sizeScale)));
    return { variant, vertical: true, chars, size, lineH: Math.round(size * 1.16), sizeScale, key: text + '|v|' + idx + '|' + innerWidth + 'x' + innerHeight };
  }
  const maxW = Math.max(220, innerWidth * 0.76);
  let size = Math.round(Math.min(88, Math.max(32, (innerWidth / 13.5) * sizeScale)));
  let lines = null;
  for (; size >= 22; size -= 2) {
    ctx.font = fumeFont(size);
    lines = fumeWrap(ctx, text, maxW);
    if (lines.length <= 3) break;
  }
  if (!lines || !lines.length) return null;
  const lineH = Math.round(size * 1.28);
  return { variant, vertical: false, size, lineH, lines, sizeScale, key: text + '|' + variant + '|' + size + '|' + innerWidth + 'x' + innerHeight };
}
function fumeFireworkChar(ctx, ch, x, y, gi, cut, size) {
  const colors = ['#e94f47', '#3f7ed8', '#f29232', '#2fa9b0', '#55a35a', '#d34a9c', '#f2c34e', '#6c5ce7'];
  const col = colors[gi % colors.length];
  const r = size * 0.52;
  const isCur = gi === cut;
  const isSung = gi < cut;
  const startedAt = fumePopState && fumePopState.start ? fumePopState.start : performance.now();
  const t = Math.max(0, Math.min(1, (performance.now() - startedAt - gi * 46) / 340));
  const pop = t >= 1 ? 1 : 0.28 + 0.72 * (1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(pop, pop);
  ctx.globalAlpha *= t * (isSung ? 1 : (isCur ? 1 : 0.72));
  // 硬阴影（Folia hanabi 的 hardShadow）
  ctx.beginPath();
  ctx.fillStyle = 'rgba(0,0,0,.34)';
  ctx.arc(r * 0.1, r * 0.13, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.fillStyle = col;
  ctx.shadowColor = col;
  ctx.shadowBlur = isCur ? 24 + (lastVocal || 0) * 30 : 10;
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,.92)';
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,.4)';
  ctx.shadowBlur = 4;
  ctx.font = fumeFont(size * 0.62);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ch, 0, 1);
  ctx.restore();
}
function fumeCharPaint(ctx, ch, x, y, rot, gi, cut, deep, mode) {
  const pal = fumeActivePalette();
  const prevAlpha = ctx.globalAlpha;
  const spec = mode ? FUME_LYRIC_SPEC[mode] : null;
  const anim = spec;
  if (spec && spec.scene === 'firework') {
    const size = fumePopState && fumePopState.layout ? fumePopState.layout.size : 52;
    fumeFireworkChar(ctx, ch, x, y, gi, cut, size);
    ctx.globalAlpha = prevAlpha;
    return;
  }
  if (anim && (anim.reveal === 'type' || anim.reveal === 'stagger') && cut < 900 && gi > cut) return;
  const nowS = performance.now() * 0.001;
  let mx = 0, my = 0, rotAdd = 0, scaleAdd = 1;
  if (anim) {
    const amp = anim.amp || 0;
    const speed = anim.speed || 1;
    const phase = anim.phase || 0.62;
    switch (anim.move) {
      case 'float': my = Math.sin(nowS * speed + gi * 0.55 + phase) * amp; break;
      case 'wave': my = Math.sin(nowS * speed * 1.4 + gi * phase) * amp; mx = Math.cos(nowS * speed + gi * 0.35) * amp * 0.25; break;
      case 'bounce': my = Math.abs(Math.sin(nowS * speed + gi * 0.6)) * amp; break;
      case 'drift': mx = Math.sin(nowS * speed + gi * 0.4) * amp; my = Math.cos(nowS * speed * 0.8 + gi * 0.3) * amp * 0.6; break;
      case 'shake': mx = Math.sin(nowS * speed * 9 + gi * 2.1) * amp; my = Math.cos(nowS * speed * 11 + gi * 1.7) * amp * 0.6; break;
      case 'swing': rotAdd = Math.sin(nowS * speed * 1.6 + gi * 0.55) * amp; break;
      case 'spin': rotAdd = Math.sin(nowS * speed + gi * 0.7) * 1.15; break;
      case 'flip': scaleAdd = 0.78 + Math.abs(Math.cos(nowS * speed + gi * 0.5)) * 0.22; break;
      case 'impact': my = -Math.abs(Math.sin(nowS * speed + gi * 0.4)) * amp; scaleAdd = 1 + Math.abs(Math.sin(nowS * speed + gi * 0.4)) * 0.06; break;
      case 'stair': my = (gi % 5) * 1.6 + Math.sin(nowS * speed + gi) * 1.2; break;
      case 'waterfall': my = (gi % 6) * 1.8 + Math.sin(nowS * speed + gi * 0.4) * 1.4; break;
      case 'orbit': mx = Math.cos(nowS * speed + gi * 0.6) * amp; my = Math.sin(nowS * speed + gi * 0.6) * amp; break;
      case 'pulse': scaleAdd = 1 + Math.sin(nowS * speed + gi * 0.3) * (anim.scale || 0.05); break;
      case 'jitter': mx = Math.sin(gi * 91.7 + nowS * 25) * amp; my = Math.cos(gi * 37.3 + nowS * 31) * amp * 0.6; break;
      case 'glitch': mx = (Math.sin(gi * 17.1 + nowS * 40) > 0 ? 1 : -1) * amp * (0.4 + 0.6 * Math.abs(Math.sin(nowS * 3 + gi))); break;
      case 'flow': mx = Math.sin(nowS * speed + gi * 0.35) * amp; my = Math.cos(nowS * speed * 0.7 + gi * 0.25) * amp * 0.3; break;
      case 'rain': my = ((gi * 7 + nowS * speed * 90) % 34) * (amp / 12); break;
      case 'wind': mx = Math.sin(nowS * speed + gi * 0.3) * amp + (gi % 3) * 1.2; break;
      case 'rise': my = -((nowS * speed * 18 + gi * 9) % 34) * (amp / 14); break;
      case 'fall': my = ((nowS * speed * 18 + gi * 9) % 34) * (amp / 14); break;
      default: break;
    }
  }
  x += mx; y += my; rot += rotAdd;
  if (anim && anim.reveal === 'dissolve') {
    const d = Math.max(0, Math.min(1, (gi + 1) / Math.max(1, cut + 1)));
    ctx.globalAlpha = Math.min(1, ctx.globalAlpha * (0.35 + d * 0.65));
  }
  if (anim && anim.alpha < 1) ctx.globalAlpha = Math.min(ctx.globalAlpha, anim.alpha);
  if (anim && anim.move === 'flicker') ctx.globalAlpha = Math.min(ctx.globalAlpha, 0.35 + 0.65 * Math.abs(Math.sin(nowS * 12 + gi * 1.7)));
  const layers = typeof deep === "number" ? Math.max(1, Math.round(5 * deep)) : 5;
  const edgeScale = 1 - Math.min(0.14, Math.abs(x) / Math.max(1, innerWidth * 0.65) * 0.14);
  const vocalPulse = Math.max(0, lastVocal || 0);
  const charScale = (edgeScale * (0.96 + (((gi * 13 + 7) % 9) / 8) * 0.13) + (gi === cut ? 0.05 + vocalPulse * 0.08 : 0)) * scaleAdd;
  ctx.save();
  ctx.translate(x, y);
  if (rot) ctx.rotate(rot);
  ctx.scale(charScale, charScale);
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';
  if (anim && anim.blur) ctx.filter = 'blur(' + anim.blur.toFixed(2) + 'px)';
  if (anim && anim.ghost > 0) {
    ctx.save();
    ctx.globalAlpha = ctx.globalAlpha * anim.ghostAlpha;
    ctx.fillStyle = pal.glow;
    for (let g = 1; g <= anim.ghost; g++) {
      const off = g * 3.2;
      ctx.fillText(ch, -off, 0);
      ctx.fillText(ch, off, 0);
    }
    ctx.restore();
  }
  // 立体侧壁：向右下压出厚度
  if (!anim || anim.glow !== 'blank') {
    for (let d = layers; d >= 1; d--) {
      const near = 1 - d / layers;
      const s = pal.side;
      ctx.fillStyle = 'rgba(' + Math.round(s[0] + near * 45) + ',' + Math.round(s[1] + near * 27) + ',' + Math.round(s[2] + near * 16) + ',' + (0.22 + near * 0.26).toFixed(3) + ')';
      ctx.fillText(ch, d * 1.15, d * 1.55);
    }
    // 轻微红/青分离，制造裸眼 3D 的色散
    if (gi <= cut) {
      ctx.fillStyle = pal.chromaA;
      ctx.fillText(ch, -1.7, 0);
      ctx.fillStyle = pal.chromaB;
      ctx.fillText(ch, 1.7, 0);
    }
  }
  const isCur = gi === cut;
  const isSung = gi < cut;
  let fill = isCur ? '#ffffff' : (isSung ? pal.sung : pal.unsung);
  if (anim && (isSung || isCur)) {
    if (anim.color === 'rainbow') fill = isCur ? '#ffffff' : 'hsl(' + ((gi * 23 + nowS * 28) % 360).toFixed(1) + ',92%,74%)';
    else if (anim.color === 'fire') fill = isCur ? '#fff7e4' : '#ffad69';
    else if (anim.color === 'electric') fill = isCur ? '#ffffff' : '#a9f7ff';
    else if (anim.color === 'frost') fill = isCur ? '#ffffff' : '#d8f7ff';
    else if (anim.color === 'shadow') fill = isCur ? '#e9d9ff' : 'rgba(48,31,68,.92)';
    else if (anim.color === 'mono') fill = isCur ? '#ffffff' : '#cfd8e6';
    else if (anim.color === 'cyber') fill = isCur ? '#ffffff' : '#ff8fe0';
    else if (anim.color === 'dream') fill = isCur ? '#ffffff' : '#ffc7ef';
    else if (anim.color === 'ink') fill = isCur ? '#ffffff' : 'rgba(28,24,40,.9)';
  }
  if (anim && (isSung || isCur)) {
    const glow = anim.glow;
    if (glow !== 'soft' && glow !== 'blank') {
      ctx.shadowColor = glow === 'chroma' ? pal.chromaB : pal.glow;
      ctx.shadowBlur = glow === 'inner' ? 7 : (isCur ? 42 : 16) + vocalPulse * 28;
    }
  } else if (isCur) {
    ctx.shadowColor = pal.glow;
    ctx.shadowBlur = 24 + vocalPulse * 46;
  }
  if (anim && anim.glow === 'echo' && (isSung || isCur)) {
    ctx.save();
    ctx.globalAlpha *= 0.28;
    ctx.fillStyle = pal.glow;
    ctx.fillText(ch, -4.5, 0);
    ctx.fillText(ch, 4.5, 0);
    ctx.restore();
  }
  ctx.fillStyle = fill;
  ctx.fillText(ch, 0, 0);
  ctx.strokeStyle = isCur ? 'rgba(255,255,255,.38)' : pal.stroke;
  ctx.lineWidth = anim && anim.glow === 'outline' ? 1.5 : 0.7;
  if (anim && anim.glow === 'outline' && !isCur) ctx.strokeStyle = pal.glow;
  ctx.strokeText(ch, 0, 0);
  ctx.restore();
  ctx.globalAlpha = prevAlpha;
}
function fumeVariantPos(variant) {
  return [
    { x: 0.5, y: 0.47, rot: 0 },
    { x: 0.54, y: 0.47, rot: -0.075 },
    { x: 0.68, y: 0.49, rot: 0 },
    { x: 0.43, y: 0.47, rot: 0.02 },
    { x: 0.5, y: 0.48, rot: 0 },
    { x: 0.32, y: 0.49, rot: 0.03 },
    { x: 0.54, y: 0.46, rot: 0.11 },
  ][variant] || { x: 0.5, y: 0.47, rot: 0 };
}
function fumeGhostDraw(now) {
  const ctx = fumeCtx;
  if (!ctx || !fumeGhosts.length) return;
  fumeGhosts = fumeGhosts.filter((g) => now - g.start < 2600);
  for (const g of fumeGhosts) {
    const age = Math.min(1, (now - g.start) / 2600);
    const alpha = Math.pow(1 - age, 1.45) * 0.72;
    if (alpha <= 0.005) continue;
    const layout = g.layout;
    if (!layout) continue;
    const pos = fumeVariantPos(layout.variant);
    ctx.save();
    ctx.translate(innerWidth * pos.x, innerHeight * pos.y - age * 36);
    ctx.rotate(pos.rot + age * 0.012);
    ctx.scale(1 + age * 0.055, 1 + age * 0.055);
    ctx.filter = 'blur(' + (age * 5.5).toFixed(2) + 'px)';
    ctx.font = fumeFont(layout.size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cut = 999;
    if (layout.vertical) {
      const totalH = layout.chars.length * layout.lineH;
      const baseY = -totalH / 2 + layout.lineH / 2;
      for (let j = 0; j < layout.chars.length; j++) {
        const ch = layout.chars[j];
        if (ch === '\n') continue;
        const seed = ((j * 37 + 11) % 97) / 97;
        const drift = age * (8 + seed * 34);
        const dx = (j % 2 ? 1 : -1) * drift + Math.sin(j * 1.7) * layout.size * 0.045;
        const dy = -age * (10 + seed * 26);
        const rot = (j % 2 ? 1 : -1) * age * 0.13;
        ctx.globalAlpha = Math.max(0, alpha * (1 - age * (0.25 + seed * 0.4)));
        fumeCharPaint(ctx, ch, dx, baseY + j * layout.lineH + dy, rot, j, cut, 0.3);
      }
    } else {
      const totalH = layout.lines.length * layout.lineH;
      const baseY = -totalH / 2 + layout.lineH / 2;
      for (let k = 0; k < layout.lines.length; k++) {
        const L = layout.lines[k];
        let left = -L.width / 2;
        const y = baseY + k * layout.lineH;
        for (let j = 0; j < L.text.length; j++) {
          const ch = L.text[j];
          if (ch === '\n') continue;
          const cw = ctx.measureText(ch).width;
          const gi = L.start + j;
          const seed = ((gi * 37 + 11) % 97) / 97;
          const drift = age * (8 + seed * 30);
          const dx = (gi % 2 ? 1 : -1) * drift;
          const dy = -age * (9 + seed * 22);
          const rot = (gi % 2 ? 1 : -1) * age * 0.1;
          ctx.globalAlpha = Math.max(0, alpha * (1 - age * (0.25 + seed * 0.4)));
          fumeCharPaint(ctx, ch, left + cw / 2 + dx, y + dy, rot, gi, cut, 0.3);
          left += cw;
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }
}
function fumeRoundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function fumePopScene(ctx, layout, spec, now) {
  if (!spec || !spec.scene) return;
  const pal = fumeActivePalette();
  const [ar, ag, ab] = fumeAccentRgb();
  const accent = (a) => 'rgba(' + ar + ',' + ag + ',' + ab + ',' + (+a).toFixed(3) + ')';
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  let w = 0, h = 0, size = layout.size || 48;
  if (layout.vertical) {
    w = size * 1.2;
    h = layout.chars.length * layout.lineH;
  } else {
    w = Math.max(1, ...layout.lines.map((L) => L.width));
    h = layout.lines.length * layout.lineH;
  }
  const scene = spec.scene;
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  if (scene === 'firework') {
    const colors = ['#e94f47', '#3f7ed8', '#f29232', '#2fa9b0', '#55a35a', '#d34a9c', '#f2c34e', '#6c5ce7'];
    const cw = w + 76, ch = h + 56;
    // 背后的大光环
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,.36)';
    ctx.lineWidth = 1.3;
    ctx.beginPath(); ctx.ellipse(0, 0, w * 0.85 + 96, h * 0.8 + 82, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath(); ctx.ellipse(0, 0, w * 0.85 + 116, h * 0.8 + 100, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    // 倾斜浅色卡片
    ctx.save();
    ctx.rotate(-0.014);
    ctx.fillStyle = 'rgba(215,233,244,.94)';
    ctx.shadowColor = 'rgba(0,0,0,.5)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    fumeRoundRect(ctx, -cw / 2, -ch / 2, cw, ch, 10);
    ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(255,255,255,.95)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
    // 左侧装饰色条
    for (let i = 0; i < 7; i++) {
      const yy = -ch / 2 + (i + 0.5) * (ch / 7);
      ctx.fillStyle = colors[i % colors.length];
      ctx.globalAlpha = 0.9;
      fumeRoundRect(ctx, -cw / 2 - 28, yy - 7, 7, 14, 3);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // 纸屑与星点
    for (let i = 0; i < 34; i++) {
      const a = i * 2.399 + now * 0.00035;
      const rr = Math.max(w, h) * (0.55 + (i % 5) * 0.07);
      const px = Math.cos(a) * rr;
      const py = Math.sin(a) * rr * 0.6;
      ctx.fillStyle = colors[i % colors.length];
      ctx.globalAlpha = 0.35 + 0.3 * Math.abs(Math.sin(now * 0.001 + i));
      if (i % 3 === 0) {
        ctx.fillRect(px, py, 3.5, 2);
      } else {
        ctx.beginPath(); ctx.arc(px, py, 1.2 + (i % 3) * 0.6, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    // 四角小图标
    for (let i = 0; i < 4; i++) {
      const sx = i % 2 ? 1 : -1, sy = i < 2 ? -1 : 1;
      ctx.fillStyle = colors[(i + 2) % colors.length];
      ctx.beginPath(); ctx.arc(sx * (cw / 2 + 18), sy * (ch / 2 + 16), 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.4; ctx.stroke();
    }
  }
  if (scene === 'paper' || scene === 'paperRing') {    const cw = w + 54, ch = h + 34;
    ctx.save();
    ctx.rotate(-0.012);
    ctx.fillStyle = 'rgba(4,7,13,.58)';
    fumeRoundRect(ctx, -cw / 2, -ch / 2, cw, ch, 13);
    ctx.fill();
    ctx.strokeStyle = accent(0.52 + bass * 0.18);
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.strokeStyle = accent(0.13);
    ctx.lineWidth = 0.8;
    fumeRoundRect(ctx, -cw / 2 + 8, -ch / 2 + 8, cw - 16, ch - 16, 9);
    ctx.stroke();
    // 卡片四角
    ctx.strokeStyle = accent(0.7);
    ctx.lineWidth = 1.4;
    const k = 12;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(sx * (cw / 2 - k), sy * (ch / 2));
      ctx.lineTo(sx * (cw / 2), sy * (ch / 2));
      ctx.lineTo(sx * (cw / 2), sy * (ch / 2 - k));
      ctx.stroke();
    }
    ctx.restore();
  }
  if (scene === 'paperRing' || scene === 'ring') {
    const rx = w * 0.72 + 86, ry = h * 0.72 + 82;
    ctx.save();
    ctx.strokeStyle = accent(0.26 + bass * 0.12);
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = accent(0.5);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([Math.PI * 0.18, Math.PI * 0.07]);
    ctx.lineDashOffset = -now * 0.016;
    ctx.beginPath(); ctx.ellipse(0, 0, rx + 14, ry + 12, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.18;
    ctx.beginPath(); ctx.ellipse(0, 0, rx - 16, ry - 14, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  if (scene === 'trail') {
    ctx.save();
    for (let i = 0; i < 5; i++) {
      const yy = (i - 2) * (h * 0.16) + Math.sin(now * 0.0012 + i) * 8;
      const grad = ctx.createLinearGradient(-w * 0.9, yy, w * 0.9, yy);
      grad.addColorStop(0, accent(0));
      grad.addColorStop(0.25, accent(0.26 + i * 0.02));
      grad.addColorStop(0.75, accent(0.08));
      grad.addColorStop(1, accent(0));
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.2 + (i % 2) * 0.9;
      ctx.beginPath();
      ctx.moveTo(-w * 0.9, yy);
      ctx.bezierCurveTo(-w * 0.3, yy - 18, w * 0.3, yy + 18, w * 0.9, yy);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (scene === 'burst') {
    ctx.save();
    const rays = 18;
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2 + now * 0.00035;
      const r0 = Math.max(w, h) * 0.44;
      const r1 = r0 + 34 + Math.abs(Math.sin(now * 0.0018 + i)) * 46;
      ctx.strokeStyle = accent(0.10 + (i % 3) * 0.05);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
    for (let i = 0; i < 16; i++) {
      const a = i * 2.399 + now * 0.0008;
      const r = Math.max(w, h) * (0.42 + 0.18 * Math.abs(Math.sin(now * 0.001 + i)));
      const x = Math.cos(a) * r, y = Math.sin(a) * r * 0.72;
      ctx.fillStyle = accent(0.5 + 0.4 * Math.abs(Math.sin(now * 0.002 + i)));
      ctx.beginPath(); ctx.arc(x, y, 1.2 + (i % 3) * 0.7, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  if (scene === 'window') {
    ctx.save();
    const cw = w + 60, ch = h + 46;
    ctx.strokeStyle = accent(0.34);
    ctx.lineWidth = 1.2;
    fumeRoundRect(ctx, -cw / 2, -ch / 2, cw, ch, 8); ctx.stroke();
    ctx.lineWidth = 0.7;
    ctx.strokeStyle = accent(0.14);
    for (let i = 1; i < 5; i++) {
      const yy = -ch / 2 + (ch / 5) * i;
      ctx.beginPath(); ctx.moveTo(-cw / 2, yy); ctx.lineTo(cw / 2, yy); ctx.stroke();
    }
    for (let i = 1; i < 4; i++) {
      const xx = -cw / 2 + (cw / 4) * i;
      ctx.beginPath(); ctx.moveTo(xx, -ch / 2); ctx.lineTo(xx, ch / 2); ctx.stroke();
    }
    const flick = 0.18 + Math.abs(Math.sin(now * 0.009)) * 0.25;
    ctx.strokeStyle = accent(flick);
    ctx.lineWidth = 2;
    ctx.strokeRect(-cw / 2, -ch / 2, cw, ch);
    ctx.restore();
  }
  if (scene === 'echo') {
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = accent(0.8);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = fumeFont(size);
    const txt = lyricLineText(lyricActiveIdx) || '';
    for (const dx of [-14, 14]) {
      if (layout.vertical) {
        const baseY = -(layout.chars.length * layout.lineH) / 2 + layout.lineH / 2;
        for (let j = 0; j < layout.chars.length; j++) ctx.fillText(layout.chars[j], dx, baseY + j * layout.lineH);
      } else {
        const totalH = layout.lines.length * layout.lineH;
        const baseY = -totalH / 2 + layout.lineH / 2;
        for (let k = 0; k < layout.lines.length; k++) {
          const L = layout.lines[k];
          ctx.fillText(L.text, dx, baseY + k * layout.lineH);
        }
      }
    }
    ctx.restore();
  }
  if (scene === 'heart') {
    ctx.save();
    const pulse = 1 + Math.sin(now * 0.0032) * 0.06 + bass * 0.05;
    ctx.scale(pulse, pulse);
    ctx.strokeStyle = accent(0.26 + bass * 0.2);
    ctx.lineWidth = 1.3;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.ellipse(0, 0, w * 0.7 + 52 + i * 26, h * 0.7 + 42 + i * 20, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (scene === 'stairs') {
    ctx.save();
    ctx.strokeStyle = accent(0.2);
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const yy = h * 0.52 - i * (h * 0.14 + 6);
      const xx = -w * 0.52 + i * 18;
      ctx.beginPath();
      ctx.moveTo(xx, yy);
      ctx.lineTo(xx + w * 0.7, yy);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (scene === 'float') {
    ctx.save();
    ctx.strokeStyle = accent(0.18);
    ctx.lineWidth = 1;
    for (let i = 0; i < 7; i++) {
      const xx = -w * 0.7 + (i * w * 1.4) / 6;
      const yy = Math.sin(now * 0.001 + i * 1.7) * (h * 0.45) + (i % 2 ? 1 : -1) * 18;
      const len = 12 + (i % 3) * 9;
      ctx.beginPath(); ctx.moveTo(xx, yy); ctx.lineTo(xx + len, yy); ctx.stroke();
    }
    ctx.restore();
  }
  if (scene === 'speech') {
    ctx.save();
    const cw = w + 54, ch = h + 42;
    ctx.fillStyle = 'rgba(4,7,13,.38)';
    fumeRoundRect(ctx, -cw / 2, -ch / 2, cw, ch, 18); ctx.fill();
    ctx.strokeStyle = accent(0.3); ctx.lineWidth = 1.2;
    fumeRoundRect(ctx, -cw / 2, -ch / 2, cw, ch, 18); ctx.stroke();
    ctx.fillStyle = 'rgba(4,7,13,.38)';
    ctx.beginPath();
    ctx.moveTo(-14, ch / 2 - 2);
    ctx.lineTo(0, ch / 2 + 16);
    ctx.lineTo(14, ch / 2 - 2);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  if (scene === 'paint') {
    ctx.save();
    for (let i = 0; i < 5; i++) {
      ctx.strokeStyle = accent(0.11 + i * 0.025);
      ctx.lineWidth = 10 + i * 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let x = -w * 0.8; x <= w * 0.8; x += 18) {
        const y = (i - 2) * h * 0.12 + Math.sin(x * 0.015 + now * 0.0008 + i) * 20 + Math.cos(x * 0.007 + i) * 10;
        if (x === -w * 0.8) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}
function fumePopDraw(now) {
  const ctx = fumeCtx;
  const text = lyricLineText(lyricActiveIdx) || '';
  if (!ctx || !text) return;
  if (fumePopState && fumePopState.idx !== lyricActiveIdx) {
    fumeGhosts.push({
      layout: fumePopState.layout,
      text: fumePopState.text || '',
      idx: fumePopState.idx,
      cut: fumePopState.cut == null ? 0 : fumePopState.cut,
      start: now,
    });
    if (fumeGhosts.length > 3) fumeGhosts.shift();
  }
  if (!fumePopState || fumePopState.idx !== lyricActiveIdx || fumePopState.w !== innerWidth || fumePopState.h !== innerHeight) {
    const layout = fumePopLayout(text, lyricActiveIdx);
    if (!layout) return;
    fumePopState = { idx: lyricActiveIdx, text, layout, start: now, w: innerWidth, h: innerHeight, cut: 0, enter: fumeEntranceFor(lyricActiveIdx, text), spatial: fumeSpatialFor(lyricActiveIdx, text) };
  }
  const layout = fumePopState.layout;
  if (!layout) return;
  const elapsed = Math.max(0, now - fumePopState.start);
  const spatial = fumePopState.spatial || fumeSpatialFor(lyricActiveIdx, text);
  const enter = fumePopState.enter || fumeEntranceFor(lyricActiveIdx, text);
  const enterDur = enter === 'blur' ? 760 : (enter === 'zoom' || enter === 'flip' ? 620 : 520);
  const t = Math.min(1, elapsed / enterDur);
  const ease = 1 - Math.pow(1 - t, 3);
  const back = 1.70158;
  const backEase = 1 + (back + 1) * Math.pow(t - 1, 3) + back * Math.pow(t - 1, 2);
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  let scale = (0.92 + 0.08 * backEase) * (1 + bass * 0.022 + vocal * 0.01);
  let alpha = Math.min(1, t * 2.4);
  let xOff = 0;
  let yOff = 0;
  let rotOff = 0;
  let blur = 0;
  let scaleX = scale;
  let scaleY = scale;
  switch (enter) {
    case 'rise': yOff = (1 - ease) * 54; scale *= 0.94 + 0.06 * ease; break;
    case 'drop': yOff = -(1 - backEase) * 58; scale *= 0.9 + 0.1 * ease; break;
    case 'left': xOff = -(1 - ease) * 82; scale *= 0.94 + 0.06 * ease; break;
    case 'right': xOff = (1 - ease) * 82; scale *= 0.94 + 0.06 * ease; break;
    case 'zoom': scale = (0.42 + 0.58 * backEase) * (1 + bass * 0.02); scaleX = scaleY = scale; break;
    case 'blur': blur = (1 - ease) * 13; alpha = Math.min(1, t * 1.7); break;
    case 'spin': rotOff = (1 - ease) * 0.55; scale *= 0.78 + 0.22 * backEase; break;
    case 'flip': scaleX = scale * (0.14 + 0.86 * ease); scaleY = scale; break;
    case 'bounce': yOff = -(1 - backEase) * 46; scale *= 0.9 + 0.1 * backEase; break;
    case 'sway': rotOff = Math.sin(t * Math.PI * 2) * (1 - ease) * 0.14; xOff = Math.sin(t * Math.PI) * (1 - ease) * 22; break;
    case 'glitch': xOff = Math.sin(elapsed * 0.07) * (1 - ease) * 22; alpha = Math.min(1, t * 2.0); break;
    case 'drift': xOff = Math.sin(t * Math.PI) * (1 - ease) * 38; yOff = (1 - ease) * 14; break;
    case 'pulse': scale *= 0.74 + 0.26 * backEase + Math.sin(t * Math.PI) * 0.06; scaleX = scaleY = scale; break;
    default: scale *= 0.96 + 0.04 * ease; break;
  }
  scale *= spatial.scale;
  scaleX *= spatial.scale;
  scaleY *= spatial.scale;
  alpha *= spatial.alpha;
  blur += spatial.blur;
  if (enter !== 'flip') { scaleX = scale; scaleY = scale; }
  const shake = bass * 2.2 + vocal * 1.1;
  const sx = Math.sin(now * 0.013) * shake * 0.6;
  const sy = Math.cos(now * 0.019) * shake * 0.6;
  const pos = fumeVariantPos(layout.variant);
  const cut = fumeLineCut(lyricActiveIdx);
  fumePopState.cut = cut;

  ctx.save();
  ctx.translate(innerWidth * spatial.x + xOff + sx, innerHeight * spatial.y + yOff + sy);
  ctx.rotate(pos.rot + rotOff);
  ctx.scale(scaleX, scaleY);
  ctx.globalAlpha = alpha;
  if (blur) ctx.filter = 'blur(' + blur.toFixed(2) + 'px)';
  ctx.font = fumeFont(layout.size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (layout.vertical) {
    const totalH = layout.chars.length * layout.lineH;
    const baseY = -totalH / 2 + layout.lineH / 2;
    for (let j = 0; j < layout.chars.length; j++) {
      const ch = layout.chars[j];
      if (ch === '\n') continue;
      const x = Math.sin(j * 0.9 + lyricActiveIdx) * layout.size * 0.045;
      fumeCharPaint(ctx, ch, x, baseY + j * layout.lineH, 0, j, cut, undefined, fumeLyricAnim);
    }
  } else {
    const totalH = layout.lines.length * layout.lineH;
    const baseY = -totalH / 2 + layout.lineH / 2;
    for (let k = 0; k < layout.lines.length; k++) {
      const L = layout.lines[k];
      let left = -L.width / 2;
      const y = baseY + k * layout.lineH;
      for (let j = 0; j < L.text.length; j++) {
        const ch = L.text[j];
        if (ch === '\n') continue;
        const cw = ctx.measureText(ch).width;
        let cx = left + cw / 2;
        let cy = y;
        let rot = 0;
        if (layout.variant === 3) {
          const ph = (j + L.start * 0.7 + lyricActiveIdx * 0.5);
          cy += Math.sin(ph) * layout.size * 0.075;
          rot = Math.sin(ph) * 0.05;
        } else if (layout.variant === 4) {
          const denom = Math.max(1, L.text.length - 1);
          const nx = (j / denom) * 2 - 1;
          cy += nx * nx * layout.size * 0.24;
          rot = nx * 0.09;
        }
        fumeCharPaint(ctx, ch, cx, cy, rot, L.start + j, cut, undefined, fumeLyricAnim);
        left += cw;
      }
    }
  }
  ctx.restore();
}
function fumeCharCut(block, p) {
  const chars = Array.from(block.text);
  let cut = Math.floor(p * chars.length);
  while (cut < chars.length && !chars[cut].trim()) cut++;
  return Math.min(cut, chars.length);
}
function fumeFocusPoint(block, cut) {
  if (!block || !block.lines.length) return null;
  const chars = Array.from(block.text);
  const idx = Math.max(0, Math.min(cut, chars.length - 1));
  let li = 0;
  let L = block.lines[0];
  for (let k = 0; k < block.lines.length; k++) {
    const cand = block.lines[k];
    if (idx < cand.end || k === block.lines.length - 1) { L = cand; li = k; break; }
  }
  const local = Math.max(0, Math.min(idx - L.start, L.text.length));
  fumeCtx.font = fumeFont(block.font);
  const beforeW = fumeCtx.measureText(L.text.slice(0, local)).width;
  const charX = block.x + L.left + beforeW;
  const lineCenter = block.x + L.left + L.width * 0.5;
  const x = lineCenter + (charX - lineCenter) * 0.22;
  const y = block.y + li * block.lineH + block.lineH * 0.5;
  const minSide = Math.max(Math.min(innerWidth, innerHeight), 1);
  const targetLineH = fumeClamp(minSide * 0.115, 64, 124);
  const scale = fumeClamp(targetLineH / Math.max(block.lineH, 1), 0.88, 2.2);
  return { x, y, scale };
}
function fumeLyricBackdrop(now) {
  const ctx = fumeCtx;
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  const cx = w * 0.5, cy = h * 0.47;
  const bass = Math.max(0, lastBass || 0);
  const vocal = Math.max(0, lastVocal || 0);
  const [r, g, b] = fumeAccentRgb();
  const pulse = 0.75 + bass * 0.5 + vocal * 0.35;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 歌词后方的呼吸光晕
  const reach = Math.max(w, h) * (0.33 + bass * 0.04);
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
  glow.addColorStop(0, 'rgba(' + r + ',' + g + ',' + b + ',' + (0.055 * pulse).toFixed(3) + ')');
  glow.addColorStop(0.5, 'rgba(' + r + ',' + g + ',' + b + ',' + (0.025 * pulse).toFixed(3) + ')');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  // 横向流动的极光带
  for (let i = 0; i < 3; i++) {
    const baseY = cy + (i - 1) * h * 0.085;
    ctx.beginPath();
    for (let x = 0; x <= w; x += w / 28) {
      const y = baseY + Math.sin(x * 0.006 + now * (0.0007 + i * 0.0002) + i * 1.7) * (18 + i * 10) + Math.cos(x * 0.003 - now * 0.0004) * 9;
      if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + (0.07 + i * 0.018 + vocal * 0.04).toFixed(3) + ')';
    ctx.lineWidth = 1.1 + i * 0.5 + bass * 1.2;
    ctx.stroke();
  }

  // 当前歌词的虚影，作为动态文字背景
  const text = lyricLineText(lyricActiveIdx) || '';
  if (text) {
    ctx.globalAlpha = 0.045 + vocal * 0.04;
    ctx.fillStyle = 'rgba(' + r + ',' + g + ',' + b + ',1)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = fumeFont(Math.min(h * 0.17, 190));
    ctx.fillText(text, cx, cy + Math.sin(now * 0.0009) * 8);
    ctx.globalAlpha *= 0.55;
    ctx.font = fumeFont(Math.min(h * 0.21, 230));
    ctx.fillText(text, cx, cy + Math.sin(now * 0.0009) * 8);
  }
  ctx.restore();
}

function fumeCanvasDraw(now) {
  const ctx = fumeEnsureCanvas();
  if (!ctx) return;
  const w = innerWidth, h = innerHeight;
  ctx.setTransform(fumeDpr, 0, 0, fumeDpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  musicVizFade += (musicVizTarget - musicVizFade) * 0.018;
  if (Math.abs(musicVizTarget - musicVizFade) < 0.002) musicVizFade = musicVizTarget;
  fumeDraw3D(now);
  if (musicVizTarget !== 0) {
    fumeLyricBackdrop(now);
    fumeGhostDraw(now);
  }
  fumePopDraw(now);
  return;
  if (!fumeBlocks.length) return;
  const activeIndex = lyricActiveIdx;
  const activeBlock = fumeByLine.get(activeIndex) || null;
  const p = fumeLineProgressP();
  const cut = activeBlock ? fumeCharCut(activeBlock, p) : 0;
  let focus = activeBlock ? fumeFocusPoint(activeBlock, cut) : null;
  if (!focus) {
    const b = fumeBlocks[0];
    focus = { x: b.x + b.width * 0.5, y: b.y + b.lineH * 0.5, scale: 1 };
  }
  const dt = fumeLastTs ? Math.min(0.08, (now - fumeLastTs) / 1000) : 0.016;
  fumeLastTs = now;
  if (!fumeCam.ready) {
    fumeCam.x = focus.x; fumeCam.y = focus.y; fumeCam.scale = focus.scale; fumeCam.ready = true;
  } else {
    const k = 1 - Math.exp(-dt * 6);
    fumeCam.x += (focus.x - fumeCam.x) * k;
    fumeCam.y += (focus.y - fumeCam.y) * k;
    fumeCam.scale += (focus.scale - fumeCam.scale) * k;
  }
  const driftX = Math.sin(now * 0.00017) * 10;
  const driftY = Math.cos(now * 0.00013) * 5;
  ctx.save();
  ctx.translate(w * 0.5 + driftX, h * 0.47 + driftY);
  ctx.scale(fumeCam.scale, fumeCam.scale);
  ctx.translate(-fumeCam.x, -fumeCam.y);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const block of fumeBlocks) {
    if (block === activeBlock) continue;
    const dist = Math.abs(block.i - activeIndex);
    let alpha = dist <= 1 ? 0.70 : dist <= 2 ? 0.50 : dist <= 4 ? 0.32 : 0.20;
    if (block.variant === 'hero') alpha = Math.min(0.88, alpha * 1.08);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(232, 238, 248, 1)';
    ctx.font = fumeFont(block.font);
    for (let k = 0; k < block.lines.length; k++) {
      const L = block.lines[k];
      ctx.fillText(L.text, block.x + L.left, block.y + k * block.lineH + block.lineH * 0.5);
    }
  }
  if (activeBlock) {
    const chars = Array.from(activeBlock.text);
    ctx.globalAlpha = 1;
    ctx.font = fumeFont(activeBlock.font);
    for (let k = 0; k < activeBlock.lines.length; k++) {
      const L = activeBlock.lines[k];
      let x = activeBlock.x + L.left;
      const y = activeBlock.y + k * activeBlock.lineH + activeBlock.lineH * 0.5;
      for (let j = 0; j < L.text.length; j++) {
        const ch = L.text[j];
        const gi = L.start + j;
        let color;
        if (gi < cut) color = '#ffe4ac';
        else if (gi === cut) color = '#ffffff';
        else color = 'rgba(255, 220, 150, 0.56)';
        ctx.fillStyle = color;
        if (gi === cut) {
          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = 'rgba(255, 230, 170, 0.88)';
          ctx.shadowBlur = 18 / Math.max(fumeCam.scale, 1);
        } else {
          ctx.shadowBlur = 0;
          ctx.shadowColor = 'transparent';
        }
        ctx.fillText(ch, x, y);
        x += ctx.measureText(ch).width;
      }
    }
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}
function fumeCanvasLoop(ts) {
  fumeRaf = requestAnimationFrame(fumeCanvasLoop);
  if (document.hidden) return;
  if (!document.body.classList.contains('fume-canvas')) return;
  const ctx = fumeEnsureCanvas();
  if (!ctx) return;
  if (!fumeBlocks.length) {
    ctx.setTransform(fumeDpr, 0, 0, fumeDpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    return;
  }
  if (ts - fumeLastDraw < (document.body.classList.contains('has-mwp') ? 50 : (audio.paused ? 50 : 33))) return;
  fumeLastDraw = ts;
  try { fumeCanvasDraw(ts); } catch (e) { window.__fumeError = String(e && e.stack || e); }
}
function fumeCanvasRender() {
  const n = lyricPlain ? lyrics.length : lyricTimes.length;
  if (!n) {
    fumeBlocks = [];
    fumeByLine.clear();
    fumeLayoutKey = '';
    fumeCam.ready = false;
    return;
  }
  const key = lyricSeq + '|' + innerWidth + 'x' + innerHeight;
  if (key !== fumeLayoutKey || !fumeBlocks.length) fumeCanvasBuild();
}
function sideLyricsShow() {
  const n = lyricPlain ? lyrics.length : lyricTimes.length;
  if (!n) return;
  const active = Math.max(0, Math.min(n - 1, lyricActiveIdx));
  const prevText = active > 0 ? lyricLineText(active - 1) : '';
  const curText = lyricLineText(active);
  const nextText = active + 1 < n ? lyricLineText(active + 1) : '';
  const prev = $('lyricPrev'), cur = $('lyricCur'), next = $('lyricNext');
  if (prev) prev.textContent = prevText || '';
  if (next) next.textContent = nextText || '';
  if (cur) {
    cur.textContent = curText || '';
    cur.classList.remove('enter');
    void cur.offsetWidth;
    cur.classList.add('enter');
  }
  const hint = $('lyricHint');
  if (hint) hint.classList.remove('show');
}
function foliaRender() {
  if (!document.body.classList.contains('fume-canvas')) {
    sideLyricsShow();
    try { startFoliaSync(); } catch (_) { /* ignore */ }
    return;
  }
  if (document.body.classList.contains('fume-canvas')) {
    fumeCanvasRender();
    try { startFoliaSync(); } catch (_) { /* ignore */ }
    return;
  }
  const n = lyricPlain ? lyrics.length : lyricTimes.length;
  if (!n) {
    const g = $('foliaGhost'); if (g) g.textContent = '';
    return;
  }
  const active = Math.max(0, Math.min(n - 1, lyricActiveIdx));
  const key = lyricSeq + '|' + innerWidth + 'x' + innerHeight;
  if (key !== foliaLayoutKey || !foliaItems.length) foliaBuild();
  foliaFocus(active, false);
  const g = $('foliaGhost');
  if (g) g.textContent = lyricLineText(active);
  try { startFoliaSync(); } catch (_) { /* ignore */ }
}
function lyricShowLine(text) {
  text = String(text || '').trim();
  if (!text) { lyricClearParts(); lyricSetStatus(''); return; }
  fumeHideIdle();
  const hint = $('lyricHint');
  if (hint) hint.classList.remove('show');
  const fh = $('foliaHint');
  if (fh) fh.classList.remove('show');
  foliaRender();
}
function lyricFadeOut() {
  const now = performance.now();
  const cx = lyricW / 2, cy = lyricH / 2;
  let fading = 0;
  for (let i = 0; i < lyricParts.length; i++) if (lyricParts[i].mode === 'fade') fading++;
  for (let i = 0; i < lyricParts.length; i++) {
    const p = lyricParts[i];
    if (p.mode === 'fade') continue;
    if (fading >= LYRIC_FADE_MAX) { p.mode = 'dead'; continue; }
    const dx = p.x - cx, dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const sp = 50 + Math.random() * 130;
    p.vx = (dx / len) * sp + (Math.random() - 0.5) * 50;
    p.vy = (dy / len) * sp + (Math.random() - 0.5) * 50;
    p.a0 = Math.max(p.a, p.aB * 0.8);
    p.f0 = now;
    p.fd = LYRIC_FADE + Math.random() * 90;
    p.mode = 'fade';
    fading++;
  }
  // 立即回收被丢弃的旧粒子，避免占用新句的名额
  let keep = 0;
  for (let i = 0; i < lyricParts.length; i++) {
    const p = lyricParts[i];
    if (p.mode === 'dead') { lyricPool.push(p); continue; }
    lyricParts[keep++] = p;
  }
  lyricParts.length = keep;
  lyricAnimUntil = Math.max(lyricAnimUntil, now + LYRIC_FADE + 150);
}

/* —— 步进：一个 rAF 驱动全部粒子，数组原地压缩复用对象 —— */
function lyricStep(now, dt) {
  let moving = false;
  let write = 0;
  for (let i = 0; i < lyricParts.length; i++) {
    const p = lyricParts[i];
    if (p.mode === 'dead') { lyricPool.push(p); continue; }
    if (p.mode === 'fade') {
      moving = true;
      const k = (now - p.f0) / p.fd;
      if (k >= 1) { lyricPool.push(p); continue; }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.985; p.vy *= 0.985;
      p.a = p.a0 * (1 - k) * (1 - k * 0.35);
      lyricParts[write++] = p;
      continue;
    }
    if (p.mode === 'in') moving = true;
    const k = p.dur > 0 ? (now - p.t0) / p.dur : 1;
    if (k <= 0) {
      p.x = p.sx; p.y = p.sy; p.a = 0;
    } else if (k >= 1) {
      p.mode = 'hold';
      p.x = p.tx; p.y = p.ty;
      p.a = p.aB * (0.86 + 0.14 * Math.sin(now * 0.0028 + p.ph * 3));
    } else {
      const e = 1 - Math.pow(1 - k, 3); // ease-out
      const dx = p.tx - p.sx, dy = p.ty - p.sy;
      const dl = Math.hypot(dx, dy) || 1;
      const sw = Math.sin(k * Math.PI * 1.7 + p.ph) * p.amp * (1 - e);
      p.x = p.sx + dx * e - (dy / dl) * sw;
      p.y = p.sy + dy * e + (dx / dl) * sw;
      p.a = p.aB * Math.min(1, k * 3);
    }
    lyricParts[write++] = p;
  }
  lyricParts.length = write;
  return moving || now < lyricAnimUntil;
}
function lyricRender() {
  const g = lyricCtx;
  if (!g) return;
  g.clearRect(0, 0, lyricW, lyricH);
  const n = lyricParts.length;
  if (!n) return;
  // ① 强调色辉光底雾：只给 accent 粒子（叠加混合，稀疏点缀，避免整句被刷白）
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = 'rgba(79,140,255,1)';
  for (let i = 0; i < n; i++) {
    const p = lyricParts[i];
    if (!p.accent) continue;
    const s = p.s * 3.2;
    g.globalAlpha = Math.max(0, Math.min(1, p.a * 0.22));
    g.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
  }
  // ② 主色粒子 #e9eef8
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = LYRIC_MAIN;
  for (let i = 0; i < n; i++) {
    const p = lyricParts[i];
    if (p.accent) continue;
    g.globalAlpha = Math.max(0, Math.min(1, p.a));
    g.fillRect(p.x - p.s * 0.5, p.y - p.s * 0.5, p.s, p.s);
  }
  // ③ 强调色粒子：整体一次 shadowBlur 辉光（避免逐粒子高斯模糊）
  let acc = 0, accA = 0;
  for (let i = 0; i < n; i++) { const p = lyricParts[i]; if (p.accent) { acc++; accA += p.a; } }
  if (acc) {
    g.globalAlpha = Math.max(0, Math.min(1, accA / acc));
    g.shadowColor = 'rgba(79,140,255,.95)';
    g.shadowBlur = 9 * lyricDpr;
    g.fillStyle = LYRIC_ACCENT;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const p = lyricParts[i];
      if (!p.accent) continue;
      const s = p.s * 1.24;
      g.rect(p.x - s * 0.5, p.y - s * 0.5, s, s);
    }
    g.fill();
    g.shadowBlur = 0;
    g.shadowColor = 'transparent';
  }
  g.globalAlpha = 1;
  g.restore();
}
function lyricClearParts() {
  lyricStopLoop();
  for (let i = 0; i < lyricParts.length; i++) lyricPool.push(lyricParts[i]);
  lyricParts.length = 0;
  lyricAnimUntil = 0;
  if (lyricCtx) lyricCtx.clearRect(0, 0, lyricW, lyricH);
  lyricDomClear();
}

/* —— 动画循环：无动画/隐藏时停帧 —— */
function lyricStopLoop() {
  if (lyricRaf) { try { cancelAnimationFrame(lyricRaf); } catch (_) { } }
  lyricRaf = 0; lyricLastNow = 0;
}
function lyricEnsureLoop() {
  if (lyricRaf || document.hidden || !lyricCtx) return;
  lyricLastNow = 0;
  lyricRaf = requestAnimationFrame(lyricFrame);
}
function lyricFrame(now) {
  lyricRaf = 0;
  if (!lyricCtx || document.hidden) { lyricLastNow = 0; return; }
  const t = typeof now === 'number' ? now : performance.now();
  const dt = lyricLastNow ? Math.min(0.05, Math.max(0.001, (t - lyricLastNow) / 1000)) : 0.016;
  lyricLastNow = t;
  const moving = lyricStep(t, dt);
  lyricRender();
  if (moving) { lyricRaf = requestAnimationFrame(lyricFrame); return; }
  // 静置：固定最终亮度再画一帧，然后停 rAF，不让 CPU 空转
  lyricLastNow = 0;
  for (let i = 0; i < lyricParts.length; i++) { const p = lyricParts[i]; if (p.mode !== 'fade') p.a = p.aB; }
  lyricRender();
}
function lyricOnVisibility() {
  if (document.hidden) { lyricStopLoop(); return; }
  if (lyricPending) { const txt = lyricPending; lyricPending = ''; lyricShowLine(txt); return; }
  if (lyricParts.length) lyricEnsureLoop();
}

/* —— 状态文案（DOM 提示）与当前句 —— */
function fumeShowIdle(t) {
  const idle = $('foliaIdle');
  if (!idle) return;
  const title = $('foliaIdleTitle');
  const artist = $('foliaIdleArtist');
  if (title) title.textContent = t && t.name ? t.name : '花蕊音乐';
  if (artist) {
    const bits = [];
    if (t && t.artist) bits.push(t.artist);
    if (t && t.duration) bits.push(fmt(t.duration));
    artist.textContent = bits.length ? bits.join(' · ') : '选择一首歌开始';
  }
  idle.classList.add('show');
  lyricSetStatus('');
}
function fumeHideIdle() {
  const idle = $('foliaIdle');
  if (idle) idle.classList.remove('show');
}function lyricSetStatus(text) {
  const hint = $('lyricHint');
  if (hint) {
    hint.textContent = text || '';
    hint.classList.toggle('show', !!text);
  }
  const fh = $('foliaHint');
  if (fh) {
    fh.textContent = text || '';
    fh.classList.toggle('show', !!text);
  }
  const body = $('lyricSideBody');
  if (body) body.classList.remove('can-seek');
  if (text) lyricClearParts();
}
function lyricLineText(i) {
  if (lyricPlain) { const v = lyrics[i]; return v == null ? '' : String(v); }
  const l = lyricTimes[i];
  return l && l.text != null ? String(l.text) : '';
}
/* 点击当前 canvas 区域 → 跳到本句时间（有时间轴时） */
function lyricSeekCurrent() {
  if (!lyricReady || lyricPlain || lyricActiveIdx < 0) return;
  const l = lyricTimes[lyricActiveIdx];
  if (!l || !isFinite(l.t)) return;
  const d = mediaDuration();
  if (!(d > 0)) return;
  try { audio.currentTime = Math.max(0, Math.min(d - 0.02, l.t)); } catch (_) { }
}

/* 对外调用点保留原名：播放循环 / 250ms 定时器仍在调它 */
function updateLyricScroll() {
  if (!lyricReady) return;
  const cur = audio.currentTime || 0;
  let real = -1;
  let idx = 0;
  if (lyricPlain) {
    const n = lyrics.length;
    if (!n) return;
    real = Math.floor(cur / LYRIC_PLAIN_STEP) % n;
    idx = real;
  } else {
    const times = lyricTimes;
    const n = times.length;
    if (!n) return;
    for (let i = 0; i < n; i++) { if (times[i].t <= cur) real = i; else break; }
    // 人声门控：LRC 行时间到了但还没开口时，先不抢跑显示下一句
    if (real >= 0 && analyser && !audio.paused) {
      const lineT = times[real].t;
      if (cur - lineT < 1.25 && (lastVocal || 0) < 0.009) {
        if (real > lyricActiveIdx && lyricActiveIdx >= 0) real = lyricActiveIdx;
        else if (lyricActiveIdx < 0) real = -1;
      }
    }
    // 前奏不再提前显示第一句，避免还没开口就出现歌词
    idx = real;
  }
  if (idx !== lyricActiveIdx) {
    lyricActiveIdx = idx;
    const line = idx >= 0 ? lyricLineText(idx) : '';
    if (line) lyricShowLine(line);
    else {
      fumePopState = null;
      lyricShowLine('');
    }
  }
  if (real !== lyricSentIdx) {
    lyricSentIdx = real;
    try { sendNowLine(real >= 0 ? lyricLineText(real) : ''); } catch (_) { }
  }
  try { foliaProgress(); } catch (_) { /* ignore */ }
}
function parseEnhancedLine(content, lineT) {
  const tagRe = /<(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
  const tags = Array.from(content.matchAll(tagRe));
  if (!tags.length) return { text: content.trim(), words: null };
  const words = [];
  const prefix = content.slice(0, tags[0].index).trim();
  if (prefix) words.push({ t: lineT, text: prefix });
  for (let k = 0; k < tags.length; k++) {
    const m = tags[k];
    const t = Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number('0.' + m[3]) : 0);
    const start = m.index + m[0].length;
    const end = k + 1 < tags.length ? tags[k + 1].index : content.length;
    const seg = content.slice(start, end);
    if (seg) words.push({ t, text: seg });
  }
  const text = words.map((w) => w.text).join('').trim();
  return { text, words: words.length ? words : null };
}
function fumeWithTimeout(p, ms) {
  return Promise.race([
    Promise.resolve(p).catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}async function loadLyrics(t) {
  lyrics = [];
  lyricTimes = [];
  lyricPlain = false;
  lyricActiveIdx = -1;
  lyricReady = false;
  lyricSentIdx = -2;
  lyricPending = '';
  lrcMeta = {};
  updateFoliaMeta(t);
  fumeOnsets = [];
  fumeVocalPrev = 0;
  fumeVocalAvg = 0;
  fumeLastOnsetAt = -1;
  fumeVocalFlux = 0;
  fumeVocalBins = null;
  fumeVocalPrevBins = null;
  fumeLineSyncIdx = -1;
  fumeLineSyncCut = 0;
  fumeLineSyncT = -1;
  const seq = ++lyricSeq;
  if ($('heroMeta')) $('heroMeta').textContent = '';
  $('lyricSideHint').textContent = '加载中…';
  fumeShowIdle(t);
  if ($('foliaIdleArtist')) $('foliaIdleArtist').textContent = '正在载入歌词…';
  let r = {};
  if (t.lrcText && t.lrcText.trim()) {
    r = { text: t.lrcText, source: '本地歌词' };
  } else if (t.lrcPath) {
    try {
      const fsn = require('fs');
      const txt = fsn.readFileSync(t.lrcPath, 'utf8');
      if (txt && txt.trim()) r = { text: txt, source: '本地歌词' };
    } catch (_) { }
  }
  if (!r.text && t.netease) {
    try {
      const nr = await fumeWithTimeout(ipcRenderer.invoke('music:neteaseLyric', { id: t.neteaseId }), 5000);
      if (nr && nr.text) r = { text: nr.text, source: '网易云歌词' };
      if (nr && nr.coverUrl && !t.coverUrl) t.coverUrl = nr.coverUrl;
    } catch (_) { }
  }
  if (!r.text && !t.local) {
    try { r = await fumeWithTimeout(ipcRenderer.invoke('music:lyricSmart', { artist: t.artist || '', title: t.name || '', duration: t.duration || 0 }), 5500); } catch (_) { r = {}; }
  }
  if (seq !== lyricSeq) return;
  if (!r || !r.text) {
    if (t.file) { try { const l = await fumeWithTimeout(ipcRenderer.invoke('sys:lyricFor', { file: t.file }), 3000); if (l && l.text) r = { text: l.text, source: '.lrc' }; } catch (_) { } }
  }
  if (seq !== lyricSeq) return;
  if (r && r.text) {
    const srcName = r.source || '歌词';
    $('lyricSideHint').textContent = srcName + ' · ' + (t.name || '');
    try {
      const raw = String(r.text);
      lrcMeta = {};
      const headerRe = /^\[(ti|ar|al|by)\s*:\s*([^\]]*)\]\s*$/gim;
      for (const hm of raw.matchAll(headerRe)) {
        const key = hm[1].toLowerCase();
        const val = hm[2].trim();
        if (!val) continue;
        if (key === 'ti') lrcMeta.title = val;
        else if (key === 'ar') lrcMeta.artist = val;
        else if (key === 'al') lrcMeta.album = val;
        else if (key === 'by') lrcMeta.by = val;
      }
      const roleMap = {
        lyricist: /(?:作词|作詞)\s*[:：]\s*([^\n\]]+)/,
        composer: /作曲\s*[:：]\s*([^\n\]]+)/,
        arranger: /(?:编曲|編曲)\s*[:：]\s*([^\n\]]+)/,
        producer: /(?:制作人|製作人|制作)\s*[:：]\s*([^\n\]]+)/,
        mixer: /(?:混音|混音师|混音師)\s*[:：]\s*([^\n\]]+)/,
        mastering: /(?:母带|母帶)\s*[:：]\s*([^\n\]]+)/,
      };
      for (const [key, re] of Object.entries(roleMap)) {
        const mm = raw.match(re);
        if (mm) lrcMeta[key] = mm[1].trim();
      }
      const parts = [];
      if (lrcMeta.lyricist) parts.push('作词 ' + lrcMeta.lyricist);
      if (lrcMeta.composer) parts.push('作曲 ' + lrcMeta.composer);
      if ($('heroMeta') && parts.length) $('heroMeta').textContent = parts.join(' · ');
      updateFoliaMeta(t);
    } catch (_) { }
    const rawLines = String(r.text).split(/\r?\n/);
    const timed = [];
    for (const line of rawLines) {
      const m = line.match(/^\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\](.*)$/);
      if (!m) continue;
      const tt = Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number('0.' + m[3]) : 0);
      const parsed = parseEnhancedLine(m[4], tt);
      const txt = parsed.text;
      if (!txt) continue;
      if (/^(作词|作詞|作曲|编曲|制作|混音|母带|出品|监制|录音|吉他|贝斯|鼓|和声|统筹|发行|OP|SP|弦乐|键盘|钢琴|小提琴|大提琴|笛子|古筝)/.test(txt)) continue;
      if (/^[^:：]{1,10}\s*[:：]\s*\S/.test(txt)) continue;
      timed.push({ t: tt, text: txt, words: parsed.words || null });
    }
    if (timed.length >= 3) {
      timed.sort((a, b) => a.t - b.t);
      lyricTimes = timed;
      lyricPlain = false;
      lyricReady = true;
      lyricActiveIdx = -1;
      fumeComputeRate();
      if ($('foliaIdleArtist')) $('foliaIdleArtist').textContent = (t.artist || '') + (t.duration ? ' · ' + fmt(t.duration) : '');
      fumePopState = null;
      fumeGhosts = [];
      updateLyricScroll();
    } else {
      const lines = rawLines
        .map((s) => s.replace(/^\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?\]/, '').trim())
        .filter((s) => s && !/^(作词|作曲|编曲|制作|混音|母带|出品|监制|录音)/.test(s));
      if (!lines.length) {
        lyricReady = false;
        fumeShowIdle(t);
        if ($('foliaIdleArtist')) $('foliaIdleArtist').textContent = '纯音乐 · 无歌词';
      } else {
        lyrics = lines;
        lyricPlain = true;
        lyricReady = true;
        lyricActiveIdx = -1;
        fumePopState = null;
        if ($('foliaIdleArtist')) $('foliaIdleArtist').textContent = (t.artist || '') + (t.duration ? ' · ' + fmt(t.duration) : '');
        fumeGhosts = [];
        updateLyricScroll();
      }
    }
  } else {
    sendNowLine('');
    lyricReady = false;
    fumePopState = null;
    fumeGhosts = [];
    updateFoliaMeta(t);
    $('lyricSideHint').textContent = t.local ? '本地曲目' : '暂无歌词';
    fumeShowIdle(t);
    if ($('foliaIdleArtist')) $('foliaIdleArtist').textContent = t.local ? '本地曲库曲目 · 暂无歌词' : '该曲暂无歌词';
  }
}
/* ---------------- 事件 ---------------- */
function initEvents() {
  const cardScroll = $('cardScroll');
  if (cardScroll) {
    cardScroll.addEventListener('scroll', () => {
      if (cardRendered >= libraryList.length) return;
      if (cardScroll.scrollTop + cardScroll.clientHeight >= cardScroll.scrollHeight - 260) appendCards(CARD_CHUNK);
    });
  }
  const csSearch = $('csSearch');
  const csClear = $('csSearchClear');
  if (csSearch) {
    const syncClear = () => { if (csClear) csClear.classList.toggle('show', !!csSearch.value); };
    csSearch.addEventListener('input', () => {
      libraryQuery = csSearch.value;
      syncClear();
      renderCards();
      const body = $('csBody');
      if (body) body.scrollTop = 0;
    });
    csSearch.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        csSearch.value = '';
        libraryQuery = '';
        syncClear();
        renderCards();
        csSearch.blur();
      } else if (e.key === 'Enter' && libraryList.length) {
        playIndex(libraryList[0]);
      }
    });
  }
  if (csClear) {
    csClear.addEventListener('click', () => {
      if (csSearch) csSearch.value = '';
      libraryQuery = '';
      csClear.classList.remove('show');
      renderCards();
      if (csSearch) csSearch.focus();
    });
  }
  $('bigPlay').addEventListener('click', togglePlay);
  $('btnPlay').addEventListener('click', togglePlay);
  $('btnPrev').addEventListener('click', () => step(-1, false));
  $('btnNext').addEventListener('click', () => step(1, false));
  $('btnFav').addEventListener('click', () => {
    const t = songs[idx]; if (!t) return;
    const k = favs.findIndex((x) => (typeof x === 'string' ? x === t.id : x.id === t.id));
    if (k >= 0) favs.splice(k, 1); else favs.unshift({ id: t.id, name: t.name, artist: t.artist, cover: t.cover, duration: t.duration });
    saveMusic({ favorites: favs.slice(0, 100) });
    updateUI();
  });
  document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => openTab(b.dataset.tab)));
  $('tpClose').addEventListener('click', closeTab);
  // 滚轮 = 上下翻找曲库列表（不切歌）
  const listBody = $('csBody');
  const onWheel = (e) => {
    if (!listBody) return;
    e.preventDefault();
    listBody.scrollTop += e.deltaY;
  };
  $('stage').addEventListener('wheel', onWheel, { passive: false });
  if (listBody) listBody.addEventListener('wheel', (e) => { e.preventDefault(); listBody.scrollTop += e.deltaY; }, { passive: false });
  $('btnMode').addEventListener('click', () => {
    const modes = ['order', 'one', 'random'];
    playMode = modes[(modes.indexOf(playMode) + 1) % modes.length];
    saveMusic({ mode: playMode });
    updateModeBtn();
    ui.toast && ui.toast ? null : null;
  });
  $('btnMute').addEventListener('click', () => {
    muted = !muted;
    audio.muted = muted;
    saveMusic({ muted });
    updateMuteBtn();
  });
  $('volume').addEventListener('input', (e) => { const v = Number(e.target.value); audio.volume = v / 100; saveMusic({ volume: v }); });
  $('seekBar').addEventListener('click', (e) => {
    const total = mediaDuration(); if (!total) return;
    const rect = e.currentTarget.getBoundingClientRect();
    audio.currentTime = ((e.clientX - rect.left) / rect.width) * total;
  });
  $('btnClose').addEventListener('click', () => ipcRenderer.invoke('music:close'));
  $('btnMin').addEventListener('click', () => ipcRenderer.invoke('music:minimize'));
  let onTop = false;
  $('btnTop').addEventListener('click', async () => { onTop = !onTop; await ipcRenderer.invoke('music:alwaysOnTop', { on: onTop }); $('btnTop').classList.toggle('on', onTop); });
  // 歌词：点击当前句 → 跳到本句时间（有时间轴时）
  const lyricBody = $('lyricSideBody');
  if (lyricBody) lyricBody.addEventListener('click', () => { try { lyricSeekCurrent(); } catch (_) { } });
  const fullBtn = $('btnLyricFull');
  if (fullBtn) {
    fullBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const on = document.body.classList.toggle('lyric-immersive');
      fullBtn.textContent = on ? '✕' : '⛶';
      fullBtn.title = on ? '退出全屏歌词' : 'Folia 式全屏歌词';
    });
  }
  const foliaLines = $('foliaLines');
  if (foliaLines) foliaLines.addEventListener('click', () => { try { lyricSeekCurrent(); } catch (_) { } });
  const fumeCv = $('foliaCanvas');
  if (fumeCv) fumeCv.addEventListener('click', () => { try { lyricSeekCurrent(); } catch (_) { } });
  const libBtn = $('foliaLibBtn');
  if (libBtn) {
    libBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = document.body.classList.toggle('lib-open');
      libBtn.textContent = open ? '关闭' : '曲库';
      if (open && !cardsReady) { renderCards(); cardsReady = true; }
      const search = $('csSearch');
      if (open && search) setTimeout(() => { try { search.focus(); } catch (_) { } }, 90);
      else if (!open && search) { try { search.blur(); } catch (_) { } }
    });
  }
  // 窗口隐藏时暂停歌词 rAF，恢复时续播并补画待显示的那一句
  document.addEventListener('visibilitychange', () => {
    try { lyricOnVisibility(); } catch (_) { }
    if (document.hidden) {
      if (foliaSyncRaf) { try { cancelAnimationFrame(foliaSyncRaf); } catch (_) { } }
      foliaSyncRaf = 0;
      foliaSyncOn = false;
    } else { try { startFoliaSync(); } catch (_) { } }
  });
  audio.addEventListener('ended', () => {
    if (playMode === 'one') {
      try { audio.currentTime = 0; audio.play().catch(() => { }); } catch (_) { }
      return;
    }
    const quick = playStartedAt && Date.now() - playStartedAt < 1200;
    if (quick) {
      playing = false;
      updateUI();
      if ($('heroArtist')) $('heroArtist').textContent = '音频异常结束，已停止（不会自动切歌）';
      return;
    }
    shortSkips = 0;
    step(1, true);
  });
  audio.addEventListener('pause', () => {
    playing = false; updateUI(); sendNowLine('');
    if (foliaSyncRaf) { try { cancelAnimationFrame(foliaSyncRaf); } catch (_) { } foliaSyncRaf = 0; }
    foliaSyncOn = false;
    try { foliaProgress(); } catch (_) { }
  });
  audio.addEventListener('play', () => { playStartedAt = Date.now(); playing = true; updateUI(); startFoliaSync(); });
  audio.addEventListener('timeupdate', () => { if (audio.currentTime > 2) shortSkips = 0; });
  audio.addEventListener('seeked', () => {
    try { updateLyricScroll(); } catch (_) { }
    startFoliaSync();
  });
  // 播放时鼠标静止 2.6 秒 → 播放条收起；Folia 模式下收成细进度条
  let barTimer = 0;
  const wakeBar = () => {
    document.body.classList.remove('bar-hidden');
    document.body.classList.remove('player-slim');
    clearTimeout(barTimer);
    if (!audio.paused) {
      barTimer = setTimeout(() => {
        if (document.body.classList.contains('folia-mode')) document.body.classList.add('player-slim');
        else document.body.classList.add('bar-hidden');
      }, 2600);
    }
  };
  const isFume = document.body.classList.contains('fume-canvas');
  if (isFume) {
    const playerEl = $('player');
    if (playerEl) {
      playerEl.addEventListener('mouseenter', () => document.body.classList.remove('player-slim'));
      playerEl.addEventListener('mouseleave', () => document.body.classList.add('player-slim'));
    }
    audio.addEventListener('play', () => document.body.classList.add('player-slim'));
  } else {
    ['mousemove', 'pointerdown', 'wheel', 'keydown'].forEach((ev) => document.addEventListener(ev, wakeBar, { passive: true }));
    audio.addEventListener('play', wakeBar);
  }
  audio.addEventListener('pause', () => {
    clearTimeout(barTimer);
    document.body.classList.remove('bar-hidden');
    if (document.body.classList.contains('folia-mode')) document.body.classList.add('player-slim');
    else document.body.classList.remove('player-slim');
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    if (e.code === 'ArrowRight') audio.currentTime = Math.min(mediaDuration(), audio.currentTime + 5);
    if (e.code === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
    if (e.code === 'Escape') {
      if (document.body.classList.contains('lyric-immersive')) {
        document.body.classList.remove('lyric-immersive');
        const b = $('btnLyricFull');
        if (b) { b.textContent = '⛶'; b.title = 'Folia 式全屏歌词'; }
      } else closeTab();
    }
  });
  setInterval(() => {
    const cur = audio.currentTime || 0, total = mediaDuration();
    $('curTime').textContent = fmt(cur);
    $('totalTime').textContent = fmt(total);
    const pct = total ? Math.min(100, (cur / total) * 100) : 0;
    $('seekFill').style.width = pct + '%';
    $('seekDot').style.left = pct + '%';
    updateLyricScroll();
  }, 250);
}

(async () => {
  fit();
  initEvents();
  if ($('mpBtn')) $('mpBtn').addEventListener('click', mpOpen);
  if ($('mpClose')) $('mpClose').addEventListener('click', mpClose);
  if ($('mpMore')) $('mpMore').addEventListener('click', () => { mpShown += 24; mpRender(); });
  if ($('mpOff')) $('mpOff').addEventListener('click', () => {
    mpCurrent = null;
    applyMusicWp(null);
    mpRender();
    if ($('mpStatus')) $('mpStatus').textContent = '已关闭音乐台动态壁纸';
    saveMusic({ background: null, backgroundEnabled: false });
  });
  loadVizMode();
  loadFumeStyle();
  initVizEvents();
  initPdWave();
  requestAnimationFrame(draw);
  requestAnimationFrame(fumeCanvasLoop);
  beatLoop();
  try {
    const boot = await ipcRenderer.invoke('app:bootstrap');
    if (boot && boot.config && boot.config.settings && boot.config.settings.music) cfg.music = Object.assign(cfg.music, boot.config.settings.music);
    mpCurrent = cfg.music.backgroundEnabled && cfg.music.background ? cfg.music.background : null;
    if (mpCurrent) applyMusicWp(mpCurrent);
  } catch (_) { }
  favs = (cfg.music.favorites || []).slice();
  const v = cfg.music.volume != null ? cfg.music.volume : 55;
  $('volume').value = String(v);
  audio.volume = v / 100;
  playMode = cfg.music.mode === 'one' ? 'one' : (cfg.music.mode === 'random' ? 'random' : 'order');
  muted = !!cfg.music.muted;
  audio.muted = muted;
  (function(){ try { updateModeBtn(); updateMuteBtn(); } catch (_) { } })();
  await loadSongs();
  if (songs.length) {
    const saved = songs.findIndex((s) => s.id === cfg.music.track);
    idx = (saved >= 0 && !songs[saved].local) ? saved : 0;
    loadLyrics(songs[idx]);
  }
  if ($('slCount')) $('slCount').textContent = songs.length + ' 首';
  renderCards();
  cardsReady = true;
  updateUI();
})();
