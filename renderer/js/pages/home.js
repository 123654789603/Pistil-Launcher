/* 启动页 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtAgo } = O.util;
  const ui = O.ui;
  const api = O.api;

  const loaderName = (l) => ({ vanilla: '原版', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }[l] || l || '原版');
  const loaderChipClass = (l) => (l === 'vanilla' ? '' : 'accent');

  let skinViewer = null;
  let skinCache = new Map();
  let bedStatus = null;
  let currentFilter = '';

  /** 本机是否已安装满足要求的 Java 主版本 */
  function javaMissing(major) {
    const need = Number(major) || 8;
    const list = (O.state.java && O.state.java.installed) || [];
    if (!list.length) return true;
    return !list.some((j) => (Number(j.major) || 0) >= need);
  }
  let currentEdition = null;

  function mcVersionOf(versionId) {
    const m = String(versionId || '').match(/(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  }

  /* ---------------- 皮肤 ---------------- */
  const skinInflight = new Map();
  const skinNegative = new Map();

  async function loadSkin(name) {
    if (skinCache.has(name)) return skinCache.get(name);
    if (skinNegative.has(name) && Date.now() - skinNegative.get(name) < 5 * 60 * 1000) {
      return { url: '', model: 'classic', source: 'default' };
    }
    if (skinInflight.has(name)) return skinInflight.get(name);
    // 默认离线名 "Steve" 映射到官方经典皮肤账号，避免一片灰
    const who = !name || name === 'Steve' ? 'MHF_Steve' : name;
    const task = (async () => {
      try {
        const res = await api.invoke('skin:fetch', who);
        const data = { url: res.dataUrl, model: res.model || 'classic', source: res.source };
        skinCache.set(name, data);
        return data;
      } catch (err) {
        skinNegative.set(name, Date.now());
        return { url: '', model: 'classic', source: 'default' };
      } finally {
        skinInflight.delete(name);
      }
    })();
    skinInflight.set(name, task);
    return task;
  }

  /* 从 64x64 皮肤纹理判断纤细手臂：右臂最后一列/左臂最后一列透明 */
  async function detectSkinModel(url) {
    try {
      if (!url || !O.skinViewer || !O.skinViewer.prepareSkin) return 'classic';
      const prep = await O.skinViewer.prepareSkin(url);
      const src = (prep && prep.url) || url;
      const img = await new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = src;
      });
      if (!img) return 'classic';
      const w = img.naturalWidth || 64;
      const h = img.naturalHeight || 64;
      if (w < 64 || h < 64) return 'classic';
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      let clear = 0;
      let solid = 0;
      for (const x of [47, 39]) {
        for (let y = 16; y < 28; y++) {
          const a = g.getImageData(x, y, 1, 1).data[3];
          if (a < 8) clear++; else solid++;
        }
      }
      return clear > solid ? 'slim' : 'classic';
    } catch (_) {
      return 'classic';
    }
  }

  function mountSkinStage(stage, acc, options = {}) {
    stage.innerHTML = '';
    const factory = options.engine === 'skinview' && O.skinview
      ? O.skinview
      : (options.engine === '3d' && O.skin3d ? O.skin3d : O.skinViewer);
    let viewer = factory.createViewer(stage, { name: acc.name, scale: options.scale || 3, spin: !!options.spin });
    if (!viewer) viewer = O.skinViewer.createViewer(stage, { name: acc.name, scale: options.scale || 3 });
    skinViewer = viewer;
    const applied = acc.skin
      ? (async () => ({ url: acc.skin, model: acc.skinModel || await detectSkinModel(acc.skin), source: 'custom' }))()
      : loadSkin(acc.name);
    applied.then((skin) => {
      if (!skin || !skin.url) return;
      viewer.setSkin(skin.url);
      viewer.setModel(skin.model);
      if (options.onSkin) { try { options.onSkin(skin); } catch (_) { } }
    }).catch(() => { });
    if (options.engine !== '3d' && options.engine !== 'skinview') stage.addEventListener('click', openSkinModal);
    return viewer;
  }

  /* 皮肤库弹窗：我的皮肤 / LittleSkin 在线 / 本机缓存 */
  function openSkinModal() {
    const acc = O.state.current || { name: 'Steve' };
    let model = acc.skinModel || 'classic';
    let currentUrl = '';
    let overlayOn = true;

    const stage = el('div', { class: 'skin-stage', style: { width: '168px', height: '206px', flex: '0 0 auto' } });
    const big = O.skinViewer.createViewer(stage, { name: acc.name, scale: 4.6 });
    const info = el('div', { class: 'tiny faint', style: { textAlign: 'center', marginTop: '6px' }, text: '加载中…' });

    const applySkin = async (url, name, type, persist = true) => {
      currentUrl = url;
      const detected = type || await detectSkinModel(url);
      await big.setSkin(url);
      model = detected === 'slim' ? 'slim' : 'classic';
      big.setModel(model);
      info.textContent = (name || '预览中') + ' · ' + (model === 'slim' ? '纤细手臂' : '经典手臂');
      // 点一下就真正切换皮肤（不再需要再点「应用到启动器展示」）
      if (persist && url) {
        try {
          const next = Object.assign({}, acc, { skin: url, skinModel: model });
          const res = await api.invoke('account:set', next);
          O.state.current = (res && res.account) || next;
          if (O.state.config) O.state.config.account = O.state.current;
          if (O.reloadAccounts) await O.reloadAccounts();
          ui.toast('已切换皮肤：' + (name || '') + ' · ' + (model === 'slim' ? '纤细' : '经典'), 'ok', 2200);
          O.refresh();
        } catch (err) {
          ui.toast('切换皮肤失败：' + (err.message || err), 'error', 5000);
        }
      }
    };

    const rightCol = el('div', { class: 'col', style: { flex: '1', minWidth: '0', gap: '6px' } });
    const header = el('div', { class: 'row', style: { gap: '12px', alignItems: 'flex-start' } },
      el('div', { class: 'col', style: { alignItems: 'center', width: '172px', flex: '0 0 auto' } }, stage, info),
      rightCol
    );
    rightCol.appendChild(el('div', { class: 'tiny faint', text: '当前账号：' + acc.name + (acc.type === 'offline' ? '（离线）' : acc.type === 'yggdrasil' ? '（外置登录）' : '（正版）') }));
    rightCol.appendChild(el('div', { class: 'row wrap', style: { gap: '5px' } },
      el('button', { class: 'btn sm', text: '刷新正版皮肤', onclick: async () => {
        skinCache.delete(acc.name);
        const s = await loadSkin(acc.name);
        if (s && s.url) { await applySkin(s.url, '正版皮肤 · ' + acc.name, s.model); ui.toast('皮肤已刷新', 'ok'); }
        else ui.toast('未获取到皮肤', 'warn');
      } }),
      el('button', { class: 'btn sm', text: '本地皮肤', onclick: async () => {
        const res = await api.invoke('skin:local');
        if (res && res.dataUrl) { await applySkin(res.dataUrl, '本地文件', undefined); ui.toast('已载入本地皮肤', 'ok'); }
      } }),
      el('button', { class: 'btn sm soft', text: '绘制皮肤', onclick: () => O.openSkinPaint && O.openSkinPaint('skin') }),
      el('button', { class: 'btn sm soft', text: '绘制披风', onclick: () => O.openSkinPaint && O.openSkinPaint('cape') }),
      el('button', { class: 'btn sm', text: '皮肤第二层：开', onclick: (e) => {
        overlayOn = !overlayOn;
        big.setOverlay(overlayOn);
        if (skinViewer) skinViewer.setOverlay(overlayOn);
        e.currentTarget.textContent = '皮肤第二层：' + (overlayOn ? '开' : '关');
        ui.toast(overlayOn ? '已显示皮肤第二层（帽子 / 外套 / 袖子 / 裤腿）' : '已隐藏皮肤第二层', 'ok', 2200);
      } }),
      el('button', { class: 'btn sm', text: '切换手臂模型', onclick: async () => {
        model = model === 'classic' ? 'slim' : 'classic';
        big.setModel(model);
        if (skinViewer) skinViewer.setModel(model);
        info.textContent = '预览中 · ' + (model === 'slim' ? '纤细手臂' : '经典手臂');
        try {
          const base = O.state.current || acc;
          const next = Object.assign({}, base, { skin: currentUrl || base.skin, skinModel: model });
          const res = await api.invoke('account:set', next);
          O.state.current = (res && res.account) || next;
          if (O.state.config) O.state.config.account = O.state.current;
          if (O.reloadAccounts) await O.reloadAccounts();
          ui.toast('手臂模型：' + (model === 'classic' ? '经典（4px）' : '纤细（3px）'), 'ok');
        } catch (err) {
          ui.toast('保存手臂模型失败：' + (err.message || err), 'error', 5000);
        }
      } }),
      el('button', { class: 'btn sm soft', text: '应用到启动器展示', onclick: async () => {
        if (!currentUrl) { ui.toast('先选一个皮肤', 'warn'); return; }
        const base = O.state.current || acc;
        const next = Object.assign({}, base, { skin: currentUrl, skinModel: model });
        const res = await api.invoke('account:set', next);
        O.state.current = (res && res.account) || next;
        if (O.state.config) O.state.config.account = O.state.current;
        if (O.reloadAccounts) await O.reloadAccounts();
        ui.toast('已设为启动器展示皮肤 · ' + (model === 'slim' ? '纤细' : '经典'), 'ok');
        O.refresh();
      } })
    ));
    rightCol.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.55' }, html: '皮肤版权归原作者所有。在线皮肤库来自 <b>LittleSkin</b> 公开页面，仅在本机浏览 / 缓存，不随安装包分发。' }));

    // ---- 标签页 ----
    const tabBox = el('div', { class: 'segmented' });
    const pane = el('div', { class: 'scroll', style: { maxHeight: '214px', paddingRight: '2px' } });
    rightCol.appendChild(tabBox);
    rightCol.appendChild(pane);
    let mode = 'online';

    const onlineState = { page: 1, sort: 'time', items: [], hasNext: false, hasPrev: false, loading: false };
    const cacheState = { page: 1, keyword: '', total: 0, items: [], loading: false };

    const tile = (it, onClick) => {
      const head = el('div', { class: 'skin-head' });
      // 3D 皮肤小头（旧版/HD 皮肤先归一化再取头部三个面）
      O.skinViewer.prepareSkin(it.thumb).then(async (prep) => {
        if (!prep || !prep.url) return;
        const c = await O.skinViewer.head3D(prep.url, 30);
        if (c) { head.innerHTML = ''; head.appendChild(c); }
        else head.style.backgroundImage = 'url("' + prep.url + '")';
      });
      return el('div', { class: 'skin-tile', title: it.name, onclick: onClick },
        head,
        el('div', { class: 'skin-name', text: it.name })
      );
    };

    async function loadOnline(page = 1) {
      onlineState.loading = true;
      onlineState.page = page;
      renderPane();
      try {
        const res = await api.invoke('skins:list', { page, sort: onlineState.sort });
        onlineState.items = res.items;
        onlineState.hasNext = res.hasNext;
        onlineState.hasPrev = res.hasPrev;
      } catch (err) {
        ui.toast(err.message, 'error', 7000);
        onlineState.items = [];
      } finally {
        onlineState.loading = false;
        renderPane();
      }
    }

    async function loadCache() {
      cacheState.loading = true;
      renderPane();
      try {
        const res = await api.invoke('skins:cached', { page: cacheState.page, pageSize: 24, keyword: cacheState.keyword });
        cacheState.items = res.items;
        cacheState.total = res.total;
      } catch (err) { ui.toast(err.message, 'error', 6000); }
      finally { cacheState.loading = false; renderPane(); }
    }

    function renderPane() {
      tabBox.innerHTML = '';
      for (const t of [['online', 'LittleSkin 皮肤库'], ['cached', '本机缓存']]) {
        tabBox.appendChild(el('button', { class: mode === t[0] ? 'active' : '', text: t[1], onclick: () => { mode = t[0]; renderPane(); if (mode === 'online' && !onlineState.items.length) loadOnline(1); if (mode === 'cached') loadCache(); } }));
      }
      pane.innerHTML = '';
      if (mode === 'online') {
        const bar = el('div', { class: 'row', style: { gap: '6px', marginBottom: '6px' } },
          ui.segmented([{ label: '最新', value: 'time' }, { label: '最多点赞', value: 'likes' }], onlineState.sort, (v) => { onlineState.sort = v; loadOnline(1); }),
          el('div', { class: 'spacer' }),
          el('button', { class: 'btn sm', text: '刷新', onclick: () => loadOnline(onlineState.page) }),
          el('button', { class: 'btn sm soft', text: '缓存到本机', onclick: askCachePages })
        );
        pane.appendChild(bar);
        if (onlineState.loading) pane.appendChild(el('div', { class: 'tiny faint', text: '加载中…' }));
        else {
          const grid = el('div', { class: 'skin-grid' });
          for (const it of onlineState.items) {
            grid.appendChild(tile(it, async () => {
              await applySkin(it.thumb, it.name + ' · ' + (it.nickname || '匿名'), it.type);
              ui.toast('已载入预览，可点「应用到启动器展示」', 'ok', 2600);
            }));
          }
          pane.appendChild(grid);
          pane.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '8px', justifyContent: 'center' } },
            el('button', { class: 'btn sm', text: '上一页', disabled: onlineState.hasPrev ? null : 'disabled', onclick: () => loadOnline(onlineState.page - 1) }),
            el('span', { class: 'tiny faint', text: '第 ' + onlineState.page + ' 页 · 每页 20' }),
            el('button', { class: 'btn sm', text: '下一页', disabled: onlineState.hasNext ? null : 'disabled', onclick: () => loadOnline(onlineState.page + 1) })
          ));
        }
      } else {
        const bar = el('div', { class: 'row', style: { gap: '6px', marginBottom: '6px' } },
          el('input', { class: 'field', placeholder: '搜索名称 / tid', style: { flex: '1' }, value: cacheState.keyword, oninput: (e) => { cacheState.keyword = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') { cacheState.page = 1; loadCache(); } } }),
          el('button', { class: 'btn sm', text: '搜索', onclick: () => { cacheState.page = 1; loadCache(); } })
        );
        pane.appendChild(bar);
        pane.appendChild(el('div', { class: 'tiny faint', style: { marginBottom: '6px' }, text: `本机已缓存 ${cacheState.total} 张` }));
        const grid = el('div', { class: 'skin-grid' });
        for (const it of cacheState.items) {
          grid.appendChild(tile(it, async () => { await applySkin(it.thumb, it.name + '（本机）', it.type); }));
        }
        pane.appendChild(grid);
        pane.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '8px', justifyContent: 'center' } },
          el('button', { class: 'btn sm', text: '上一页', disabled: cacheState.page > 1 ? null : 'disabled', onclick: () => { cacheState.page--; loadCache(); } }),
          el('span', { class: 'tiny faint', text: '第 ' + cacheState.page + ' 页' }),
          el('button', { class: 'btn sm', text: '下一页', disabled: cacheState.items.length >= 24 ? null : 'disabled', onclick: () => { cacheState.page++; loadCache(); } })
        ));
      }
    }

    function askCachePages() {
      ui.prompt({ title: '缓存皮肤库到本机', label: '抓取页数（每页 20 张，建议 50~200 页；缓存后离线可用）', value: '50' }).then(async (v) => {
        if (!v) return;
        const pages = Math.max(1, Math.min(500, Number(v) || 50));
        ui.toast(`开始缓存 ${pages} 页（约 ${pages * 20} 张），可在底部状态栏看进度`, 'ok', 4000);
        try {
          const res = await api.invoke('skins:cache', { pages, sort: onlineState.sort });
          ui.toast(`缓存完成：本机共 ${res.total} 张（新增 ${res.added}）`, 'ok', 6000);
          cacheState.page = 1;
          if (mode === 'cached') loadCache();
        } catch (err) { ui.toast(err.message, 'error', 8000); }
      });
    }

    const body = el('div', { class: 'col' }, header);
    loadSkin(acc.name).then((skin) => {
      if (acc.skin) { applySkin(acc.skin, '当前展示皮肤', acc.skinModel || undefined, false); return; }
      if (!skin || !skin.url) { info.textContent = '未获取到皮肤（离线账号可用皮肤库）'; return; }
      applySkin(skin.url, skin.source === 'mojang' ? '正版皮肤 · ' + acc.name : '第三方源 · ' + acc.name, skin.model, false);
    });
    ui.modal({ title: '皮肤 · ' + acc.name, body, width: 792, actions: [{ label: '关闭' }] });
    loadOnline(1);
  }

  /* ---------------- 主渲染 ---------------- */
  O.pages = O.pages || {};
  O.pages.home = {
    render(root) {
      root.innerHTML = '';
      const cfg = O.state.config;
      currentEdition = cfg.edition || 'java';
      const grid = el('div', { class: 'home-grid' });
      const left = el('div', { class: 'card' });
      const right = el('div', { class: 'home-right' });
      grid.appendChild(left);
      grid.appendChild(right);
      root.appendChild(grid);

      renderLeft(left);
      renderRight(right);

      const off = O.on('versions', () => { if (O.page === 'home') O.refresh(); });
      // 配置变化时只重建右侧面板与左侧列表，避免整页重绘（会重复触发皮肤/服务器请求）
      const offConfig = O.on('config', () => {
        if (O.page !== 'home') return;
        const right = document.querySelector('.home-right');
        renderRight(right);
      });
      // 启动状态变化：只在「运行中 / 已退出 / 失败」边界重绘，避免高频重绘
      let lastRunning = O.state.launch && O.state.launch.phase === 'running';
      const offLaunch = O.on('launch', (st) => {
        if (O.page !== 'home') return;
        const running = st.phase === 'running';
        const boundary = running !== lastRunning || st.phase === 'exited' || st.phase === 'error';
        lastRunning = running;
        if (!boundary) return;
        const right = document.querySelector('.home-right');
        if (right) renderRight(right);
        const leftCard = document.querySelector('.home-grid > .card');
        if (leftCard) renderLeft(leftCard);
      });
      return () => {
        // 延迟切页时旧页清理可能晚于新页创建：只销毁已经离屏的旧 viewer，避免把新页皮肤一起清掉
        if (skinViewer) {
          const stageEl = skinViewer.element;
          if (!stageEl || !stageEl.isConnected) { skinViewer.destroy(); skinViewer = null; }
        }
        off(); offConfig(); offLaunch();
      };
    }
  };

  /* ---------------- 左：版本列表 ---------------- */
  function renderLeft(card) {
    card.innerHTML = '';
    const head = el('div', { class: 'card-head' });
    head.appendChild(el('div', { class: 'card-title' }, el('span', { class: 'dot' }), el('span', { text: currentEdition === 'bedrock' ? '基岩版' : '版本列表' })));
    head.appendChild(el('div', { class: 'spacer' }));
    head.appendChild(ui.segmented([{ label: 'Java 版', value: 'java' }, { label: '基岩版', value: 'bedrock' }], currentEdition, async (v) => {
      currentEdition = v;
      await O.setConfig({ edition: v }, { silent: true });
      renderLeft(card);
      renderRight(document.querySelector('.home-right'));
    }));
    head.appendChild(el('button', {
      class: 'btn ghost icon',
      title: (O.state.config.settings && O.state.config.settings.showParentVersions) ? '隐藏仅被继承的原版版本' : '显示仅被继承的原版版本（例如 Fabric 依赖的原版）',
      onclick: async () => {
        const next = !(O.state.config.settings && O.state.config.settings.showParentVersions);
        await O.setConfig({ settings: { showParentVersions: next } }, { silent: true });
        renderLeft(card);
        ui.toast(next ? '显示全部版本（含被继承的原版）' : '已折叠被继承的原版版本', 'ok', 2200);
      }
    }, icon('eye', 14)));
    head.appendChild(el('button', { class: 'btn ghost icon', title: '刷新', onclick: async () => { await O.reloadVersions(); ui.toast('已刷新版本列表', 'ok', 1400); renderLeft(card); renderRight(document.querySelector('.home-right')); } }, icon('refresh', 14)));
    head.appendChild(el('button', { class: 'btn soft sm', title: '安装新版本', onclick: () => { O.go('download'); setTimeout(() => O.openDownloadTab && O.openDownloadTab('game'), 60); } }, icon('plus', 13), el('span', { text: '新建' })));
    card.appendChild(head);

    if (currentEdition === 'bedrock') {
      renderBedrockLeft(card);
      return;
    }

    const body = el('div', { class: 'flex1 scroll', style: { padding: '8px' } });
    const showParents = !!(O.state.config.settings && O.state.config.settings.showParentVersions);
    const hiddenParents = (O.state.versions || []).filter((v) => v.isParent).length;
    const versions = (O.state.versions || [])
      .filter((v) => showParents || !v.isParent)
      .filter((v) => !currentFilter || v.id.toLowerCase().includes(currentFilter.toLowerCase()));
    if (!versions.length) {
      body.appendChild(ui.empty(
        hiddenParents ? '没有可显示的版本' : '还没有安装任何版本',
        'package',
        hiddenParents ? `有 ${hiddenParents} 个原版版本仅被加载器继承，点右上角眼睛图标可显示` : '点击右上角「新建」安装原版或整合包'
      ));
    } else {
      const list = el('div', { class: 'version-list' });
      const selectedId = O.state.config.selectedVersion;
      const running = O.state.launch && O.state.launch.phase === 'running' ? O.state.launch.versionId : '';
      for (const v of versions) {
        const active = v.id === selectedId;
        const isRunning = v.id === running;
        const lastTs = (O.state.config.lastPlayed || {})[v.id];
        const row = el('div', { class: 'version-item' + (active ? ' active' : '') });
        const iconBox = el('div', { class: 'ver-icon' });
        const iconSrc = v.icon && !(v.isModpack && v.packSource === 'ai-composer') ? v.icon : '';
        const defaultIcon = iconSrc ? '' : ((v.isModpack || v.title) ? '../assets/version-anvil.png' : (v.type === 'snapshot' ? '../assets/version-command.png' : '../assets/version-grass.png'));
        if (iconSrc || defaultIcon) iconBox.appendChild(el('img', { src: iconSrc || defaultIcon, alt: '' }));
        else if (v.title) {
          const ai = O.util.avatarOf(v.title);
          iconBox.style.background = 'linear-gradient(135deg, hsl(' + ai.hue + ' 62% 46%), hsl(' + ((ai.hue + 40) % 360) + ' 58% 30%))';
          iconBox.appendChild(el('span', { text: (v.title || 'P').slice(0, 1) }));
        } else iconBox.appendChild(el('span', { text: loaderName(v.loader).slice(0, 1) }));
        row.appendChild(iconBox);
        row.appendChild(el('div', { class: 'ver-main' },
          el('div', { class: 'ver-title', text: v.title || v.id, title: v.id }),
          el('div', { class: 'ver-sub' },
            el('span', { class: 'chip ' + loaderChipClass(v.loader), text: loaderName(v.loader) }),
            (v.mcVersion || mcVersionOf(v.id)) ? el('span', { class: 'chip', text: v.mcVersion || mcVersionOf(v.id) }) : null,
            v.mods ? el('span', { class: 'chip', text: v.mods + ' 模组' }) : null,
            el('span', { class: 'chip' + (javaMissing(v.javaMajor) ? ' warn' : ''), title: javaMissing(v.javaMajor) ? '本机缺少该版本 Java，启动时会自动下载' : '', text: '需 Java ' + (v.javaMajor || 21) }),
            isRunning ? el('span', { class: 'chip ok', text: '运行中' }) : null,
            lastTs ? el('span', { class: 'faint', text: fmtAgo(lastTs) }) : null
          )
        ));
        const actions = el('div', { class: 'ver-actions' },
          el('button', { class: 'btn ghost icon', title: '启动', onclick: (e) => { e.stopPropagation(); launchVersion(v.id); } }, icon('play', 13)),
          el('button', { class: 'btn ghost icon', title: '版本设置', onclick: (e) => { e.stopPropagation(); openVersionSettings(v.id); } }, icon('settings', 13)),
          el('button', { class: 'btn ghost icon', title: '打开目录', onclick: (e) => { e.stopPropagation(); api.invoke('versions:open', { id: v.id }); } }, icon('folder', 13)),
          el('button', { class: 'btn ghost icon', title: '删除版本', onclick: async (e) => {
            e.stopPropagation();
            const ok = await ui.confirm('删除版本', `确定删除版本「${v.id}」的版本配置吗？（不会删除存档与账户）`, { danger: true, okText: '删除' });
            if (!ok) return;
            await api.invoke('versions:delete', { id: v.id, removeFiles: true });
            await O.reloadVersions();
            renderLeft(card);
            renderRight(document.querySelector('.home-right'));
          } }, icon('trash', 13))
        );
        row.appendChild(actions);
        row.addEventListener('click', async () => {
          await O.setConfig({ selectedVersion: v.id }, { silent: true });
          renderLeft(card);
          renderRight(document.querySelector('.home-right'));
        });
        row.addEventListener('dblclick', () => launchVersion(v.id));
        list.appendChild(row);
      }
      body.appendChild(list);
    }
    card.appendChild(body);

    const foot = el('div', { class: 'row', style: { padding: '8px 12px', borderTop: '1px solid rgba(255,255,255,.06)' } },
      el('input', {
        class: 'field', placeholder: '搜索已安装版本…', style: { flex: '1' }, value: currentFilter,
        oninput: (e) => { currentFilter = e.target.value; renderLeft(card); const input = card.querySelector('input'); if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); } }
      }),
      el('button', { class: 'btn sm', text: '导入整合包', onclick: importPackModal })
    );
    card.appendChild(foot);
  }

  /* ---------------- 基岩版列表 ---------------- */
  async function renderBedrockLeft(card) {
    const body = el('div', { class: 'flex1 scroll', style: { padding: '8px' } });
    body.appendChild(el('div', { class: 'skeleton', style: { height: '54px', marginBottom: '8px' } }));
    card.appendChild(body);
    if (!bedStatus) {
      try { bedStatus = await api.invoke('bedrock:status'); } catch (err) { bedStatus = { installed: false, packages: [], packs: { resourcepacks: [], behaviorpacks: [], worlds: [] }, error: err.message }; }
    }
    body.innerHTML = '';
    if (!bedStatus.installed) {
      body.appendChild(ui.empty('未检测到基岩版', 'cube', '请在 Microsoft Store 安装《我的世界》基岩版（或预览版）'));
      body.appendChild(el('div', { class: 'row', style: { justifyContent: 'center' } },
        el('button', { class: 'btn', text: '刷新检测', onclick: async () => { bedStatus = null; renderLeft(card); } }),
        el('button', { class: 'btn', text: '打开商店页面', onclick: () => api.invoke('sys:openExternal', 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ') })
      ));
    } else {
      for (const p of bedStatus.packages) {
        body.appendChild(el('div', { class: 'version-item active' },
          el('div', { class: 'ver-icon', text: 'B' }),
          el('div', { class: 'ver-main' },
            el('div', { class: 'ver-title', text: p.name }),
            el('div', { class: 'ver-sub' },
              el('span', { class: 'chip accent', text: p.version }),
              el('span', { class: 'chip', text: p.edition === 'preview' ? '预览版' : '正式版' }),
              el('span', { class: 'chip', text: (bedStatus.packs.worlds || []).length + ' 个世界' })
            )
          ),
          el('button', { class: 'btn primary sm', text: '启动', onclick: () => api.invoke('bedrock:launch').then((r) => { if (!r.ok) ui.toast(r.message || '启动失败', 'error'); else ui.toast('正在启动基岩版…', 'ok'); }) })
        ));
      }
      const packs = bedStatus.packs || {};
      const section = (title, items, kind) => {
        const box = el('div', { style: { marginTop: '10px' } });
        box.appendChild(el('div', { class: 'section-title', text: title }));
        if (!items.length) box.appendChild(el('div', { class: 'tiny faint', style: { padding: '4px 2px' }, text: '暂无' }));
        for (const it of items.slice(0, 40)) {
          box.appendChild(el('div', { class: 'room-item' },
            el('div', { class: 'room-icon', text: kind === 'resource' ? 'R' : 'B' }),
            el('div', { class: 'room-main' },
              el('div', { class: 'room-name', text: it.name }),
              el('div', { class: 'room-sub', text: it.version ? 'v' + it.version : it.folder })
            )
          ));
        }
        return box;
      };
      body.appendChild(section('资源包', packs.resourcepacks || [], 'resource'));
      body.appendChild(section('行为包', packs.behaviorpacks || [], 'behavior'));
      body.appendChild(section('世界', (packs.worlds || []).map((w) => ({ name: w.name, folder: w.folder })), 'world'));
    }
    card.appendChild(el('div', { class: 'row', style: { padding: '8px 12px', borderTop: '1px solid rgba(255,255,255,.06)' } },
      el('button', { class: 'btn sm', text: '安装内容包', onclick: async () => {
        const res = await api.invoke('bedrock:installPack');
        if (res.skipped) return;
        const bad = (res.results || []).filter((r) => r.ok === false);
        if (bad.length) ui.toast('部分安装失败：' + bad[0].error, 'error', 6000);
        else ui.toast('内容包已安装', 'ok');
        bedStatus = null;
        renderLeft(card);
      } }),
      el('button', { class: 'btn sm', text: '打开游戏目录', onclick: () => api.invoke('bedrock:openDir').catch((e) => ui.toast(e.message, 'error')) }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', text: '刷新', onclick: () => { bedStatus = null; renderLeft(card); } })
    ));
  }

  /* ---------------- 右：启动面板（房间 / 服务器已迁至「联机」页） ---------------- */
  function renderRight(container) {
    if (!container) return;
    container.innerHTML = '';
    container.appendChild(buildLaunchPanel());
  }

  function buildLaunchPanel() {
    const cfg = O.state.config;
    const versions = O.state.versions || [];
    const selected = versions.find((v) => v.id === cfg.selectedVersion) || versions[0];
    const acc = O.state.current || { name: 'Steve' };
    const running = O.state.launch && O.state.launch.phase === 'running';

    const panel = el('div', { class: 'card launch-panel' });
    const top = el('div', { class: 'launch-top' });

    const meta = el('div', { class: 'launch-meta launch-meta-top' });
    meta.appendChild(el('div', { class: 'ver-name', text: selected ? selected.id : '未选择版本' }));
    const sub = el('div', { class: 'ver-sub' });
    if (selected) {
      sub.appendChild(el('span', { class: 'chip ' + loaderChipClass(selected.loader), text: loaderName(selected.loader) }));
      sub.appendChild(el('span', { class: 'chip', text: selected.mcVersion || mcVersionOf(selected.id) || '未知版本' }));
      sub.appendChild(el('span', { class: 'chip' + (javaMissing(selected.javaMajor) ? ' warn' : ''), title: javaMissing(selected.javaMajor) ? '本机缺少该版本 Java，启动时会自动下载' : '', text: '需 Java ' + (selected.javaMajor || 21) }));
      if (selected.mods) sub.appendChild(el('span', { class: 'chip', text: selected.mods + ' 模组' }));
    } else {
      sub.appendChild(el('span', { class: 'tiny faint', text: '请在左侧列表选择或安装版本' }));
    }
    meta.appendChild(sub);
    meta.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '2px' }, text: acc.name + ' · ' + (acc.type === 'offline' ? '离线登录' : acc.type === 'yggdrasil' ? '外置登录' : '正版账号') }));
    top.appendChild(meta);

    const carousel = el('div', { class: 'launch-skin-carousel' });
    const prevSide = el('div', { class: 'launch-skin-side prev' });
    const nextSide = el('div', { class: 'launch-skin-side next' });
    const stage = el('div', { class: 'skin-stage launch-skin-stage' });
    const prevBtn = el('button', { class: 'skin-nav prev', title: '上一个皮肤', text: '‹' });
    const nextBtn = el('button', { class: 'skin-nav next', title: '下一个皮肤', text: '›' });
    let savedSpin = false;
    let savedOverlay = true;
    try { savedSpin = localStorage.getItem('pistil.skin.spin') === '1'; savedOverlay = localStorage.getItem('pistil.skin.overlay') !== '0'; } catch (_) { /* ignore */ }
    const spinInput = el('input', { type: 'checkbox' });
    spinInput.checked = savedSpin;
    let spinning = savedSpin;
    spinInput.addEventListener('change', () => {
      spinning = !!spinInput.checked;
      try { localStorage.setItem('pistil.skin.spin', spinning ? '1' : '0'); } catch (_) { /* ignore */ }
      if (viewer && viewer.setSpin) viewer.setSpin(spinning);
      else stage.querySelectorAll('.skin-viewport').forEach((v) => { v.style.animationPlayState = spinning ? 'running' : 'paused'; });
    });
    const skinName = el('div', { class: 'tiny faint', style: { textAlign: 'center', marginTop: '2px' }, text: acc.name });
    stage.addEventListener('skin-spin-change', (e) => {
      spinning = !!e.detail;
      spinInput.checked = spinning;
      try { localStorage.setItem('pistil.skin.spin', spinning ? '1' : '0'); } catch (_) { /* ignore */ }
    });
    carousel.append(prevSide, stage, nextSide, prevBtn, nextBtn);
    carousel.appendChild(el('div', { class: 'skin-drag-hint', text: '拖动旋转' }));
    top.appendChild(carousel);
    panel.appendChild(top);

    let entries = [];
    let index = 0;
    let viewer = mountSkinStage(stage, acc, {
      scale: 7.0,
      engine: '3d',
      overlay: savedOverlay,
      spin: savedSpin,
      onSkin: (skin) => {
        if (skin && skin.url && entries[0]) { entries[0].url = skin.url; entries[0].model = skin.model || 'classic'; renderCarousel(false); }
      }
    });
    if (viewer && viewer.setSpin) viewer.setSpin(savedSpin);
    else stage.querySelectorAll('.skin-viewport').forEach((v) => { v.style.animationPlayState = savedSpin ? 'running' : 'paused'; });
    if (viewer && viewer.setOverlay) viewer.setOverlay(savedOverlay);

    const sideImg = (entry) => {
      if (!entry || !entry.url) return el('div', { class: 'skin-side-empty' });
      const box = el('div', { class: 'skin-side-face', text: String(entry.name || '?').slice(0, 1).toUpperCase() });
      const current = (O.state.current && O.state.current.skin) || O.skinViewer.defaultSkin(acc.name);
      const raw = /^file:/i.test(String(entry.url)) ? current : entry.url;
      const url = String(raw).replace(/"/g, '%22');
      box.style.backgroundImage = 'url("' + url + '")';
      box.style.backgroundSize = '800% 800%';
      box.style.backgroundPosition = '14.3% 14.3%';
      box.style.imageRendering = 'pixelated';
      if (entry.url) {
        box.dataset.skin = entry.url;
        box.dataset.skinHover = '1';
        box.title = '悬停查看完整皮肤';
      }
      return box;
    };

    function renderCarousel(refreshViewer = true) {
      if (!entries.length) return;
      const cur = entries[index];
      if (refreshViewer && viewer) {
        const apply = viewer.setSkinSmooth || viewer.setSkin;
        apply.call(viewer, cur.url);
        viewer.setModel(cur.model || 'classic');
      }
      prevSide.innerHTML = '';
      nextSide.innerHTML = '';
      prevSide.appendChild(sideImg(entries[(index - 1 + entries.length) % entries.length]));
      nextSide.appendChild(sideImg(entries[(index + 1) % entries.length]));
      skinName.textContent = cur.name || acc.name;
      const applyBtn = document.getElementById('skinUseBtn');
      if (applyBtn) applyBtn.disabled = !cur.url;
    }
    function step(delta) {
      if (entries.length < 2) return;
      index = (index + delta + entries.length) % entries.length;
      renderCarousel(true);
    }
    prevBtn.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
    nextBtn.addEventListener('click', (e) => { e.stopPropagation(); step(1); });
    prevSide.title = '上一个皮肤（点击切换）';
    nextSide.title = '下一个皮肤（点击切换）';
    prevSide.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
    nextSide.addEventListener('click', (e) => { e.stopPropagation(); step(1); });

    (async () => {
      const list = [];
      if (acc.skin) list.push({ name: acc.name + ' · 当前', url: acc.skin, model: acc.skinModel || 'classic' });
      try {
        const r = await api.invoke('skins:cached', { page: 1, pageSize: 20 });
        const v = (r && r.v) || r || {};
        for (const it of (v.items || [])) {
          if (!it || !it.thumb) continue;
          const url = it.data || it.thumb;
          if (!url || list.some((x) => x.url === url)) continue;
          list.push({ name: it.name || '本机皮肤', url, model: it.type === 'slim' ? 'slim' : 'classic' });
        }
      } catch (_) { /* offline */ }
      if (!list.length) list.push({ name: acc.name, url: O.skinViewer.defaultSkin(acc.name), model: acc.skinModel || 'classic' });
      entries = list.slice(0, 24);
      index = 0;
      renderCarousel(true);
    })();

    const poseRow = el('div', { class: 'skin-pose-row' });
    const poses = [['stand', '站立'], ['walk', '走路'], ['sneak', '潜行']];
    for (const [id, label] of poses) {
      const b = el('button', { class: 'btn sm' + (id === 'stand' ? ' primary' : ''), text: label, onclick: () => {
        if (viewer) viewer.setPose(id);
        poseRow.querySelectorAll('button').forEach((x) => x.classList.remove('primary'));
        b.classList.add('primary');
      } });
      poseRow.appendChild(b);
    }
    let overlayOn = savedOverlay;
    const overlayInput = el('input', { type: 'checkbox' });
    overlayInput.checked = overlayOn;
    overlayInput.addEventListener('change', () => {
      overlayOn = !!overlayInput.checked;
      try { localStorage.setItem('pistil.skin.overlay', overlayOn ? '1' : '0'); } catch (_) { /* ignore */ }
      if (viewer) viewer.setOverlay(overlayOn);
    });
    const switchRow = el('div', { class: 'skin-switch-row' },
      el('label', { class: 'skin-switch' }, spinInput, el('span', { text: '自动旋转' })),
      el('label', { class: 'skin-switch' }, overlayInput, el('span', { text: '显示外层' }))
    );
    top.appendChild(switchRow);
    top.appendChild(poseRow);



    const btn = el('button', {
      class: 'btn primary launch-btn',
      text: running ? '结束游戏' : '启动游戏',
      onclick: async () => {
        if (running) { await api.invoke('launch:stop'); return; }
        if (!selected) return ui.toast('请先安装或选择一个版本', 'warn');
        if (currentEdition === 'bedrock') {
          const res = await api.invoke('bedrock:launch');
          if (!res.ok) ui.toast(res.message || '启动失败', 'error', 6000);
          return;
        }
        ui.busy(btn, async () => {
          try { await api.invoke('launch:start', { versionId: selected.id }); }
          catch (err) { ui.toast(err.message, 'error', 8000); }
        });
      }
    });
    if (!selected && !running) btn.disabled = true;
    panel.appendChild(btn);

    panel.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
      el('button', { class: 'btn sm', style: { flex: '1' }, text: '版本设置', onclick: () => selected ? openVersionSettings(selected.id) : ui.toast('请先选择版本', 'warn') }),
      el('button', { class: 'btn sm', style: { flex: '1' }, text: '换皮肤', onclick: openSkinModal }),
      el('button', { class: 'btn sm', style: { flex: '1' }, text: '开服', onclick: () => { if (O.openServerPanel) O.openServerPanel(); else O.go('netplay'); } })
    ));
    return panel;
  }

  /* ---------------- 动作 ---------------- */
  async function launchVersion(versionId) {
    try {
      await O.setConfig({ selectedVersion: versionId }, { silent: true });
      await api.invoke('launch:start', { versionId });
    } catch (err) {
      ui.toast(err.message, 'error', 8000);
    }
  }

  /* ---------------- 版本设置 ---------------- */
  async function openVersionSettings(versionId) {
    const info = await api.invoke('versions:settings:get', { id: versionId });
    const s = info.settings || {};
    const body = el('div', { class: 'col' });
    body.appendChild(el('div', { class: 'row' },
      el('span', { class: 'chip accent', text: versionId }),
      el('span', { class: 'chip', text: 'Java ' + (info.resolved ? info.resolved.javaMajor : '?') }),
      el('span', { class: 'chip', text: info.resolved ? loaderName(info.resolved.loader) : '' }),
      el('span', { class: 'chip', text: (info.worlds || []).length + ' 个存档' }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', text: '更换头像', onclick: async () => {
        const res = await api.invoke('sys:pickFile', { filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
        if (!res.paths || !res.paths.length) return;
        await api.invoke('versions:setIcon', { id: versionId, filePath: res.paths[0] });
        ui.toast('版本头像已更新', 'ok');
        O.reloadVersions();
      } })
    ));

    const memInput = el('input', { class: 'field', type: 'number', min: '512', step: '512', value: String(s.memoryMb || O.state.config.java.maxMb || 2048) });
    const javaSelect = el('select', { class: 'select' });
    javaSelect.appendChild(el('option', { value: '', text: '跟随全局设置' }));
    for (const j of (O.state.java && O.state.java.installed) || []) {
      javaSelect.appendChild(el('option', { value: j.exe, text: `Java ${j.version} · ${j.name}` }));
    }
    if (s.javaPath) javaSelect.value = s.javaPath;
    const jvm = el('input', { class: 'field', placeholder: '额外的 JVM 参数（可选）', value: s.jvmArgs || '' });
    const gameArgs = el('input', { class: 'field', placeholder: '额外的游戏参数（可选）', value: s.gameArgs || '' });
    const dirInput = el('input', { class: 'field', placeholder: '自定义游戏目录（留空则自动）', value: s.customDir || '' });
    const isolate = ui.switchEl(s.isolation !== false, () => {});
    const fullscreen = ui.switchEl(!!s.fullscreen, () => {});

    const mk = (label, desc, ctl) => el('div', { class: 'setting-row' },
      el('div', { class: 'setting-label' }, el('div', { class: 't', text: label }), desc ? el('div', { class: 'd', text: desc }) : null),
      el('div', { class: 'setting-ctl' }, ctl)
    );
    body.appendChild(el('div', { class: 'section', style: { marginTop: '6px' } },
      mk('最大内存 (MB)', '仅对当前版本生效', memInput),
      mk('Java 运行时', '留空则按版本自动匹配', javaSelect),
      mk('JVM 参数', '例如 -XX:+UseZGC', jvm),
      mk('游戏参数', '例如 --demo', gameArgs),
      mk('版本隔离', '存档 / 模组 / 配置放在版本独立目录', isolate),
      mk('全屏启动', '以全屏模式启动', fullscreen),
      mk('自定义目录', '把该版本的数据放到其它位置', el('div', { class: 'row', style: { gap: '6px' } }, dirInput,
        el('button', { class: 'btn sm', text: '浏览', onclick: async () => {
          const res = await api.invoke('sys:pickFolder');
          if (res.path) dirInput.value = res.path;
        } }))
      )
    ));
    body.appendChild(el('div', { class: 'row', style: { marginTop: '4px' } },
      el('button', { class: 'btn sm', text: '打开版本目录', onclick: () => api.invoke('versions:open', { id: versionId }) }),
      el('button', { class: 'btn sm', text: '打开存档目录', onclick: () => api.invoke('sys:openPath', info.gameDir + '\\saves') }),
      el('div', { class: 'spacer' }),
      el('span', { class: 'tiny faint', text: info.gameDir })
    ));

    // 版本内的模组 / 光影 / 资源包 / 数据包速览
    const contentBox = el('div', { class: 'col', style: { gap: '6px', marginTop: '10px' } });
    body.appendChild(el('div', { class: 'section' }, el('div', { class: 't', style: { marginBottom: '6px' }, text: '版本内容' }), contentBox));
    (async () => {
      let c;
      try { c = await api.invoke('misc:contents', { versionId }); } catch (err) {
        contentBox.appendChild(el('div', { class: 'tiny faint', text: '读取失败：' + err.message }));
        return;
      }
      const chips = el('div', { class: 'row wrap', style: { gap: '5px' } },
        el('span', { class: 'chip', text: `模组 ${c.counts.mods}` }),
        el('span', { class: 'chip', text: `光影 ${c.counts.shaders}` }),
        el('span', { class: 'chip', text: `资源包 ${c.counts.resourcepacks}` }),
        el('span', { class: 'chip', text: `数据包 ${c.counts.datapacks}` }),
        el('span', { class: 'chip', text: `存档 ${c.counts.worlds}` }),
        el('div', { class: 'spacer' }),
        el('button', { class: 'btn sm soft', text: '查看全部内容', onclick: () => { const layer = document.getElementById('layer-modal'); layer.classList.remove('show'); layer.innerHTML = ''; O.openContents(versionId); } })
      );
      contentBox.appendChild(chips);
      const mods = (c.mods || []).slice(0, 8);
      if (mods.length) {
        contentBox.appendChild(el('div', { class: 'tiny faint', text: '模组预览（前 8 个）：' }));
        const list = el('div', { class: 'col', style: { gap: '2px' } });
        const rows = [];
        for (const m of mods) {
          const avInfo = O.util.avatarOf(m.name);
          const avHue = avInfo.hue;
          const av = el('div', { class: 'mod-av', text: avInfo.initials, style: { background: 'linear-gradient(135deg, hsl(' + avHue + ' 62% 46%), hsl(' + ((avHue + 40) % 360) + ' 58% 30%))' } });
          const row = el('div', { class: 'row mod-row', 'data-name': m.name, style: { gap: '6px' } },
            av,
            el('span', { class: 'tiny', style: { flex: '1', minWidth: '0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: m.name, title: m.name }),
            el('span', { class: 'tiny faint', text: O.util.fmtBytes(m.size) })
          );
          list.appendChild(row);
          rows.push(row);
        }
        contentBox.appendChild(list);
        // 从 jar 里提取图标
        (async () => {
          let res;
          try { res = await api.invoke('misc:modIcons', { versionId, kind: 'mod', names: mods.map((m) => m.name) }); } catch (_) { return; }
          const icons = (res && res.icons) || {};
          for (const [name, url] of Object.entries(icons)) {
            if (!url) continue;
            const row = rows.find((r) => r.dataset.name === name);
            const av = row && row.querySelector('.mod-av');
            if (av) { av.innerHTML = ''; av.appendChild(el('img', { src: url, alt: '' })); }
          }
        })();
      } else {
        contentBox.appendChild(el('div', { class: 'tiny faint', text: '这个版本还没有装模组' }));
      }
    })();

    ui.modal({
      title: '版本设置',
      body,
      width: 560,
      actions: [
        { label: '取消' },
        { label: '保存', kind: 'primary', onClick: async () => {
          await api.invoke('versions:settings:set', { id: versionId, settings: {
            memoryMb: Number(memInput.value) || undefined,
            javaPath: javaSelect.value || '',
            jvmArgs: jvm.value.trim(),
            gameArgs: gameArgs.value.trim(),
            customDir: dirInput.value.trim(),
            isolation: isolate.classList.contains('on'),
            fullscreen: fullscreen.classList.contains('on')
          } });
          ui.toast('版本设置已保存', 'ok');
          O.reloadVersions();
        } }
      ]
    });
  }

  /* ---------------- 导入整合包 ---------------- */
  function importPackModal() {
    const picked = el('div', { class: 'tiny faint', text: '未选择文件' });
    let chosen = '';
    const pick = async () => {
      const res = await api.invoke('sys:pickFile', { filters: [{ name: '整合包', extensions: ['mrpack', 'zip'] }] });
      if (!res.paths || !res.paths.length) return;
      chosen = res.paths[0];
      picked.textContent = chosen;
      picked.className = 'tiny mono';
    };
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '支持 Modrinth（.mrpack）、CurseForge 导出包（manifest.json）与任意含 mods/ 的通用 zip。' }),
      el('div', { class: 'row', style: { gap: '6px' } },
        el('button', { class: 'btn sm', text: '选择文件', onclick: pick }),
        picked
      ),
      el('div', { class: 'tiny faint', text: '通用 zip 会以「当前选中的版本」为底座整包解压为新实例；.mrpack 会自动补齐加载器与依赖。' })
    );
    ui.modal({
      title: '导入整合包',
      body,
      width: 480,
      actions: [
        { label: '去下载页', onClick: () => { O.go('download'); setTimeout(() => O.openDownloadTab && O.openDownloadTab('modpack'), 60); } },
        { label: '取消' },
        { label: '开始导入', kind: 'primary', keepOpen: false, onClick: async () => {
          if (!chosen) { ui.toast('请先选择整合包文件', 'warn'); return false; }
          try {
            const res = await api.invoke('download:importPack', { filePath: chosen, baseVersionId: O.state.config.selectedVersion });
            ui.toast(`整合包「${res.title}」导入完成，已切换为当前版本`, 'ok', 7000);
            await O.reloadVersions();
            O.refresh();
          } catch (err) {
            const msg = /ZIP/i.test(err.message)
              ? '这个文件不是有效的整合包（不是 ZIP，或文件损坏 / 没下载完整）'
              : err.message;
            ui.toast(msg, 'error', 8000);
            return false;
          }
        } }
      ]
    });
  }

  O.openVersionSettings = openVersionSettings;
  O.openSkinModal = openSkinModal;
  O.importPack = importPackModal;
})();
