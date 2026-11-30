/* 全局拖入识别：MOD / 整合包 / 存档 / 资源包 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;

  let overlay = null;
  let dragDepth = 0;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = el('div', { class: 'drop-overlay', id: 'drop-overlay' },
      el('div', { class: 'drop-box' },
        el('div', { class: 'drop-ico', html: icon('package', 30) }),
        el('div', { class: 'drop-title', text: '松手，自动识别并匹配实例' }),
        el('div', { class: 'drop-sub', text: '支持 MOD (.jar)、整合包 (.mrpack/.zip)、存档、资源包' })
      )
    );
    document.body.appendChild(overlay);
    return overlay;
  }

  function showOverlay() { ensureOverlay().classList.add('show'); }
  function hideOverlay() { if (overlay) overlay.classList.remove('show'); }

  document.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    showOverlay();
  });
  document.addEventListener('dragover', (e) => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    showOverlay();
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) hideOverlay();
  });
  document.addEventListener('drop', async (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    dragDepth = 0;
    hideOverlay();
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    const { webUtils } = require('electron');
    const paths = files.map((f) => { try { return webUtils.getPathForFile(f); } catch (_) { return f.path || ''; } }).filter(Boolean);
    if (!paths.length) { ui.toast('没有拿到文件路径', 'error'); return; }
    await handlePaths(paths);
  });

  async function handlePaths(paths) {
    let res;
    try {
      res = await api.invoke('import:inspectFiles', { paths });
    } catch (err) {
      ui.toast('识别失败：' + err.message, 'error');
      return;
    }
    const files = (res && res.files) || [];
    if (!files.length) { ui.toast('没有可识别的文件', 'error'); return; }

    // 整合包直接走原有导入流程
    const packs = files.filter((f) => f.type === 'pack');
    if (packs.length) {
      for (const p of packs) await importPackFile(p);
      const rest = files.filter((f) => f.type !== 'pack');
      if (!rest.length) return;
      return showMatchDialog(rest);
    }
    showMatchDialog(files);
  }

  async function importPackFile(file) {
    const current = (O.state && O.state.config && O.state.config.selectedVersion) || '';
    const ok = await ui.confirm('导入整合包', '「' + file.name + '」将作为独立版本导入，这会下载所需的游戏与模组。\n\n当前版本：' + (current || '未选择'), { okText: '开始导入' });
    if (!ok) return;
    ui.toast('正在导入整合包…', 'info');
    try {
      const r = await api.invoke('download:importPack', { filePath: file.file, baseVersionId: current });
      ui.toast('整合包导入完成', 'success');
      if (O.refreshVersions) await O.refreshVersions();
      if (r && r.versionId && O.selectVersion) O.selectVersion(r.versionId);
    } catch (err) {
      ui.toast('导入失败：' + err.message, 'error');
    }
  }

  function showMatchDialog(files) {
    const installed = (O.state && O.state.versions) || [];
    const list = installed.slice().sort((a, b) => (b.installedAt || 0) - (a.installedAt || 0));
    const firstBest = files[0] && files[0].matches && files[0].matches[0];
    const initial = (firstBest && firstBest.id) || (O.state && O.state.config && O.state.config.selectedVersion) || (list[0] && list[0].id) || '';

    const target = el('select', { class: 'field', style: { width: '100%' } });
    for (const v of list) {
      target.appendChild(el('option', { value: v.id, text: (v.title || v.name || v.id) + ' · ' + (v.mcVersion || '') + ' · ' + (v.loader || 'vanilla') }));
    }
    if (!list.length) target.appendChild(el('option', { value: '', text: '没有已安装版本' }));
    target.value = initial;

    const rows = [];
    const body = el('div', { class: 'drop-match' });
    body.appendChild(el('div', { class: 'tiny muted', style: { marginBottom: '8px' }, text: '已识别 ' + files.length + ' 个文件，请选择要安装到的实例：' }));
    body.appendChild(target);
    body.appendChild(el('div', { class: 'drop-filelist' }, ...files.map((f) => {
      const row = el('div', { class: 'drop-file' },
        (() => { const ic = el('div', { class: 'drop-file-ico' }); ic.appendChild(icon(f.type === 'mod' ? 'package' : f.type === 'world' ? 'save' : 'folder', 17)); return ic; })(),
        el('div', { class: 'drop-file-main' },
          el('div', { class: 'drop-file-name', text: f.name }),
          el('div', { class: 'drop-file-meta', text: (f.meta && f.meta.label) || f.type })
        ),
        el('label', { class: 'drop-file-check' },
          (() => { const c = el('input', { type: 'checkbox' }); c.checked = true; c.dataset.file = f.file; rows.push(c); return c; })()
        )
      );
      return row;
    })));

    ui.modal({
      title: 'MOD 识别与安装',
      body,
      width: 620,
      actions: [
        { label: '取消' },
        {
          label: '安装所选版本', kind: 'primary',
          onClick: async (ev, close) => {
            const chosen = rows.filter((c) => c.checked).map((c) => files.find((f) => f.file === c.dataset.file)).filter(Boolean);
            if (!chosen.length) { ui.toast('至少选择一个文件', 'warn'); return false; }
            if (!target.value) { ui.toast('没有可用实例，请先安装游戏版本', 'error'); return false; }
            ev.target.disabled = true;
            ev.target.textContent = '安装中…';
            try {
              const r = await api.invoke('import:installFiles', { files: chosen.map((f) => ({ file: f.file, type: f.type })), targetVersion: target.value });
              const n = (r && r.installed && r.installed.length) || chosen.length;
              ui.toast('已安装 ' + n + ' 个文件到 ' + target.value, 'success');
              if (O.refreshVersions) await O.refreshVersions();
              close();
            } catch (err) {
              ui.toast('安装失败：' + err.message, 'error');
              ev.target.disabled = false;
              ev.target.textContent = '安装所选版本';
            }
            return false;
          }
        }
      ]
    });
  }

  O.dropImport = { handlePaths };
})();
