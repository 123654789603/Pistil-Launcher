'use strict';
const { ipcRenderer } = require('electron');
const list = document.getElementById('list');
const headCache = new Map();
function drawHeadFromSkin(img, canvas) {
  const ctx = canvas.getContext('2d');
  const W = img.naturalWidth || 64;
  const k = Math.max(1, Math.round(W / 64));
  canvas.width = 32; canvas.height = 32;
  ctx.imageSmoothingEnabled = false;
  try {
    ctx.drawImage(img, 8 * k, 8 * k, 8 * k, 8 * k, 0, 0, 32, 32);
    try { ctx.drawImage(img, 40 * k, 8 * k, 8 * k, 8 * k, 0, 0, 32, 32); } catch (_) { /* ignore */ }
  } catch (_) { /* ignore */ }
}
function steveCanvas() {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 32;
  const x = c.getContext('2d');
  x.fillStyle = '#8a6a4f'; x.fillRect(0, 0, 32, 32);
  x.fillStyle = '#5c4432'; x.fillRect(0, 0, 32, 6);
  x.fillStyle = '#ffffff'; x.fillRect(8, 13, 6, 4); x.fillRect(18, 13, 6, 4);
  x.fillStyle = '#2b5cff'; x.fillRect(11, 13, 3, 4); x.fillRect(18, 13, 3, 4);
  x.fillStyle = '#4a3526'; x.fillRect(13, 22, 6, 4);
  return c;
}
async function resolveSkin(name, skinUrl) {
  if (skinUrl) {
    let url = skinUrl;
    if (/^https?:/i.test(url)) {
      try {
        const r = await ipcRenderer.invoke('skin:fetchUrl', { url });
        url = (r && r.dataUrl) || '';
      } catch (_) { url = ''; }
    }
    if (url) return url;
  }
  try {
    const r = await ipcRenderer.invoke('skin:fetch', name);
    return (r && r.dataUrl) || '';
  } catch (_) { return ''; }
}
function avatarInto(container, name, skinUrl) {
  const key = String(name || 'Steve') + '|' + (skinUrl || '');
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
  resolveSkin(name, skinUrl).then((dataUrl) => {
    if (!dataUrl) return;
    headCache.set(key, dataUrl);
    paint(dataUrl);
  }).catch(() => { });
}

function render(items) {
  const list2 = (items || []).map((it) => (typeof it === 'string' ? { name: it, skin: '' } : it)).filter((it) => it && it.name);
  if (!list2.length) { list.innerHTML = '<div class="empty">暂无语音</div>'; return; }
  list.innerHTML = '';
  list2.forEach((item) => {
    const el = document.createElement('div');
    el.className = 'spk';
    const av = document.createElement('div');
    avatarInto(av, item.name, item.skin);
    const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = item.name;
    const mic = document.createElement('span'); mic.className = 'mic'; mic.textContent = '🎙';
    el.appendChild(av); el.appendChild(nm); el.appendChild(mic);
    list.appendChild(el);
  });
}
ipcRenderer.on('voice-overlay:speakers', (_e, items) => { try { render(items); } catch (_) { /* ignore */ } });
render([]);
