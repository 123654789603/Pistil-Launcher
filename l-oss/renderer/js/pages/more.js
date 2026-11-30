/* 更多页：工具箱 / 更新日志（一键开服 / 联机大厅 / 好友房间 / 服务器已迁至「联机」页） */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtAgo, fmtDate, fmtBytes } = O.util;
  const ui = O.ui;
  const api = O.api;

  O.pages = O.pages || {};
  O.pages.more = {
    render(root) {
      const scroll = el('div', { class: 'flex1 scroll', style: { display: 'flex', flexDirection: 'column', gap: '10px', paddingRight: '2px' } });
      root.appendChild(scroll);

      scroll.appendChild(buildTools());
      scroll.appendChild(buildChangelog());
    }
  };

  /* ---------------- 工具箱（收纳） ---------------- */
  const TOOL_GROUPS = [
    {
      title: '常用',
      items: [
        { icon: 'server', t: '一键开服', d: '部署 / 启动服务器', fn: () => O.go('netplay') },
        { icon: 'wifi', t: '联机大厅', d: '创建 / 加入好友房间', fn: () => O.go('netplay') },
        { icon: 'sparkles', t: 'AI 助手', d: '问崩溃 / 模组 / 资源包', fn: () => O.go('assistant') },
        { icon: 'sparkles', t: 'AI 整合包', d: '一句话配模组 / 数据包', fn: () => O.openComposer && O.openComposer() },
        { icon: 'user', t: 'AI 伙伴', d: '让 AI 进服一起生存', fn: () => O.openAIPanel && O.openAIPanel() }
      ]
    },
    {
      title: '版本与内容',
      items: [
        { icon: 'cube', t: '版本内容', d: '模组 / 光影 / 资源包 / 数据包 / 存档', fn: () => O.openContents && O.openContents() },
        { icon: 'package', t: '导入整合包', d: '.mrpack / CurseForge / zip', fn: () => O.importPack && O.importPack() },
        { icon: 'save', t: '从 PCL2 迁移', d: '版本 / 模组 / 存档一键搬', fn: () => O.openMigrate && O.openMigrate() },
        { icon: 'save', t: '存档管理', d: '打开 / 删除存档', fn: openSavesModal },
        { icon: 'palette', t: '皮肤工坊', d: '内置绘制皮肤 / 披风', fn: () => O.openSkinPaint && O.openSkinPaint('skin') },
        { icon: 'cube', t: '基岩版内容', d: '资源包 / 行为包 / 世界', fn: openBedrockModal },
      ]
    },
    {
      title: '文件目录',
      items: [
        { icon: 'folder', t: '版本目录', d: '打开 versions', fn: async () => { await api.invoke('versions:open', { id: O.state.config.selectedVersion }); } },
        { icon: 'sparkles', t: '光影目录', d: '打开 shaderpacks', fn: () => api.invoke('download:openDir', { kind: 'shader' }) },
        { icon: 'package', t: '资源包目录', d: '打开 resourcepacks', fn: () => api.invoke('download:openDir', { kind: 'resourcepack' }) },
        { icon: 'book', t: '数据包目录', d: '打开 datapacks', fn: () => api.invoke('download:openDir', { kind: 'datapack' }) },
        { icon: 'image', t: '截图目录', d: '打开 screenshots', fn: () => api.invoke('sys:openPath', (O.state.config.gameDir || '') + '\\screenshots').catch((e) => ui.toast(e.message, 'error')) }
      ]
    },
    {
      title: '诊断与外观',
      items: [
        { icon: 'terminal', t: '运行日志', d: '查看最近启动日志', fn: openLogsModal },
        { icon: 'alert', t: '崩溃分析', d: '读取 crash-reports', fn: openCrashModal },
        { icon: 'shield', t: '环境诊断', d: '检查 Java / 网络 / 路径', fn: openDiagnoseModal },
        { icon: 'user', t: '皮肤库', d: 'LittleSkin 在线皮肤 / 本机缓存', fn: () => O.openSkinModal && O.openSkinModal() },
        { icon: 'palette', t: '个性化', d: '壁纸与主题设置', fn: () => { O.go('settings'); setTimeout(() => O.settingsTab && O.settingsTab('personal'), 60); } },
        { icon: 'refresh', t: '重载界面', d: '重新加载渲染层', fn: () => location.reload() }
      ]
    }
  ];

  function buildTools() {
    const card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('wrench', 13), el('span', { text: '工具箱' })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'tiny faint', text: '常用功能在外，其余收进工具箱' })
    ));
    const body = el('div', { class: 'card-body' });
    const row = el('div', { class: 'row', style: { gap: '8px', flexWrap: 'wrap' } });
    const quick = TOOL_GROUPS[0].items;
    for (const t of quick) {
      row.appendChild(el('button', { class: 'btn soft', style: { flex: '1', minWidth: '120px', height: '40px', justifyContent: 'center' }, onclick: t.fn, title: t.d }, icon(t.icon, 14), el('span', { text: t.t })));
    }
    row.appendChild(el('button', { class: 'btn primary', style: { flex: '0 0 auto', height: '40px' }, title: '打开全部工具', onclick: openToolbox }, icon('wrench', 14), el('span', { text: '打开工具箱' })));
    body.appendChild(row);
    card.appendChild(body);
    return card;
  }

  function openToolbox() {
    const body = el('div', { class: 'col', style: { gap: '10px', maxHeight: '62vh', overflow: 'auto' } });
    for (const g of TOOL_GROUPS) {
      body.appendChild(el('div', { class: 'section-title', text: g.title }));
      const grid = el('div', { class: 'more-grid' });
      for (const t of g.items) {
        grid.appendChild(el('div', { class: 'tool-card', onclick: () => {
          const modal = document.getElementById('layer-modal');
          if (modal) { modal.classList.remove('show'); modal.innerHTML = ''; }
          setTimeout(() => { try { t.fn(); } catch (err) { ui.toast(err.message, 'error', 5000); } }, 30);
        } },
          el('div', { class: 'ico' }, icon(t.icon, 18)),
          el('div', { class: 't', text: t.t }),
          el('div', { class: 'd', text: t.d })
        ));
      }
      body.appendChild(grid);
    }
    ui.modal({ title: '工具箱 · 全部功能', body, width: 720, actions: [{ label: '关闭' }] });
  }

  /* ---------------- 更新日志 ---------------- */
  function buildChangelog() {
    const card = el('div', { class: 'card' });
    card.appendChild(el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, icon('clock', 13), el('span', { text: '更新日志' })), el('div', { class: 'spacer' }), el('span', { class: 'chip', text: 'v1.0.0' })));
    const body = el('div', { class: 'card-body' });
    const items = [
      { t: 'v1.0.0 · 跨平台与联机完善', d: 'Windows / macOS / Linux 同一套启动器；陶瓦联机自动安装，红石联机自动识别端口。' },
      { t: '双端启动', d: 'Java 版 + 基岩版双端管理；四页签界面（启动 / 下载 / 设置 / 更多）；窗口尺寸对齐 PCL2 的紧凑布局。' },
      { t: '联机', d: '红石联机（内置 TCP 中继 + 房间永久保留 + 自动识别局域网端口）与陶瓦联机（虚拟局域网）双方案；服务器列表实时 Ping（Java / 基岩）。' },
      { t: '下载中心', d: 'Modrinth 全量检索：整合包 / 模组 / 光影 / 资源包 / 数据包；一键安装并提供目标版本选择；整合包自动补齐加载器与依赖。' },
      { t: '运行环境', d: 'Mojang 版本元数据 + BMCLAPI 镜像自动回退；Adoptium Java 8/17/21/25 一键下载；版本隔离与版本级设置。' },
      { t: '开服', d: '一键部署 Vanilla / Paper / Fabric 服务端，生成 eula 与配置，内置控制台与指令下发。' },
      { t: '外观', d: '7 套渐变壁纸 + 自定义导入；主色 / 模糊 / 暗度 / 圆角 / 字号可调；启动动画、皮肤 3D 展台与界面微动效。' }
    ];
    const tl = el('div', { class: 'timeline' });
    for (const i of items) {
      tl.appendChild(el('div', { class: 'timeline-item' }, el('div', { class: 'tt', text: i.t }), el('div', { class: 'td', text: i.d })));
    }
    body.appendChild(tl);
    card.appendChild(body);
    return card;
  }

  /* ---------------- 弹窗工具 ---------------- */
  async function openModsModal() {
    const versionId = O.state.config.selectedVersion;
    if (!versionId) return ui.toast('请先在启动页选择版本', 'warn');
    const res = await api.invoke('misc:mods', { versionId });
    const body = el('div', { class: 'col' });
    body.appendChild(el('div', { class: 'tiny mono faint', text: res.dir }));
    if (!res.files.length) body.appendChild(ui.empty('该版本还没有模组', 'cube', '去下载页装几个吧'));
    for (const f of res.files) {
      body.appendChild(el('div', { class: 'pack-version' },
        el('div', { style: { flex: '1', minWidth: '0' } },
          el('div', { style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }, text: f.name }),
          el('div', { class: 'tiny faint', text: fmtBytes(f.size) + ' · ' + fmtAgo(f.at) })
        ),
        el('button', { class: 'btn sm', text: f.disabled ? '启用' : '禁用', onclick: async () => {
          await api.invoke('misc:toggleMod', { versionId, name: f.name, enabled: f.disabled });
          document.getElementById('layer-modal').classList.remove('show');
          document.getElementById('layer-modal').innerHTML = '';
          openModsModal();
        } }),
        el('button', { class: 'btn ghost icon', title: '删除', onclick: async () => {
          const ok = await ui.confirm('删除模组', `确定删除 ${f.name}？`, { danger: true, okText: '删除' });
          if (!ok) return;
          await api.invoke('misc:deleteMod', { versionId, name: f.name });
          document.getElementById('layer-modal').classList.remove('show');
          document.getElementById('layer-modal').innerHTML = '';
          openModsModal();
        } }, icon('trash', 12))
      ));
    }
    ui.modal({ title: '模组管理 · ' + versionId, body, width: 520, actions: [{ label: '关闭' }, { label: '打开目录', kind: 'primary', onClick: () => api.invoke('download:openDir', { kind: 'mod', versionId }) }] });
  }

  async function openLogsModal() {
    const res = await api.invoke('launch:logs');
    const body = el('div', { class: 'col' });
    body.appendChild(el('div', { class: 'tiny mono faint', text: res.dir }));
    if (!res.files.length) body.appendChild(ui.empty('还没有启动日志', 'terminal'));
    for (const f of res.files.slice(0, 20)) {
      body.appendChild(el('div', { class: 'pack-version', style: { cursor: 'pointer' }, onclick: async () => {
        const c = await api.invoke('launch:logContent', { name: f.name, lines: 500 });
        ui.modal({ title: f.name, body: el('pre', { class: 'mono', style: { fontSize: '11px', lineHeight: '1.5', whiteSpace: 'pre-wrap', maxHeight: '60vh', overflow: 'auto' }, text: c.content }), width: 760 });
      } },
        el('div', { style: { flex: '1' } }, el('div', { style: { fontSize: '12px' }, text: f.name }), el('div', { class: 'tiny faint', text: fmtDate(f.at) + ' · ' + fmtBytes(f.size) }))
      ));
    }
    ui.modal({ title: '运行日志', body, width: 560 });
  }

  async function openCrashModal() {
    const res = await api.invoke('launch:crashReports');
    const body = el('div', { class: 'col' });
    body.appendChild(el('div', { class: 'tiny mono faint', text: res.dir }));
    if (!res.files.length) body.appendChild(ui.empty('没有崩溃报告，游戏运行良好', 'check'));
    for (const f of res.files.slice(0, 15)) {
      body.appendChild(el('div', { class: 'pack-version', style: { cursor: 'pointer' }, onclick: async () => {
        const c = await api.invoke('launch:openCrash', { name: f.name });
        ui.modal({ title: f.name, body: el('pre', { class: 'mono', style: { fontSize: '11px', lineHeight: '1.5', whiteSpace: 'pre-wrap', maxHeight: '60vh', overflow: 'auto' }, text: c.content }), width: 760 });
      } },
        el('div', { style: { flex: '1' } }, el('div', { style: { fontSize: '12px' }, text: f.name }), el('div', { class: 'tiny faint', text: fmtDate(f.at) }))
      ));
    }
    ui.modal({ title: '崩溃报告', body, width: 560 });
  }

  async function openSavesModal() {
    const versionId = O.state.config.selectedVersion;
    const res = await api.invoke('versions:settings:get', { id: versionId || '' });
    const worlds = res.worlds || [];
    const body = el('div', { class: 'col' });
    body.appendChild(el('div', { class: 'tiny mono faint', text: res.gameDir || '' }));
    if (!worlds.length) body.appendChild(ui.empty('该版本还没有存档', 'save'));
    for (const w of worlds) {
      body.appendChild(el('div', { class: 'pack-version' },
        el('div', { style: { flex: '1', fontSize: '12px' }, text: w }),
        el('button', { class: 'btn sm', text: '打开', onclick: () => api.invoke('sys:openPath', (res.gameDir || '') + '\\saves\\' + w) })
      ));
    }
    ui.modal({ title: '存档管理', body, width: 480, actions: [{ label: '关闭' }, { label: '打开存档目录', kind: 'primary', onClick: () => api.invoke('sys:openPath', (res.gameDir || '') + '\\saves') }] });
  }

  async function openBedrockModal() {
    const res = await api.invoke('bedrock:status');
    const body = el('div', { class: 'col' });
    if (!res.installed) {
      body.appendChild(ui.empty('未检测到基岩版', 'cube'));
    } else {
      const packs = res.packs || {};
      const list = (title, items) => {
        body.appendChild(el('div', { class: 'section-title', text: title }));
        if (!items.length) body.appendChild(el('div', { class: 'tiny faint', text: '暂无' }));
        for (const p of items.slice(0, 30)) body.appendChild(el('div', { class: 'room-item' }, el('div', { class: 'room-icon', text: title[0] }), el('div', { class: 'room-main' }, el('div', { class: 'room-name', text: p.name }), el('div', { class: 'room-sub', text: p.folder }))));
      };
      list('资源包', packs.resourcepacks || []);
      list('行为包', packs.behaviorpacks || []);
      list('世界', packs.worlds || []);
    }
    ui.modal({ title: '基岩版内容', body, width: 520, actions: [{ label: '关闭' }, { label: '安装内容包', onClick: async () => { await api.invoke('bedrock:installPack'); } }, { label: '打开目录', kind: 'primary', onClick: () => api.invoke('bedrock:openDir') }] });
  }

  async function openDiagnoseModal() {
    const body = el('div', { class: 'col' }, el('div', { class: 'tiny faint', text: '正在诊断…' }));
    ui.modal({ title: '环境诊断', body, width: 520 });
    try {
      const res = await api.invoke('misc:diagnose');
      body.innerHTML = '';
      for (const c of res.checks || []) {
        body.appendChild(el('div', { class: 'row', style: { padding: '6px 0', borderBottom: '1px dashed var(--card-border)' } },
          el('span', { class: 'chip ' + (c.status === 'ok' ? 'ok' : c.status === 'warn' ? 'warn' : 'err'), text: c.status === 'ok' ? '正常' : c.status === 'warn' ? '注意' : '异常' }),
          el('span', { style: { flex: '1', fontSize: '12px' }, text: c.label }),
          el('span', { class: 'tiny faint', text: c.detail || '' })
        ));
      }
    } catch (err) {
      body.innerHTML = '';
      body.appendChild(el('div', { text: '诊断失败：' + err.message }));
    }
  }
})();
