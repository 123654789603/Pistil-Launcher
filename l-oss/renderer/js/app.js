/* 应用外壳：路由 / 主题 / 状态栏 / 启动动画 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, esc, fmtBytes, avatarUrl } = O.util;
  const ui = O.ui;
  const api = O.api;

  O.state = {
    config: null,
    info: null,
    versions: [],
    accounts: [],
    current: null,
    java: null,
    rooms: null,
    task: null,
    launch: { phase: 'idle' },
    relay: null
  };
  O.page = 'home';

  /* 极简事件总线，页面订阅 */
  const listeners = new Map();
  O.on = (name, fn) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
    return () => listeners.get(name).delete(fn);
  };
  O.emit = (name, payload) => {
    for (const fn of listeners.get(name) || []) { try { fn(payload); } catch (err) { console.error(err); } }
  };

  const ACCENTS = ['#4f8cff', '#3ddc97', '#ff8f4a', '#ff5c8a', '#a855f7', '#22d3ee', '#f5c542', '#8b9dc3'];

  /* 我的世界风格静态壁纸（本地内置，无需联网；原来的渐变/自定义壁纸已移除） */
  O.MC_WALLS = [
    { id: 'mc:mc-daylight.jpg', name: '白昼草原', file: 'mc-daylight.jpg' },
    { id: 'mc:mc-sunset.jpg', name: '日落山丘', file: 'mc-sunset.jpg' },
    { id: 'mc:mc-night.jpg', name: '夜晚星空', file: 'mc-night.jpg' },
    { id: 'mc:mc-desert.jpg', name: '沙漠神殿', file: 'mc-desert.jpg' },
    { id: 'mc:mc-forest.jpg', name: '针叶森林', file: 'mc-forest.jpg' },
    { id: 'mc:mc-snow.jpg', name: '雪原', file: 'mc-snow.jpg' },
    { id: 'mc:mc-ocean.jpg', name: '海洋小岛', file: 'mc-ocean.jpg' },
    { id: 'mc:mc-nether.jpg', name: '下界', file: 'mc-nether.jpg' },
    { id: 'mc:mc-cave.jpg', name: '矿洞火光', file: 'mc-cave.jpg' },
    { id: 'mc:mc-village.jpg', name: '樱花村庄', file: 'mc-village.jpg' },
    { id: 'mc:mc-net-01.jpg', name: '日落草原', file: 'mc-net-01.jpg' },
    { id: 'mc:mc-net-02.jpg', name: '天空浮岛', file: 'mc-net-02.jpg' },
    { id: 'mc:mc-net-03.jpg', name: '黄昏村落', file: 'mc-net-03.jpg' },
    { id: 'mc:mc-net-04.jpg', name: '丛林探险', file: 'mc-net-04.jpg' },
    { id: 'mc:mc-net-05.jpg', name: '极光之夜', file: 'mc-net-05.jpg' },
    { id: 'mc:mc-net-06.jpg', name: '碧海潜行', file: 'mc-net-06.jpg' },
    { id: 'mc:mc-net-07.jpg', name: '珊瑚之海', file: 'mc-net-07.jpg' },
    { id: 'mc:mc-net-08.jpg', name: '沼泽晨雾', file: 'mc-net-08.jpg' },
    { id: 'mc:mc-net-09.jpg', name: '紫晶矿洞', file: 'mc-net-09.jpg' },
    { id: 'mc:mc-net-10.jpg', name: '山河鸟瞰', file: 'mc-net-10.jpg' },
    { id: 'mc:mc-net-11.jpg', name: '苦力怕与豹猫', file: 'mc-net-11.jpg' },
    { id: 'mc:mc-net-12.jpg', name: '镜面湖景', file: 'mc-net-12.jpg' },
    { id: 'mc:mc-net-13.jpg', name: '云端晚霞', file: 'mc-net-13.jpg' },
    { id: 'mc:mc-net-14.jpg', name: '峭壁光影', file: 'mc-net-14.jpg' },
    { id: 'mc:mc-net-15.jpg', name: '暮色村庄', file: 'mc-net-15.jpg' },
    { id: 'mc:mc-net-16.jpg', name: '湖畔小屋', file: 'mc-net-16.jpg' },
    { id: 'mc:mc-net-17.jpg', name: '村庄牧场', file: 'mc-net-17.jpg' },
    { id: 'mc:mc-net-18.jpg', name: '云中城堡', file: 'mc-net-18.jpg' },
    { id: 'mc:mc-net-19.jpg', name: '巨型蘑菇岛', file: 'mc-net-19.jpg' },
    { id: 'mc:mc-net-20.jpg', name: '蒸汽都市', file: 'mc-net-20.jpg' },
    { id: 'mc:mc-net-21.jpg', name: '红岩峡谷', file: 'mc-net-21.jpg' },
    { id: 'mc:mc-net-22.jpg', name: '峭壁光影', file: 'mc-net-22.jpg' },
    { id: 'mc:mc-net-23.jpg', name: '浮空群岛', file: 'mc-net-23.jpg' },
    { id: 'mc:mc-net-24.jpg', name: '樱花城堡', file: 'mc-net-24.jpg' },
    { id: 'mc:mc-net-25.jpg', name: '幽林晨光', file: 'mc-net-25.jpg' },
    { id: 'mc:mc-net-26.jpg', name: '雪山湖舟', file: 'mc-net-26.jpg' },
    { id: 'mc:mc-net-27.jpg', name: '雪峰林海', file: 'mc-net-27.jpg' },
    { id: 'mc:mc-net-28.jpg', name: '翠野繁花', file: 'mc-net-28.jpg' },
    { id: 'mc:mc-net-29.jpg', name: '高山草甸', file: 'mc-net-29.jpg' },
    { id: 'mc:mc-net-30.jpg', name: '雪原古堡', file: 'mc-net-30.jpg' },
    { id: 'mc:mc-net-31.jpg', name: '峡谷湖泊', file: 'mc-net-31.jpg' },
    { id: 'mc:mc-net-32.jpg', name: '夜航小舟', file: 'mc-net-32.jpg' },
    { id: 'mc:mc-net-33.jpg', name: '天空之岛', file: 'mc-net-33.jpg' },
    { id: 'mc:mc-net-34.jpg', name: '洞窟村落', file: 'mc-net-34.jpg' },
    { id: 'mc:mc-net-35.jpg', name: '冰原营地', file: 'mc-net-35.jpg' },
    { id: 'mc:mc-net-36.jpg', name: '沙丘荒原', file: 'mc-net-36.jpg' },
    { id: 'mc:mc-net-37.jpg', name: '壁纸精选 37', file: 'mc-net-37.jpg' },
    { id: 'mc:mc-net-38.jpg', name: '壁纸精选 38', file: 'mc-net-38.jpg' },
    { id: 'mc:mc-net-39.jpg', name: '壁纸精选 39', file: 'mc-net-39.jpg' },
    { id: 'mc:mc-net-40.jpg', name: '壁纸精选 40', file: 'mc-net-40.jpg' },
    { id: 'mc:mc-net-41.jpg', name: '壁纸精选 41', file: 'mc-net-41.jpg' },
    { id: 'mc:mc-net-42.jpg', name: '壁纸精选 42', file: 'mc-net-42.jpg' },
    { id: 'mc:mc-net-43.jpg', name: '壁纸精选 43', file: 'mc-net-43.jpg' },
    { id: 'mc:mc-net-44.jpg', name: '壁纸精选 44', file: 'mc-net-44.jpg' },
    { id: 'mc:mc-net-45.jpg', name: '壁纸精选 45', file: 'mc-net-45.jpg' },
    { id: 'mc:mc-net-46.jpg', name: '壁纸精选 46', file: 'mc-net-46.jpg' },
    { id: 'mc:mc-net-47.jpg', name: '壁纸精选 47', file: 'mc-net-47.jpg' },
    { id: 'mc:mc-net-48.jpg', name: '壁纸精选 48', file: 'mc-net-48.jpg' },
    { id: 'mc:mc-net-49.jpg', name: '壁纸精选 49', file: 'mc-net-49.jpg' },
    { id: 'mc:mc-net-50.jpg', name: '壁纸精选 50', file: 'mc-net-50.jpg' },
    { id: 'mc:mc-net-51.jpg', name: '壁纸精选 51', file: 'mc-net-51.jpg' },
    { id: 'mc:mc-net-52.jpg', name: '壁纸精选 52', file: 'mc-net-52.jpg' },
    { id: 'mc:mc-net-53.jpg', name: '壁纸精选 53', file: 'mc-net-53.jpg' },
    { id: 'mc:mc-net-54.jpg', name: '壁纸精选 54', file: 'mc-net-54.jpg' },
    { id: 'mc:mc-net-55.jpg', name: '壁纸精选 55', file: 'mc-net-55.jpg' },
    { id: 'mc:mc-net-56.jpg', name: '壁纸精选 56', file: 'mc-net-56.jpg' },
    { id: 'mc:mc-net-57.jpg', name: '壁纸精选 57', file: 'mc-net-57.jpg' },
    { id: 'mc:mc-net-58.jpg', name: '壁纸精选 58', file: 'mc-net-58.jpg' },
    { id: 'mc:mc-net-59.jpg', name: '壁纸精选 59', file: 'mc-net-59.jpg' },
    { id: 'mc:mc-net-60.jpg', name: '壁纸精选 60', file: 'mc-net-60.jpg' },
    { id: 'mc:mc-net-61.jpg', name: '壁纸精选 61', file: 'mc-net-61.jpg' },
    { id: 'mc:mc-net-62.jpg', name: '壁纸精选 62', file: 'mc-net-62.jpg' },
    { id: 'mc:mc-net-63.jpg', name: '壁纸精选 63', file: 'mc-net-63.jpg' },
    { id: 'mc:mc-net-64.jpg', name: '壁纸精选 64', file: 'mc-net-64.jpg' },
    { id: 'mc:mc-net-65.jpg', name: '壁纸精选 65', file: 'mc-net-65.jpg' },
    { id: 'mc:mc-net-66.jpg', name: '壁纸精选 66', file: 'mc-net-66.jpg' },
    { id: 'mc:mc-net-67.jpg', name: '壁纸精选 67', file: 'mc-net-67.jpg' },
    { id: 'mc:mc-net-68.jpg', name: '壁纸精选 68', file: 'mc-net-68.jpg' },
    { id: 'mc:mc-net-69.jpg', name: '壁纸精选 69', file: 'mc-net-69.jpg' }
  ];
  O.WALLS = O.MC_WALLS;

  /* ---------------- 元气壁纸动态壁纸 ---------------- */
  let yqWpToken = 0;
  let yqWpApplied = false;
  let yqWpFocusPaused = false;
  function setYqWpPaused(paused) {
    const video = document.getElementById('onlineWp');
    if (!video || !yqWpApplied) return;
    if (paused) {
      yqWpFocusPaused = true;
      try { video.pause(); } catch (_) { }
    } else if (yqWpFocusPaused) {
      yqWpFocusPaused = false;
      try { video.play().catch(() => { }); } catch (_) { }
    }
  }
  window.addEventListener('blur', () => setYqWpPaused(true));
  window.addEventListener('focus', () => setYqWpPaused(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) setYqWpPaused(true);
    else if (document.hasFocus()) setYqWpPaused(false);
  });
  function applyYuanqiWallpaper(item, opts) {
    opts = opts || {};
    const video = document.getElementById('onlineWp');
    const wp = document.getElementById('wallpaper');
    if (!video || !wp) return;
    const token = ++yqWpToken;
    if (!item || !item.video) {
      yqWpApplied = false;
      yqWpFocusPaused = false;
      video.onerror = null;
      try { video.pause(); } catch (_) { }
      video.classList.remove('on');
      video.removeAttribute('src');
      try { video.load(); } catch (_) { }
      wp.classList.remove('has-media');
      document.body.classList.remove('has-video-wp');
      return;
    }
    yqWpApplied = true;
    document.body.classList.add('has-video-wp');
    video.onerror = () => {
      if (token !== yqWpToken) return;
      yqWpApplied = false;
      video.classList.remove('on');
      wp.classList.remove('has-media');
      document.body.classList.remove('has-video-wp');
      try { O.ui.toast('动态壁纸加载失败，换一张试试', 'warn', 4200); } catch (_) { }
    };
    video.src = item.video;
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.classList.add('on');
    wp.classList.add('has-media');
    const p = video.play();
    if (p && p.catch) p.catch(() => { });
    if (!opts.silent) {
      try { O.ui.toast('已应用动态壁纸：' + (item.name || '元气壁纸'), 'ok', 2400); } catch (_) { }
    }
  }
  O.applyYuanqiWallpaper = applyYuanqiWallpaper;

  function applyPersona() {
    const cfg = O.state.config;
    if (!cfg) return;
    const p = cfg.persona || {};
    const root = document.documentElement;
    root.style.setProperty('--accent', p.accent || '#4f8cff');
    root.style.setProperty('--blur', (p.blur != null ? p.blur : 22) + 'px');
    root.style.setProperty('--dim', String(p.dim != null ? p.dim / 100 : 0.38));
    root.style.setProperty('--radius', (p.radius != null ? p.radius : 14) + 'px');
    root.style.setProperty('--font-scale', String(p.fontScale || 1));
    root.style.setProperty('--card-opacity', String(p.cardOpacity != null ? p.cardOpacity : 64));
    root.dataset.theme = (cfg.settings && cfg.settings.theme) || 'dark';
    document.body.classList.toggle('no-anim', !(cfg.settings && cfg.settings.animations));
    document.body.classList.toggle('liquid-glass', !!p.liquidGlass);
    const layout = p.layout || {};
    const preset = layout.preset || 'classic';
    const rightW = Number(layout.rightWidth || (preset === 'character' ? 404 : 336));
    root.style.setProperty('--home-gap', (Number(layout.gap || 12)) + 'px');
    root.style.setProperty('--home-right-w', rightW + 'px');
    document.body.classList.toggle('layout-swap', preset === 'swap');
    document.body.classList.toggle('layout-hide-right', preset === 'focus');
    document.body.classList.toggle('layout-wide-right', preset === 'character');
    document.body.classList.toggle('layout-compact', layout.compact === true);

    const wp = document.getElementById('wallpaper');
    const base = wp.querySelector('.wp-base');
    const image = wp.querySelector('.wp-image');
    const mc = O.MC_WALLS.find((w) => w.id === p.wallpaper) || O.MC_WALLS[0];
    base.className = 'wp-base';
    wp.classList.add('has-image');
    image.style.backgroundImage = `url("../assets/wallpapers/mc/${mc.file}")`;
    root.style.setProperty('--wp-blur', '0');
    applyYuanqiWallpaper(p.yuanqiEnabled ? (p.yuanqiWallpaper || null) : null, { silent: true });
  }
  O.applyPersona = applyPersona;

  async function setConfig(patch, { silent } = {}) {
    const res = await api.invoke('config:patch', patch);
    O.state.config = res.config;
    applyPersona();
    renderAccount();
    if (!silent) O.emit('config', O.state.config);
    return res.config;
  }
  O.setConfig = setConfig;

  /* ---------------- 标题栏 ---------------- */
  const TABS = [
    { id: 'home', label: '启动', icon: 'play' },
    { id: 'download', label: '下载', icon: 'download' },
    { id: 'settings', label: '设置', icon: 'settings' },
    { id: 'more', label: '更多', icon: 'more' },
    { id: 'netplay', label: '联机', icon: 'wifi' },
    { id: 'music', label: '音乐台', icon: 'wave' },
    { id: 'plugins', label: '插件', icon: 'cube' },
    { id: 'assistant', label: 'AI 助手', icon: 'sparkles' }
  ];

  function renderTabs() {
    const nav = document.getElementById('tabs');
    let buttons = nav.querySelectorAll('button');
    if (buttons.length !== TABS.length) {
      nav.innerHTML = '';
      TABS.forEach((tab, ti) => {
        const btn = el('button', { class: '', title: tab.id === 'music' ? '打开花蕊音乐台（Alt+M）' : '' }, icon(tab.icon, 14), el('span', { text: tab.label }));
        btn.style.setProperty('--ti', ti);
        btn.addEventListener('click', () => {
          if (tab.id === 'music') { api.invoke('music:open').catch((e) => ui.toast(e.message, 'error')); return; }
          go(tab.id);
        });
        nav.appendChild(btn);
      });
      const ink = document.createElement('i');
      ink.className = 'tab-ink';
      nav.appendChild(ink);
      buttons = nav.querySelectorAll('button');
    }
    TABS.forEach((tab, ti) => {
      if (buttons[ti]) buttons[ti].classList.toggle('active', tab.id === O.page);
    });
    const active = nav.querySelector('button.active');
    const ink = nav.querySelector('.tab-ink');
    if (active && ink) {
      ink.style.left = active.offsetLeft + 'px';
      ink.style.width = active.offsetWidth + 'px';
      ink.classList.add('show');
      ink.style.opacity = '';
    }
  }

  function renderAccount() {
    const chip = document.getElementById('accountChip');
    const acc = O.state.current || (O.state.config && O.state.config.account) || { name: 'Steve', type: 'offline' };
    chip.innerHTML = '';
    const isOnline = acc.type !== 'offline';
    const avBox = el('div', { class: 'avatar' });
    avBox.textContent = (acc.name || 'S')[0].toUpperCase();
    chip.appendChild(avBox);
    // 用当前皮肤渲染 3D 小头（拿不到皮肤时退回默认皮肤，再退回首字母）
    (async () => {
      try {
        // 启动器里选中的皮肤优先（和首页 3D 展示一致）；没有自选皮肤才拉 Mojang
        let skinUrl = acc.skin || '';
        if (!skinUrl) {
          try {
            const r = await api.invoke('skin:fetch', acc.name || 'MHF_Steve');
            if (r && r.dataUrl) skinUrl = r.dataUrl;
          } catch (_) { /* ignore */ }
        }
        if (!skinUrl && O.skinViewer && O.skinViewer.defaultSkin) skinUrl = O.skinViewer.defaultSkin(acc.name || 'Steve');
        if (!skinUrl || !O.skinViewer || !O.skinViewer.head3D) return;
        const canvas = await O.skinViewer.head3D(skinUrl, 34);
        if (!canvas) return;
        avBox.innerHTML = '';
        avBox.classList.add('has-head');
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        avBox.appendChild(canvas);
      } catch (_) { /* 保留首字母 */ }
    })();
    chip.appendChild(el('div', { style: { display: 'flex', flexDirection: 'column', lineHeight: '1.15', minWidth: '0' } },
      el('span', { class: 'acc-name', text: acc.name || '未登录' }),
      el('span', { class: 'acc-type', text: isOnline ? (acc.type === 'yggdrasil' ? '外置登录' : '正版账号') : '离线登录' })
    ));
    chip.addEventListener('click', openAccountModal);
  }

  /* 内置浏览器里下载完地图 → 全局提示并刷新 */
  api.on('web:map-downloaded', (p) => {
    try {
      ui.toast('地图已安装：' + p.folder, 'ok', 6000);
      if (O.page === 'download' && O.refresh) O.refresh();
    } catch (_) { /* ignore */ }
  });
  api.on('web:map-download-failed', (p) => {
    try { ui.toast('地图下载/安装失败：' + (p.name || '') + ' ' + (p.state || ''), 'error', 8000); } catch (_) { /* ignore */ }
  });
  /* ---------------- 页面路由 ---------------- */
  let pageTimer = 0;
  let leavingCleanup = null;
  function go(name, opts = {}) {
    if (name === 'music') { api.invoke('music:open').catch(() => { }); return; }
    const animate = opts.animate !== false;
    O.page = name;
    renderTabs();
    const view = document.getElementById('view');
    const oldPage = O.currentPage;
    const oldCleanup = O.pageCleanup;
    clearTimeout(pageTimer);
    if (typeof leavingCleanup === 'function') { try { leavingCleanup(); } catch (_) { /* ignore */ } }
    leavingCleanup = null;
    // 清掉上一次还没结束的离场页
    view.querySelectorAll('.page-leave').forEach((n) => n.remove());

    const page = el('div', { class: 'page' });
    if (animate) page.classList.add('page-enter');
    view.appendChild(page);
    O.currentPage = page;
    O.pageCleanup = null;
    const mod = O.pages[name];
    if (!mod) {
      page.appendChild(ui.empty('页面不存在'));
    } else {
      try {
        const cleanup = mod.render(page);
        if (typeof cleanup === 'function') O.pageCleanup = cleanup;
      } catch (err) {
        console.error(err);
        page.appendChild(ui.empty('页面加载失败：' + err.message));
      }
    }
    if (oldPage && oldPage !== page) {
      if (oldPage.parentNode) oldPage.remove();
      if (typeof oldCleanup === 'function') { try { oldCleanup(); } catch (_) { /* ignore */ } }
      leavingCleanup = null;
    }
    O.emit('page', name);
  }
  O.go = go;

  let refreshPending = false;
  O.refresh = () => {
    // 同一帧内多次刷新请求合并成一次，避免连续事件触发重复整页重建
    if (refreshPending) return;
    refreshPending = true;
    requestAnimationFrame(() => {
      refreshPending = false;
      go(O.page, { animate: false });
    });
  };

  /* ---------------- 状态栏 ---------------- */
  function statusItem(label, value, opts = {}) {
    const node = el('div', { class: 'st' + (opts.clickable ? ' clickable' : '') },
      opts.dot ? el('span', { class: 'online-dot ' + (opts.off ? 'off' : '') }) : null,
      el('b', { text: label }),
      el('span', { text: value })
    );
    if (opts.onClick) node.addEventListener('click', opts.onClick);
    return node;
  }

  async function renderStatus() {
    const bar = document.getElementById('statusbar');
    if (!bar) return;
    const cfg = O.state.config || {};
    const java = O.state.java;
    // 多任务并发时按创建顺序固定展示最早的一个，避免标题来回闪
    const taskMap = O.state.tasks;
    let task = O.state.task;
    let queueCount = 0;
    if (taskMap && taskMap.size) {
      const running = [...taskMap.values()].filter((x) => x && x.status === 'running');
      running.sort((a, b) => (a.startedAt || a.createdAt || 0) - (b.startedAt || b.createdAt || 0));
      queueCount = running.length;
      task = running[0] || null;
      O.state.task = task;
    }
    const launch = O.state.launch;
    bar.innerHTML = '';

    const dot = launch.phase === 'running' ? 'running' : launch.phase && launch.phase !== 'idle' && launch.phase !== 'exited' ? 'busy' : '';
    if (launch.phase === 'running') {
      bar.appendChild(el('div', { class: 'st' },
        el('span', { class: 'running-pill' }, el('span', { class: 'online-dot' }), '游戏运行中'),
        el('button', { class: 'btn sm ghost', text: '日志', onclick: openLiveLog }),
        el('button', { class: 'btn sm ghost', text: '结束游戏', onclick: async () => {
          const ok = await ui.confirm('结束游戏', '确定要强制结束正在运行的 Minecraft 吗？', { danger: true, okText: '结束' });
          if (ok) await api.invoke('launch:stop');
        } })
      ));
    } else if (task) {
      bar.appendChild(el('div', { class: 'st' },
        el('b', { text: '任务' }),
        el('span', { text: `${task.title || ''} ${task.percent != null ? Math.round(task.percent) + '%' : ''}${queueCount > 1 ? ' · 队列 ' + queueCount : ''}` }),
        el('div', { class: 'progress', style: { width: '90px' } }, el('i', { style: { width: (task.percent || 0) + '%' } })),
        el('button', { class: 'btn sm ghost', title: '取消当前任务', text: '取消', onclick: async () => {
          try {
            const r = await api.invoke('task:cancel', { id: task.id });
            ui.toast(r && r.cancelled ? '已取消任务' : '任务已结束', r && r.cancelled ? 'ok' : 'warn', 2500);
          } catch (e) { ui.toast(e.message, 'error'); }
        } })
      ));
    } else {
      bar.appendChild(el('div', { class: 'st' },
        el('span', { class: 'online-dot ' + (launch.phase === 'error' ? 'off' : '') }),
        el('span', { text: launch.phase === 'error' ? (launch.detail || '上局启动失败') : '就绪' })
      ));
    }

    bar.appendChild(el('div', { class: 'sep' }));
    bar.appendChild(statusItem('Java', java && java.runtime ? (java.runtime.version || ('Java ' + java.runtime.major)) : '未检测', { clickable: true, onClick: () => O.go('settings') }));
    bar.appendChild(el('div', { class: 'sep' }));
    bar.appendChild(statusItem('内存', (cfg.java && cfg.java.maxMb ? cfg.java.maxMb + ' MB' : '-'), { clickable: true, onClick: () => O.go('settings') }));
    bar.appendChild(el('div', { class: 'sep' }));
    bar.appendChild(statusItem('版本', String((O.state.versions || []).length), { clickable: true, onClick: () => O.go('home') }));
    bar.appendChild(el('div', { class: 'sep' }));

    bar.appendChild(el('div', { class: 'spacer', style: { flex: '1' } }));
    if (task && task.speed) bar.appendChild(statusItem('速度', fmtBytes(task.speed) + '/s'));
    try {
      if (O.party && O.party.isActive && O.party.isActive()) {
        bar.appendChild(el('div', { class: 'sep' }));
        bar.appendChild(statusItem('开黑房', O.party.summary(), { dot: true, clickable: true, onClick: () => O.go('netplay') }));
      }
    } catch (_) { /* ignore */ }
    const relay = O.state.relay;
    bar.appendChild(statusItem('联机', relay && relay.ok ? '在线' : '未连接', { dot: true, off: !(relay && relay.ok), clickable: true, onClick: () => O.go('netplay') }));
    bar.appendChild(el('div', { class: 'sep' }));
    bar.appendChild(el('div', { class: 'st clickable', onclick: () => api.invoke('sys:openPath', O.state.config && O.state.config.gameDir).catch((e) => ui.toast(e.message, 'error')) },
      icon('folder', 12), el('span', { text: '游戏目录' })));
    bar.appendChild(el('div', { class: 'st clickable', onclick: () => api.invoke('sys:openPath', O.state.config && O.state.config.download.dir ? O.state.config.download.dir : O.state.config.gameDir).catch((e) => ui.toast(e.message, 'error')) },
      icon('download', 12), el('span', { text: '下载目录' })));
  }
  O.renderStatus = renderStatus;

  /* ---------------- 运行日志（实时） ---------------- */
  function openLiveLog() {
    const box = el('pre', {
      class: 'mono',
      style: {
        height: '340px', overflow: 'auto', fontSize: '11px', lineHeight: '1.5',
        whiteSpace: 'pre-wrap', margin: '0', background: 'rgba(0,0,0,.38)',
        border: '1px solid var(--card-border)', borderRadius: '9px', padding: '8px'
      }
    });
    const push = (text, bad) => {
      const line = document.createElement('div');
      line.textContent = text;
      if (bad) line.style.color = '#ff8b8b';
      box.appendChild(line);
      while (box.children.length > 900) box.firstElementChild.remove();
      box.scrollTop = box.scrollHeight;
    };
    api.invoke('launch:logs').then(async (res) => {
      if (!res.files || !res.files[0]) return;
      try {
        const c = await api.invoke('launch:logContent', { name: res.files[0].name, lines: 160 });
        for (const l of String(c.content).split('\n')) push(l, /ERROR|Exception|FATAL/.test(l));
      } catch (_) { /* ignore */ }
    }).catch(() => {});
    const off = api.on('launch:log', (p) => {
      if (!p || !p.line) return;
      push(p.line, /ERROR|Exception|FATAL/.test(p.line));
    });
    ui.modal({
      title: '运行日志 · 实时',
      body: box,
      width: 780,
      onClose: () => off(),
      actions: [
        { label: '打开日志目录', keepOpen: true, onClick: async () => {
          const r = await api.invoke('launch:logs');
          await api.invoke('sys:openPath', r.dir);
          return false;
        } },
        { label: '关闭' }
      ]
    });
  }
  O.openLiveLog = openLiveLog;

  /* ---------------- 启动动画 ---------------- */
  const overlay = {
    node: null,
    show() {
      const node = document.getElementById('launchOverlay');
      node.innerHTML = '';
      const particles = el('div', { class: 'fx-particles' });
      for (let i = 0; i < 26; i++) {
        const p = el('i');
        p.style.left = Math.random() * 100 + 'vw';
        p.style.top = 100 + Math.random() * 20 + 'vh';
        p.style.animationDuration = 4 + Math.random() * 5 + 's';
        p.style.animationDelay = -Math.random() * 6 + 's';
        p.style.opacity = 0.2 + Math.random() * 0.5;
        particles.appendChild(p);
      }
      const cube = el('div', { class: 'fx-cube' }, el('i'), el('i'), el('i'), el('i'), el('i'), el('i'));
      const bar = el('i', { style: { width: '0%' } });
      const percent = el('div', { class: 'fx-percent', text: '0%' });
      const detail = el('div', { class: 'fx-detail', text: '准备启动…' });
      const title = el('div', { class: 'fx-title', text: '正在启动游戏' });
      const box = el('div', { class: 'launch-fx' }, cube, title, detail,
        el('div', { class: 'fx-bar' }, bar), percent,
        el('button', { class: 'btn ghost sm', text: '取消', onclick: async () => {
          try { await api.invoke('launch:stop'); } catch (_) { /* ignore */ }
          overlay.hide();
          O.state.launch = { phase: 'exited', cancelled: true };
          ui.toast('已取消启动', 'ok', 2500);
        } })
      );
      node.appendChild(particles);
      node.appendChild(box);
      node.classList.add('show');
      this.node = { node, bar, percent, detail, title };
    },
    update({ percent, detail, phase }) {
      if (!this.node) return;
      if (percent != null) {
        this.node.bar.style.width = Math.max(2, Math.min(100, percent)) + '%';
        this.node.percent.textContent = Math.round(percent) + '%';
      }
      if (detail) this.node.detail.textContent = detail;
      if (phase) {
        const map = { preparing: '正在准备', downloading: '正在下载', starting: '正在启动', running: '已进入游戏', error: '启动失败' };
        if (map[phase]) this.node.title.textContent = map[phase];
      }
    },
    hide() {
      const node = document.getElementById('launchOverlay');
      node.classList.remove('show');
      node.innerHTML = '';
      this.node = null;
    }
  };
  O.launchOverlay = overlay;

  /* ---------------- 账号弹窗 ---------------- */
  function openAccountModal() {
    const accounts = O.state.accounts || [];
    const cur = O.state.current || {};
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '选择账号或新增登录方式' }),
      el('div', { class: 'col', style: { gap: '5px' } },
        ...accounts.map((a) => el('div', {
          class: 'pack-version',
          style: { cursor: 'pointer', borderColor: a.id === cur.id ? 'var(--accent-line)' : '' },
          onclick: async () => {
            await api.invoke('account:switch', a.id);
            await reloadAccounts();
            ui.toast(`已切换到 ${a.name}`, 'ok');
            close();
            O.refresh();
          }
        },
          el('div', { class: 'avatar', style: { width: '22px', height: '22px' } }, (a.name || 'S')[0].toUpperCase()),
          el('div', { class: 'spacer' },
            el('div', { style: { fontSize: '12px' }, text: a.name }),
            el('div', { class: 'tiny faint', text: a.type === 'offline' ? '离线登录' : a.type === 'yggdrasil' ? '外置登录 · ' + (a.server || '') : '旧版正版验证' })
          ),
          a.id === cur.id ? el('span', { class: 'chip accent', text: '当前' }) : null,
          el('button', { class: 'btn ghost icon', title: '删除', onclick: async (e) => { e.stopPropagation(); await api.invoke('account:remove', a.id); await reloadAccounts(); ui.toast('已删除账号', 'ok'); close(); openAccountModal(); } }, O.util.icon('trash', 13))
        ))
      ),
      el('div', { class: 'row wrap', style: { marginTop: '10px' } },
        el('button', { class: 'btn primary', text: '离线登录', onclick: () => { close(); offlineLogin(); } }),
        el('button', { class: 'btn', text: '微软正版登录', onclick: () => { close(); msLogin(); } }),
        el('button', { class: 'btn', text: '外置登录', onclick: () => { close(); yggdrasilLogin(); } })
      )
    );
    const { close } = ui.modal({ title: '账号管理', body, width: 460 });
  }

  function offlineLogin() {
    ui.prompt({ title: '离线登录', label: '游戏内用户名（3-16 个字符）', value: (O.state.current && O.state.current.name) || 'Steve', placeholder: 'Steve' }).then(async (name) => {
      if (!name) return;
      try {
        await api.invoke('account:loginOffline', name.trim());
        await reloadAccounts();
        ui.toast('已使用离线账号：' + name.trim(), 'ok');
        O.refresh();
      } catch (err) { ui.toast(err.message, 'error', 6000); }
    });
  }

  /* 微软正版登录（设备码流程） */
  function msLogin() {
    api.invoke('account:msStart').then((dc) => {
      let stopped = false;
      const status = el('div', { class: 'tiny faint', text: '已打开浏览器，请输入下面的代码并完成授权…' });
      const body = el('div', { class: 'col' },
        el('div', { class: 'tiny faint', text: '第 1 步：点击下方按钮打开微软授权页（microsoft.com/link）' }),
        el('div', { class: 'mono', style: { fontSize: '26px', letterSpacing: '4px', textAlign: 'center', padding: '10px 0', fontWeight: '700' }, text: dc.userCode }),
        el('div', { class: 'tiny faint', style: { textAlign: 'center' }, text: '第 2 步：输入上面的代码，用你的微软账号登录并同意' }),
        el('div', { class: 'row', style: { justifyContent: 'center', gap: '6px', marginTop: '4px' } },
          el('button', { class: 'btn sm soft', text: '复制代码', onclick: () => ui.copy(dc.userCode) }),
          el('button', { class: 'btn sm', text: '重新打开浏览器', onclick: () => api.invoke('sys:openExternal', dc.verificationUri) })
        ),
        status
      );
      const modal = ui.modal({
        title: '微软正版登录',
        body,
        width: 440,
        onClose: () => { stopped = true; },
        actions: [{ label: '取消', onClick: () => { stopped = true; } }]
      });
      api.invoke('sys:openExternal', dc.verificationUri).catch(() => {});
      const tick = async () => {
        while (!stopped) {
          await new Promise((r) => setTimeout(r, Math.max(3, dc.interval) * 1000));
          if (stopped) return;
          try {
            const r = await api.invoke('account:msPoll', { deviceCode: dc.deviceCode });
            if (r.account) {
              stopped = true;
              await reloadAccounts();
              ui.toast('正版登录成功：' + r.account.name, 'ok', 5000);
              modal.close();
              O.refresh();
              return;
            }
          } catch (err) {
            status.textContent = err.message;
            status.style.color = 'var(--err)';
            stopped = true;
            return;
          }
        }
      };
      tick();
    }).catch((err) => ui.toast(err.message, 'error', 8000));
  }

  function yggdrasilLogin() {
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '外置登录（authlib-injector 兼容，如 LittleSkin）。启动时会自动下载 authlib-injector 注入。' }),
      el('input', { class: 'field', id: 'yg-server', placeholder: '皮肤站地址，例如 https://littleskin.cn/api/yggdrasil' }),
      el('input', { class: 'field', id: 'yg-user', placeholder: '邮箱 / 用户名' }),
      el('input', { class: 'field', id: 'yg-pass', type: 'password', placeholder: '密码' })
    );
    ui.modal({
      title: '外置登录',
      body,
      actions: [
        { label: '取消' },
        { label: '登录', kind: 'primary', onClick: async () => {
          const server = document.getElementById('yg-server').value.trim();
          const username = document.getElementById('yg-user').value.trim();
          const password = document.getElementById('yg-pass').value;
          if (!server || !username) { ui.toast('请填写完整信息', 'warn'); return false; }
          try {
            await api.invoke('account:loginYggdrasil', { server, username, password });
            await reloadAccounts();
            ui.toast('外置登录成功', 'ok');
            O.refresh();
          } catch (err) { ui.toast(err.message, 'error', 7000); return false; }
        } }
      ]
    });
  }

  async function reloadAccounts() {
    const res = await api.invoke('account:list');
    O.state.accounts = res.accounts || [];
    O.state.current = res.current;
    renderAccount();
  }
  O.reloadAccounts = reloadAccounts;

  async function reloadJava() {
    try {
      const res = await api.invoke('java:status');
      O.state.java = res;
      renderStatus();
    } catch (_) { /* ignore */ }
  }
  O.reloadJava = reloadJava;

  async function reloadRooms() {
    try {
      const [status, health, list] = await Promise.all([
        api.invoke('rooms:status'),
        api.invoke('rooms:health'),
        api.invoke('rooms:list')
      ]);
      O.state.rooms = status;
      O.state.relay = health;
      O.state.roomList = (list && list.rooms) || [];
      renderStatus();
      O.emit('rooms', { status, health, list: O.state.roomList });
    } catch (_) { /* ignore */ }
  }
  O.reloadRooms = reloadRooms;

  async function reloadVersions() {
    const res = await api.invoke('versions:list');
    O.state.versions = res.versions || [];
    const list = O.state.versions;
    const picked = O.state.config.selectedVersion;
    // 选中版本被删除时自动回落到第一个可用版本，避免启动时误装同名版本
    if (list.length && (!picked || !list.some((v) => v.id === picked))) {
      await setConfig({ selectedVersion: list[0].id }, { silent: true });
    } else if (!list.length && picked) {
      await setConfig({ selectedVersion: '' }, { silent: true });
    }
    renderStatus();
    O.emit('versions', O.state.versions);
    return O.state.versions;
  }
  O.reloadVersions = reloadVersions;

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    document.getElementById('winMin').addEventListener('click', () => api.send('window:action', 'minimize'));

    document.getElementById('winClose').addEventListener('click', () => api.send('window:action', 'close'));

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key >= '1' && e.key <= '4') { e.preventDefault(); go(TABS[Number(e.key) - 1].id); }
      if (e.key === 'F5') { e.preventDefault(); O.refresh(); }
      if (e.altKey && (e.key === 'm' || e.key === 'M')) { e.preventDefault(); api.invoke('music:open').catch(() => {}); }
    });

    api.on('config:changed', (cfg) => {
      O.state.config = cfg;
      applyPersona();
      renderAccount();
      O.emit('config', cfg);
    });
    api.on('ui:toast', (p) => ui.toast(p.message, p.kind || 'info'));
    api.on('task:progress', (task) => {
      if (!O.state.tasks) O.state.tasks = new Map();
      if (task && task.id) {
        if (task.status === 'running') {
          const prev = O.state.tasks.get(task.id);
          O.state.tasks.set(task.id, prev ? task : Object.assign({ createdAt: Date.now() }, task));
        } else {
          O.state.tasks.delete(task.id);
        }
      }
      O.state.task = task && task.status === 'running' ? task : null;
      renderStatus();
      O.emit('task', task);
    });
    api.on('launch:state', (st) => {
      O.state.launch = st;
      try { api.send('voice-overlay:game', { running: !!(st && st.phase === 'running') }); } catch (_) { }
      try { document.body.classList.toggle('game-running', st && st.phase === 'running'); } catch (_) { /* ignore */ }
      if (st.phase === 'preparing' || st.phase === 'downloading' || st.phase === 'starting') {
        if (!overlay.node) overlay.show();
        overlay.update({ percent: st.percent, detail: st.detail, phase: st.phase });
      } else if (st.phase === 'running') {
        overlay.update({ percent: 100, detail: st.detail || '游戏运行中', phase: 'running' });
        setTimeout(() => overlay.hide(), 900);
      } else if (st.phase === 'error') {
        overlay.update({ detail: st.detail, phase: 'error' });
        setTimeout(() => overlay.hide(), 2200);
        ui.toast(st.detail || '启动失败', 'error', 7000);
      } else if (st.phase === 'exited') {
        overlay.hide();
        if (st.cancelled) { ui.toast('已取消启动', 'ok', 2500); renderStatus(); O.emit('launch', st); return; }
        if (st.code !== 0 && st.lastError) ui.toast('游戏异常退出：' + st.lastError, 'error', 8000);
        O.refresh();
      }
      renderStatus();
      O.emit('launch', st);
    });
    api.on('launch:log', (p) => {
      if (!p) return;
      const lines = Array.isArray(p.lines) ? p.lines : (p.line ? [p.line] : []);
      for (const line of lines) {
        try { O.emit('launch:log', { versionId: p.versionId, line, level: p.level || 'info' }); } catch (_) { /* ignore */ }
      }
    });
    api.on('room:state', (p) => { O.state.rooms = p; reloadRooms(); O.emit('room', p); });
    api.on('app:navigate', (p) => { if (p && p.page) go(p.page); });
    try { if (O.party && O.party.onChange) O.party.onChange(() => renderStatus()); } catch (_) { /* ignore */ }
    api.on('launch:lan', (p) => { O.state.lastLanPort = p.port; ui.toast(`检测到局域网端口 ${p.port}，可一键开房`, 'ok'); O.emit('lan', p); });
    api.on('server:log', (p) => O.emit('server:log', p));
    api.on('server:state', (p) => O.emit('server:state', p));
    api.on('java:changed', () => reloadJava());
    api.on('download:installed', (p) => { ui.toast('已安装：' + (p.filename || ''), 'ok'); O.emit('installed', p); });
  }

  /* ---------------- 开启动画 ---------------- */
  const splashEl = document.getElementById('splash');
  const splashStart = performance.now();
  let splashHidden = false;
  let splashRaf = 0;
  let splashStatusTimer = 0;

  function splashParticles() {
    const canvas = document.getElementById('splashParticles');
    if (!canvas || !canvas.getContext) return () => { };
    const g = canvas.getContext('2d');
    let w = 0, h = 0, dots = [];
    const resize = () => {
      w = canvas.width = Math.max(1, Math.floor(innerWidth * (window.devicePixelRatio || 1)));
      h = canvas.height = Math.max(1, Math.floor(innerHeight * (window.devicePixelRatio || 1)));
      canvas.style.width = innerWidth + 'px'; canvas.style.height = innerHeight + 'px';
      dots = Array.from({ length: 64 }, () => ({
        x: Math.random() * w, y: h + Math.random() * h * 0.6,
        r: (0.6 + Math.random() * 1.9) * (window.devicePixelRatio || 1),
        vy: (0.15 + Math.random() * 0.45) * (window.devicePixelRatio || 1),
        vx: (Math.random() - 0.5) * 0.12 * (window.devicePixelRatio || 1),
        a: 0.12 + Math.random() * 0.5,
        tw: Math.random() * Math.PI * 2
      }));
    };
    resize();
    const ro = () => { if (!splashHidden) resize(); };
    window.addEventListener('resize', ro);
    let t0 = performance.now();
    const draw = (now) => {
      if (splashHidden) return;
      const dt = Math.min(48, now - t0); t0 = now;
      g.clearRect(0, 0, w, h);
      for (const d of dots) {
        d.y -= d.vy * dt * 0.06;
        d.x += d.vx * dt * 0.06 + Math.sin((now / 1600) + d.tw) * 0.12;
        d.tw += 0.02;
        if (d.y < -10) { d.y = h + 10; d.x = Math.random() * w; }
        const alpha = d.a * (0.6 + 0.4 * Math.sin(d.tw));
        g.beginPath();
        g.fillStyle = 'rgba(255,226,160,' + alpha.toFixed(3) + ')';
        g.shadowColor = 'rgba(255,214,130,.9)'; g.shadowBlur = 8;
        g.arc(d.x, d.y, d.r, 0, Math.PI * 2); g.fill();
      }
      splashRaf = requestAnimationFrame(draw);
    };
    splashRaf = requestAnimationFrame(draw);
    return () => window.removeEventListener('resize', ro);
  }

  function initSplash() {
    if (!splashEl) return () => { };
    // 标题逐字出现
    const title = document.getElementById('splashTitle');
    if (title && !title.childElementCount) {
      [...'PISTIL LAUNCHER'].forEach((ch, i) => {
        const span = document.createElement('span');
        span.textContent = ch;
        span.style.animationDelay = (0.16 + i * 0.085).toFixed(2) + 's';
        title.appendChild(span);
      });
    }
    // 状态文案轮播
    const statusEl = document.getElementById('splashStatus');
    if (statusEl) {
      const texts = ['初始化核心…', '读取配置…', '检查运行环境…', '准备界面…'];
      let i = 0;
      splashStatusTimer = setInterval(() => { i = (i + 1) % texts.length; statusEl.textContent = texts[i]; }, 460);
    }
    return splashParticles();
  }
  const stopSplashFx = initSplash();

  function hideSplash() {
    if (splashHidden || !splashEl) return;
    splashHidden = true;
    if (splashRaf) cancelAnimationFrame(splashRaf);
    if (splashStatusTimer) clearInterval(splashStatusTimer);
    try { stopSplashFx(); } catch (_) { /* ignore */ }
    splashEl.classList.add('out');
    setTimeout(() => { try { splashEl.remove(); } catch (_) { /* ignore */ } }, 560);
  }
  function splashReady() {
    const wait = Math.max(0, 2000 - (performance.now() - splashStart));
    setTimeout(hideSplash, wait);
  }
  if (splashEl) {
    splashEl.addEventListener('click', hideSplash);
    const onSplashKey = () => { hideSplash(); document.removeEventListener('keydown', onSplashKey); };
    document.addEventListener('keydown', onSplashKey);
    setTimeout(hideSplash, 5200); // 兜底：无论如何 5 秒后消失
  }

  /* ---------------- 点缀特效 ---------------- */
  let ambientRaf = 0;
  function initAmbient() {
    const canvas = document.getElementById('ambient');
    if (!canvas || !canvas.getContext) return;
    const g = canvas.getContext('2d');
    let dots = [];
    const resize = () => {
      const r = canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, r.width * dpr);
      canvas.height = Math.max(1, r.height * dpr);
      dots = Array.from({ length: 42 }, () => ({
        x: Math.random() * canvas.width, y: Math.random() * canvas.height,
        r: (0.6 + Math.random() * 1.7) * dpr,
        vx: (Math.random() - 0.5) * 0.18 * dpr,
        vy: (-0.08 - Math.random() * 0.22) * dpr,
        a: 0.12 + Math.random() * 0.4, tw: Math.random() * Math.PI * 2
      }));
    };
    resize();
    window.addEventListener('resize', resize);
    const loop = (now) => {
      ambientRaf = requestAnimationFrame(loop);
      const decor = !(O.state.config && O.state.config.settings && O.state.config.settings.decor === false);
      if (!decor || document.hidden || document.body.classList.contains('game-running')) return;
      g.clearRect(0, 0, canvas.width, canvas.height);
      for (const d of dots) {
        d.x += d.vx; d.y += d.vy; d.tw += 0.015;
        if (d.y < -8) { d.y = canvas.height + 8; d.x = Math.random() * canvas.width; }
        if (d.x < -8) d.x = canvas.width + 8; else if (d.x > canvas.width + 8) d.x = -8;
        const alpha = d.a * (0.55 + 0.45 * Math.sin(d.tw + now / 2400));
        g.beginPath();
        g.fillStyle = document.documentElement.dataset.theme === 'light'
          ? 'rgba(120,150,220,' + alpha.toFixed(3) + ')'
          : 'rgba(255,226,160,' + alpha.toFixed(3) + ')';
        g.arc(d.x, d.y, d.r, 0, Math.PI * 2); g.fill();
      }
    };
    cancelAnimationFrame(ambientRaf);
    ambientRaf = requestAnimationFrame(loop);
  }

  /* 按钮音效（WebAudio 合成，无需音频文件） */
  let sfxCtx = null;
  function playClick() {
    try {
      const s = (O.state.config && O.state.config.settings) || {};
      if (s.sound === false) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      sfxCtx = sfxCtx || new AC();
      if (sfxCtx.state === 'suspended') sfxCtx.resume().catch(() => { });
      const now = sfxCtx.currentTime;
      // 高通 + 短衰减：更清脆的点击
      const hp = sfxCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(900, now);
      hp.Q.setValueAtTime(0.9, now);
      const master = sfxCtx.createGain();
      master.gain.setValueAtTime(0.0001, now);
      master.gain.exponentialRampToValueAtTime(0.042, now + 0.004);
      master.gain.exponentialRampToValueAtTime(0.0001, now + 0.10);
      hp.connect(master).connect(sfxCtx.destination);
      // 第一声：轻脆“嗒”
      const o1 = sfxCtx.createOscillator();
      o1.type = 'triangle';
      o1.frequency.setValueAtTime(1080, now);
      o1.frequency.exponentialRampToValueAtTime(820, now + 0.035);
      const g1 = sfxCtx.createGain();
      g1.gain.setValueAtTime(0.55, now);
      g1.gain.exponentialRampToValueAtTime(0.02, now + 0.045);
      o1.connect(g1).connect(hp);
      o1.start(now); o1.stop(now + 0.05);
      // 第二声：高频“叮”
      const o2 = sfxCtx.createOscillator();
      o2.type = 'sine';
      o2.frequency.setValueAtTime(2360, now + 0.026);
      o2.frequency.exponentialRampToValueAtTime(1940, now + 0.10);
      const g2 = sfxCtx.createGain();
      g2.gain.setValueAtTime(0.0001, now + 0.026);
      g2.gain.exponentialRampToValueAtTime(0.26, now + 0.032);
      g2.gain.exponentialRampToValueAtTime(0.0001, now + 0.115);
      o2.connect(g2).connect(hp);
      o2.start(now + 0.026); o2.stop(now + 0.12);
    } catch (_) { /* ignore */ }
  }
  function spawnRipple(ev) {
    try {
      const s = (O.state.config && O.state.config.settings) || {};
      if (s.animations === false) return;
      const el2 = document.createElement('span');
      el2.className = 'click-ripple';
      el2.style.left = (ev.clientX || 0) + 'px';
      el2.style.top = (ev.clientY || 0) + 'px';
      document.body.appendChild(el2);
      setTimeout(() => { try { el2.remove(); } catch (_) { } }, 460);
    } catch (_) { /* ignore */ }
  }
  function initMagneticButtons() {
    let raf = 0;
    let pending = null;
    document.addEventListener('pointermove', (ev) => {
      const el = ev.target && ev.target.closest && ev.target.closest('.btn, #tabs button, .segmented button, .mini');
      if (!el || el.disabled) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      pending = {
        el,
        x: Math.max(-2.2, Math.min(2.2, ((ev.clientX - r.left) / r.width - 0.5) * 4.4)),
        y: Math.max(-1.6, Math.min(1.6, ((ev.clientY - r.top) / r.height - 0.5) * 3.2)),
      };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!pending) return;
        pending.el.style.setProperty('--mag-x', pending.x.toFixed(2) + 'px');
        pending.el.style.setProperty('--mag-y', pending.y.toFixed(2) + 'px');
        pending = null;
      });
    }, { passive: true });
    document.addEventListener('pointerout', (ev) => {
      const el = ev.target && ev.target.closest && ev.target.closest('.btn, #tabs button, .segmented button, .mini');
      if (!el) return;
      if (ev.relatedTarget && el.contains(ev.relatedTarget)) return;
      el.style.setProperty('--mag-x', '0px');
      el.style.setProperty('--mag-y', '0px');
    }, true);
  }
  function initCardSpotlight() {
    let raf = 0;
    let last = null;
    document.addEventListener('pointermove', (ev) => {
      const card = ev.target && ev.target.closest && ev.target.closest('#view .card, #view .version-item, #view .dl-card, #view .tool-card, #view .skin-tile');
      if (!card) return;
      last = { card, x: ev.clientX, y: ev.clientY };
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!last) return;
        const r = last.card.getBoundingClientRect();
        if (!r.width || !r.height) return;
        last.card.style.setProperty('--spot-x', (((last.x - r.left) / r.width) * 100).toFixed(2) + '%');
        last.card.style.setProperty('--spot-y', (((last.y - r.top) / r.height) * 100).toFixed(2) + '%');
      });
    }, { passive: true });
  }
  function initClickFx() {
    document.addEventListener('click', (ev) => {
      const hit = ev.target && ev.target.closest && ev.target.closest('button, .version-item, .dl-card, .segmented button, .tab, .skin-tile, .switch, .tool-card, .settings-nav button');
      if (!hit) return;
      playClick();
      spawnRipple(ev);
      try {
        if (document.body.classList.contains('anim-off')) return;
        const r = hit.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const size = Math.max(r.width, r.height) * 1.25;
        const local = document.createElement('span');
        local.className = 'ui-local-ripple';
        local.style.width = local.style.height = size + 'px';
        local.style.left = (ev.clientX - r.left - size / 2) + 'px';
        local.style.top = (ev.clientY - r.top - size / 2) + 'px';
        hit.appendChild(local);
        setTimeout(() => { try { local.remove(); } catch (_) { } }, 600);
      } catch (_) { /* ignore */ }
    }, true);
  }

  /* 顶部正在播放歌词条 */
  function initNowLyric() {
    const box = document.getElementById('nowLyric');
    const titleEl = document.getElementById('nlTitle');
    const lineEl = document.getElementById('nlLine');
    if (!box || !lineEl) return;
    let hideTimer = 0;
    api.on('music:lyric-line', (data) => {
      data = data || {};
      const line = String(data.line || '').trim();
      const title = String(data.title || '').trim();
      if (!line) {
        box.classList.add('hidden');
        return;
      }
      if (titleEl) titleEl.textContent = title || '花蕊音乐';
      if (lineEl.textContent !== line) {
        lineEl.classList.add('swap');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          lineEl.textContent = line;
          lineEl.classList.remove('swap');
        }, 150);
      }
      box.classList.remove('hidden');
    });
  }

  /* 星海 / 黑洞背景动画（Mineradio 风格） */
  function initGalaxyFx() {
    const cv = document.getElementById('galaxyFx');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    let W = 0, H = 0, dpr = 1;
    let stars = [], dust = [], cubes = [];
    const fit = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = cv.clientWidth || window.innerWidth; H = cv.clientHeight || window.innerHeight;
      cv.width = Math.floor(W * dpr); cv.height = Math.floor(H * dpr);
      stars = Array.from({ length: 130 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: (0.4 + Math.random() * 1.4) * dpr, a: 0.08 + Math.random() * 0.4, tw: Math.random() * 6.28 }));
      dust = Array.from({ length: 40 }, () => ({ x: Math.random() * W, y: Math.random() * H, r: (0.6 + Math.random() * 1.6) * dpr, vx: (Math.random() - 0.5) * 0.12 * dpr, vy: (-0.05 - Math.random() * 0.12) * dpr, a: 0.06 + Math.random() * 0.2 }));
      cubes = Array.from({ length: 6 }, () => ({ x: Math.random() * W, y: Math.random() * H, s: (8 + Math.random() * 16) * dpr, rot: Math.random() * 6.28, sp: (Math.random() - 0.5) * 0.3, vy: (-0.05 - Math.random() * 0.1) * dpr, a: 0.05 + Math.random() * 0.08 }));
    };
    fit();
    window.addEventListener('resize', fit);
    let raf = 0, last = 0;
    const draw = (now) => {
      raf = requestAnimationFrame(draw);
      if (document.hidden) return;
      if (now - last < 33) return; // ~30fps
      last = now;
      const st = (O.state.config && O.state.config.settings) || {};
      if (st.animations === false || st.decor === false) return;
      const w = cv.width, h = cv.height;
      ctx.clearRect(0, 0, w, h);
      const tsec = now / 1000;
      const cx = w * 0.5, cy = h * 0.42, glowR = Math.min(w, h) * 0.34;
      // 吸积盘
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(tsec * 0.08);
      for (let k = 0; k < 4; k++) {
        const rr = glowR * (0.3 + k * 0.1);
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(255, 206, 140,' + (0.16 - k * 0.03).toFixed(3) + ')';
        ctx.lineWidth = (1.8 - k * 0.25) * dpr;
        for (let i = 0; i <= 40; i++) {
          const a = (i / 40) * Math.PI * 2;
          const wob = Math.sin(a * 4 + tsec * 0.9 + k) * 3 * dpr;
          const x = Math.cos(a) * (rr + wob), y = Math.sin(a) * (rr * 0.6 + wob * 0.5);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.restore();
      // 星点
      for (const s of stars) {
        const tw = 0.55 + 0.45 * Math.sin(tsec * 1.4 + s.tw);
        ctx.beginPath();
        ctx.fillStyle = 'rgba(255, 240, 214,' + (s.a * tw).toFixed(3) + ')';
        ctx.arc(s.x * dpr, s.y * dpr, s.r, 0, Math.PI * 2); ctx.fill();
      }
      // 尘埃
      for (const p2 of dust) {
        p2.x += p2.vx; p2.y += p2.vy;
        if (p2.y < -6) { p2.y = H + 6; p2.x = Math.random() * W; }
        ctx.beginPath(); ctx.fillStyle = 'rgba(255, 214, 150,' + p2.a.toFixed(3) + ')';
        ctx.arc(p2.x * dpr, p2.y * dpr, p2.r, 0, Math.PI * 2); ctx.fill();
      }
      // 漂浮方块
      for (const c of cubes) {
        c.y += c.vy; c.rot += c.sp * 0.01;
        if (c.y < -30) { c.y = H + 30; c.x = Math.random() * W; }
        ctx.save(); ctx.translate(c.x * dpr, c.y * dpr); ctx.rotate(c.rot);
        ctx.strokeStyle = 'rgba(255, 214, 150,' + c.a.toFixed(3) + ')';
        ctx.lineWidth = dpr;
        const s2 = c.s;
        ctx.beginPath();
        ctx.moveTo(-s2 * 0.5, -s2 * 0.28); ctx.lineTo(0, -s2 * 0.5); ctx.lineTo(s2 * 0.5, -s2 * 0.28);
        ctx.lineTo(s2 * 0.5, s2 * 0.28); ctx.lineTo(0, s2 * 0.5); ctx.lineTo(-s2 * 0.5, s2 * 0.28); ctx.closePath();
        ctx.moveTo(-s2 * 0.5, -s2 * 0.28); ctx.lineTo(0, -s2 * 0.06); ctx.lineTo(s2 * 0.5, -s2 * 0.28);
        ctx.moveTo(0, -s2 * 0.06); ctx.lineTo(0, s2 * 0.5);
        ctx.stroke(); ctx.restore();
      }
    };
    requestAnimationFrame(draw);
  }

  /* 背景轻微视差（跟随鼠标） */
  function initParallax() {
    let px = 0, py = 0, raf = 0;
    window.addEventListener('mousemove', (e) => {
      const st = (O.state.config && O.state.config.settings) || {};
      if (st.animations === false) return;
      px = (e.clientX / Math.max(1, innerWidth) - 0.5) * 12;
      py = (e.clientY / Math.max(1, innerHeight) - 0.5) * 9;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const root = document.documentElement;
        root.style.setProperty('--bg-px', px.toFixed(2) + 'px');
        root.style.setProperty('--bg-py', py.toFixed(2) + 'px');
      });
    });
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    const marks = { start: Math.round(performance.now()) };
    O.bootMarks = marks;
    try {
      // 启动数据一次取回（info/config/java/accounts），减少 IPC 往返
      const b = await api.invoke('app:bootstrap');
      O.state.info = b.info;
      O.state.config = b.config;
      O.state.java = b.java;
      O.state.accounts = b.accounts || [];
      O.state.current = b.current || (O.state.accounts[0] || null);
      if (!O.state.config.settings.theme) O.state.config.settings.theme = 'dark';
      applyPersona();
      renderTabs();
      renderAccount();
      bindEvents();
      initAmbient();
      initClickFx();
      initCardSpotlight();
      initMagneticButtons();
      initParallax();
      initGalaxyFx();
      window.addEventListener('resize', () => { try { renderTabs(); } catch (_) { } });
      initNowLyric();
      document.body.classList.toggle('anim-off', O.state.config.settings && O.state.config.settings.animations === false);
      document.body.classList.toggle('no-decor', O.state.config.settings && O.state.config.settings.decor === false);
      marks.config = Math.round(performance.now());
      // 先出首屏（版本列表随后由 versions 事件补上），避免被版本扫描/Java 探测拖慢
      go('home');
      renderStatus();
      marks.firstPaint = Math.round(performance.now());
      splashReady();
      // 数据并行加载
      marks.accountsJava = Math.round(performance.now());
      reloadJava(); // Java 探测放后台，不阻塞首屏
      await reloadVersions();
      marks.versions = Math.round(performance.now());
      reloadRooms();
      setInterval(() => {
      if (document.hidden) return;
      if (O.state.launch && O.state.launch.phase === 'running') return; // 游戏运行时不轮询，避免抢资源
      reloadRooms();
    }, 60000);
    } catch (err) {
      console.error(err);
      document.getElementById('view').appendChild(ui.empty('启动器初始化失败：' + err.message, 'alert'));
      hideSplash();
    }
  }

  O.TABS = TABS;
  O.ACCENTS = ACCENTS;
  O.openAccountModal = openAccountModal;

  // 窗口最小化/失焦时暂停 CSS 动画，省 CPU/GPU
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('window-hidden', document.hidden);
  });

  window.addEventListener('unhandledrejection', (e) => {
    const r = e && e.reason;
    console.error('[unhandled]', r && (r.stack || r.message || String(r)));
  });

  window.addEventListener('DOMContentLoaded', boot);
})();
