/* 版本内容（模组/光影/资源包/数据包/存档）与地图管理 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtBytes, fmtAgo } = O.util;
  const ui = O.ui;
  const api = O.api;

  const KINDS = [
    { id: 'mods', label: '模组', sub: 'mods', canToggle: true },
    { id: 'shaders', label: '光影', sub: 'shaderpacks', canToggle: true },
    { id: 'resourcepacks', label: '资源包', sub: 'resourcepacks', canToggle: true },
    { id: 'datapacks', label: '数据包', sub: 'datapacks', canToggle: true },
    { id: 'worlds', label: '存档', sub: 'saves', canToggle: false }
  ];

  function openContents(versionId) {
    const id = versionId || O.state.config.selectedVersion;
    if (!id) { ui.toast('请先在启动页选择一个版本', 'warn'); return; }
    let data = null;
    let kind = 'mods';
    const head = el('div', { class: 'row', style: { gap: '6px', alignItems: 'center' } });
    const listBox = el('div', { class: 'scroll', style: { maxHeight: '300px', marginTop: '8px' } });
    const body = el('div', { class: 'col' }, head, listBox);

    const renderHead = () => {
      head.innerHTML = '';
      head.appendChild(el('span', { class: 'chip accent', text: id, title: id }));
      if (data && data.pack) {
        head.appendChild(el('span', { class: 'chip', text: (data.pack.title || '整合包') }));
        if (data.pack.version) head.appendChild(el('span', { class: 'chip', text: 'v' + data.pack.version }));
        if (data.pack.loader) head.appendChild(el('span', { class: 'chip', text: data.pack.loader }));
      }
      head.appendChild(el('div', { class: 'spacer' }));
      head.appendChild(el('button', { class: 'btn sm', text: '打开版本目录', onclick: () => api.invoke('sys:openPath', data.dir) }));

      head.appendChild(el('button', { class: 'btn sm soft', text: '一键修复', title: '去重 / 去掉加载器不匹配的模组 / 禁用缺前置的模组', onclick: async (e) => {
        const btn = e.currentTarget;
        await ui.busy(btn, async () => {
          try {
            const r = await api.invoke('versions:fixPack', { versionId: id });
            const n = (r.wrongLoader || []).length + (r.missingDeps || []).length + (r.duplicates || []).length;
            ui.toast(n ? ('已修复：禁用/清理 ' + n + ' 个模组') : '没有发现需要修复的模组', n ? 'ok' : 'warn', 6000);
            await load();
          } catch (err) { ui.toast(err.message, 'error', 8000); }
        });
      } }));
    };

    let filter = 'all'; // all | enabled | disabled
    let q = '';

    const renderList = () => {
      listBox.innerHTML = '';
      const tabs = el('div', { class: 'segmented', style: { marginBottom: '8px' } });
      for (const k of KINDS) {
        const n = data && data.counts ? data.counts[k.id] : 0;
        const nd = data && data.disabledCounts ? data.disabledCounts[k.id] : 0;
        tabs.appendChild(el('button', {
          class: kind === k.id ? 'active' : '',
          text: `${k.label} ${n}${nd ? ' · 禁用 ' + nd : ''}`,
          onclick: () => { kind = k.id; renderList(); }
        }));
      }
      listBox.appendChild(tabs);

      // 筛选 / 搜索 / 批量恢复（禁用的模组也能看见）
      const ndCur = data && data.disabledCounts ? data.disabledCounts[kind] || 0 : 0;
      const tools = el('div', { class: 'row', style: { gap: '6px', margin: '2px 0 8px', flexWrap: 'wrap' } });
      const seg = el('div', { class: 'segmented', style: { flex: '0 0 auto' } });
      for (const opt of [{ id: 'all', t: '全部' }, { id: 'enabled', t: '已启用' }, { id: 'disabled', t: '已禁用' }]) {
        seg.appendChild(el('button', {
          class: filter === opt.id ? 'active' : '',
          text: opt.t + (opt.id === 'disabled' && ndCur ? ' ' + ndCur : ''),
          onclick: () => { filter = opt.id; renderList(); }
        }));
      }
      tools.appendChild(seg);
      const input = el('input', {
        class: 'field', placeholder: '搜索文件名…', value: q, style: { flex: '1', minWidth: '120px', height: '26px' },
        oninput: (e) => { q = e.target.value; renderList(); }
      });
      tools.appendChild(input);
      if (kind !== 'worlds' && ndCur) {
        tools.appendChild(el('button', {
          class: 'btn sm soft', title: '把当前分类里所有已禁用的内容恢复启用',
          text: '恢复全部禁用（' + ndCur + '）',
          onclick: async () => {
            const ok = await ui.confirm('恢复启用', '确定恢复 ' + ndCur + ' 个已禁用的内容吗？', { okText: '恢复' });
            if (!ok) return;
            const r = await api.invoke('misc:toggleAllContent', { versionId: id, kind, enabled: true });
            ui.toast('已恢复 ' + r.changed + ' 个', 'ok');
            await load();
          }
        }));
      }
      listBox.appendChild(tools);

      const allItems = (data && data[kind]) || [];
      const items = allItems.filter((it) => (filter === 'all' ? true : filter === 'disabled' ? !!it.disabled : !it.disabled))
        .filter((it) => !q || String(it.name).toLowerCase().includes(q.toLowerCase()));
      if (!items.length) {
        listBox.appendChild(ui.empty(allItems.length ? '没有符合条件的条目' : '这里还没有内容', 'package', allItems.length ? '换个筛选或关键词试试' : '下载或手动放进目录即可'));
        return;
      }
      const k = KINDS.find((x) => x.id === kind);
      const rows = [];
      for (const it of items) {
        const displayName = String(it.name || '').replace(/\.disabled$/, '');
        const avInfo = O.util.avatarOf(displayName);
        const avHue = avInfo.hue;
        const av = el('div', { class: 'mod-av', text: avInfo.initials, style: { background: 'linear-gradient(135deg, hsl(' + avHue + ' 62% 46%), hsl(' + ((avHue + 40) % 360) + ' 58% 30%))' } });
        const row = el('div', { class: 'row mod-row', 'data-name': it.name, style: { gap: '7px', padding: '5px 0', borderBottom: '1px dashed var(--card-border)', opacity: it.disabled ? '.62' : null } },
          av,
          el('div', { style: { flex: '1', minWidth: '0' } },
            el('div', { style: { fontSize: '12px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, el('span', { text: displayName }), it.disabled ? el('span', { class: 'tiny', style: { marginLeft: '6px', padding: '0 5px', borderRadius: '4px', background: 'var(--card-border)' }, text: '已禁用' }) : null),
            el('div', { class: 'tiny faint', text: kind === 'worlds' ? (it.size ? fmtBytes(it.size) : '存档') : `${fmtBytes(it.size)} · ${fmtAgo(it.at)}${it.disabled ? ' · 已禁用' : ''}` })
          )
        );
        if (k && k.canToggle) {
          row.appendChild(el('button', { class: 'btn sm', text: it.disabled ? '启用' : '禁用', onclick: async () => {
            await api.invoke('misc:toggleContent', { versionId: id, kind, name: it.name, enabled: it.disabled });
            await load();
          } }));
        }
        if (kind === 'worlds') {
          row.appendChild(el('button', { class: 'btn sm ghost', text: '打开', onclick: () => api.invoke('sys:openPath', data.dir + '\\saves\\' + it.name) }));
        }
        row.appendChild(el('button', { class: 'btn ghost icon', title: '删除', onclick: async () => {
          const ok = await ui.confirm('删除', `确定删除「${it.name}」吗？不可恢复。`, { danger: true, okText: '删除' });
          if (!ok) return;
          await api.invoke('misc:deleteContent', { versionId: id, kind, name: it.name });
          await load();
        } }, icon('trash', 12)));
        listBox.appendChild(row);
        rows.push(row);
      }
      // 模组 / 资源包 / 光影 / 数据包：从 jar 里提取图标当头像（分批 + 并行，边到边填）
      if (kind !== 'worlds' && items.length) {
        const kindMap = { mods: 'mod', shaders: 'shader', resourcepacks: 'resourcepack', datapacks: 'datapack' };
        const iconKind = kindMap[kind] || 'mod';
        const names = items.map((it) => it.name);
        const chunks = [];
        for (let i = 0; i < names.length; i += 50) chunks.push(names.slice(i, i + 50));
        const applyIcons = (icons) => {
          for (const [name, url] of Object.entries(icons || {})) {
            if (!url) continue;
            const row = rows.find((r) => r.dataset.name === name);
            const av = row && row.querySelector('.mod-av');
            if (av) { av.innerHTML = ''; av.appendChild(el('img', { src: url, alt: '' })); }
          }
        };
        (async () => {
          const CONCURRENCY = 3;
          for (let i = 0; i < chunks.length; i += CONCURRENCY) {
            const group = chunks.slice(i, i + CONCURRENCY);
            const res = await Promise.all(group.map((chunk) => api.invoke('misc:modIcons', { versionId: id, kind: iconKind, names: chunk }).catch(() => null)));
            for (const r of res) if (r) applyIcons(r.icons);
          }
        })();
      }
    };

    async function load() {
      try {
        data = await api.invoke('misc:contents', { versionId: id });
        renderHead();
        renderList();
      } catch (err) { ui.toast(err.message, 'error', 6000); }
    }

    ui.modal({ title: '版本内容 · ' + id, body, width: 680, actions: [{ label: '关闭' }] });
    load();
  }

  O.openContents = openContents;
})();
