/* 启动器音乐播放器：内置曲目 + 本地导入，循环播放、淡入淡出、音量控制 */
(function () {
  const O = (window.O = window.O || {});
  let audio = null;
  let current = null;
  let tracks = [];
  let wantPlay = false;
  let fadeTimer = null;

  function cfg() {
    const s = (O.state.config && O.state.config.settings) || {};
    return Object.assign({ enabled: false, volume: 55, track: 'bgm-1' }, s.music || {});
  }

  async function list(force) {
    if (!tracks.length || force) {
      try {
        const r = await O.api.invoke('sys:musicList');
        tracks = (r && r.items) || [];
      } catch (_) { tracks = []; }
    }
    return tracks;
  }

  function ensureAudio() {
    if (audio) return audio;
    audio = new Audio();
    audio.loop = true;
    audio.preload = 'auto';
    audio.addEventListener('error', () => {
      try { O.ui && O.ui.toast('音乐加载失败，换一首试试', 'warn', 3500); } catch (_) { /* ignore */ }
    });
    return audio;
  }

  function targetVolume() {
    const c = cfg();
    return Math.max(0, Math.min(1, Number(c.volume != null ? c.volume : 55) / 100));
  }

  function fadeTo(v, ms = 500) {
    const a = ensureAudio();
    if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; }
    const from = a.volume;
    const t0 = Date.now();
    fadeTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - t0) / ms);
      a.volume = Math.max(0, Math.min(1, from + (v - from) * k));
      if (k >= 1) { clearInterval(fadeTimer); fadeTimer = null; }
    }, 40);
  }

  async function play(trackId, opts = {}) {
    const items = await list();
    if (!items.length) throw new Error('没有可用音乐');
    const track = items.find((x) => x.id === trackId || x.name === trackId) || items[0];
    const a = ensureAudio();
    if (current && current.id === track.id && !a.paused) { wantPlay = true; return current; }
    current = track;
    a.src = track.url;
    a.volume = 0;
    wantPlay = true;
    try {
      await a.play();
      fadeTo(targetVolume(), 800);
    } catch (err) {
      // 浏览器自动播放策略：等用户第一次点击后再播放
      const resume = () => {
        if (!wantPlay || !audio) return;
        audio.play().then(() => fadeTo(targetVolume(), 600)).catch(() => { /* ignore */ });
      };
      document.addEventListener('pointerdown', resume, { once: true });
      if (!opts.silent) throw err;
    }
    return current;
  }

  function stop() {
    wantPlay = false;
    if (audio) { try { audio.pause(); } catch (_) { /* ignore */ } }
  }

  function setVolume(v) {
    if (audio && !audio.paused) fadeTo(Math.max(0, Math.min(1, v / 100)), 150);
    else if (audio) audio.volume = Math.max(0, Math.min(1, v / 100));
  }

  async function init() {
    const c = cfg();
    if (c.enabled) {
      try { await play(c.track, { silent: true }); } catch (_) { /* ignore */ }
    }
  }

  async function toggle() {
    const c = cfg();
    if (audio && !audio.paused) { stop(); return false; }
    await play(c.track, { silent: true }).catch(() => {});
    return !!(audio && !audio.paused);
  }

  O.music = {
    init, play, stop, setVolume, toggle, list,
    get current() { return current; },
    get playing() { return !!(audio && !audio.paused); }
  };
})();
