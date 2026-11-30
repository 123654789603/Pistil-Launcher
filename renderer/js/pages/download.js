/* 下载页：模组 / 光影 / 资源包 / 整合包 / 数据包 / 游戏本体 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtNum, fmtBytes, fmtAgo } = O.util;
  const ui = O.ui;
  const api = O.api;

  const TYPES = [
    { id: 'modpack', label: '整合包', modrinth: 'modpack', icon: 'package' },
    { id: 'mod', label: '模组', modrinth: 'mod', icon: 'cube' },
    { id: 'shader', label: '光影', modrinth: 'shader', icon: 'sparkles' },
    { id: 'resourcepack', label: '资源包', modrinth: 'resourcepack', icon: 'image' },
    { id: 'datapack', label: '数据包', modrinth: 'datapack', icon: 'book' },
    { id: 'top', label: '资源网站', icon: 'download' },
    { id: 'game', label: '游戏本体', icon: 'download' }
  ];

  // Modrinth 分类标签 → 中文
  const CAT_CN = {
    adventure: '冒险', cursed: '魔改', decoration: '装饰', economy: '经济', equipment: '装备',
    food: '食物', 'game-mechanics': '游戏机制', library: '前置库', magic: '魔法', optimization: '优化',
    social: '社交', storage: '存储', technology: '科技', transportation: '交通', utility: '实用',
    worldgen: '世界生成', minigame: '小游戏', mobs: '生物', challenge: '挑战', combat: '战斗',
    buildings: '建筑', 'kitchen-sink': '全家桶', lightweight: '轻量', multiplayer: '多人', quests: '任务',
    exploration: '探索', 'adventure-mode': '冒险模式', atmospheric: '氛围', bloom: '泛光', cartoon: '卡通',
    'colored-lighting': '彩色光照', fantasy: '奇幻', foliage: '植被', high: '高配', low: '低配',
    medium: '中配', 'path-tracing': '光追', pbr: 'PBR', reflections: '反射', 'semi-realistic': '半写实',
    realistic: '写实', screenshot: '截图向', shadows: '阴影', 'vanilla-like': '原味', water: '水体',
    blocks: '方块', fonts: '字体', gui: '界面', items: '物品', modded: '模组支持', models: '模型',
    simplistic: '极简', themed: '主题', '8x-': '8x 像素', '16x': '16x', '32x': '32x', '48x': '48x',
    '64x': '64x', '128x': '128x', '256x': '256x', '512x+': '512x+', audio: '音频', environment: '环境',
    'core-shaders': '核心光影', 'unlabeled': '未分类', datapack: '数据包', mod: '模组', shader: '光影',
    modpack: '整合包', resourcepack: '资源包'
  };
  const catLabel = (name) => CAT_CN[String(name || '').toLowerCase()] || String(name || '');

  const MC_VERSIONS = ['', '1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.2', '1.18.2', '1.17.1', '1.16.5', '1.12.2', '1.8.9'];
  const LOADERS = [
    { id: '', label: '全部加载器' },
    { id: 'fabric', label: 'Fabric' },
    { id: 'quilt', label: 'Quilt' },
    { id: 'forge', label: 'Forge' },
    { id: 'neoforge', label: 'NeoForge' }
  ];
  const SORTS = [
    { id: 'relevance', label: '相关度' },
    { id: 'downloads', label: '下载量' },
    { id: 'follows', label: '收藏量' },
    { id: 'newest', label: '最新发布' }
  ];

  const descZhCache = new Map();
  const CF_CLASS = { mod: 6, modpack: 4471, resourcepack: 12, shader: 6552, datapack: 6945 };
  const state = {
    source: 'all',
    type: 'modpack',
    query: '',
    gameVersion: '',
    loader: '',
    sort: 'downloads',
    results: null,
    loading: false,
    detail: null,
    detailVersions: null,
    gameList: null,
    gameType: 'release',
    gamePick: '',
    loaderKind: 'fabric',
    installTarget: '',
    mcVersions: null,
    mcLoading: false,
    category: '',
    categories: null
  };

  let searchTimer = null;
  let bbsmcCdnOk = null;
  const topState = { type: 'mod', category: '', data: null, loading: false, categories: {} }; // null=未探测 / true=可达（用原图）/ false=不可达（用 Modrinth 兜底）

  // 中文资源源状态
  const zhState = {
    bbsmc: { sub: 'shader', query: '', results: null, loading: false, detail: null, versions: null },
    mcmod: { section: 'mods', sections: null, query: '', data: null, detail: null, loading: false }
  };
  const BBSMC_SUBS = [
    { id: 'shader', label: '光影' }, { id: 'resourcepack', label: '资源包' },
    { id: 'mod', label: '模组' }, { id: 'modpack', label: '整合包' }, { id: 'datapack', label: '数据包' }
  ];
  const BBSMC_KIND = { shader: 'shader', resourcepack: 'resourcepack', mod: 'mod', modpack: 'modpack', datapack: 'datapack' };

  function mcVersionOf(versionId) {
    const m = String(versionId || '').match(/(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  }

  function currentMcVersion() {
    const sel = (O.state.versions || []).find((v) => v.id === (O.state.config && O.state.config.selectedVersion));
    return sel ? (sel.mcVersion || mcVersionOf(sel.id)) : '';
  }

  function targetInstallVersion() {
    const versions = O.state.versions || [];
    const valid = (id) => !!id && versions.some((v) => v.id === id);
    if (valid(state.installTarget)) return state.installTarget;
    const cur = O.state.config && O.state.config.selectedVersion;
    state.installTarget = valid(cur) ? cur : ((versions[0] && versions[0].id) || '');
    return state.installTarget;
  }

  /* ---------------- 资源网站导航（全球 TOP10 资源站，分类 + 头像 + 跳转） ---------------- */
  const siteProbe = {}; // { [type]: { at, map } }
  const SITE_CATS = [
    { id: 'mod', label: '模组' }, { id: 'shader', label: '光影' }, { id: 'modpack', label: '整合包' },
    { id: 'datapack', label: '数据包' }, { id: 'resourcepack', label: '资源包' }
  ];
  // 人工整理的全球主流 MC 资源站（按分类，每类 10 个）
  const SITES = {
    mod: [
      { name: 'Modrinth', desc: '开源模组平台，全球最大现代化 MC 资源站', link: 'https://modrinth.com/mods', icon: 'https://modrinth.com/favicon.ico' },
      { name: 'CurseForge', desc: '全球最大 MC 模组发布平台', link: 'https://www.curseforge.com/minecraft/mc-mods', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'CurseForge 热门模组', desc: 'CurseForge 模组下载量排行', link: 'https://www.curseforge.com/minecraft/mc-mods?page=1&sortBy=TotalDownloads', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'MC百科', desc: '中文 MC 模组百科，资料与教程最全', link: 'https://www.mcmod.cn/', icon: 'https://mcmod.cn/favicon.ico' },
      { name: 'Planet Minecraft', desc: '老牌社区，模组/地图/皮肤/资源包', link: 'https://www.planetminecraft.com/mods/', icon: 'https://planetminecraft.com/favicon.ico' },
      { name: '9Minecraft', desc: '国际知名 MC 模组下载站', link: 'https://www.9minecraft.net/', icon: 'https://9minecraft.net/favicon.ico' },
      { name: 'ModDB Minecraft', desc: '全球老牌模组数据库与下载站', link: 'https://www.moddb.com/games/minecraft', icon: 'https://moddb.com/favicon.ico' },
      { name: 'Minecraft Inside', desc: '俄语区大型 MC 模组资源站', link: 'https://minecraft-inside.ru/', icon: 'https://minecraft-inside.ru/favicon.ico' },
      { name: '苦力怕论坛', desc: '中文 MC 论坛，模组/整合包/资源区', link: 'https://klpbbs.com/', icon: 'https://klpbbs.com/favicon.ico' },
      { name: '我的世界中文站', desc: '国内知名 MC 中文主题站', link: 'https://www.minecraftzw.com/', icon: 'https://minecraftzw.com/favicon.ico' }
    ],
    shader: [
      { name: 'Modrinth 光影', desc: 'Modrinth 光影分类', link: 'https://modrinth.com/shaders', icon: 'https://modrinth.com/favicon.ico' },
      { name: 'CurseForge 光影', desc: 'CurseForge 光影分类', link: 'https://www.curseforge.com/minecraft/shaders', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'CurseForge 热门光影', desc: 'CurseForge 光影下载量排行', link: 'https://www.curseforge.com/minecraft/shaders?page=1&sortBy=TotalDownloads', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'Shaders Mods', desc: '老牌光影聚合下载站', link: 'https://www.shadersmods.com/', icon: 'https://shadersmods.com/favicon.ico' },
      { name: 'MinecraftShader', desc: '英文光影合集站', link: 'https://minecraftshader.com/', icon: 'https://minecraftshader.com/favicon.ico' },
      { name: 'ShaderPacks', desc: '英文光影包下载站', link: 'https://shaderpacks.com/', icon: 'https://shaderpacks.com/favicon.ico' },
      { name: 'Minecraft Shaders', desc: '英文光影包与 GLSL 合集', link: 'https://minecraft-shaders.com/', icon: 'https://minecraft-shaders.com/favicon.ico' },
      { name: 'Modrinth 热门光影', desc: 'Modrinth 光影下载量排行', link: 'https://modrinth.com/shaders?sort=downloads', icon: 'https://modrinth.com/favicon.ico' }
    ],
    modpack: [
      { name: 'Modrinth 整合包', desc: 'Modrinth 整合包分类', link: 'https://modrinth.com/modpacks', icon: 'https://modrinth.com/favicon.ico' },
      { name: 'CurseForge 整合包', desc: 'CurseForge 整合包分类', link: 'https://www.curseforge.com/minecraft/modpacks', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'CurseForge 热门整合包', desc: 'CurseForge 整合包下载量排行', link: 'https://www.curseforge.com/minecraft/modpacks?page=1&sortBy=TotalDownloads', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'ATLauncher', desc: 'ATLauncher 整合包平台', link: 'https://atlauncher.com/packs', icon: 'https://atlauncher.com/favicon.ico' },
      { name: 'Technic', desc: 'Technic Platform 整合包平台', link: 'https://www.technicpack.net/modpacks', icon: 'https://technicpack.net/favicon.ico' },
      { name: 'MC百科整合包', desc: '中文整合包介绍与下载索引', link: 'https://www.mcmod.cn/modpack.html', icon: 'https://mcmod.cn/favicon.ico' },
      { name: 'Planet Minecraft', desc: '社区整合包/冒险地图', link: 'https://www.planetminecraft.com/projects/', icon: 'https://planetminecraft.com/favicon.ico' },
      { name: 'Modpack Index', desc: '整合包索引与搜索站', link: 'https://www.modpackindex.com/', icon: 'https://modpackindex.com/favicon.ico' },
      { name: 'Modrinth 热门整合包', desc: 'Modrinth 整合包下载量排行', link: 'https://modrinth.com/modpacks?sort=downloads', icon: 'https://modrinth.com/favicon.ico' },
      { name: '9Minecraft 整合包搜索', desc: '9Minecraft 站内整合包搜索', link: 'https://www.9minecraft.net/?s=modpack', icon: 'https://9minecraft.net/favicon.ico' }
    ],
    datapack: [
      { name: 'Modrinth 数据包', desc: 'Modrinth 数据包分类', link: 'https://modrinth.com/datapacks', icon: 'https://modrinth.com/favicon.ico' },
      { name: 'CurseForge 数据包', desc: 'CurseForge 数据包分类', link: 'https://www.curseforge.com/minecraft/data-packs', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'CurseForge 热门数据包', desc: 'CurseForge 数据包下载量排行', link: 'https://www.curseforge.com/minecraft/data-packs?page=1&sortBy=TotalDownloads', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'Planet Minecraft', desc: '社区数据包与地图', link: 'https://www.planetminecraft.com/data-packs/', icon: 'https://planetminecraft.com/favicon.ico' },
      { name: 'Datapack Hub', desc: '数据包开发与分享社区', link: 'https://datapackhub.net/', icon: 'https://datapackhub.net/favicon.ico' },
      { name: 'Smithed Packs', desc: 'Smithed 数据包浏览页', link: 'https://smithed.net/packs', icon: 'https://smithed.net/favicon.ico' },
      { name: 'Minecraft Datapack', desc: '法语区数据包合集站', link: 'https://www.minecraftdatapack.com/', icon: 'https://minecraftdatapack.com/favicon.ico' },
      { name: 'MC百科', desc: '中文 MC 资料站，数据包也有收录', link: 'https://www.mcmod.cn/', icon: 'https://mcmod.cn/favicon.ico' }
    ],
    resourcepack: [
      { name: 'Modrinth 资源包', desc: 'Modrinth 资源包分类', link: 'https://modrinth.com/resourcepacks', icon: 'https://modrinth.com/favicon.ico' },
      { name: 'CurseForge 资源包', desc: 'CurseForge 资源包分类', link: 'https://www.curseforge.com/minecraft/texture-packs', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'CurseForge 热门资源包', desc: 'CurseForge 资源包下载量排行', link: 'https://www.curseforge.com/minecraft/texture-packs?page=1&sortBy=TotalDownloads', icon: 'https://curseforge.com/favicon.ico' },
      { name: 'Planet Minecraft', desc: '社区资源包与材质包', link: 'https://www.planetminecraft.com/texture-packs/', icon: 'https://planetminecraft.com/favicon.ico' },
      { name: 'Texture Packs', desc: '英文 Java 版资源包列表站', link: 'https://texture-packs.com/', icon: 'https://texture-packs.com/favicon.ico' },
      { name: 'ResourcePack.net', desc: '资源包索引站', link: 'https://resourcepack.net/', icon: 'https://resourcepack.net/favicon.ico' },
      { name: 'TexturePack.net', desc: '资源包评测与索引站', link: 'https://www.texturepack.net/', icon: 'https://texturepack.net/favicon.ico' },
      { name: 'Resource Packs', desc: '英文资源包/材质包合集', link: 'https://www.resource-packs.com/', icon: 'https://resource-packs.com/favicon.ico' },
      { name: 'MC百科', desc: '中文 MC 资料站，资源包索引', link: 'https://www.mcmod.cn/', icon: 'https://mcmod.cn/favicon.ico' },
      { name: 'Modrinth 热门资源包', desc: 'Modrinth 资源包下载量排行', link: 'https://modrinth.com/resourcepacks?sort=downloads', icon: 'https://modrinth.com/favicon.ico' }
    ]
  };

  function renderSitePage(head, wrap, root) {
    if (!topState.type || !SITES[topState.type]) topState.type = 'mod';
    const seg = el('div', { class: 'segmented' });
    for (const c of SITE_CATS) {
      seg.appendChild(el('button', {
        class: c.id === topState.type ? 'active' : '', text: c.label,
        onclick: () => { if (topState.type === c.id) return; topState.type = c.id; O.refresh(); }
      }));
    }
    head.appendChild(seg);
    const cur = SITE_CATS.find((c) => c.id === topState.type) || SITE_CATS[0];
    const probe = siteProbe[topState.type];
    const sitesNow = SITES[topState.type] || [];
    const okCount = probe ? sitesNow.filter((s) => probe.map[s.link] && probe.map[s.link].ok).length : 0;
    head.appendChild(el('span', { class: 'tiny faint', text: probe ? '可直连 ' + okCount + '/' + sitesNow.length : '正在检测可访问性…' }));
    head.appendChild(el('button', { class: 'btn sm soft', title: '重新检测可访问性', text: '重新检测', onclick: () => { delete siteProbe[topState.type]; O.refresh(); } }));
    head.appendChild(el('button', { class: 'btn sm soft', title: '复制本分类全部网站直链', text: '复制全部直链', onclick: () => {
      const list = SITES[topState.type] || [];
      ui.copy('# MC ' + cur.label + ' 资源站 TOP' + list.length + '\n\n' + list.map((s, i) => (i + 1) + '. ' + s.name + ' — ' + s.link).join('\n'));
      ui.toast('已复制 ' + list.length + ' 条网站直链', 'ok');
    } }));

    const body = el('div', { class: 'dl-body flex1' });
    const listCol = el('div', { class: 'card', id: 'site-list', style: { minHeight: '0' } });
    body.appendChild(listCol);
    wrap.appendChild(head);
    wrap.appendChild(body);
    root.appendChild(wrap);

    const baseSites = SITES[topState.type] || [];
    const probeInfo = siteProbe[topState.type];
    const sites = probeInfo
      ? baseSites.slice().sort((a, b) => {
          const pa = probeInfo.map[a.link] || { ok: false };
          const pb = probeInfo.map[b.link] || { ok: false };
          return (pb.ok ? 1 : 0) - (pa.ok ? 1 : 0);
        })
      : baseSites;
    // 首次进入：异步探测并刷新
    if (!probeInfo) {
      api.invoke('sites:probe', { urls: baseSites.map((s) => s.link) }).then((r) => {
        if (r && r.map) { siteProbe[topState.type] = r; if (state.type === 'top') O.refresh(); }
      }).catch(() => {});
    }
    listCol.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('download', 13), el('span', { text: cur.label + ' · 资源网站 TOP' + sites.length })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'tiny faint', text: '点击卡片打开网站 · 可复制直链' })
    ));
    const listBody = el('div', { class: 'card-body', style: { padding: '10px' } });
    listCol.appendChild(listBody);
    const grid = el('div', { class: 'dl-grid' });
    sites.forEach((s, i) => {
      const host = (() => { try { return new URL(s.link).host.replace(/^www\./, ''); } catch (_) { return ''; } })();
      const avInfo = O.util.avatarOf(s.name || '?');
      const av = el('div', { class: 'dl-icon', style: { display: 'grid', placeItems: 'center', background: 'linear-gradient(135deg, hsl(' + avInfo.hue + ' 62% 46%), hsl(' + ((avInfo.hue + 40) % 360) + ' 58% 30%))', color: '#fff', fontSize: '13px', fontWeight: '600' }, text: avInfo.initials });
      const card = el('div', { class: 'dl-card', style: { cursor: 'pointer' } });
      let pic = null;
      if (s.icon) {
        pic = el('img', { class: 'dl-icon', src: s.icon, loading: 'lazy', decoding: 'async' });
        pic.addEventListener('error', () => { try { pic.replaceWith(av); } catch (_) {} });
        card.appendChild(pic);
      } else card.appendChild(av);
      card.appendChild(el('div', { class: 'dl-main' },
        el('div', { class: 'dl-title' }, el('span', { text: (i + 1) + '. ' + s.name })),
        el('div', { class: 'dl-desc', text: s.desc }),
        el('div', { class: 'dl-meta' }, icon('download', 10), el('span', { text: host }))
      ));
      const pr = probeInfo && probeInfo.map[s.link];
      if (pr) {
        if (pr.ok && pr.ms > 3500) card.appendChild(el('span', { class: 'chip', title: '响应 ' + pr.ms + 'ms', style: { fontSize: '10px', opacity: .8 }, text: '较慢' }));
        else if (!pr.ok) {
          card.appendChild(el('span', { class: 'chip', title: pr.err || '', style: { fontSize: '10px', color: '#d98c8c' }, text: '需代理' }));
          card.style.opacity = '.6';
        }
      }
      card.appendChild(el('button', { class: 'btn ghost icon', title: '复制网站直链', onclick: (e) => { e.stopPropagation(); ui.copy(s.link); ui.toast('已复制：' + s.link, 'ok'); } }, icon('download', 12)));
      // 默认在启动器内置窗口打开（少跳浏览器）；右侧按钮用外部浏览器
      card.addEventListener('click', () => { api.invoke('sys:openWindow', { url: s.link, title: s.name }).catch((e) => ui.toast(e.message, 'error')); });
      card.appendChild(el('button', { class: 'btn ghost icon', title: '用浏览器打开', onclick: (e) => { e.stopPropagation(); api.invoke('sys:openExternal', s.link).catch((err) => ui.toast(err.message, 'error')); } }, icon('sparkles', 12)));
      grid.appendChild(card);
    });
    listBody.appendChild(grid);
    listBody.appendChild(el('div', { class: 'tiny faint', style: { padding: '8px 2px 0' }, text: '说明：只收录多内容资源站（不含只提供自家作品的官方下载页）；点击卡片在启动器内打开，右上角可用外部浏览器；需代理的站点自动排到最后。' }));
  }

  /* ---------------- 排行榜（全球 TOP10 + 分类 + 直链） ---------------- */
  const TOP_TYPES = [
    { id: 'mod', label: '模组' }, { id: 'shader', label: '光影' }, { id: 'modpack', label: '整合包' },
    { id: 'datapack', label: '数据包' }, { id: 'resourcepack', label: '资源包' }
  ];
  const TOP_KIND = { mod: 'mod', shader: 'shader', modpack: 'modpack', datapack: 'datapack', resourcepack: 'resourcepack' };

  function renderTopPage(head, wrap, root) {
    const seg = el('div', { class: 'segmented' });
    for (const tt of TOP_TYPES) {
      seg.appendChild(el('button', {
        class: tt.id === topState.type ? 'active' : '', text: tt.label,
        onclick: () => {
          if (topState.type === tt.id) return;
          topState.type = tt.id; topState.category = ''; topState.data = null;
          O.refresh();
        }
      }));
    }
    head.appendChild(seg);

    // 分类下拉
    const catSel = el('select', {
      class: 'select', title: '分类',
      onchange: (e) => { topState.category = e.target.value; topState.data = null; O.refresh(); }
    }, el('option', { value: '', text: '全部分类', selected: topState.category === '' ? 'selected' : null }));
    const applyCats = (cats) => {
      catSel.innerHTML = '';
      catSel.appendChild(el('option', { value: '', text: '全部分类' }));
      for (const c of cats || []) catSel.appendChild(el('option', { value: c, text: catLabel(c), selected: c === topState.category ? 'selected' : null }));
    };
    const cachedCats = topState.categories[topState.type];
    if (cachedCats) applyCats(cachedCats);
    else {
      api.invoke('top:categories', { type: topState.type }).then((r) => {
        topState.categories[topState.type] = r.categories || [];
        if (state.type === 'top') applyCats(topState.categories[topState.type]);
      }).catch(() => {});
    }
    head.appendChild(catSel);

    head.appendChild(el('button', { class: 'btn sm soft', title: '刷新榜单', onclick: () => { topState.data = null; O.refresh(); } }, icon('refresh', 13)));
    head.appendChild(el('button', { class: 'btn sm', title: '复制当前榜单全部直链', text: '复制全部直链', onclick: () => {
      const data = topState.data;
      if (!data || !data.items || !data.items.length) { ui.toast('榜单还没加载完', 'warn'); return; }
      const lines = data.items.map((it) => '#' + it.rank + ' ' + it.title + ' | 下载 ' + fmtNum(it.downloads) + '\n' + (it.file ? it.file.url : it.page));
      ui.copy('# 全球 TOP' + data.items.length + ' · ' + (TOP_TYPES.find((x) => x.id === data.type) || {}).label + (data.category ? ' · ' + catLabel(data.category) : '') + '\n\n' + lines.join('\n\n'));
      ui.toast('已复制 ' + data.items.length + ' 条直链', 'ok');
    } }));

    const body = el('div', { class: 'dl-body flex1' });
    const listCol = el('div', { class: 'card', id: 'top-list', style: { minHeight: '0' } });
    const detailCol = el('div', { class: 'card detail', id: 'top-detail', style: { minHeight: '0' } });
    body.appendChild(listCol);
    body.appendChild(detailCol);
    wrap.appendChild(head);
    wrap.appendChild(body);
    root.appendChild(wrap);
    renderTopBody(listCol, detailCol);
  }

  function renderTopBody(listCol, detailCol) {
    if (!listCol) return;
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('download', 13), el('span', { text: '全球 TOP10 · ' + ((TOP_TYPES.find((x) => x.id === topState.type) || {}).label || '') + (topState.category ? ' · ' + catLabel(topState.category) : '') })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'tiny faint', text: topState.loading ? '加载中…' : (topState.data ? '共 ' + fmtNum(topState.data.total) + ' 个' : '') })
    );
    listCol.innerHTML = '';
    listCol.appendChild(head);
    const body = el('div', { class: 'card-body', style: { padding: '10px' } });
    listCol.appendChild(body);

    const paint = (items) => {
      body.innerHTML = '';
      const rows = el('div', { class: 'col', style: { gap: '4px' } });
      for (const it of items) {
        const avInfo = O.util.avatarOf(it.title || '?');
        const av = el('div', { style: { width: '30px', height: '30px', borderRadius: '8px', flex: '0 0 auto', display: 'grid', placeItems: 'center', background: 'linear-gradient(135deg, hsl(' + avInfo.hue + ' 62% 46%), hsl(' + ((avInfo.hue + 40) % 360) + ' 58% 30%))', color: '#fff', fontSize: '11px', fontWeight: '600' }, text: avInfo.initials });
        if (it.icon) {
          const img = el('img', { src: it.icon, style: { width: '30px', height: '30px', borderRadius: '8px', objectFit: 'cover' }, loading: 'lazy', decoding: 'async' });
          img.addEventListener('error', () => { try { img.replaceWith(av); } catch (_) {} });
          rows.appendChild(el('div', { class: 'row', style: { gap: '8px', padding: '6px 4px', borderBottom: '1px dashed var(--card-border)', cursor: 'pointer' }, onclick: () => { window.__rowClicks = (window.__rowClicks || 0) + 1; renderTopDetail(detailCol, it); } },
            el('div', { style: { width: '22px', textAlign: 'center', fontSize: '13px', fontWeight: '700', color: it.rank <= 3 ? 'var(--accent)' : 'inherit' }, text: String(it.rank) }),
            img,
            el('div', { style: { flex: '1', minWidth: '0' } },
              el('div', { style: { fontSize: '12.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: it.title }),
              el('div', { class: 'tiny faint', style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: (it.categories || []).slice(0, 3).map(catLabel).join(' / ') + ' · 下载 ' + fmtNum(it.downloads) })
            ),
            el('button', { class: 'btn ghost icon', title: '复制网站直链', onclick: (e) => { e.stopPropagation(); ui.copy(it.page); ui.toast('已复制网站直链', 'ok'); } }, icon('download', 12))
          ));
        } else {
          rows.appendChild(el('div', { class: 'row', style: { gap: '8px', padding: '6px 4px', borderBottom: '1px dashed var(--card-border)', cursor: 'pointer' }, onclick: () => renderTopDetail(detailCol, it) },
            el('div', { style: { width: '22px', textAlign: 'center', fontSize: '13px', fontWeight: '700' }, text: String(it.rank) }),
            av,
            el('div', { style: { flex: '1', minWidth: '0' } },
              el('div', { style: { fontSize: '12.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: it.title }),
              el('div', { class: 'tiny faint', text: '下载 ' + fmtNum(it.downloads) })
            )
          ));
        }
      }
      body.appendChild(rows);
    };

    if (topState.data) { paint(topState.data.items || []); return; }
    // 防止重复请求 & 丢弃过期响应（切分类时旧请求可能晚到）
    const reqId = (topState.req = (topState.req || 0) + 1);
    topState.loading = true;
    api.invoke('top:list', { type: topState.type, category: topState.category, limit: 10 })
      .then((r) => { if (reqId !== topState.req) return; topState.data = r; })
      .catch((e) => { if (reqId !== topState.req) return; topState.data = { items: [], total: 0, error: e.message }; })
      .finally(() => {
        if (reqId !== topState.req) return;
        topState.loading = false;
        const hd = listCol.querySelector('.card-head .tiny.faint');
        if (hd) hd.textContent = topState.data ? '共 ' + fmtNum(topState.data.total) + ' 个' : '';
        paint((topState.data && topState.data.items) || []);
      });
    body.appendChild(el('div', { class: 'tiny faint', style: { padding: '10px' }, text: '正在加载全球榜单…' }));
  }

  function renderTopDetail(container, it) {
    container.innerHTML = '';
    container.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('download', 13), el('span', { text: '#' + it.rank + ' ' + it.title })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'chip', text: 'TOP' + it.rank })
    ));
    const body = el('div', { class: 'card-body', style: { padding: '12px', overflow: 'auto' } });
    body.appendChild(el('div', { class: 'tiny faint', text: it.description || '' }));
    if ((it.categories || []).length) body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '6px' }, text: (it.categories || []).map(catLabel).join(' · ') }));
    // 主：网站直链（项目官网页面）
    body.appendChild(el('div', { class: 'section-title', text: '网站直链' }));
    const pageBox = el('textarea', { class: 'field mono', rows: 2, readonly: 'readonly', style: { width: '100%', fontSize: '11px' } });
    pageBox.value = it.page;
    body.appendChild(pageBox);
    const pageRow = el('div', { class: 'row', style: { gap: '6px', marginTop: '6px', flexWrap: 'wrap' } },
      el('button', { class: 'btn sm primary', text: '复制网站直链', onclick: () => { ui.copy(it.page); ui.toast('已复制网站直链', 'ok'); } }),
      el('button', { class: 'btn sm soft', text: '打开网站', onclick: () => api.invoke('sys:openExternal', it.page).catch(() => {}) })
    );
    body.appendChild(pageRow);

    // 次：文件下载直链（按需获取）
    body.appendChild(el('div', { class: 'section-title', style: { marginTop: '10px' }, text: '文件下载直链（可选）' }));
    const fileHolder = el('div', { class: 'col', style: { gap: '4px' } });
    body.appendChild(fileHolder);
    const paintFile = (f) => {
      fileHolder.innerHTML = '';
      if (!f) { fileHolder.appendChild(el('div', { class: 'tiny faint', text: '未获取到文件直链，可用上面的网站直链打开项目页手动下载。' })); return; }
      const urlBox = el('textarea', { class: 'field mono', rows: 2, readonly: 'readonly', style: { width: '100%', fontSize: '11px' } });
      urlBox.value = f.url;
      fileHolder.appendChild(urlBox);
      fileHolder.appendChild(el('div', { class: 'tiny faint', text: (f.filename || '') + (f.size ? ' · ' + fmtBytes(f.size) : '') + (f.version ? ' · ' + f.version : '') }));
      fileHolder.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '6px', flexWrap: 'wrap' } },
        el('button', { class: 'btn sm soft', text: '复制文件直链', onclick: () => { ui.copy(f.url); ui.toast('已复制文件直链', 'ok'); } }),
        el('button', { class: 'btn sm ghost', text: '安装到当前版本', onclick: async (e) => {
          const btn = e.currentTarget;
          await ui.busy(btn, async () => {
            try {
              const kind = TOP_KIND[topState.type] || 'mod';
              if (kind === 'modpack') {
                const r = await api.invoke('download:pack', { projectId: it.id });
                ui.toast('整合包已安装：' + (r.title || it.title), 'ok', 6000);
                await O.reloadVersions();
              } else {
                await api.invoke('download:install', { projectId: it.id, kind, targetVersion: O.state.config.selectedVersion });
                ui.toast('已安装：' + it.title, 'ok', 5000);
              }
            } catch (err) { ui.toast(err.message, 'error', 9000); }
          });
        } }))
      );
    };
    if (it.file) paintFile(it.file);
    else {
      fileHolder.appendChild(el('div', { class: 'tiny faint', text: '正在获取文件直链…' }));
      api.invoke('top:file', { id: it.id }).then((r) => { if (r && r.file) { it.file = r.file; paintFile(r.file); } else paintFile(null); }).catch(() => paintFile(null));
    }

    container.appendChild(body);
  }

  /* ---------------- 中文资源源（BBSMC / MC百科） ---------------- */
  function renderZhPage(head, wrap, root) {
    const isBbsmc = state.type === 'bbsmc';
    const zh = zhState[state.type];
    const body = el('div', { class: 'dl-body flex1' });
    const listCol = el('div', { class: 'card', style: { minHeight: '0' } });
    const detailCol = el('div', { class: 'card detail', style: { minHeight: '0' } });

    if (isBbsmc) {
      const seg = el('div', { class: 'segmented' });
      for (const s of BBSMC_SUBS) {
        seg.appendChild(el('button', { class: s.id === zh.sub ? 'active' : '', text: s.label, onclick: () => {
          if (zh.sub === s.id) return;
          zh.sub = s.id; zh.results = null; zh.detail = null; zh.versions = null; zh.query = '';
          O.refresh();
        } }));
      }
      head.appendChild(seg);
      const input = el('input', {
        class: 'field', placeholder: '搜索 BBSMC ' + (BBSMC_SUBS.find((x) => x.id === zh.sub) || {}).label + '（中文标题可用）', value: zh.query,
        style: { flex: '1', minWidth: '140px' },
        onkeydown: (e) => { if (e.key === 'Enter') { zh.query = e.target.value; zh.results = null; renderZhBody(listCol, detailCol); } },
        oninput: (e) => { zh.query = e.target.value; }
      });
      head.appendChild(input);
      head.appendChild(el('button', { class: 'btn sm', text: '搜索', onclick: () => { zh.results = null; renderZhBody(listCol, detailCol); } }));
      head.appendChild(el('button', { class: 'btn icon', title: '刷新', onclick: () => { zh.results = null; renderZhBody(listCol, detailCol); } }, icon('refresh', 14)));
      head.appendChild(el('button', { class: 'btn sm soft', title: '打开 BBSMC 网站', onclick: () => api.invoke('sys:openExternal', 'https://bbsmc.net/' + zh.sub + 's').catch(() => {}) }, el('span', { text: '打开网站' })));
    } else {
      const defaultSections = [{ id: 'mods', label: '模组' }, { id: 'modpacks', label: '整合包' }, { id: 'shaders', label: '光影' }];
      const seg = el('div', { class: 'segmented' });
      for (const s of (zh.sections || defaultSections)) {
        seg.appendChild(el('button', { class: s.id === zh.section ? 'active' : '', text: s.label, onclick: () => {
          if (zh.section === s.id) return;
          zh.section = s.id; zh.data = null; zh.detail = null; zh.query = '';
          O.refresh();
        } }));
      }
      head.appendChild(seg);
      const input = el('input', {
        class: 'field', placeholder: '在本地索引里搜索（中文名 / 简介）', value: zh.query, style: { flex: '1', minWidth: '140px' },
        onkeydown: (e) => { if (e.key === 'Enter') { zh.query = e.target.value; zh.data = null; renderZhBody(listCol, detailCol); } },
        oninput: (e) => { zh.query = e.target.value; zh.data = null; renderZhBody(listCol, detailCol); }
      });
      head.appendChild(input);
      head.appendChild(el('button', { class: 'btn sm soft', text: '抓取更多', title: '从 MC百科 继续抓取 10 页到本地索引', onclick: async (e) => {
        const btn = e.currentTarget;
        await ui.busy(btn, async () => {
          try {
            const r = await api.invoke('zh:mcmodCrawl', { section: zh.section, pages: 10 });
            ui.toast('已抓取，索引共 ' + r.items + ' 条', 'ok');
            zh.data = null; renderZhBody(listCol, detailCol);
          } catch (err) { ui.toast(err.message, 'error', 8000); }
        });
      } }));
      head.appendChild(el('button', { class: 'btn sm soft', title: '打开 MC百科', onclick: () => api.invoke('sys:openExternal', 'https://www.mcmod.cn/').catch(() => {}) }, el('span', { text: '打开网站' })));
    }

    body.appendChild(listCol);
    body.appendChild(detailCol);
    wrap.appendChild(head);
    wrap.appendChild(body);
    root.appendChild(wrap);
    renderZhBody(listCol, detailCol);
  }

  function renderZhBody(listCol, detailCol) {
    listCol.innerHTML = '';
    detailCol.innerHTML = '';
    const isBbsmc = state.type === 'bbsmc';
    const zh = zhState[state.type];
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('sparkles', 13), el('span', { text: isBbsmc ? 'BBSMC · ' + (BBSMC_SUBS.find((x) => x.id === zh.sub) || {}).label : 'MC百科 · ' + ({ mods: '模组', modpacks: '整合包', shaders: '光影' }[zh.section] || zh.section) })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'tiny faint', text: zh.loading ? '加载中…' : '' })
    );
    listCol.appendChild(head);
    const body = el('div', { class: 'card-body', style: { padding: '10px' } });
    listCol.appendChild(body);

    const renderList = (items, total) => {
      body.innerHTML = '';
      if (!items.length) { body.appendChild(ui.empty('没有内容', 'package', '点「抓取更多」或换个关键词')); return; }
      const grid = el('div', { class: 'dl-grid' });
      const bbsmcAvatars = [];
      for (const hit of items) {
        const card = el('div', { class: 'dl-card' + (zh.detail && zh.detail.id === hit.id ? ' active' : ''), 'data-id': hit.id, 'data-slug': hit.slug || '' });
        const avInfo = O.util.avatarOf(hit.title || '?');
        const avEl = el('div', { class: 'dl-icon', style: { display: 'grid', placeItems: 'center', background: 'linear-gradient(135deg, hsl(' + avInfo.hue + ' 62% 46%), hsl(' + ((avInfo.hue + 40) % 360) + ' 58% 30%))', color: '#fff', fontSize: '13px', fontWeight: '600' }, text: avInfo.initials });
        const canPic = state.type === 'mcmod' || (state.type === 'bbsmc' && bbsmcCdnOk === true); // BBSMC 图床可达时用原图
        const pic = canPic && (hit.icon || hit.cover) ? el('img', { class: 'dl-icon', src: hit.icon || hit.cover, loading: 'lazy', decoding: 'async' }) : null;
        if (pic) { pic.addEventListener('error', () => { try { pic.replaceWith(avEl); } catch (_) { /* ignore */ } }); card.appendChild(pic); if (hit.icon) bbsmcAvatars.push({ slug: hit.slug, el: pic, avatar: avEl, done: true }); }
        else { card.appendChild(avEl); if (state.type === 'bbsmc' && hit.slug) bbsmcAvatars.push({ slug: hit.slug, title: hit.title, el: avEl, avatar: avEl }); }
        card.appendChild(el('div', { class: 'dl-main' },
          el('div', { class: 'dl-title' }, el('span', { text: hit.title }), hit.source === 'curseforge' ? el('span', { class: 'chip accent', style: { marginLeft: '6px' }, text: 'CF' }) : null),
          el('div', { class: 'dl-desc', text: hit.description || hit.desc || '' }),
          el('div', { class: 'dl-meta' },
            icon('download', 10), el('span', { text: fmtNum(hit.downloads || 0) }),
            el('span', { text: '·' }),
            el('span', { text: (hit.categories || []).slice(0, 2).map(catLabel).join(' / ') || (hit.source === 'bbsmc' ? 'BBSMC' : 'MC百科') })
          )
        ));
        card.addEventListener('click', () => openZhDetail(hit, listCol, detailCol));
        grid.appendChild(card);
      }
      body.appendChild(grid);
      if (total) body.appendChild(el('div', { class: 'tiny faint', style: { padding: '8px 2px 0' }, text: '共 ' + fmtNum(total) + ' 条' }));
      // BBSMC 图标兜底：cdn.bbsmc.net 不可达时用 Modrinth 同项目图标
      if (isBbsmc) {
        if (bbsmcCdnOk === null) {
          probeBbsmcCdn().then((ok) => { if (!ok) loadBbsmcIcons(bbsmcAvatars); });
        } else if (!bbsmcCdnOk) {
          loadBbsmcIcons(bbsmcAvatars);
        }
      }
    };

    if (isBbsmc) {
      if (zh.results) { renderList(zh.results.hits || [], zh.results.total); if (zh.detail) renderZhDetail(detailCol); return; }
      zh.loading = true;
      api.invoke('zh:bbsmcSearch', { query: zh.query, type: zh.sub, gameVersion: state.gameVersion || '', sort: 'downloads', limit: 100, offset: 0 })
        .then((r) => { zh.results = r; })
        .catch((e) => { zh.results = { hits: [], total: 0, error: e.message }; })
        .finally(() => { zh.loading = false; renderList((zh.results && zh.results.hits) || [], zh.results && zh.results.total); if (zh.detail) renderZhDetail(detailCol); });
      renderList([], 0);
      body.appendChild(el('div', { class: 'tiny faint', style: { padding: '10px' }, text: '正在加载 BBSMC…' }));
    } else {
      if (zh.data) { renderList(zh.data.hits || [], zh.data.total); if (zh.detail) renderZhDetail(detailCol); return; }
      // 首次打开且索引为空：自动后台抓取 20 页
      if (!zh.bootstrap && (!zh.data || (zh.data && (zh.data.shown || 0) < 20))) {
        zh.bootstrap = true;
        api.invoke('zh:mcmodCrawl', { section: zh.section, pages: 20 }).then(() => { zh.data = null; renderZhBody(listCol, detailCol); }).catch(() => {});
      }
      zh.loading = true;
      api.invoke('zh:mcmodList', { section: zh.section, query: zh.query, offset: 0, limit: 200 })
        .then((r) => { zh.data = r; })
        .catch((e) => { zh.data = { hits: [], total: 0, error: e.message }; })
        .finally(() => { zh.loading = false; renderList((zh.data && zh.data.hits) || [], zh.data && zh.data.total); if (zh.detail) renderZhDetail(detailCol); });
      renderList([], 0);
      body.appendChild(el('div', { class: 'tiny faint', style: { padding: '10px' }, text: '读取本地索引…' }));
    }
  }

  function probeBbsmcCdn() {
    if (bbsmcCdnOk !== null) return Promise.resolve(bbsmcCdnOk);
    return new Promise((resolve) => {
      const probe = new Image();
      const timer = setTimeout(() => { bbsmcCdnOk = false; resolve(false); }, 2500);
      probe.onload = () => { clearTimeout(timer); bbsmcCdnOk = true; resolve(true); };
      probe.onerror = () => { clearTimeout(timer); bbsmcCdnOk = false; resolve(false); };
      probe.src = 'https://cdn.bbsmc.net/bbsmc/data/uzP7MMEl/597d5bb74f03c3a004a98d2c7fdb494a5f0c9f95.jpeg';
    });
  }

  function loadBbsmcIcons(entries) {
    const list = (entries || []).filter((e) => e && e.slug && !e.done);
    if (!list.length) return;
    const groups = [];
    for (let i = 0; i < list.length; i += 30) groups.push(list.slice(i, i + 30));
    let gi = 0;
    const next = () => {
      if (gi >= groups.length) return;
      const group = groups[gi++];
      api.invoke('zh:bbsmcIcons', { items: group.map((e) => ({ slug: e.slug, title: e.title || '' })) })
        .then((res) => {
          const icons = (res && res.icons) || {};
          for (const e of group) {
            const url = icons[e.slug];
            if (!url) { e.done = true; continue; }
            const img = el('img', { class: 'dl-icon', src: url, loading: 'lazy', decoding: 'async' });
            img.addEventListener('error', () => { /* 保持字母头像 */ });
            img.addEventListener('load', () => {
              try {
                if (e.el && e.el.isConnected) {
                  if (e.el.classList.contains('dl-icon')) e.el.replaceWith(img);
                  else { e.el.innerHTML = ''; e.el.appendChild(img); }
                }
              } catch (_) { /* ignore */ }
            });
            e.done = true;
          }
        })
        .catch(() => { for (const e of group) e.done = true; })
        .finally(() => setTimeout(next, 60));
    };
    next();
  }

  function normTitle(s) {
    return String(s || '').toLowerCase().replace(/^\[[^\]]*\]\s*/, '').replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
  }

  async function matchMcmodProject(item, type) {
    const cleaned = String(item.en || item.title || '').replace(/^\[[^\]]*\]\s*/, '').trim();
    if (!cleaned) return null;
    try {
      const r = await api.invoke('download:search', { query: cleaned, type, gameVersion: state.gameVersion || currentMcVersion(), sort: 'relevance', limit: 10, offset: 0 });
      const key = normTitle(cleaned);
      const hits = r.hits || [];
      if (!hits.length) return null;
      const exact = hits.find((h) => {
        const t1 = normTitle(h.title);
        const s1 = normTitle(h.slug);
        return (t1 && (t1.includes(key) || key.includes(t1))) || (s1 && (s1.includes(key) || key.includes(s1)));
      });
      return exact || hits[0];
    } catch (_) { return null; }
  }

  function renderZhDetail(container) {
    const zh = zhState[state.type];
    const isBbsmc = state.type === 'bbsmc';
    const d = zh.detail;
    container.innerHTML = '';
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon(isBbsmc ? 'sparkles' : 'book', 13), el('span', { text: d.title || '' })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'chip', text: isBbsmc ? 'BBSMC' : 'MC百科' })
    );
    container.appendChild(head);
    const body = el('div', { class: 'card-body', style: { padding: '12px', overflow: 'auto' } });
    if (isBbsmc && d.slug && !d.icon && bbsmcCdnOk !== true) {
      // 详情：异步取 Modrinth 图标
      const holder = el('div', { style: { width: '64px', height: '64px', borderRadius: '10px', marginBottom: '8px', overflow: 'hidden' } });
      body.appendChild(holder);
      api.invoke('zh:bbsmcIcons', { items: [{ slug: d.slug, title: d.title }] }).then((res) => {
        const url = res && res.icons && res.icons[d.slug];
        if (!url) return;
        const img = el('img', { src: url, style: { width: '64px', height: '64px', objectFit: 'cover' }, loading: 'lazy' });
        img.addEventListener('load', () => { holder.innerHTML = ''; holder.appendChild(img); });
      }).catch(() => {});
    }
    if ((d.icon || d.cover) && state.type === 'mcmod') {
      const big = el('img', { src: d.icon || d.cover, style: { width: '64px', height: '64px', borderRadius: '10px', objectFit: 'cover', marginBottom: '8px' }, loading: 'lazy' });
      const avInfo2 = O.util.avatarOf(d.title || '?');
      const bigAv = el('div', { style: { width: '64px', height: '64px', borderRadius: '10px', marginBottom: '8px', display: 'grid', placeItems: 'center', background: 'linear-gradient(135deg, hsl(' + avInfo2.hue + ' 62% 46%), hsl(' + ((avInfo2.hue + 40) % 360) + ' 58% 30%))', color: '#fff', fontSize: '20px', fontWeight: '600' }, text: avInfo2.initials });
      big.addEventListener('error', () => { try { big.replaceWith(bigAv); } catch (_) { /* ignore */ } });
      body.appendChild(big);
    }
    body.appendChild(el('div', { class: 'tiny faint', text: d.description || d.desc || '' }));
    if ((d.categories || []).length) body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '6px' }, text: (d.categories || []).map(catLabel).join(' · ') }));
    if (d.downloads) body.appendChild(el('div', { class: 'tiny faint', text: '下载 ' + fmtNum(d.downloads) + ' · 收藏 ' + fmtNum(d.follows || 0) }));

    const actions = el('div', { class: 'row', style: { gap: '6px', marginTop: '10px', flexWrap: 'wrap' } });
    if (isBbsmc) {
      actions.appendChild(el('button', { class: 'btn sm primary', text: '安装到当前版本', onclick: async (e) => {
        const btn = e.currentTarget;
        await ui.busy(btn, async () => {
          try {
            const r = await api.invoke('zh:bbsmcInstall', { projectId: d.id, kind: BBSMC_KIND[zh.sub] || 'shader', targetVersion: O.state.config.selectedVersion });
            ui.toast('已安装：' + (r.filename || ''), 'ok', 5000);
          } catch (err) { ui.toast(err.message, 'error', 9000); }
        });
      } }));
      actions.appendChild(el('button', { class: 'btn sm soft', text: '打开网页', onclick: () => api.invoke('sys:openExternal', 'https://bbsmc.net/' + (d.type === 'shader' ? 'shader' : d.type === 'mod' ? 'mod' : d.type === 'modpack' ? 'modpack' : 'resourcepack') + '/' + d.slug).catch(() => {}) }));
      if (!zh.versions) {
        zh.versions = [];
        api.invoke('zh:bbsmcVersions', { id: d.id }).then((r) => { zh.versions = r.versions || []; const box = body.querySelector('.zh-ver'); if (box) { box.textContent = '共 ' + zh.versions.length + ' 个版本，最新：' + ((zh.versions[0] && zh.versions[0].version_number) || ''); } }).catch(() => {});
        body.appendChild(el('div', { class: 'zh-ver tiny faint', style: { marginTop: '6px' }, text: '读取版本…' }));
      }
    } else {
      const isPack = d.kind === 'modpacks';
      // MC百科：直接解析外链下载（Modrinth 直连 / 直链文件 / CF 匹配），不跳转
      actions.appendChild(el('button', { class: 'btn sm primary', text: isPack ? '直接下载并安装这个整合包' : '直接下载并安装', onclick: async (e) => {
        const btn = e.currentTarget;
        await ui.busy(btn, async () => {
          try {
            const r = await api.invoke('zh:mcmodInstall', {
              url: d.url,
              kind: d.kind,
              targetVersion: O.state.config.selectedVersion,
              gameVersion: state.gameVersion || '',
              loader: ''
            });
            ui.toast(r.message || '安装完成', 'ok', 6000);
            if (isPack) await O.reloadVersions();
          } catch (err) {
            ui.toast(String(err.message).slice(0, 160), 'error', 9000);
            // 没有可自动下载的直链：列出外链供手动打开（不跳转到别的页面）
            if (/直链|网盘|外链/.test(String(err.message))) {
              try {
                const dd = await api.invoke('zh:mcmodDetail', { url: d.url });
                const links = (dd.links || []).slice(0, 12);
                const tip = el('div', { class: 'tiny faint', text: '该条目只提供外部/网盘链接，无法自动下载。可手动打开下面的链接：' });
                const body = el('div', { class: 'col', style: { gap: '6px' } }, tip);
                for (const l of links) {
                  body.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
                    el('div', { style: { flex: '1', minWidth: '0' } },
                      el('div', { class: 'tiny', style: { wordBreak: 'break-all' }, text: (l.pan ? '【网盘】' : '【外链】') + (l.tip ? ' ' + String(l.tip).slice(0, 60) : '') }),
                      el('div', { class: 'tiny faint', style: { wordBreak: 'break-all' }, text: l.url.slice(0, 90) })
                    ),
                    el('button', { class: 'btn sm', text: '打开', onclick: () => api.invoke('sys:openExternal', l.url).catch(() => {}) })
                  ));
                }
                if (!links.length) body.appendChild(el('div', { class: 'tiny faint', text: '该条目没有可用外链，请打开百科页面查看下载方式。' }));
                ui.modal({ title: 'MC百科 · 手动下载', body, width: 620, actions: [{ label: '关闭' }] });
              } catch (_) { /* ignore */ }
            }
          }
        });
      } }));
      actions.appendChild(el('button', { class: 'btn sm soft', text: '打开百科页面', onclick: () => api.invoke('sys:openExternal', d.url).catch(() => {}) }));
    }
    body.appendChild(actions);
    container.appendChild(body);
  }

  async function openZhDetail(hit, listCol, detailCol) {
    const zh = zhState[state.type];
    if (state.type === 'bbsmc') {
      try {
        const proj = await api.invoke('zh:bbsmcProject', { id: hit.id });
        zh.detail = proj;
      } catch (_) { zh.detail = { ...hit, description: hit.description, categories: hit.categories }; }
      zh.versions = null;
    } else {
      zh.detail = hit;
    }
    // 高亮
    document.querySelectorAll('#view .dl-card').forEach((c) => c.classList.toggle('active', c.dataset.id === hit.id));
    renderZhDetail(detailCol);
  }

  O.pages = O.pages || {};

  function openCurseforge() {
    const body = el('div', { class: 'col', style: { gap: '8px', minHeight: '320px' } });
    const list = el('div', { class: 'col', style: { gap: '6px', maxHeight: '420px', overflowY: 'auto' } });
    const input = el('input', { class: 'field', placeholder: '搜索 CurseForge 模组（英文名，例如 Custom LAN）' });
    const status = el('div', { class: 'tiny faint', text: '输入关键词后回车' });
    const searchBtn = el('button', { class: 'btn sm primary', text: '搜索' });
    body.appendChild(el('div', { class: 'row', style: { gap: '6px' } }, input, searchBtn));
    body.appendChild(status);
    body.appendChild(list);

    async function doSearch() {
      const q = input.value.trim();
      status.textContent = '搜索中…';
      list.innerHTML = '';
      try {
        const r = await api.invoke('cf:search', {
          query: q,
          gameVersion: state.gameVersion || currentMcVersion(),
          loader: state.loader || '',
          limit: 20,
          offset: 0
        });
        const d = (r && r.v) || r || {};
        const hits = d.hits || [];
        status.textContent = '共 ' + (d.total || 0) + ' 个结果 · CurseForge（MCIM 镜像）';
        for (const hit of hits) list.appendChild(el('div', {
          class: 'row',
          style: { gap: '8px', padding: '8px', border: '1px solid var(--card-border)', borderRadius: '9px', cursor: 'pointer' },
          onclick: () => showFiles(hit)
        },
          hit.icon ? el('img', { src: hit.icon, style: { width: '32px', height: '32px', borderRadius: '7px' } }) : null,
          el('div', { style: { flex: '1', minWidth: '0' } },
            el('div', { style: { fontSize: '12.5px' }, text: hit.title }),
            el('div', { class: 'tiny faint', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: hit.description || '' })
          ),
          el('span', { class: 'tiny faint', text: fmtNum(hit.downloads || 0) })
        ));
        if (!hits.length) list.appendChild(el('div', { class: 'tiny faint', text: '没有结果' }));
      } catch (err) {
        status.textContent = '搜索失败：' + err.message;
      }
    }

    async function showFiles(hit) {
      list.innerHTML = '';
      status.textContent = '读取文件：' + hit.title;
      try {
        const r = await api.invoke('cf:files', {
          id: hit.id,
          gameVersion: state.gameVersion || currentMcVersion(),
          loader: state.loader || '',
          limit: 20
        });
        const d = (r && r.v) || r || {};
        const files = d.files || d || [];
        list.appendChild(el('button', { class: 'btn sm ghost', text: '← 返回搜索结果', onclick: () => { status.textContent = ''; doSearch(); } }));
        for (const f of files) {
          list.appendChild(el('div', { class: 'row', style: { gap: '6px', padding: '6px', borderBottom: '1px dashed var(--card-border)' } },
            el('div', { style: { flex: '1', minWidth: '0' } },
              el('div', { class: 'tiny', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: f.name || f.fileName }),
              el('div', { class: 'tiny faint', text: (f.gameVersions || []).slice(-6).join(' · ') })
            ),
            el('button', { class: 'btn sm primary', text: '安装', onclick: async (e) => {
              const btn = e.currentTarget;
              btn.disabled = true;
              btn.textContent = '安装中…';
              try {
                const res = await api.invoke('cf:install', {
                  modId: hit.id,
                  fileId: f.id,
                  targetVersion: O.state.config.selectedVersion
                });
                ui.toast('已安装：' + ((res && res.v && res.v.file) || f.fileName), 'ok', 6000);
              } catch (err) { ui.toast(err.message, 'error', 7000); btn.disabled = false; btn.textContent = '安装'; }
            } })
          ));
        }
        if (!files.length) list.appendChild(el('div', { class: 'tiny faint', text: '这个筛选下没有文件，换个 MC 版本/加载器再试' }));
      } catch (err) { status.textContent = '读取文件失败：' + err.message; }
    }

    searchBtn.onclick = doSearch;
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
    ui.modal({ title: 'CurseForge 模组库', width: 680, body, actions: [{ label: '关闭' }] });
    doSearch();
  }

  O.pages.download = {
    render(root) {
      // 选中版本变化时跟随更新筛选版本；「全部版本」是用户主动选择，不能被重置
      const selId = O.state.config && O.state.config.selectedVersion;
      if (state.selectedSnapshot !== selId) {
        state.selectedSnapshot = selId;
        state.gameVersion = currentMcVersion();
        state.results = null;
      }
      // 版本下拉：异步从 Mojang manifest 拉全部正式版（只拉一次）
      if (!state.mcVersions && !state.mcLoading) {
        state.mcLoading = true;
        api.invoke('versions:installable', { type: 'release', limit: 300 }).then((res) => {
          state.mcVersions = (res.versions || []).map((v) => v.id);
        }).catch(() => { state.mcVersions = MC_VERSIONS.slice(1); }).finally(() => {
          state.mcLoading = false;
          if (O.page === 'download') O.refresh();
        });
      }
      const wrap = el('div', { class: 'dl-page' });

      // 顶部：类型 + 搜索 + 过滤
      const head = el('div', { class: 'dl-head' });
      const typeTabs = el('div', { class: 'segmented' });
      for (const t of TYPES) {
        typeTabs.appendChild(el('button', { class: t.id === state.type ? 'active' : '', onclick: () => { if (state.type === t.id) return; state.type = t.id; state.detail = null; state.results = null; state.offset = 0; state.loading = false; state.category = ''; state.sort = 'downloads'; O.refresh(); } }, icon(t.icon, 13), el('span', { text: t.label })));
      }
      head.appendChild(typeTabs);
      if (state.type === 'top') {
        renderSitePage(head, wrap, root);
        return () => { clearTimeout(searchTimer); };
      }

      if (state.type !== 'game') {
        const search = el('div', { class: 'dl-search' });
        search.appendChild(el('span', { class: 'ico' }, icon('search', 13)));
        const input = el('input', {
          class: 'field', placeholder: '搜索 ' + (TYPES.find((t) => t.id === state.type) || {}).label + '…（Enter 立即搜索）', value: state.query,
          oninput: (e) => {
            state.query = e.target.value;
            clearBtn.style.display = state.query ? '' : 'none';
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => { state.loading = true; runSearch(); }, 420);
          },
          onkeydown: (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              clearTimeout(searchTimer);
              state.query = e.target.value.trim();
              runSearch();
            } else if (e.key === 'Escape') {
              clearTimeout(searchTimer);
              state.query = '';
              e.target.value = '';
              clearBtn.style.display = 'none';
              runSearch();
            }
          }
        });
        search.appendChild(input);
        const clearBtn = el('button', { class: 'dl-search-clear', type: 'button', title: '清空搜索', style: { display: state.query ? '' : 'none' } }, icon('close', 12));
        clearBtn.addEventListener('click', () => {
          clearTimeout(searchTimer);
          state.query = '';
          input.value = '';
          clearBtn.style.display = 'none';
          input.focus();
          runSearch();
        });
        search.appendChild(clearBtn);
        head.appendChild(search);

        head.appendChild(el('span', { class: 'tiny faint', text: '来源' }));
        head.appendChild(el('select', {
          class: 'select', title: '下载来源',
          onchange: (e) => {
            state.source = e.target.value;
            state.results = null;
            state.offset = 0;
            state.loading = false;
            runSearch();
          }
        },
          ...[['all', '全部'], ['curseforge', 'CurseForge'], ['modrinth', 'Modrinth']]
            .map(([v, label]) => el('option', { value: v, text: label, selected: v === state.source ? 'selected' : null }))));

        head.appendChild(el('select', {
          class: 'select', title: 'Minecraft 版本',
          onchange: (e) => { state.gameVersion = e.target.value; runSearch(); }
        }, ...['', ...(state.mcVersions || MC_VERSIONS.slice(1))].map((v) => el('option', { value: v, text: v === '' ? '全部版本' : v, selected: v === state.gameVersion ? 'selected' : null })), state.gameVersion && !(state.mcVersions || MC_VERSIONS).includes(state.gameVersion) ? el('option', { value: state.gameVersion, text: state.gameVersion, selected: 'selected' }) : null));

        if (state.type === 'mod' || state.type === 'modpack') {
          head.appendChild(el('select', { class: 'select', onchange: (e) => { state.loader = e.target.value; runSearch(); } },
            ...LOADERS.map((l) => el('option', { value: l.id, text: l.label, selected: l.id === state.loader ? 'selected' : null }))));
        }
        // 类型（Modrinth 分类）选择：每个内容类型都有自己的分类
        const typeKey = { modpack: 'modpack', mod: 'mod', shader: 'shader', resourcepack: 'resourcepack', datapack: 'datapack' }[state.type];
        if (typeKey) {
          if (!state.categories && !state.catLoading) {
            state.catLoading = true;
            api.invoke('download:categories').then((cats) => { state.categories = cats || {}; }).catch(() => { state.categories = {}; }).finally(() => { state.catLoading = false; if (O.page === 'download') O.refresh(); });
          }
          const cats = (state.categories && state.categories[typeKey]) || [];
          if (cats.length) {
            head.appendChild(el('select', {
              class: 'select', title: '类型 / 分类',
              onchange: (e) => { state.category = e.target.value; runSearch(); }
            }, el('option', { value: '', text: '全部分类', selected: state.category === '' ? 'selected' : null }),
              ...cats.map((c) => el('option', { value: c.name, text: catLabel(c.name), selected: c.name === state.category ? 'selected' : null }))));
          }
        }
        head.appendChild(el('select', { class: 'select', onchange: (e) => { state.sort = e.target.value; runSearch(); } },
          ...SORTS.map((s) => el('option', { value: s.id, text: s.label, selected: s.id === state.sort ? 'selected' : null }))));
        head.appendChild(el('button', { class: 'btn icon', title: '刷新', onclick: () => runSearch() }, icon('refresh', 14)));
      }
      head.appendChild(el('button', { class: 'btn sm soft', title: '新建 / 导入原版贴图 / 打包 zip', onclick: () => O.openPackStudio && O.openPackStudio() }, icon('package', 13), el('span', { text: '自制资源包' })));
      head.appendChild(el('button', { class: 'btn sm', title: '打开下载目录', onclick: () => api.invoke('sys:openPath', O.state.config.download.dir || O.state.config.gameDir) }, icon('folder', 13), el('span', { text: '下载目录' })));
      wrap.appendChild(head);

      const body = el('div', { class: 'dl-body flex1' });
      const listCol = el('div', { class: 'card', style: { minHeight: '0' } });
      const detailCol = el('div', { class: 'card detail', style: { minHeight: '0' } });
      body.appendChild(listCol);
      body.appendChild(detailCol);
      wrap.appendChild(body);
      root.appendChild(wrap);

      if (state.type === 'game') renderGame(listCol, detailCol);
      else renderResults(listCol, detailCol);
      return () => { clearTimeout(searchTimer); };
    }
  };

  O.openDownloadTab = (type) => {
    state.type = type;
    state.detail = null;
    state.results = null;
    state.offset = 0;
    state.loading = false;
    O.refresh();
  };

  // 每页 100 条（Modrinth 上限）；首屏拉 2 页、加载更多一次拉 3 页，让「数量」真正变多
  const PAGE_SIZE = 100;
  const INITIAL_PAGES = 1;
  const MORE_PAGES = 3;

  async function fetchPages(baseOffset, pages) {
    const type = TYPES.find((t) => t.id === state.type).modrinth;
    const jobs = [];
    for (let i = 0; i < pages; i++) {
      if (state.source !== 'curseforge') {
        jobs.push({
          source: 'modrinth',
          promise: api.invoke('download:search', {
            query: state.query,
            type,
            gameVersion: state.gameVersion,
            loader: state.loader,
            sort: state.sort,
            category: state.category || '',
            limit: PAGE_SIZE,
            offset: baseOffset + i * PAGE_SIZE
          })
        });
      }
      if (i === 0 && state.source !== 'modrinth' && CF_CLASS[state.type]) {
        jobs.push({
          source: 'curseforge',
          promise: api.invoke('cf:search', {
            query: state.query,
            classId: CF_CLASS[state.type],
            gameVersion: state.query ? state.gameVersion : '',
            loader: state.loader,
            sort: state.sort,
            limit: 20,
            offset: baseOffset
          })
        });
      }
    }
    const results = await Promise.all(jobs.map((j) => j.promise));
    const hits = [];
    let total = 0;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      const source = jobs[i].source;
      const d = (r && r.v) || r || {};
      total += (state.source === 'all') ? (d.total || 0) : Math.max(total, d.total || 0);
      for (const h of d.hits || []) {
        const key = source + ':' + h.id;
        if (!hits.some((x) => x._key === key)) hits.push({ ...h, source, _key: key });
      }
    }
    if (state.source === 'all') hits.sort((a, b) => (b.downloads || 0) - (a.downloads || 0));
    return { hits, total, limit: PAGE_SIZE };
  }

  async function runSearch(append = false) {
    if (state.type === 'game') return;
    if (append && (state.loadingMore || state.loading)) return; // 已经在加载，避免重复追加
    // 请求序号：慢的旧请求返回后直接丢弃，避免覆盖新的筛选结果（例如切版本后回到旧数据）
    const seq = (state.searchSeq = (state.searchSeq || 0) + 1);
    state.loading = !append;
    state.loadingMore = append;
    const offset = append && state.results ? state.results.hits.length : 0;
    if (!append) {
      const holder = document.querySelector('.dl-body .card');
      if (holder) renderLoading(holder);
    } else {
      const b = document.getElementById('dl-more');
      if (b) { b.textContent = '加载中…'; b.disabled = 'disabled'; }
    }
    try {
      const prevHits = append && state.results ? state.results.hits.slice() : [];
      const res = await fetchPages(offset, append ? MORE_PAGES : INITIAL_PAGES);
      if (seq !== state.searchSeq) return; // 已有更新的搜索，丢弃本次结果
      if (append && state.results) {
        state.results = { ...res, hits: [...prevHits, ...res.hits] };
      } else {
        state.results = res;
      }
      state.offset = state.results.hits.length;

      // 追加模式：只往列表里补新卡片，保持滚动位置（避免「滑到底闪回顶部」）
      if (append) {
        const grid = document.getElementById('dl-grid');
        if (grid) {
          for (const hit of res.hits) grid.appendChild(makeCard(hit));
          scheduleTranslate();
          const countEl = document.getElementById('dl-count');
          if (countEl) countEl.textContent = `共 ${fmtNum(state.results.total)} 个结果`;
          const moreBtn = document.getElementById('dl-more');
          const moreWrap = document.getElementById('dl-more-wrap');
          if (moreBtn && moreWrap) {
            const loaded = state.results.hits.length;
            if (loaded >= state.results.total) {
              moreWrap.remove();
            } else {
              moreBtn.textContent = `加载更多（已显示 ${loaded} / ${fmtNum(state.results.total)}）`;
              moreBtn.disabled = null;
              armAutoLoad(moreWrap);
            }
          }
          state.loading = false;
          state.loadingMore = false;
          state.inPlaceDone = true;
          return;
        }
      }
    } catch (err) {
      if (seq !== state.searchSeq) return;
      if (!append) state.results = { hits: [], total: 0, error: err.message };
      else ui.toast('加载更多失败：' + err.message, 'error');
    } finally {
      state.loading = false;
      if (state.inPlaceDone) state.inPlaceDone = false; // 增量追加过就不重建页面（保住滚动位置）
      else if (seq === state.searchSeq) {
        // 只重画结果，不重建整页；保住搜索框焦点和滚动位置
        if (!repaintResults()) O.refresh();
      }
    }
  }

  function repaintResults() {
    if (state.type === 'game') return false;
    const body = document.querySelector('.dl-body');
    if (!body) return false;
    const cards = [...body.children].filter((n) => n.classList && n.classList.contains('card'));
    const list = cards.find((n) => !n.classList.contains('detail'));
    const detail = cards.find((n) => n.classList.contains('detail'));
    if (!list || !detail) return false;
    renderResults(list, detail);
    return true;
  }

  function renderLoading(holder) {
    holder.innerHTML = '';
    const head = el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, el('span', { class: 'dot' }), '加载中…'));
    holder.appendChild(head);
    const body = el('div', { class: 'card-body' });
    const grid = el('div', { class: 'dl-grid' });
    for (let i = 0; i < 6; i++) grid.appendChild(el('div', { class: 'skeleton', style: { height: '66px' } }));
    body.appendChild(grid);
    holder.appendChild(body);
  }

  let translateTimer = null;
  function scheduleTranslate() {
    clearTimeout(translateTimer);
    translateTimer = setTimeout(translateCards, 120);
  }
  async function translateCards() {
    const cards = [...document.querySelectorAll('.dl-card')].filter((c) => c.__descEn && !c.__translated);
    const texts = [...new Set(cards.map((c) => c.__descEn).filter(Boolean))];
    if (!texts.length) return;
    try {
      const r = await api.invoke('translate:texts', { texts });
      const map = (r && r.v) || r || {};
      for (const c of cards) {
        const zh = map[c.__descEn];
        const out = zh && zh !== c.__descEn ? zh : (c.__fallback || '暂无中文简介');
        c.__desc.textContent = out;
        descZhCache.set(c.__descEn, out);
        c.__translated = true;
      }
    } catch (_) {
      for (const c of cards) { c.__desc.textContent = c.__fallback || '暂无中文简介'; c.__translated = true; }
    }
  }

  function fallbackDesc(hit) {
    const cats = (hit.categories || []).map(catLabel).filter((x) => x && !/[A-Za-z]/.test(String(x))).slice(0, 3);
    const loaders = (hit.categories || []).map((x) => String(x).toLowerCase()).filter((x) => ['fabric', 'forge', 'neoforge', 'quilt'].includes(x));
    const typeInfo = TYPES.find((x) => x.id === state.type);
    const parts = [];
    if (cats.length) parts.push('分类：' + cats.join(' / '));
    parts.push(typeInfo ? typeInfo.label : '资源');
    if (loaders.length) parts.push('支持 ' + loaders.join(' / '));
    return parts.join(' · ');
  }

  function makeCard(hit) {
    const card = el('div', { class: 'dl-card' + (state.detail && state.detail.id === hit.id ? ' active' : ''), 'data-id': hit.id });
    card.appendChild(hit.icon ? el('img', { class: 'dl-icon', src: hit.icon, loading: 'lazy', decoding: 'async' }) : el('div', { class: 'dl-icon', style: { display: 'grid', placeItems: 'center' } }, icon('cube', 16)));
    const rawDesc = String(hit.description || '');
    const descIsCn = /[\u4e00-\u9fff]/.test(rawDesc);
    const fallback = fallbackDesc(hit);
    const descEl = el('div', { class: 'dl-desc', text: descIsCn ? rawDesc : (descZhCache.get(rawDesc) || fallback) });
    card.__hit = hit;
    card.__desc = descEl;
    card.__descEn = descIsCn || descZhCache.has(rawDesc) ? '' : rawDesc;
    card.__fallback = fallback;
    card.appendChild(el('div', { class: 'dl-main' },
      el('div', { class: 'dl-title' }, el('span', { text: hit.title }), hit.source === 'curseforge' ? el('span', { class: 'chip accent', style: { marginLeft: '6px' }, text: 'CF' }) : null),
      descEl,
      el('div', { class: 'dl-meta' },
        el('span', { text: hit.author || '未知作者' }),
        el('span', { text: '·' }),
        el('span', { text: hit.updated ? fmtAgo(Date.parse(hit.updated)) : '未知更新' })
      ),
      el('div', { class: 'dl-meta' },
        icon('download', 10), el('span', { text: fmtNum(hit.downloads) }),
        el('span', { text: '·' }),
        el('span', { text: (hit.categories || []).slice(0, 2).map(catLabel).join(' / ') || '综合' })
      )
    ));
    card.addEventListener('click', () => openDetail(hit));
    return card;
  }

  function armAutoLoad(moreWrap) {
    if (!('IntersectionObserver' in window)) return;
    if (!state.autoLoads) state.autoLoads = 0;
    if (state.autoLoads >= 50) return;
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      if (state.loadingMore || state.loading) return;
      state.autoLoads++;
      runSearch(true);
    }, { rootMargin: '240px' });
    io.observe(moreWrap);
  }

  function renderResults(listCol, detailCol) {
    listCol.innerHTML = '';
    const typeInfo = TYPES.find((t) => t.id === state.type) || {};
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon(typeInfo.icon || 'package', 13), el('span', { text: typeInfo.label }),
        state.type === 'mod' ? el('span', { class: 'chip accent', text: 'Modrinth + CurseForge' }) : null),
      el('div', { class: 'spacer' }),
      // 不限版本：把版本筛选放开，模组总量会大很多
      el('button', {
        class: 'btn sm ' + (state.gameVersion ? 'soft' : 'primary'),
        title: '放开 MC 版本筛选，可看到全部版本的模组',
        text: state.gameVersion ? '不限版本（更多）' : '当前：不限版本',
        onclick: () => {
          state.gameVersion = state.gameVersion ? '' : currentMcVersion();
          state.results = null;
          state.offset = 0;
          runSearch(false);
        }
      }),
      el('span', { class: 'tiny faint', id: 'dl-count', text: state.results ? `共 ${fmtNum(state.results.total)} 个结果` : '' })
    );
    listCol.appendChild(head);
    const body = el('div', { class: 'card-body', style: { padding: '10px' } });

    if (state.loading) {
      const grid = el('div', { class: 'dl-grid' });
      for (let i = 0; i < 6; i++) grid.appendChild(el('div', { class: 'skeleton', style: { height: '66px' } }));
      body.appendChild(grid);
    } else if (!state.results) {
      runSearch();
      const grid = el('div', { class: 'dl-grid' });
      for (let i = 0; i < 6; i++) grid.appendChild(el('div', { class: 'skeleton', style: { height: '66px' } }));
      body.appendChild(grid);
    } else if (!state.results.hits.length) {
      const empty = ui.empty(
        state.results.error ? '搜索失败：' + state.results.error : '没有找到结果',
        'alert',
        state.results.error ? '检查网络后重试，或先放宽筛选条件' : '试试更换关键词或放宽版本筛选'
      );
      body.appendChild(empty);
      const actions = el('div', { class: 'row', style: { justifyContent: 'center', gap: '6px', padding: '4px 0 10px' } });
      if (state.results.error) {
        actions.appendChild(el('button', { class: 'btn sm primary', text: '重试', onclick: () => runSearch() }));
      } else {
        actions.appendChild(el('button', {
          class: 'btn sm soft', text: '清空筛选',
          onclick: () => {
            state.query = '';
            state.gameVersion = '';
            state.loader = '';
            state.category = '';
            state.results = null;
            O.refresh();
          }
        }));
      }
      body.appendChild(actions);
    } else {
      const grid = el('div', { class: 'dl-grid', id: 'dl-grid' });
      for (const hit of state.results.hits) grid.appendChild(makeCard(hit));
      scheduleTranslate();
      body.appendChild(grid);
      const loaded = state.results.hits.length;
      if (loaded < state.results.total) {
        const moreWrap = el('div', { class: 'row', id: 'dl-more-wrap', style: { justifyContent: 'center', padding: '12px 0 4px' } },
          el('div', { class: 'tiny faint', text: state.loadingMore ? '加载中…' : '继续下滑自动加载（已显示 ' + loaded + ' / ' + fmtNum(state.results.total) + '）' })
        );
        body.appendChild(moreWrap);
        armAutoLoad(moreWrap);
      }
    }
    listCol.appendChild(body);
    renderDetail(detailCol);
  }

  function paintDetail() {
    const detailCol = document.querySelector('.dl-body .card.detail');
    if (detailCol) { detailCol.innerHTML = ''; renderDetail(detailCol); }
    const activeId = state.detail && state.detail.id;
    document.querySelectorAll('#view .dl-card').forEach((c) => c.classList.toggle('active', c.dataset.id === activeId));
  }


  async function openCfDetail(hit) {
    state.detail = hit;
    state.cfFiles = null;
    state.cfProject = null;
    state.cfKind = state.type === 'modpack' ? 'modpack' : state.type === 'resourcepack' ? 'resourcepack' : state.type === 'shader' ? 'shader' : state.type === 'datapack' ? 'datapack' : 'mod';
    paintDetail();
    try {
      const [pr, fr] = await Promise.all([
        api.invoke('cf:project', { id: hit.id }).catch(() => null),
        api.invoke('cf:files', {
          id: hit.id,
          gameVersion: state.gameVersion || currentMcVersion(),
          loader: state.loader || '',
          limit: 20
        })
      ]);
      const proj = (pr && pr.v && pr.v.data) || (pr && pr.data) || (pr && pr.v) || pr || null;
      if (proj) {
        state.cfProject = proj;
        state.detail = {
          ...hit,
          ...proj,
          title: proj.name || hit.title,
          description: proj.summary || hit.description,
          downloads: proj.downloadCount || hit.downloads,
          icon: (proj.logo && (proj.logo.thumbnailUrl || proj.logo.url)) || hit.icon
        };
      }
      let files = (fr && fr.v && (fr.v.files || fr.v)) || (fr && (fr.files || fr)) || [];
      if (!files.length) {
        const all = await api.invoke('cf:files', { id: hit.id, gameVersion: '', loader: '', limit: 20 }).catch(() => null);
        files = (all && all.v && (all.v.files || all.v)) || (all && (all.files || all)) || [];
        state.cfFallback = true;
      }
      state.cfFiles = files;
      paintDetail();
    } catch (err) {
      state.cfFiles = [];
      state.cfError = err.message;
      paintDetail();
    }
  }

  async function openDetail(hit) {
    if (hit.source === 'curseforge') return openCfDetail(hit);
    state.detail = hit;
    state.detailVersions = null;
    paintDetail();
    try {
      const [project, versions] = await Promise.all([
        api.invoke('download:project', { id: hit.id }),
        api.invoke('download:versions', { id: hit.id, gameVersion: state.gameVersion, loader: state.loader })
      ]);
      state.detail = project;
      state.detailVersions = versions.versions || [];
      paintDetail();
    } catch (err) {
      ui.toast('读取项目详情失败：' + err.message, 'error');
    }
  }

  function detailHero(shot, icon) {
    if (shot) return el('div', { class: 'detail-hero' }, el('img', { src: shot, alt: '' }));
    if (icon) return el('div', { class: 'detail-hero hero-fallback' },
      el('div', { class: 'hero-blur', style: { backgroundImage: 'url("' + icon + '")' } }),
      el('img', { class: 'hero-logo', src: icon, alt: '' })
    );
    return el('div', { class: 'detail-hero hero-fallback' });
  }

  function detailLinks(source, title, slug, kind, siteUrl) {
    const pathMap = {
      mod: { modrinth: 'mod', curseforge: 'mc-mods' },
      modpack: { modrinth: 'modpack', curseforge: 'modpacks' },
      shader: { modrinth: 'shader', curseforge: 'shaders' },
      resourcepack: { modrinth: 'resourcepack', curseforge: 'texture-packs' },
      datapack: { modrinth: 'datapack', curseforge: 'data-packs' }
    };
    const k = pathMap[kind] || pathMap.mod;
    const site = siteUrl || (source === 'curseforge'
      ? 'https://www.curseforge.com/minecraft/' + k.curseforge + '/' + encodeURIComponent(slug || '')
      : 'https://modrinth.com/' + k.modrinth + '/' + encodeURIComponent(slug || ''));
    const mcmod = 'https://search.mcmod.cn/s?key=' + encodeURIComponent(title || '');
    return el('div', { class: 'row', style: { gap: '6px', marginBottom: '8px', flexWrap: 'wrap' } },
      el('button', { class: 'btn sm primary', text: source === 'curseforge' ? '转到 CurseForge' : '转到 Modrinth', onclick: () => api.invoke('sys:openExternal', site) }),
      el('button', { class: 'btn sm', text: '转到 MC 百科', onclick: () => api.invoke('sys:openExternal', mcmod) }),
      el('button', { class: 'btn sm ghost', text: '复制名称', onclick: () => { ui.copy(title || ''); ui.toast('名称已复制', 'ok'); } })
    );
  }

  function renderCfDetailPanel(detailCol) {
    const d = state.detail || {};
    const files = state.cfFiles || [];
    const kind = state.cfKind || 'mod';
    const kindLabel = kind === 'modpack' ? '整合包' : kind === 'shader' ? '光影' : kind === 'resourcepack' ? '资源包' : kind === 'datapack' ? '数据包' : '模组';
    const proj = state.cfProject || {};
    const shots = proj.screenshots || [];
    const heroUrl = shots[0] && (shots[0].url || shots[0].thumbnailUrl);

    if (heroUrl || d.icon) detailCol.appendChild(detailHero(heroUrl, heroUrl ? '' : d.icon));

    const cats = (d.categories || []).map(catLabel).filter((x) => x && !/[A-Za-z]/.test(String(x))).slice(0, 4);
    const headEl = el('div', { class: 'detail-head' },
      d.icon ? el('img', { src: d.icon, style: { width: '48px', height: '48px', borderRadius: '10px' } }) : null,
      el('div', { style: { flex: '1', minWidth: '0' } },
        el('div', { style: { fontSize: '14px', fontWeight: '650' }, text: d.title || '' }),
        el('div', { class: 'tiny faint', text: cats.length ? cats.join(' · ') : kindLabel }),
        el('div', { class: 'row', style: { marginTop: '4px', gap: '6px', flexWrap: 'wrap' } },
          el('span', { class: 'chip', text: fmtNum(d.downloads || 0) + ' 下载' }),
          el('span', { class: 'chip', text: kindLabel }),
          el('span', { class: 'chip', text: 'CurseForge' })
        )
      )
    );
    detailCol.appendChild(headEl);

    const body = el('div', { class: 'detail-body' });
    const rawDesc = String(d.description || '');
    const dCn = /[\u4e00-\u9fff]/.test(rawDesc);
    const dFallback = fallbackDesc(d);
    const dEl = el('div', { class: 'detail-sub', text: dCn ? rawDesc : (descZhCache.get(rawDesc) || dFallback) });
    body.appendChild(dEl);
    if (!dCn && !descZhCache.has(rawDesc)) {
      api.invoke('translate:texts', { texts: [rawDesc] }).then((r) => {
        const mp = (r && r.v) || r || {};
        const out = mp[rawDesc] && mp[rawDesc] !== rawDesc ? mp[rawDesc] : dFallback;
        descZhCache.set(rawDesc, out);
        dEl.textContent = out;
      }).catch(() => { dEl.textContent = dFallback; });
    }

    body.appendChild(detailLinks('curseforge', d.title, d.slug || (d.id ? String(d.id) : ''), kind, (proj.links && proj.links.websiteUrl) || ''));

    async function install(file) {
      if (!file) return;
      try {
        const res = await api.invoke('cf:install', { modId: d.id, fileId: file.id, targetVersion: O.state.config.selectedVersion, kind });
        const out = (res && res.v) || res || {};
        ui.toast('已完成：' + (out.file || file.fileName), 'ok', 6000);
      } catch (err) { ui.toast(err.message, 'error', 7000); }
    }

    const latest = files[0];
    body.appendChild(el('div', { class: 'install-target' },
      el('div', { class: 'install-target-title', text: kind === 'modpack' ? '安装整合包' : '安装到版本' }),
      el('button', {
        class: 'btn primary sm', text: latest ? (kind === 'modpack' ? '安装整合包' : '安装到该版本') : '没有可用文件',
        disabled: latest ? null : 'disabled',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true; btn.textContent = kind === 'modpack' ? '导入中…' : '安装中…';
          await install(latest);
          btn.disabled = false; btn.textContent = kind === 'modpack' ? '安装整合包' : '安装到该版本';
        }
      }),
      el('span', { class: 'tiny faint', style: { flex: '1', minWidth: '110px' }, text: state.cfFallback ? '当前版本没有匹配文件，已显示全部版本' : '' })
    ));

    if (files.length) {
      body.appendChild(el('div', { class: 'section-title', text: '可用版本' }));
      const box = el('div', { class: 'scroll', style: { maxHeight: '220px' } });
      for (const f of files.slice(0, 25)) {
        const gv = (f.gameVersions || []).filter((x) => !['Client', 'Server'].includes(x));
        const mc = gv.find((x) => /^\d+\.\d+/.test(x)) || '';
        const loader = gv.map((x) => String(x).toLowerCase()).find((x) => ['fabric', 'forge', 'neoforge', 'quilt'].includes(x)) || '';
        box.appendChild(el('div', { class: 'pack-version' },
          el('div', { style: { flex: '1', minWidth: '0' } },
            el('div', { style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: f.name || f.fileName }),
            el('div', { class: 'tiny faint', text: [mc, loader, (f.gameVersions || []).includes('Server') ? '服务端' : ''].filter(Boolean).join(' · ') })
          ),
          el('button', { class: 'btn sm', text: '安装', onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true; btn.textContent = '安装中…';
            await install(f);
            btn.disabled = false; btn.textContent = '安装';
          } })
        ));
      }
      body.appendChild(box);
    } else {
      body.appendChild(el('div', { class: 'tiny faint', text: state.cfError ? '读取失败：' + state.cfError : '正在读取文件…' }));
    }
    detailCol.appendChild(body);
  }

  function renderDetail(detailCol) {
    detailCol.innerHTML = '';
    if (state.detail && state.detail.source === 'curseforge') { renderCfDetailPanel(detailCol); return; }
    if (!state.detail) {
      detailCol.appendChild(el('div', { class: 'flex1', style: { display: 'grid', placeItems: 'center' } },
        ui.empty('选择一个项目查看详情', 'eye', '点击左侧卡片')));
      return;
    }
    const d = state.detail;
    const heroShot = d.gallery && d.gallery[0];
    if (heroShot || d.icon) detailCol.appendChild(detailHero(heroShot, heroShot ? '' : d.icon));

    const headEl = el('div', { class: 'detail-head' });
    if (d.icon) headEl.appendChild(el('img', { src: d.icon, style: { width: '48px', height: '48px', borderRadius: '10px' } }));
    headEl.appendChild(el('div', { style: { flex: '1', minWidth: '0' } },
      el('div', { style: { fontSize: '14px', fontWeight: '650' }, text: d.title }),
      el('div', { class: 'tiny faint', text: (d.categories || []).slice(0, 4).map(catLabel).join(' · ') }),
      el('div', { class: 'row', style: { marginTop: '4px', gap: '6px' } },
        el('span', { class: 'chip', text: fmtNum(d.downloads) + ' 下载' }),
        el('span', { class: 'chip', text: fmtNum(d.follows) + ' 收藏' }),
        d.license ? el('span', { class: 'chip', text: d.license }) : null
      )
    ));
    detailCol.appendChild(headEl);

    const body = el('div', { class: 'detail-body' });
    const dRaw = String(d.description || '');
    const dCn = /[\u4e00-\u9fff]/.test(dRaw);
    const dFallback = fallbackDesc(d);
    const dEl = el('div', { style: { marginBottom: '8px' }, text: dCn ? dRaw : (descZhCache.get(dRaw) || dFallback) });
    body.appendChild(dEl);
    if (!dCn && !descZhCache.has(dRaw)) {
      api.invoke('translate:texts', { texts: [dRaw] }).then((r) => {
        const mp = (r && r.v) || r || {};
        const out = mp[dRaw] && mp[dRaw] !== dRaw ? mp[dRaw] : dFallback;
        descZhCache.set(dRaw, out);
        dEl.textContent = out;
      }).catch(() => { dEl.textContent = dFallback; });
    }
    body.appendChild(detailLinks('modrinth', d.title, d.slug || '', state.type, d.source || ''));

    const kind = state.type;
    const canInstall = ['mod', 'shader', 'resourcepack', 'datapack', 'modpack'].includes(kind);
    if (canInstall) {
      const target = targetInstallVersion();
      const versions = O.state.versions || [];
      const targetSelect = el('select', {
        class: 'select', style: { flex: '1', minWidth: '0' }, title: '安装到哪个启动器版本',
        onchange: (e) => { state.installTarget = e.target.value; renderDetail(detailCol); }
      }, ...versions.map((v) => el('option', {
        value: v.id,
        text: v.id + (v.mcVersion && v.mcVersion !== v.id ? ' · ' + v.mcVersion : ''),
        selected: v.id === target ? 'selected' : null
      })));
      if (!versions.length) targetSelect.appendChild(el('option', { value: '', text: '还没有安装版本' }));
      body.appendChild(el('div', { class: 'install-target' },
        el('div', { class: 'install-target-title', text: kind === 'modpack' ? '安装整合包' : '安装到版本' }),
        kind === 'modpack' ? null : targetSelect,
        el('button', {
          class: 'btn primary sm', text: kind === 'modpack' ? '安装整合包' : '安装到该版本',
          disabled: kind !== 'modpack' && !target ? 'disabled' : null,
          onclick: (e) => installAuto(e.currentTarget, kind)
        }),
        el('span', { class: 'tiny faint', style: { flex: '1', minWidth: '110px' }, text: kind === 'modpack' ? '' : (target ? '会同时检查前置' : '请先在启动页选择版本') })
      ));
    }

    // 前置模组（必装依赖）预览
    if (canInstall && kind !== 'modpack') {
      const depBox = el('div', { class: 'col', style: { gap: '4px', marginBottom: '10px' } });
      depBox.appendChild(el('div', { class: 'tiny faint', text: '正在读取前置模组…' }));
      const depTimer = setTimeout(() => { if (depBox.textContent.includes('正在读取')) depBox.innerHTML = ''; depBox.appendChild(el('div', { class: 'tiny faint', text: '前置信息读取超时，可点安装时自动装前置' })); }, 7000);
      body.appendChild(depBox);
      const target = targetInstallVersion();
      const sel = (O.state.versions || []).find((v) => v.id === target);
      const mc = state.gameVersion || (sel && sel.mcVersion) || '';
      const loader = state.loader || (sel && sel.loader && sel.loader !== 'vanilla' ? sel.loader : '');
      api.invoke('download:deps', { projectId: d.id, gameVersion: mc, loader, targetVersion: target, kind }).then((res) => {
        clearTimeout(depTimer);
        depBox.innerHTML = '';
        const deps = (res && res.deps) || [];
        if (!deps.length) {
          depBox.appendChild(el('div', { class: 'tiny faint', text: (res && res.source === 'none') ? 'Modrinth 没有标注必装前置（安装时会自动尝试补前置）' : '没有必装前置 🎉' }));
          return;
        }
        depBox.appendChild(el('div', { class: 'section-title', style: { marginTop: '0' }, text: '前置模组（' + deps.length + '）' }));
        const optional = (res && res.optional) || [];
        const missing = deps.filter((x) => !x.installed && x.projectId);
        for (const dep of deps) {
          depBox.appendChild(el('div', { class: 'row', style: { gap: '6px', padding: '3px 0' } },
            dep.icon ? el('img', { src: dep.icon, alt: '', loading: 'lazy', decoding: 'async', style: { width: '20px', height: '20px', borderRadius: '5px' } }) : null,
            el('span', { class: 'tiny', style: { flex: '1', minWidth: '0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: dep.title || dep.projectId, title: dep.title || dep.projectId }),
            el('span', { class: 'tiny ' + (dep.installed ? 'faint' : ''), style: dep.installed ? {} : { color: 'var(--danger, #e26060)' }, text: dep.installed ? '已安装' : '缺失' })
          ));
        }
        if (optional.length) {
          depBox.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '4px' }, text: '可选前置（装了体验更完整）：' }));
          for (const dep of optional) {
            depBox.appendChild(el('div', { class: 'row', style: { gap: '6px', padding: '2px 0' } },
              dep.icon ? el('img', { src: dep.icon, alt: '', loading: 'lazy', decoding: 'async', style: { width: '18px', height: '18px', borderRadius: '5px' } }) : null,
              el('span', { class: 'tiny faint', style: { flex: '1', minWidth: '0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: dep.title || dep.projectId }),
              dep.installed ? el('span', { class: 'tiny faint', text: '已安装' }) : el('button', { class: 'btn sm ghost', text: '安装', onclick: async () => {
                try {
                  await api.invoke('download:install', { projectId: dep.projectId, kind: 'mod', targetVersion: target, gameVersion: mc, loader });
                  ui.toast('已安装可选前置：' + (dep.title || dep.projectId), 'ok');
                } catch (err) { ui.toast(err.message, 'error', 6000); }
              } })
            ));
          }
        }
        if (missing.length) {
          depBox.appendChild(el('button', { class: 'btn sm soft', text: '安装缺失前置（' + missing.length + '）', onclick: async (e) => {
            const btn = e.currentTarget;
            await ui.busy(btn, async () => {
              let ok = 0, fail = 0;
              for (const dep of missing) {
                try {
                  await api.invoke('download:install', { projectId: dep.projectId, versionId: dep.versionId || undefined, kind: 'mod', targetVersion: target, gameVersion: mc, loader });
                  ok++;
                } catch (_) { fail++; }
              }
              ui.toast('前置安装：成功 ' + ok + (fail ? '，失败 ' + fail : ''), fail ? 'warn' : 'ok', 6000);
              if (state.detail) renderDetail(document.querySelector('.dl-body .detail') || document.querySelector('#view .card.detail'));
            });
          } }));
        }
      }).catch(() => { depBox.innerHTML = ''; });
    }

    if (state.detailVersions && state.detailVersions.length) {
      body.appendChild(el('div', { class: 'section-title', text: '可用版本' }));
      const box = el('div', { class: 'scroll', style: { maxHeight: '220px' } });
      for (const v of state.detailVersions.slice(0, 25)) {
        const row = el('div', { class: 'pack-version' },
          el('div', { style: { flex: '1', minWidth: '0' } },
            el('div', { style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: v.name || v.number }),
            el('div', { class: 'tiny faint', text: `${v.number} · ${(v.gameVersions || []).slice(0, 3).join(', ')} · ${(v.loaders || []).join(', ')}` })
          ),
          el('button', { class: 'btn sm', text: '安装', onclick: (e) => installSpecific(e.currentTarget, kind, v.id) })
        );
        box.appendChild(row);
      }
      body.appendChild(box);
    } else if (canInstall) {
      body.appendChild(el('div', { class: 'tiny faint', text: '正在读取可用版本…' }));
    }
    detailCol.appendChild(body);
  }

  async function installAuto(btn, kind) {
    if (!state.detail) return;
    const target = targetInstallVersion();
    if (!target && kind !== 'modpack') return ui.toast('请先在启动页选择一个版本', 'warn');
    ui.busy(btn, async () => {
      try {
        if (kind === 'modpack') {
          const res = await api.invoke('download:pack', { projectId: state.detail.id });
          ui.toast(`整合包「${res.title}」安装完成，已切换为当前版本`, 'ok', 6000);
          await O.reloadVersions();
        } else {
          await api.invoke('download:install', { projectId: state.detail.id, kind, targetVersion: target });
          ui.toast('安装完成', 'ok');
        }
      } catch (err) { ui.toast(err.message, 'error', 7000); }
    });
  }

  async function installSpecific(btn, kind, versionId) {
    const target = targetInstallVersion();
    if (!target && kind !== 'modpack') return ui.toast('请先在启动页选择一个版本', 'warn');
    ui.busy(btn, async () => {
      try {
        if (kind === 'modpack') {
          const res = await api.invoke('download:pack', { projectId: state.detail.id, versionId });
          ui.toast(`整合包「${res.title}」安装完成`, 'ok', 6000);
          await O.reloadVersions();
        } else {
          await api.invoke('download:install', { projectId: state.detail.id, versionId, kind, targetVersion: target });
          ui.toast('安装完成', 'ok');
        }
      } catch (err) { ui.toast(err.message, 'error', 7000); }
    });
  }

  /* ---------------- 游戏本体 ---------------- */
  function renderGame(listCol, detailCol) {
    listCol.innerHTML = '';
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('download', 13), el('span', { text: '游戏本体' })),
      el('div', { class: 'spacer' }),
      ui.segmented([{ label: '正式版', value: 'release' }, { label: '快照', value: 'snapshot' }], state.gameType, (v) => { state.gameType = v; state.gameList = null; O.refresh(); }),
      el('button', { class: 'btn ghost icon', title: '刷新', onclick: () => { state.gameList = null; O.refresh(); } }, icon('refresh', 13))
    );
    listCol.appendChild(head);
    const body = el('div', { class: 'card-body', style: { padding: '10px' } });

    if (!state.gameList) {
      body.appendChild(el('div', { class: 'col' },
        el('div', { class: 'skeleton', style: { height: '36px' } }),
        el('div', { class: 'skeleton', style: { height: '36px' } }),
        el('div', { class: 'skeleton', style: { height: '36px' } })));
      api.invoke('versions:installable', { type: state.gameType, limit: 60 }).then((res) => {
        state.gameList = res;
        if (O.page === 'download') O.refresh();
      }).catch((err) => {
        state.gameList = { versions: [], error: err.message };
        O.refresh();
      });
    } else if (state.gameList.error) {
      body.appendChild(ui.empty('读取版本列表失败：' + state.gameList.error, 'alert'));
    } else {
      body.appendChild(el('div', { class: 'tiny faint', style: { margin: '2px 2px 6px' }, text: state.gameType === 'release' ? '正式版' : '快照' }));
      const list = el('div', { class: 'version-list' });
      for (const v of state.gameList.versions) {
        const picked = v.id === state.gamePick;
        const row = el('div', { class: 'version-item' + (picked ? ' active' : ''), style: { cursor: 'pointer' } });
        const iconSrc = v.type === 'snapshot' ? '../assets/version-command.png' : '../assets/version-grass.png';
        row.appendChild(el('div', { class: 'ver-icon' }, el('img', { src: iconSrc, alt: '' })));
        row.appendChild(el('div', { class: 'ver-main' },
          el('div', { class: 'ver-title', text: v.id }),
          el('div', { class: 'ver-sub' },
            el('span', { class: 'chip ' + (v.type === 'release' ? 'accent' : ''), text: v.type === 'release' ? '正式版' : '快照' }),
            el('span', { class: 'faint', text: new Date(v.released).toLocaleDateString('zh-CN') })
          )
        ));
        row.appendChild(el('span', { class: 'chip ' + (picked ? 'ok' : ''), text: picked ? '当前目标' : '选择' }));
        row.addEventListener('click', () => {
          state.gamePick = v.id;
          O.refresh();
        });
        list.appendChild(row);
      }
      body.appendChild(list);
    }
    listCol.appendChild(body);

    // 右侧：安装游戏本体 / 模组加载器
    detailCol.innerHTML = '';
    const h2 = el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, icon('wrench', 13), el('span', { text: '安装游戏 / 加载器' })));
    detailCol.appendChild(h2);
    const dbody = el('div', { class: 'card-body' });

    const targetLine = el('div', { class: 'tiny', style: { color: 'var(--text)', fontWeight: '600' }, text: '' });
    const LOADER_META = [
      { label: '原版', value: 'vanilla', icon: '../assets/version-grass.png' },
      { label: 'Fabric', value: 'fabric', icon: '../assets/loader-fabric.png' },
      { label: 'Quilt', value: 'quilt', icon: '../assets/loader-quilt.svg' },
      { label: 'Forge', value: 'forge', icon: '../assets/loader-forge.png' },
      { label: 'NeoForge', value: 'neoforge', icon: '../assets/loader-neoforge.png' }
    ];
    const kindSeg = el('div', { class: 'segmented' });
    const currentLoaderKind = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'].includes(state.loaderKind) ? state.loaderKind : 'fabric';
    for (const meta of LOADER_META) {
      kindSeg.appendChild(el('button', {
        class: meta.value === currentLoaderKind ? 'active' : '',
        onclick: () => {
          state.loaderKind = meta.value;
          kindSeg.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
          kindSeg.querySelector('button[data-loader="' + meta.value + '"]')?.classList.add('active');
          loadLoaderVersions();
        },
        'data-loader': meta.value
      }, el('img', { class: 'loader-ico', src: meta.icon, alt: '' }), el('span', { text: meta.label })));
    }

    const loaderVersionLabel = el('div', { class: 'tiny faint', text: '加载器版本' });
    const loaderSelect = el('select', { class: 'select', style: { width: '100%' } });
    const statusLine = el('div', { class: 'tiny faint', text: '选择左侧版本后，在右侧选择原版或加载器' });
    const installBtn = el('button', { class: 'btn primary block', text: '安装加载器' });

    function targetMc() {
      return state.gamePick || '';
    }
    function activeKind() {
      return ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'].includes(state.loaderKind) ? state.loaderKind : 'fabric';
    }
    function installBtnLabel(kind) {
      return kind === 'vanilla' ? '安装原版' : '安装加载器';
    }

    async function loadLoaderVersions() {
      const kind = activeKind();
      const mc = targetMc();
      targetLine.textContent = mc ? '目标游戏版本：' + mc : '还未选择版本';
      loaderSelect.innerHTML = '';
      if (!mc) {
        loaderSelect.disabled = true;
        loaderVersionLabel.style.display = 'none';
        installBtn.textContent = installBtnLabel(kind);
        statusLine.textContent = '还未选择版本';
        return;
      }
      if (kind === 'vanilla') {
        loaderSelect.disabled = true;
        loaderVersionLabel.style.display = 'none';
        installBtn.textContent = '安装原版';
        statusLine.textContent = `将直接安装 Minecraft ${mc} 原版`;
        return;
      }
      loaderSelect.disabled = false;
      loaderVersionLabel.style.display = '';
      installBtn.textContent = '安装加载器';
      statusLine.textContent = '读取中…';
      try {
        const res = await api.invoke('versions:loaders', { kind, mcVersion: mc });
        const list = res.loaders || [];
        if (!list.length) { statusLine.textContent = `${kind} 没有 ${mc} 的可用版本`; return; }
        for (const l of list.slice(0, 50)) loaderSelect.appendChild(el('option', { value: l.version, text: `${l.version}${l.channel === 'recommended' ? ' · 推荐' : l.stable === false ? '' : ''}` }));
        statusLine.textContent = `共 ${list.length} 个 ${kind} 版本`;
      } catch (err) { statusLine.textContent = '读取失败：' + err.message; }
    }

    installBtn.addEventListener('click', async () => {
      const mc = targetMc();
      if (!mc) { ui.toast('先在左侧选择一个游戏版本', 'warn'); return; }
      const kind = activeKind();
      ui.busy(installBtn, async () => {
        try {
          const hasBase = (O.state.versions || []).some((v) => (v.mcVersion || mcVersionOf(v.id)) === mc);
          if (!hasBase) {
            statusLine.textContent = `安装 Minecraft ${mc} 原版…`;
            await api.invoke('versions:installGame', { mcVersion: mc, kind: 'vanilla' });
            await O.reloadVersions();
          }
          if (kind === 'vanilla') {
            ui.toast(`Minecraft ${mc} 原版安装完成`, 'ok');
          } else {
            statusLine.textContent = `安装 ${kind} 加载器…`;
            await api.invoke('versions:installGame', { mcVersion: mc, kind, loaderVersion: loaderSelect.value });
            ui.toast('加载器安装完成', 'ok');
          }
          await O.reloadVersions();
          state.gameList = null;
          O.refresh();
        } catch (err) { ui.toast(err.message, 'error', 8000); }
      });
    });

    dbody.appendChild(el('div', { class: 'col' },
      targetLine,
      el('div', { class: 'tiny faint', text: '安装类型' }), kindSeg,
      loaderVersionLabel, loaderSelect,
      statusLine,
      installBtn
    ));
    detailCol.appendChild(dbody);

    loadLoaderVersions();
  }


  // 首次进入时自动搜索
  const origRender = O.pages.download.render;
  O.pages.download.render = function (root) {
    const cleanup = origRender.call(this, root);
    if (state.type !== 'game' && state.results === null && !state.loading) runSearch();
    return cleanup;
  };
})();
