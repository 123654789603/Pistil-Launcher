/* 设置页：启动 / Java / 下载 / 联机 / 个性化 / 关于 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtBytes } = O.util;
  const ui = O.ui;
  const api = O.api;

  const SECTIONS = [
    { id: 'launch', label: '启动设置', icon: 'play' },
    { id: 'java', label: 'Java 运行时', icon: 'java' },
    { id: 'download', label: '下载设置', icon: 'download' },
    { id: 'netplay', label: '联机设置', icon: 'wifi' },
    { id: 'personal', label: '个性化', icon: 'palette' },
    { id: 'about', label: '关于与诊断', icon: 'shield' }
  ];

  let active = 'launch';
  let lastJavaAddedAt = 0;
  let customWalls = null;

  O.pages = O.pages || {};
  O.pages.settings = {
    render(root) {
      const wrap = el('div', { class: 'settings-wrap' });
      const nav = el('div', { class: 'card settings-nav' });
      for (const s of SECTIONS) {
        nav.appendChild(el('button', {
          class: s.id === active ? 'active' : '',
          onclick: () => { active = s.id; O.refresh(); }
        }, icon(s.icon, 14), el('span', { text: s.label })));
      }
      const content = el('div', { class: 'card' });
      const head = el('div', { class: 'card-head' },
        el('div', { class: 'card-title' }, icon((SECTIONS.find((s) => s.id === active) || {}).icon || 'settings', 13), el('span', { text: (SECTIONS.find((s) => s.id === active) || {}).label })));
      content.appendChild(head);
      const body = el('div', { class: 'card-body settings-content' });
      content.appendChild(body);
      wrap.appendChild(nav);
      wrap.appendChild(content);
      root.appendChild(wrap);

      const fn = {
        launch: renderLaunch,
        java: renderJava,
        download: renderDownload,
        netplay: renderNetplay,
        personal: renderPersonal,
        about: renderAbout
      }[active];
      if (fn) fn(body);
      return () => {};
    }
  };

  O.settingsTab = (id) => { active = id; if (O.page === 'settings') O.refresh(); };

  /* ---------- 通用 ---------- */
  function row(label, desc, ctl) {
    return el('div', { class: 'setting-row' },
      el('div', { class: 'setting-label' },
        el('div', { class: 't', text: label }),
        desc ? el('div', { class: 'd', text: desc }) : null),
      el('div', { class: 'setting-ctl' }, ctl));
  }

  function section(title) {
    return el('div', { class: 'section-title', text: title });
  }

  async function patch(p) { await O.setConfig(p); }

  /* ---------- 启动设置 ---------- */
  function renderLaunch(body) {
    const cfg = O.state.config;
    body.appendChild(section('通用'));
    body.appendChild(row('版本隔离', '模组 / 存档 / 配置按版本独立存放（推荐，整合包必须）', ui.switchEl(!!cfg.launch.isolation, (v) => patch({ launch: { isolation: v } }))));
    body.appendChild(row('全屏启动', '启动后直接进入全屏', ui.switchEl(!!cfg.launch.fullscreen, (v) => patch({ launch: { fullscreen: v } }))));
    body.appendChild(row('窗口分辨率', '窗口模式下的游戏分辨率', el('div', { class: 'row', style: { gap: '6px' } },
      el('input', { class: 'field', type: 'number', style: { width: '82px' }, value: String(cfg.launch.width), onchange: (e) => patch({ launch: { width: Number(e.target.value) || 1280 } }) }),
      el('span', { class: 'faint', text: '×' }),
      el('input', { class: 'field', type: 'number', style: { width: '82px' }, value: String(cfg.launch.height), onchange: (e) => patch({ launch: { height: Number(e.target.value) || 720 } }) })
    )));
    body.appendChild(row('启动后自动加入服务器', '留空则不自动加入；填 address:port', el('input', {
      class: 'field', style: { width: '230px' }, placeholder: '例如 mc.example.com:25565', value: cfg.launch.autoJoinServer || '',
      onchange: (e) => patch({ launch: { autoJoinServer: e.target.value.trim() } })
    })));

    body.appendChild(section('游戏目录'));
    body.appendChild(row('.minecraft 路径', '所有版本、存档、模组都放在这里', el('div', { class: 'row', style: { gap: '6px' } },
      el('span', { class: 'tiny mono faint', style: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: O.state.config.gameDir }),
      el('button', { class: 'btn sm', text: '更换', onclick: async () => {
        const res = await api.invoke('sys:pickFolder');
        if (!res.path) return;
        await patch({ gameDir: res.path });
        await O.reloadVersions();
        ui.toast('游戏目录已切换', 'ok');
        O.refresh();
      } }),
      el('button', { class: 'btn sm', text: '打开', onclick: () => api.invoke('sys:openPath', O.state.config.gameDir).catch((e) => ui.toast(e.message, 'error')) })
    )));

    body.appendChild(section('启动参数'));
    body.appendChild(row('全局 JVM 参数', '会追加到所有版本（版本设置可覆盖）', el('input', {
      class: 'field', style: { width: '300px' }, placeholder: '-XX:+UseG1GC', value: cfg.java.extraArgs || '',
      onchange: (e) => patch({ java: { extraArgs: e.target.value } })
    })));
    body.appendChild(row('启动动画', '启动游戏时播放进度动画', ui.switchEl(!!cfg.settings.launchAnimation, (v) => patch({ settings: { launchAnimation: v } }))));
  }

  /* ---------- Java ---------- */
  function renderJava(body) {
    const cfg = O.state.config;
    const status = O.state.java || { installed: [] };
    body.appendChild(section('Java 运行时'));
    body.appendChild(row('选择方式', '自动按 Minecraft 版本匹配，或强制指定一个 Java', ui.segmented([
      { label: '自动匹配', value: 'auto' }, { label: '手动指定', value: 'manual' }
    ], cfg.java.mode || 'auto', (v) => { patch({ java: { mode: v } }); setTimeout(() => O.refresh(), 80); })));

    if ((cfg.java.mode || 'auto') === 'manual') {
      body.appendChild(row('Java 路径', '指向 javaw.exe', el('div', { class: 'row', style: { gap: '6px' } },
        el('span', { class: 'tiny mono faint', style: { maxWidth: '330px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: cfg.java.path || '未选择', title: cfg.java.path || '' }),
        el('button', { class: 'btn sm', text: '浏览', onclick: async () => {
          const res = await api.invoke('java:browse');
          if (res.path) { ui.toast(`已选择 Java ${res.info.version}`, 'ok'); await O.reloadJava(); O.refresh(); }
        } })
      )));
    }

    const list = el('div', { class: 'col', style: { gap: '4px', marginTop: '4px' } });
    if (!(status.installed || []).length) list.appendChild(el('div', { class: 'tiny faint', text: '还没有检测到 Java，可在下方一键下载。' }));
    for (const j of status.installed || []) {
      list.appendChild(el('div', { class: 'pack-version' },
        el('div', { style: { flex: '1', minWidth: '0' } },
          el('div', { style: { fontSize: '12px' }, text: `Java ${j.version} · ${j.major}` }),
          el('div', { class: 'tiny faint', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: j.exe })
        ),
        j.source === 'launcher' ? el('span', { class: 'chip accent', text: '启动器下载' }) : el('span', { class: 'chip', text: '系统' }),
        el('button', { class: 'btn sm ghost', text: '设为手动', onclick: async () => {
          await patch({ java: { mode: 'manual', path: j.exe } });
          ui.toast('已指定该 Java', 'ok');
          await O.reloadJava();
          O.refresh();
        } }),
        j.source === 'launcher'
          ? el('button', { class: 'btn sm ghost danger', text: '删除', title: '删除启动器下载的 Java', onclick: async () => {
            if (!(await ui.confirm('删除 Java ' + j.version, '确定删除这个 Java 运行时？\n\n' + j.exe + '\n\n只会删除启动器下载的 Java，不会动系统安装。'))) return;
            try {
              await api.invoke('java:remove', { exe: j.exe });
              ui.toast('已删除 Java ' + j.version, 'ok');
              await O.reloadJava();
              O.refresh();
            } catch (err) { ui.toast(err.message || String(err), 'error', 6000); }
          } })
          : el('button', { class: 'btn sm ghost', text: '系统', disabled: 'disabled', title: '系统安装的 Java 不能从启动器删除' })
      ));
    }
    body.appendChild(list);

    body.appendChild(section('自动下载（Adoptium Temurin）'));
    body.appendChild(el('div', { class: 'row wrap', style: { gap: '6px' } },
      ...[8, 17, 21, 25].map((m) => el('button', { class: 'btn sm soft', text: `下载 Java ${m}`, onclick: async (e) => {
        const btn = e.currentTarget;
        ui.busy(btn, async () => {
          try {
            const res = await api.invoke('java:download', { major: m });
            ui.toast(`Java ${m} 安装完成：${res.exe}`, 'ok', 5000);
            await O.reloadJava();
            O.refresh();
          } catch (err) { ui.toast(err.message, 'error', 8000); }
        });
      } })),
      el('button', { class: 'btn sm ghost', text: '刷新检测', onclick: async () => { await O.reloadJava(); O.refresh(); } })
    ));
    body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '6px' }, text: '下载后自动解压到启动器数据目录的 java/ 下，并在「选择方式」为「自动匹配」时优先使用。' }));

    body.appendChild(row('缺少 Java 时自动下载', '启动游戏时若没有对应主版本，自动从 Adoptium 拉取并解压', ui.switchEl(cfg.java.autoDownload !== false, (v) => patch({ java: { autoDownload: v } }))));

    body.appendChild(section('内存分配'));
    body.appendChild(row('最大内存', '建议 4G~8G，整合包可更高', el('div', { class: 'row', style: { gap: '6px' } },
      el('input', { class: 'slider', type: 'range', min: '1024', max: '16384', step: '512', value: String(cfg.java.maxMb), style: { width: '180px' }, oninput: (e) => { e.target.nextElementSibling.textContent = (e.target.value / 1024).toFixed(1) + ' GB'; }, onchange: (e) => patch({ java: { maxMb: Number(e.target.value) } }) }),
      el('span', { class: 'chip', text: (cfg.java.maxMb / 1024).toFixed(1) + ' GB' })
    )));
    body.appendChild(row('最小内存', '通常 1GB 足够', el('div', { class: 'row', style: { gap: '6px' } },
      el('input', { class: 'slider', type: 'range', min: '512', max: '8192', step: '256', value: String(cfg.java.minMb), style: { width: '180px' }, onchange: (e) => patch({ java: { minMb: Number(e.target.value) } }) }),
      el('span', { class: 'chip', text: (cfg.java.minMb / 1024).toFixed(1) + ' GB' })
    )));
  }

  /* ---------- 下载设置 ---------- */
  function renderDownload(body) {
    const cfg = O.state.config;
    body.appendChild(section('下载源'));
    body.appendChild(row('资源下载源', '自动 = 实测官方源与国内镜像的响应速度后择优（推荐）', ui.segmented([
      { label: '自动择优', value: 'auto' }, { label: '国内镜像', value: 'mirror' }, { label: '官方源', value: 'official' }
    ], cfg.download.source || 'auto', (v) => patch({ download: { source: v } }))));
    body.appendChild(row('并发线程', '线程越多越快，但可能被限速', el('select', { class: 'select', onchange: (e) => patch({ download: { concurrency: Number(e.target.value) } }) },
      ...[8, 16, 24, 32, 48].map((n) => el('option', { value: String(n), text: n + ' 线程', selected: n === cfg.download.concurrency ? 'selected' : null })))));
    body.appendChild(row('跳过游戏资源（音效/材质）', '安装更快，但游戏内会出现缺失贴图与无声', ui.switchEl(!!cfg.download.skipAssets, (v) => patch({ download: { skipAssets: v } }))));

    body.appendChild(section('下载目录'));
    body.appendChild(row('模组 / 光影 / 资源包落地目录', '默认跟随当前版本的游戏目录', el('div', { class: 'row', style: { gap: '6px' } },
      el('span', { class: 'tiny mono faint', style: { maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: cfg.download.dir || '跟随版本' }),
      el('button', { class: 'btn sm', text: '选择', onclick: async () => {
        const res = await api.invoke('sys:pickFolder');
        if (res.path) { await patch({ download: { dir: res.path } }); ui.toast('下载目录已设置', 'ok'); O.refresh(); }
      } }),
      el('button', { class: 'btn sm', text: '清空', onclick: async () => { await patch({ download: { dir: '' } }); O.refresh(); } })
    )));
    body.appendChild(row('直达目录', '一键打开常用目录', el('div', { class: 'row', wrap: 'true', style: { gap: '6px' } },
      el('button', { class: 'btn sm', text: '游戏目录', onclick: () => api.invoke('sys:openPath', O.state.config.gameDir) }),
      el('button', { class: 'btn sm', text: '模组目录', onclick: () => api.invoke('download:openDir', { kind: 'mod' }) }),
      el('button', { class: 'btn sm', text: '光影目录', onclick: () => api.invoke('download:openDir', { kind: 'shader' }) }),
      el('button', { class: 'btn sm', text: '资源包目录', onclick: () => api.invoke('download:openDir', { kind: 'resourcepack' }) }),
      el('button', { class: 'btn sm', text: '缓存目录', onclick: () => api.invoke('sys:openPath', (O.state.info && O.state.info.dataRoot) ? O.state.info.dataRoot + '\\cache' : '') })
    )));
  }

  /* ---------- 联机设置 ---------- */
  function renderNetplay(body) {
    const cfg = O.state.config;
    const relay = O.state.relay || {};
    body.appendChild(section('红石联机（内置 TCP 中继）'));
    body.appendChild(row('联机服务地址', '中继服务 HTTP 地址，例如 http://127.0.0.1:39010', el('div', { class: 'row', style: { gap: '6px' } },
      el('input', { class: 'field', style: { width: '240px' }, value: cfg.netplay.relayUrl, onchange: (e) => patch({ netplay: { relayUrl: e.target.value.trim() } }) }),
      el('button', { class: 'btn sm', text: '检测', onclick: async () => {
        try {
          const res = await api.invoke('rooms:health');
          ui.toast(res.ok ? `中继在线 · ${res.rooms || 0} 个房间` : '连接失败：' + (res.error || '未知'), res.ok ? 'ok' : 'error');
          O.reloadRooms();
        } catch (err) { ui.toast(err.message, 'error'); }
      } })
    )));
    body.appendChild(row('隧道端口', '与 HTTP 端口同机部署时通常为 HTTP 端口 +1', el('input', {
      class: 'field', style: { width: '120px' }, type: 'number', value: String(cfg.netplay.hubPort), onchange: (e) => patch({ netplay: { hubPort: Number(e.target.value) || 39011 } })
    })));
    body.appendChild(row('我的昵称', '显示在房间列表里', el('input', {
      class: 'field', style: { width: '180px' }, placeholder: O.state.current ? O.state.current.name : '玩家', value: cfg.netplay.nickname || '', onchange: (e) => patch({ netplay: { nickname: e.target.value.trim() } })
    })));
    body.appendChild(row('自动识别局域网端口', '游戏里「对局域网开放」后自动绑定到房间', ui.switchEl(cfg.netplay.autoDetectLanPort !== false, (v) => patch({ netplay: { autoDetectLanPort: v } }))));
    body.appendChild(row('服务状态', relay.ok ? `在线 · ${relay.rooms || 0} 个房间` : '未连接：' + (relay.error || '—'), el('div', { class: 'row', style: { gap: '6px' } },
      el('button', { class: 'btn sm soft', text: '启动本机中继', onclick: async () => {
        try { const r = await api.invoke('rooms:startRelay'); ui.toast(r.message || '中继已启动', 'ok'); setTimeout(() => O.reloadRooms(), 1500); }
        catch (err) { ui.toast(err.message, 'error', 6000); }
      } }),
      el('button', { class: 'btn sm', text: '刷新状态', onclick: () => { O.reloadRooms(); O.refresh(); } })
    )));

    body.appendChild(section('陶瓦联机（已内置）'));
    body.appendChild(row('陶瓦联机', '创建 / 加入房间都在联机页内完成，不再打开外部窗口或跳转页面', el('button', { class: 'btn sm', text: '去联机页', onclick: () => O.go('netplay') })));
    body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '4px', lineHeight: '1.6' }, html: '首次使用会自动下载 Terracotta；创建房间前需在游戏里「对局域网开放」。' }));
  }

  /* ---------- 个性化 ---------- */
  function renderPersonal(body) {
    const cfg = O.state.config;
    const p = cfg.persona || {};
    if (customWalls === null) {
      customWalls = [];
      api.invoke('sys:wallpapers').then((r) => {
        customWalls = r.items || [];
        if (active === 'personal' && O.page === 'settings') O.refresh();
      }).catch(() => {});
    }
    body.appendChild(section('主题'));
    body.appendChild(row('明暗主题', '深色更适合壁纸，浅色更清爽', ui.segmented([
      { label: '深色', value: 'dark' }, { label: '浅色', value: 'light' }
    ], cfg.settings.theme || 'dark', (v) => patch({ settings: { theme: v } }))));
    body.appendChild(row('主色调', '按钮、进度条与高亮色', el('div', { class: 'swatches' },
      ...O.ACCENTS.map((c) => el('div', {
        class: 'swatch' + (c === p.accent ? ' active' : ''),
        style: { background: c },
        title: c,
        onclick: () => patch({ persona: { accent: c } }).then(() => O.refresh())
      })),
      el('input', { type: 'color', title: '自定义', value: p.accent || '#4f8cff', style: { width: '26px', height: '22px', border: 'none', background: 'none', cursor: 'pointer' }, onchange: (e) => patch({ persona: { accent: e.target.value } }).then(() => O.refresh()) })
    )));

    body.appendChild(section('液态玻璃'));
    const lgOn = !!p.liquidGlass;
    const lgBtn = el('button', { class: 'lg-toggle' + (lgOn ? ' on' : ''), type: 'button', title: '点击开启 / 关闭液态玻璃' },
      el('span', { class: 'lg-orb' }),
      el('span', { class: 'lg-copy' },
        el('b', { text: '液态玻璃界面' }),
        el('small', { text: lgOn ? '已开启 · 点击关闭折射高光与玻璃层' : '点击开启 · 卡片、按钮和弹窗获得液态玻璃折射' })
      ),
      el('span', { class: 'lg-state', text: lgOn ? 'ON' : '启用' })
    );
    lgBtn.addEventListener('pointermove', (e) => {
      const r = lgBtn.getBoundingClientRect();
      lgBtn.style.setProperty('--lg-x', (((e.clientX - r.left) / r.width) * 100).toFixed(1) + '%');
      lgBtn.style.setProperty('--lg-y', (((e.clientY - r.top) / r.height) * 100).toFixed(1) + '%');
    });
    lgBtn.addEventListener('click', async () => {
      await patch({ persona: { liquidGlass: !lgOn } });
      ui.toast(lgOn ? '液态玻璃已关闭' : '液态玻璃已开启', 'ok');
      O.refresh();
    });
    body.appendChild(el('div', { class: 'setting-block lg-block' }, lgBtn));

    body.appendChild(section('启动器布局'));
    const layout = p.layout || {};
    const layoutNow = () => ({ preset: layout.preset || 'classic', rightWidth: Number(layout.rightWidth || 336), gap: layout.gap != null ? Number(layout.gap) : 12, compact: !!layout.compact });
    const setLayout = async (next) => {
      const merged = Object.assign({}, layoutNow(), next);
      await patch({ persona: { layout: merged } });
      O.applyPersona();
      O.refresh();
    };
    const presets = [
      { id: 'classic', name: '经典', desc: '左版本 · 右角色', cls: '' },
      { id: 'character', name: '角色优先', desc: '右侧加宽', cls: 'character' },
      { id: 'swap', name: '左右互换', desc: '角色在左', cls: 'swap' },
      { id: 'focus', name: '专注列表', desc: '隐藏角色卡', cls: 'focus' }
    ];
    const presetGrid = el('div', { class: 'layout-preset-grid' });
    for (const it of presets) {
      const b = el('button', { class: 'layout-preset' + ((layout.preset || 'classic') === it.id ? ' active' : ''), type: 'button', onclick: () => setLayout({ preset: it.id, rightWidth: it.id === 'character' ? 404 : 336 }) },
        el('div', { class: 'layout-mini ' + it.cls }, el('span', { class: 'm-main' }), el('span', { class: 'm-side' })),
        el('div', { class: 'lp-name', text: it.name }),
        el('div', { class: 'lp-desc', text: it.desc })
      );
      presetGrid.appendChild(b);
    }
    body.appendChild(el('div', { class: 'setting-block' }, presetGrid));

    const widthVal = el('span', { class: 'chip', text: (layout.rightWidth || 336) + ' px' });
    const widthInput = el('input', { class: 'slider', type: 'range', min: '240', max: '460', step: '4', value: String(layout.rightWidth || 336), style: { width: '180px' }, oninput: (e) => { widthVal.textContent = e.target.value + ' px'; }, onchange: (e) => { setLayout({ rightWidth: Number(e.target.value) }); } });
    body.appendChild(row('右栏宽度', '角色 / AI 面板的宽度', el('div', { class: 'row', style: { gap: '8px' } }, widthInput, widthVal)));

    const gapVal = el('span', { class: 'chip', text: (layout.gap != null ? layout.gap : 12) + ' px' });
    const gapInput = el('input', { class: 'slider', type: 'range', min: '6', max: '22', step: '1', value: String(layout.gap != null ? layout.gap : 12), style: { width: '180px' }, oninput: (e) => { gapVal.textContent = e.target.value + ' px'; }, onchange: (e) => { setLayout({ gap: Number(e.target.value) }); } });
    body.appendChild(row('卡片间距', '主页卡片之间的空隙', el('div', { class: 'row', style: { gap: '8px' } }, gapInput, gapVal)));

    body.appendChild(row('紧凑模式', '缩小卡片内边距，显示更多版本', ui.switchEl(!!layout.compact, (v) => setLayout({ compact: v }))));
    body.appendChild(el('div', { class: 'row', style: { marginTop: '8px' } },
      el('button', { class: 'btn sm ghost', text: '恢复默认布局', onclick: () => setLayout({ preset: 'classic', rightWidth: 336, gap: 12, compact: false }) })
    ));

    body.appendChild(section('壁纸'));
    const allWalls = O.MC_WALLS || [];
    const curWall = allWalls.find((w) => w.id === p.wallpaper) || allWalls[0] || { name: '无', file: '' };
    let wallOpen = false;
    let wallBuilt = false;
    const mcGrid = el('div', { class: 'wp-grid' });
    mcGrid.style.display = 'none';
    const wallBtn = el('button', { class: 'btn sm soft', text: '展开全部（' + allWalls.length + ' 张）' });
    const buildWallGrid = () => {
      if (wallBuilt) return;
      wallBuilt = true;
      for (const w of allWalls) {
        mcGrid.appendChild(el('div', {
          class: 'wp-item' + (p.wallpaper === w.id ? ' active' : ''),
          style: { background: 'url("../assets/wallpapers/mc/' + w.file + '") center/cover' },
          title: w.name,
          onclick: () => patch({ persona: { wallpaper: w.id } }).then(() => { ui.toast('壁纸：' + w.name, 'ok'); O.refresh(); })
        }));
      }
    };
    wallBtn.addEventListener('click', () => {
      wallOpen = !wallOpen;
      if (wallOpen) buildWallGrid();
      mcGrid.style.display = wallOpen ? '' : 'none';
      wallBtn.textContent = wallOpen ? '收起壁纸' : '展开全部（' + allWalls.length + ' 张）';
    });
    const curThumb = el('div', { class: 'wp-item active', style: { background: 'url("../assets/wallpapers/mc/' + curWall.file + '") center/cover', cursor: 'default' }, title: curWall.name });
    body.appendChild(el('div', { class: 'setting-block' },
      el('div', { class: 'setting-label', style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
        el('div', { class: 't', text: '我的世界风格壁纸' }),
        el('div', { class: 'd', text: '内置 ' + allWalls.length + ' 张静态壁纸（像素风 + 网络精选 1080P）；不展开时收起，省资源' }),
        el('div', { class: 'spacer', style: { flex: '1' } }),
        el('span', { class: 'chip', text: '当前：' + curWall.name }),
        wallBtn
      ),
      curThumb,
      mcGrid
    ));

    const yqCur = p.yuanqiEnabled ? (p.yuanqiWallpaper || null) : null;
    const yqBody = el('div', { class: 'yq-body', style: { display: 'none' } });
    const yqToggle = el('button', { class: 'btn sm soft', text: '展开' });
    const yqState = el('span', { class: 'chip', text: yqCur ? '当前：' + yqCur.name : '已收起' });
    let yqLoaded = false;
    const yqWrap = el('div', { class: 'yq-block' });
    const yqSearch = el('input', { class: 'yq-search', placeholder: '搜索壁纸名称 / 分类…', spellcheck: 'false' });
    const yqCats = ['全部', '风景', '动漫', '科幻', '治愈', '星空', '樱花', '国风', '城市'];
    let yqCat = '全部';
    let yqAll = [];
    let yqShown = 30;
    const yqCatRow = el('div', { class: 'yq-cats' });
    const yqGrid = el('div', { class: 'yq-grid' });
    const yqStatus = el('span', { class: 'tiny faint', text: '正在读取元气壁纸…' });
    const yqMore = el('button', { class: 'btn sm soft', text: '加载更多' });
    const yqRandom = el('button', { class: 'btn sm soft', text: '随机一张' });
    const yqOff = el('button', { class: 'btn sm ghost', text: '关闭动态壁纸' });
    let yqFiltered = [];

    const applyYq = async (it) => {
      await patch({ persona: { yuanqiWallpaper: it, yuanqiEnabled: true } });
      ui.toast('已应用动态壁纸：' + it.name, 'ok');
      O.refresh();
    };
    const drawYq = () => {
      const q = yqSearch.value.trim().toLowerCase();
      yqFiltered = yqAll.filter((it) => {
        const catOk = yqCat === '全部' || String(it.cat || '').includes(yqCat);
        const qOk = !q || String(it.name || '').toLowerCase().includes(q) || String(it.cat || '').toLowerCase().includes(q);
        return catOk && qOk;
      });
      yqGrid.innerHTML = '';
      for (const it of yqFiltered.slice(0, yqShown)) {
        const card = el('div', {
          class: 'yq-card' + (yqCur && String(yqCur.id) === String(it.id) ? ' active' : ''),
          title: it.name + ' · ' + it.cat + ' · ' + it.tag,
          onclick: () => applyYq(it)
        },
          el('div', { class: 'yq-cover' },
            el('img', { src: it.cover, loading: 'lazy', alt: it.name, onerror: (e) => { e.target.style.display = 'none'; } }),
            el('span', { class: 'yq-play', text: '▶' }),
            el('span', { class: 'yq-tag', text: it.tag || '动态' })
          ),
          el('div', { class: 'yq-meta' },
            el('b', { text: it.name }),
            el('small', { text: it.cat })
          )
        );
        yqGrid.appendChild(card);
      }
      yqStatus.textContent = yqAll.length ? `共 ${yqAll.length} 张 · 当前显示 ${Math.min(yqShown, yqFiltered.length)} 张` : '没有匹配的壁纸';
      yqMore.style.display = yqShown < yqFiltered.length ? '' : 'none';
    };

    for (const c of yqCats) {
      yqCatRow.appendChild(el('button', {
        class: 'chip' + (c === yqCat ? ' accent' : ''),
        text: c,
        onclick: () => {
          yqCat = c;
          yqShown = 30;
          yqCatRow.querySelectorAll('button').forEach((b) => b.classList.toggle('accent', b.textContent === c));
          drawYq();
        }
      }));
    }
    yqSearch.addEventListener('input', () => { yqShown = 30; drawYq(); });
    yqMore.addEventListener('click', () => { yqShown += 30; drawYq(); });
    yqRandom.addEventListener('click', () => {
      if (!yqFiltered.length) { ui.toast('还没有可用的壁纸', 'warn'); return; }
      applyYq(yqFiltered[Math.floor(Math.random() * yqFiltered.length)]);
    });
    yqOff.addEventListener('click', async () => {
      await patch({ persona: { yuanqiWallpaper: null, yuanqiEnabled: false } });
      ui.toast('已关闭动态壁纸', 'ok');
      O.refresh();
    });

    yqWrap.appendChild(yqSearch);
    yqWrap.appendChild(yqCatRow);
    yqWrap.appendChild(yqGrid);
    yqWrap.appendChild(el('div', { class: 'yq-foot' }, yqStatus, el('div', { class: 'row', style: { gap: '6px' } }, yqRandom, yqMore, yqOff)));
    yqBody.appendChild(yqWrap);

    const yqHead = el('div', { class: 'setting-block yq-head' },
      el('div', { class: 'setting-label' },
        el('div', { class: 't', text: 'Pistil Launcher · 动态壁纸' }),
        el('div', { class: 'd', text: '已收起；需要时展开，展开后才会联网加载' })
      ),
      el('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, yqState, yqToggle)
    );
    body.appendChild(yqHead);
    body.appendChild(yqBody);

    const loadYq = () => {
      if (yqLoaded) return;
      yqLoaded = true;
      yqStatus.textContent = '正在读取元气壁纸…';
      api.invoke('wallpaper:yuanqi').then((r) => {
        yqAll = (r && r.items) || [];
        yqStatus.textContent = `共 ${yqAll.length} 张 · 来源元气壁纸`;
        drawYq();
      }).catch((err) => {
        yqStatus.textContent = '元气壁纸读取失败：' + (err && err.message ? err.message : err);
      });
    };
    yqToggle.addEventListener('click', () => {
      const open = yqBody.style.display === 'none';
      yqBody.style.display = open ? '' : 'none';
      yqToggle.textContent = open ? '收起' : '展开';
      yqState.textContent = open ? (yqCur ? '当前：' + yqCur.name : '浏览中') : '已收起';
      if (open) loadYq();
    });

    body.appendChild(section('视觉效果'));
    const sliderRow = (label, desc, key, min, max, step, val, fmt) => row(label, desc, el('div', { class: 'row', style: { gap: '8px' } },
      el('input', {
        class: 'slider', type: 'range', min, max, step, value: String(val), style: { width: '170px' },
        oninput: (e) => { e.target.nextElementSibling.textContent = fmt(Number(e.target.value)); },
        onchange: (e) => patch({ persona: { [key]: Number(e.target.value) } })
      }),
      el('span', { class: 'chip', text: fmt(Number(val)) })
    ));
    body.appendChild(sliderRow('毛玻璃强度', '卡片背景模糊程度', 'blur', 0, 40, 1, p.blur, (v) => v + ' px'));
    body.appendChild(sliderRow('背景暗度', '壁纸压暗程度', 'dim', 0, 90, 1, p.dim, (v) => v + '%'));
    body.appendChild(sliderRow('卡片不透明度', '卡片背景的透明程度', 'cardOpacity', 10, 100, 1, p.cardOpacity, (v) => v + '%'));
    body.appendChild(sliderRow('圆角', '卡片圆角大小', 'radius', 0, 26, 1, p.radius, (v) => v + ' px'));
    body.appendChild(sliderRow('界面字号', '整体字号缩放', 'fontScale', 0.85, 1.2, 0.01, p.fontScale, (v) => Math.round(v * 100) + '%'));

    body.appendChild(section('动效'));
    body.appendChild(row('界面动画', '页面切换、悬停与列表动效', ui.switchEl(cfg.settings.animations !== false, (v) => patch({ settings: { animations: v } }))));
    body.appendChild(row('启动动画', '启动游戏时的全屏进度动画', ui.switchEl(!!cfg.settings.launchAnimation, (v) => patch({ settings: { launchAnimation: v } }))));
    body.appendChild(row('按钮音效', '点击按钮/卡片时的短促音效（WebAudio 合成）', ui.switchEl(cfg.settings.sound !== false, (v) => patch({ settings: { ...cfg.settings, sound: v } }))));
    body.appendChild(row('背景点缀', '漂浮粒子、标题栏流光、进度条流光等装饰', ui.switchEl(cfg.settings.decor !== false, (v) => patch({ settings: { ...cfg.settings, decor: v } }))));

    body.appendChild(row('皮肤动画', '皮肤展台的旋转与走路动作', el('div', { class: 'tiny faint', text: '悬停加速旋转 · 自动呼吸摆动' })));
  }

  /* ---------- 关于 ---------- */
  function renderAbout(body) {
    const info = O.state.info || {};
    const cfg = O.state.config;
    body.appendChild(section('概览'));
    body.appendChild(el('div', { class: 'row wrap', style: { gap: '6px', marginBottom: '8px' } },
      el('span', { class: 'chip accent', text: 'Pistil Launcher v1.0.0' }),
      el('span', { class: 'chip', text: 'Electron ' + (info.electron || '—') }),
      el('span', { class: 'chip', text: 'Chromium ' + String(info.chrome || '').split('.')[0] }),
      el('span', { class: 'chip', text: info.platform + '/' + info.arch })
    ));
    body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.7' } },
      el('div', { text: '支持 Java 版与基岩版，内置下载中心（Modrinth）、Java 运行时下载、一键开服与红石联机。' }),
      el('div', { text: '存档、模组与配置全部保存在本机，不上传任何数据。' })
    ));

    body.appendChild(section('路径'));
    const pathRow = (label, p) => row(label, p, el('div', { class: 'row', style: { gap: '6px' } },
      el('button', { class: 'btn sm', text: '打开', onclick: () => api.invoke('sys:openPath', p).catch((e) => ui.toast(e.message, 'error')) }),
      el('button', { class: 'btn sm ghost', text: '复制', onclick: () => ui.copy(p) })
    ));
    body.appendChild(pathRow('游戏目录', cfg.gameDir));
    body.appendChild(pathRow('数据目录', info.dataRoot || ''));
    body.appendChild(pathRow('日志目录', (info.dataRoot || '') + '\\logs'));

    body.appendChild(section('工具'));
    body.appendChild(el('div', { class: 'row wrap', style: { gap: '6px' } },
      el('button', { class: 'btn sm soft', text: '创建桌面快捷方式', onclick: async () => {
        try {
          const res = await api.invoke('app:createShortcut');
          ui.toast('桌面快捷方式已创建：' + res.path, 'ok', 4500);
        } catch (err) { ui.toast(err.message, 'error', 5000); }
      } }),
      el('button', { class: 'btn sm soft', text: '运行环境诊断', onclick: () => runDiagnose(body) }),
      el('button', { class: 'btn sm', text: '导出配置', onclick: async () => {
        const res = await api.invoke('misc:exportConfig');
        if (res.path) ui.toast('已导出：' + res.path, 'ok', 5000);
      } }),
      el('button', { class: 'btn sm', text: '检查更新', onclick: async () => {
        const res = await api.invoke('feed:update');
        ui.toast(res.ok ? `发现新版本 ${res.latest}` : (res.notes || '已是最新'), res.ok ? 'warn' : 'ok', 5000);
      } }),
      el('button', { class: 'btn sm danger', text: '重启启动器', onclick: () => api.send('window:action', 'restart') })
    ));
    const diagBox = el('div', { style: { marginTop: '10px' } });
    body.appendChild(diagBox);

    body.appendChild(section('致谢'));
    body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.7' }, html: 'Mojang 元数据与游戏资源 · BMCLAPI 镜像 · Modrinth 开放 API · Adoptium Temurin · Fabric / Quilt / Forge / NeoForge。本启动器与 Mojang、Microsoft 无关联。' }));
  }

  async function runDiagnose(body) {
    const box = body.querySelector('div[style*="margin-top: 10px"]');
    if (!box) return;
    box.innerHTML = '';
    box.appendChild(el('div', { class: 'tiny faint', text: '正在诊断…' }));
    try {
      const res = await api.invoke('misc:diagnose');
      box.innerHTML = '';
      for (const c of res.checks || []) {
        box.appendChild(el('div', { class: 'row', style: { padding: '5px 0', borderBottom: '1px dashed var(--card-border)' } },
          el('span', { class: 'chip ' + (c.status === 'ok' ? 'ok' : c.status === 'warn' ? 'warn' : 'err'), text: c.status === 'ok' ? '正常' : c.status === 'warn' ? '注意' : '异常' }),
          el('span', { style: { flex: '1', fontSize: '12px' }, text: c.label }),
          el('span', { class: 'tiny faint', text: c.detail || '' })
        ));
      }
    } catch (err) {
      box.innerHTML = '';
      box.appendChild(el('div', { class: 'tiny', style: { color: 'var(--err)' }, text: '诊断失败：' + err.message }));
    }
  }
})();