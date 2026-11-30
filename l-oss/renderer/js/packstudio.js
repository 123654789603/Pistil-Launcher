'use strict';
/* 自制资源包工作室：新建 / 导入原版贴图 / 打包 zip / 删除
 * 从 AI 助手里迁出（AI 助手只保留对话与 AI 能力），下载页仍复用此入口。 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;

  function packIconDataUrl(text) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 64, 64);
      grad.addColorStop(0, '#2f7ff5');
      grad.addColorStop(1, '#8fd0ff');
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      g.fillStyle = 'rgba(255, 255, 255, .92)';
      g.font = 'bold 30px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(text || '包').slice(0, 1), 32, 34);
      return c.toDataURL('image/png');
    } catch (_) { return ''; }
  }

  O.openPackStudio = function openPackStudio() {
    const body = el('div', { class: 'ps-wrap' });
    const listBox = el('div', { class: 'ps-list' });
    const info = el('div', { class: 'tiny faint', text: '读取中…' });

    const nameInput = el('input', { class: 'field', placeholder: '资源包名称，例如 我的材质包', style: { width: '100%' } });
    const descInput = el('input', { class: 'field', placeholder: '描述（显示在游戏资源包列表里）', style: { width: '100%' } });
    const createBtn = el('button', { class: 'btn primary sm', text: '新建资源包', onclick: async () => {
      const name = nameInput.value.trim();
      if (!name) { ui.toast('先填资源包名称', 'error'); return; }
      createBtn.disabled = true;
      try {
        const r = await api.invoke('packstudio:create', { name, description: descInput.value.trim(), iconDataUrl: packIconDataUrl(name) });
        if (!r || r.ok === false) throw new Error((r && r.error) || '创建失败');
        nameInput.value = '';
        descInput.value = '';
        ui.toast('已创建：' + r.name, 'ok');
        await refresh();
      } catch (err) {
        ui.toast(err.message || String(err), 'error');
      } finally { createBtn.disabled = false; }
    } });

    body.appendChild(el('div', { class: 'ps-create' },
      el('div', { class: 'ps-title' }, icon('plus', 13), el('span', { text: '新建资源包' })),
      nameInput, descInput,
      el('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, createBtn, info)));
    body.appendChild(el('div', { class: 'ps-title', style: { marginTop: '4px' } }, icon('package', 13), el('span', { text: '已有资源包' })));
    body.appendChild(listBox);
    ui.modal({ title: '自制资源包', body, width: 620 });

    async function act(promise, okText) {
      try {
        const r = await promise;
        if (r && r.ok === false) throw new Error(r.error || '操作失败');
        if (okText) ui.toast(okText, 'ok');
        await refresh();
        return r;
      } catch (err) {
        ui.toast(err.message || String(err), 'error');
        return null;
      }
    }

    async function refresh() {
      listBox.innerHTML = '';
      let res = null;
      try { res = await api.invoke('packstudio:list'); } catch (_) { /* ignore */ }
      const packs = (res && res.packs) || [];
      info.textContent = '目录：' + ((res && res.root) || '读取失败') + ' · 共 ' + packs.length + ' 个';
      if (!packs.length) {
        listBox.appendChild(el('div', { class: 'tiny faint', style: { padding: '10px 2px' }, text: '还没有资源包。上面的「新建资源包」会在当前版本的 resourcepacks 里创建 pack.mcmeta 和贴图目录。' }));
        return;
      }
      for (const p of packs) {
        const isDir = p.kind === 'dir';
        const row = el('div', { class: 'ps-row' },
          el('div', { class: 'ps-main' },
            el('div', { class: 'ps-name', text: p.name + (isDir ? '' : ' (zip)') }),
            el('div', { class: 'tiny faint', text: [p.desc || '', isDir ? p.files + ' 个文件' : '压缩包', O.util.fmtBytes(p.bytes || 0), p.packFormat ? 'pack_format ' + p.packFormat : '', new Date(p.mtime).toLocaleString('zh-CN')].filter(Boolean).join(' · ') })),
          el('div', { class: 'ps-actions' },
            isDir ? el('button', { class: 'btn sm soft', text: '导入原版贴图', onclick: async (ev) => {
              const btn = ev.target;
              btn.disabled = true;
              btn.textContent = '解压中…';
              await act(api.invoke('packstudio:importVanilla', { name: p.name }), '已导入原版贴图');
              btn.disabled = false;
              btn.textContent = '导入原版贴图';
            } }) : null,
            isDir ? el('button', { class: 'btn sm soft', text: '打包 zip', onclick: () => act(api.invoke('packstudio:pack', { name: p.name }), '已打包 ' + p.name + '.zip') }) : null,
            el('button', { class: 'btn sm soft', text: '打开目录', onclick: () => act(api.invoke('packstudio:open', { name: p.name })) }),
            el('button', { class: 'btn sm danger', text: '删除', onclick: async () => {
              const sure = await ui.confirm('删除资源包', '确定删除「' + p.name + '」吗？此操作不可恢复。', { danger: true, okText: '删除' });
              if (!sure) return;
              await act(api.invoke('packstudio:remove', { name: p.name }), '已删除');
            } })));
        listBox.appendChild(row);
      }
    }

    refresh();
    return { close: () => { try { document.getElementById('layer-modal').classList.remove('show'); document.getElementById('layer-modal').innerHTML = ''; } catch (_) { /* ignore */ } } };
  };
})();
