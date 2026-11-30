/* 插件页：左侧图标栏 + 右侧详情 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;

  const loaded = new Set();
  let selected = 'seed-radar';
  let localPlugins = [];
  let listBox = null;
  let rail = null;
  let detail = null;

  const BUILTINS = [
    { id: 'seed-radar', name: '3D 种子雷达', desc: '3D 地形与种子结构分布：村庄、神殿、要塞、远古城市、海底神殿、Boss 巢穴，并读取已安装模组的结构与 Boss 数据。', icon: 'seed' },
    { id: 'save-guard', name: '存档守卫', desc: '一键备份当前版本存档到安全目录，误删或损坏时可从备份恢复到 saves。', icon: 'save' },
    { id: 'mod-doctor', name: '模组体检', desc: '扫描当前版本 mods：重复 Mod ID、缺失前置依赖、无法识别的 jar，安装前先做一次检查。', icon: 'shield' },
    { id: 'ai-plugin', name: 'AI 插件工坊', desc: '直接说出或输入需求，AI 读取后生成对应插件代码，预览确认后安装并启用。', icon: 'sparkles' }
  ];

  function builtinDisabled() {
    try { return JSON.parse(localStorage.getItem('pistil.plugins.builtin.disabled') || '{}') || {}; } catch (_) { return {}; }
  }
  function setBuiltin(id, enabled) {
    const d = builtinDisabled();
    if (enabled) delete d[id]; else d[id] = 1;
    try { localStorage.setItem('pistil.plugins.builtin.disabled', JSON.stringify(d)); } catch (_) { /* ignore */ }
  }

  function runPlugin(p) {
    if (!p || !p.enabled || loaded.has(p.id)) return;
    loaded.add(p.id);
    api.invoke('plugins:code', { id: p.id }).then((res) => {
      const code = (res && res.code) || '';
      if (!code) return;
      const pluginApi = {
        toast: (msg, kind) => ui.toast(msg, kind || 'ok'),
        invoke: api.invoke,
        openPage: (name) => O.go(name),
        version: (O.APP_VERSION || ''),
        registerTool: (opt) => { try { (O.customTools || (O.customTools = [])).push(opt); } catch (_) { /* ignore */ } }
      };
      try {
        // eslint-disable-next-line no-new-func
        const fn = new Function('PistilPlugin', '"use strict";\n' + code);
        fn(pluginApi);
      } catch (err) {
        loaded.delete(p.id);
        ui.toast('插件「' + p.name + '」加载失败：' + err.message, 'error', 7000);
      }
    }).catch((err) => {
      loaded.delete(p.id);
      ui.toast('读取插件失败：' + err.message, 'error', 6000);
    });
  }

  function openSdk() {
    ui.modal({
      title: '插件开发说明',
      width: 620,
      body: el('div', { class: 'col', style: { gap: '8px', lineHeight: '1.7', fontSize: '12px' } },
        el('div', { text: '插件是放在启动器数据目录 plugins/ 下的文件夹，需要包含 plugin.json。' }),
        el('pre', { class: 'plugin-code', text: JSON.stringify({ id: 'my-plugin', name: '我的插件', version: '1.0.0', author: '你', description: '插件说明', main: 'index.js', enabled: true }, null, 2) }),
        el('div', { text: '入口 index.js 会以函数形式执行，可以直接使用 PistilPlugin API：' }),
        el('pre', { class: 'plugin-code', text: "PistilPlugin.toast('插件已加载');\nPistilPlugin.invoke('versions:list')\n  .then(r => console.log(r));\nPistilPlugin.openPage('download');" }),
        el('div', { class: 'tiny faint', text: '插件代码在启动器渲染进程中运行，拥有与启动器相同的权限。只安装可信插件。' })
      ),
      actions: [{ label: '知道了' }]
    });
  }

  O.pages = O.pages || {};
  O.pages.plugins = {
    render(root) {
      const wrap = el('div', { class: 'plugins-page' });
      root.appendChild(wrap);

      const head = el('div', { class: 'plugins-head card' },
        el('div', { class: 'plugins-head-main' },
          el('div', { class: 'plugins-title' }, icon('cube', 18), el('b', { text: '插件' })),
          el('div', { class: 'tiny faint', text: '左侧图标选择插件，鼠标悬停显示名称。' })
        ),
        el('div', { class: 'plugins-actions' },
          el('button', { class: 'btn sm ghost', text: '插件开发', onclick: openSdk }),
          el('button', { class: 'btn sm ghost', text: '打开插件目录', onclick: async () => { await api.invoke('plugins:openDir'); } }),
          el('button', { class: 'btn sm ghost', text: '刷新', onclick: () => renderList() }),
          el('button', { class: 'btn sm primary', text: '+ 安装插件', onclick: openInstall })
        )
      );
      wrap.appendChild(head);

      const bodyBox = el('div', { class: 'plugins-body' });
      rail = el('aside', { class: 'plugins-rail' });
      detail = el('div', { class: 'plugins-detail' });
      bodyBox.appendChild(rail);
      bodyBox.appendChild(detail);
      wrap.appendChild(bodyBox);
      listBox = detail;

      function openInstall() {
        const input = el('input', { class: 'field plugin-install-input', placeholder: '例如 my-plugin / https://github.com/user/repo / D:\\plugins\\my-plugin' });
        const source = el('select', { class: 'select plugin-install-source' },
          el('option', { value: 'custom', text: '自定义地址' }),
          el('option', { value: 'zip', text: '本地压缩包' }),
          el('option', { value: 'dir', text: '本地目录' }),
          el('option', { value: 'github', text: 'GitHub 仓库' })
        );
        const status = el('div', { class: 'tiny faint plugin-install-status', text: '' });
        const browse = el('button', { class: 'btn sm ghost', text: '浏览本地插件', onclick: async () => {
          try {
            const r = await api.invoke('plugins:install');
            if (r && r.canceled) return;
            ui.toast('插件已安装', 'ok');
            modal.close();
            await renderList();
          } catch (err) { ui.toast('安装失败：' + err.message, 'error', 7000); }
        } });
        source.onchange = () => {
          const v = source.value;
          input.placeholder = v === 'github' ? 'https://github.com/user/pistil-plugin'
            : v === 'zip' ? 'D:\\plugins\\my-plugin.zip'
              : v === 'dir' ? 'D:\\plugins\\my-plugin'
                : '例如 my-plugin / GitHub 地址 / 本地目录';
          browse.style.display = v === 'zip' ? '' : 'none';
        };
        browse.style.display = 'none';
        const info = el('div', { class: 'plugin-install-warn' },
          el('div', { class: 'plugin-warn-head' }, el('span', { class: 'plugin-warn-icon', text: '!' }), el('b', { text: '请确认插件来源可信。' })),
          el('div', { text: '插件在本机以你的权限运行，来源不明的插件可能损坏 Pistil Launcher，或读取和泄露你的数据。安装前请先阅读插件代码；更新插件前建议先卸载旧版。' })
        );
        const guide = el('details', { class: 'plugin-guide' },
          el('summary', {}, el('span', { text: '插件安装引导和示例' }), el('span', { class: 'plugin-guide-chevron', text: '⌄' })),
          el('div', { class: 'plugin-guide-body' },
            el('div', { text: '1. 本地目录：选择包含 plugin.json 的插件文件夹。' }),
            el('div', { text: '2. 本地压缩包：选择插件 zip，压缩包内需有 plugin.json 或 manifest.json。' }),
            el('div', { text: '3. GitHub 仓库：填 https://github.com/用户名/仓库，读取 main 或 master 分支。' }),
            el('pre', { class: 'plugin-code', text: JSON.stringify({ id: 'my-plugin', name: '我的插件', version: '1.0.0', main: 'index.js', enabled: true }, null, 2) })
          )
        );
        const installBtn = el('button', { class: 'btn primary plugin-install-btn', text: '安装' });
        installBtn.onclick = async () => {
          const spec = input.value.trim();
          if (!spec) { input.focus(); return ui.toast('请输入插件包名、地址或本地路径', 'warn'); }
          installBtn.disabled = true;
          installBtn.textContent = '安装中…';
          status.textContent = '正在安装，请稍候…';
          try {
            await api.invoke('plugins:installSpec', { spec, source: source.value });
            ui.toast('插件已安装', 'ok');
            modal.close();
            await renderList();
          } catch (err) {
            status.textContent = '安装失败：' + err.message;
            ui.toast('安装失败：' + err.message, 'error', 8000);
            installBtn.disabled = false;
            installBtn.textContent = '安装';
          }
        };
        const body = el('div', { class: 'plugin-install-body' },
          el('div', { class: 'tiny faint', text: '输入插件的包名、GitHub 仓库地址或本地目录路径。' }),
          input,
          el('div', { class: 'plugin-install-row' }, browse,
            el('div', { class: 'spacer' }),
            el('span', { class: 'tiny faint', text: '安装源' }), source
          ),
          guide,
          info,
          status,
          installBtn
        );
        const modal = ui.modal({ title: '添加插件', width: 640, body, actions: [] });
      }

      function items() {
        const disabled = builtinDisabled();
        const list = BUILTINS.map((b) => ({
          kind: 'builtin',
          id: b.id,
          name: b.name,
          desc: b.desc,
          icon: b.icon,
          version: '1.0.0',
          author: 'Pistil 官方',
          enabled: !disabled[b.id]
        }));
        for (const p of localPlugins) {
          list.push({ kind: 'local', id: p.id, name: p.name, desc: p.description || '没有描述', version: p.version, author: p.author || '未知作者', enabled: p.enabled, raw: p });
        }
        return list;
      }

      function railIcon(it) {
        const b = el('button', { class: 'plugins-rail-btn ' + it.kind + (selected === it.id ? ' active' : '') + (it.enabled ? '' : ' off'), 'data-name': it.name, title: it.name });
        if (it.kind === 'builtin') b.appendChild(icon(it.icon || 'cube', 19));
        else b.appendChild(el('span', { class: 'plugins-rail-letter', text: (it.name || 'P').slice(0, 1).toUpperCase() }));
        b.onclick = () => { selected = it.id; renderList(); };
        return b;
      }

      function detailView(it) {
        if (!it) return el('div', { class: 'plugins-empty card' }, el('div', { class: 'plugin-desc', text: '选择左侧插件' }));
        const card = el('div', { class: 'plugin-card card plugins-detail-card' + (it.enabled ? ' on' : '') });
        const sw = el('button', { class: 'plugin-switch' + (it.enabled ? ' on' : ''), title: it.enabled ? '关闭' : '开启' }, el('span', { class: 'plugin-knob' }));
        sw.onclick = async () => {
          if (it.kind === 'builtin') {
            setBuiltin(it.id, !it.enabled);
            ui.toast((!it.enabled ? '已开启「' : '已关闭「') + it.name + '」', 'ok');
            renderList();
          } else {
            try {
              await api.invoke('plugins:setEnabled', { id: it.id, enabled: !it.enabled });
              if (!it.enabled) runPlugin({ ...it.raw, enabled: true });
              ui.toast((!it.enabled ? '已启用「' : '已禁用「') + it.name + '」', 'ok');
              await renderList();
            } catch (err) { ui.toast(err.message, 'error', 6000); }
          }
        };
        card.appendChild(el('div', { class: 'plugin-detail-top' },
          el('div', { class: 'plugin-icon' + (it.kind === 'builtin' ? ' builtin-icon' : '') },
            it.kind === 'builtin' ? icon(it.icon || 'cube', 22) : el('span', { text: (it.name || 'P').slice(0, 1).toUpperCase() })),
          el('div', { class: 'plugin-main' },
            el('div', { class: 'plugin-name' }, el('b', { text: it.name }), el('span', { class: 'chip' + (it.kind === 'builtin' ? ' accent' : ''), text: it.kind === 'builtin' ? '内置' : 'v' + it.version })),
            el('div', { class: 'plugin-author', text: it.author })
          ),
          sw
        ));
        card.appendChild(el('div', { class: 'plugin-detail-desc', text: it.desc }));
        card.appendChild(el('div', { class: 'plugin-detail-meta' },
          el('div', { class: 'plugin-meta-row' }, el('span', { text: '类型' }), el('b', { text: it.kind === 'builtin' ? '内置插件' : '本地插件' })),
          el('div', { class: 'plugin-meta-row' }, el('span', { text: '状态' }), el('b', { text: it.enabled ? '已开启' : '已关闭' })),
          el('div', { class: 'plugin-meta-row' }, el('span', { text: '标识' }), el('code', { text: it.id }))
        ));
        const actions = el('div', { class: 'plugin-detail-actions' });
        if (it.kind === 'builtin') {
          const openBtn = el('button', { class: 'btn primary', text: '打开插件', disabled: it.enabled ? null : 'disabled' });
          openBtn.onclick = () => {
            if (!it.enabled) return ui.toast('先开启这个插件', 'warn');
            if (O.openBuiltinPlugin) O.openBuiltinPlugin(it.id);
            else ui.toast('内置插件模块未加载', 'error');
          };
          actions.appendChild(openBtn);
        } else {
          actions.appendChild(el('button', { class: 'btn ghost danger', text: '删除插件', onclick: async () => {
            if (!(await ui.confirm('删除插件', '确定删除「' + it.name + '」？', { danger: true, okText: '删除' }))) return;
            try { await api.invoke('plugins:remove', { id: it.id }); loaded.delete(it.id); ui.toast('已删除', 'ok'); selected = 'seed-radar'; await renderList(); }
            catch (err) { ui.toast(err.message, 'error', 6000); }
          } }));
        }
        card.appendChild(actions);
        return card;
      }

      async function renderList() {
        let data = { plugins: [] };
        try { data = await api.invoke('plugins:list'); } catch (_) { /* ignore */ }
        localPlugins = (data && data.plugins) || [];
        for (const p of localPlugins) if (p.enabled) runPlugin(p);
        const all = items();
        if (!all.some((x) => x.id === selected)) selected = all[0] && all[0].id;
        rail.innerHTML = '';
        for (const it of all) rail.appendChild(railIcon(it));
        rail.appendChild(el('div', { class: 'plugins-rail-sep' }));
        rail.appendChild(el('button', { class: 'plugins-rail-add', title: '安装插件', text: '+', onclick: openInstall }));
        listBox.innerHTML = '';
        listBox.appendChild(detailView(all.find((x) => x.id === selected)));
        listBox.appendChild(el('div', { class: 'plugins-detail-hint', text: '本地插件放在左侧图标栏；安装后自动出现在这里。' }));
      }

      renderList();
      return () => { /* 已加载插件保留 */ };
    }
  };
})();
