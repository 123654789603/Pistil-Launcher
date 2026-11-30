/* 内置皮肤 / 披风绘制 · 可拖动 · 第二层 · 3D 披风预览 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;

  const SWATCHES = ['#000000', '#ffffff', '#7f7f7f', '#c0c0c0', '#8b4513', '#d2b48c', '#f1c27d', '#ffdbac', '#e0ac69', '#c68642', '#ff0000', '#ff7f00', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#7f00ff', '#ff00ff', '#4f8cff', '#f5c542'];

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function open(kind = 'skin') {
    const acc = O.state.current || { name: 'Steve' };
    let mode = kind === 'cape' ? 'cape' : 'skin';
    let layer = 'base';
    let color = '#4f8cff';
    let tool = 'pencil';
    let size = 1;
    let opacity = 1;
    let blend = 'source-over';
    let zoom = mode === 'cape' ? 10 : 4.6;
    let pan = { x: 0, y: 0 };
    let panMode = false;
    let modelPaint = true;
    let gridOn = false;
    let drawing = false;
    let panning = false;
    let last = null;

    const base = makeCanvas(64, 64);
    const overlay = makeCanvas(64, 64);
    const cape = makeCanvas(16, 32);
    const capeCtx = cape.getContext('2d', { willReadFrequently: true });
    capeCtx.fillStyle = '#ffffff';
    capeCtx.fillRect(0, 0, 16, 32);
    let capeDirty = false;
    let capeUrl = '';

    const stacks = {
      base: { undo: [], redo: [] },
      overlay: { undo: [], redo: [] },
      cape: { undo: [], redo: [] }
    };

    const view = el('canvas', { class: 'sp-canvas' });
    const vctx = view.getContext('2d', { willReadFrequently: true });
    const viewport = el('div', { class: 'sp-viewport' }, view);
    const status = el('div', { class: 'tiny faint', text: '3D 模型上直接画；Shift+拖动移动模型，滚轮缩放，双击复位。' });
    const zoomLabel = el('span', { class: 'chip', text: Math.round(zoom * 100) + '%' });

    const previewStage = el('div', { class: 'sp-preview-stage' });
    const previewLabel = el('div', { class: 'tiny faint', style: { textAlign: 'center' }, text: '3D 模型（可直接画）' });
    const modelToggle = el('button', { class: 'btn sp-model-toggle primary', text: '在模型上画', onclick: () => {
      modelPaint = !modelPaint;
      modelToggle.textContent = modelPaint ? '在模型上画' : '旋转模型';
      modelToggle.classList.toggle('primary', modelPaint);
      if (previewViewer && previewViewer.setPaintMode) previewViewer.setPaintMode(modelPaint && mode === 'skin' && layer === 'base');
    } });
    const previewCol = el('div', { class: 'sp-preview' }, previewStage, previewLabel, el('div', { class: 'sp-model-hint', text: '左键直接画 · 右键拖动旋转' }));
    let previewViewer = null;
    let previewTimer = 0;

    function activeCtx() {
      const c = mode === 'cape' ? cape : (layer === 'overlay' ? overlay : base);
      return c.getContext('2d', { willReadFrequently: true });
    }
    function activeCanvas() {
      return mode === 'cape' ? cape : (layer === 'overlay' ? overlay : base);
    }
    function stackKey() { return mode === 'cape' ? 'cape' : layer; }
    function activeStack() { return stacks[stackKey()]; }
    function pushUndo() {
      const c = activeCanvas();
      const s = activeStack();
      s.undo.push(c.getContext('2d').getImageData(0, 0, c.width, c.height));
      if (s.undo.length > 50) s.undo.shift();
      s.redo = [];
    }
    function restore(c, data) { c.getContext('2d').putImageData(data, 0, 0); }

    function drawChecker(w, h, scale) {
      vctx.clearRect(0, 0, w, h);
      const cell = 8 * scale / 5;
      for (let y = 0; y < h; y += cell) {
        for (let x = 0; x < w; x += cell) {
          vctx.fillStyle = ((Math.floor(x / cell) + Math.floor(y / cell)) % 2) ? 'rgba(255,255,255,.055)' : 'rgba(255,255,255,.095)';
          vctx.fillRect(x, y, cell, cell);
        }
      }
    }

    function renderView() {
      const isCape = mode === 'cape';
      const w = isCape ? 16 : 64;
      const h = isCape ? 32 : 64;
      view.width = w; view.height = h;
      view.style.width = (w * zoom) + 'px';
      view.style.height = (h * zoom) + 'px';
      drawChecker(w, h, zoom);
      if (isCape) {
        vctx.drawImage(cape, 0, 0);
      } else {
        if (layer === 'overlay') {
          vctx.globalAlpha = .35;
          vctx.drawImage(base, 0, 0);
          vctx.globalAlpha = 1;
        }
        vctx.drawImage(layer === 'overlay' ? overlay : base, 0, 0);
        if (layer === 'overlay') {
          // subtle outline for the overlay editing area
          vctx.strokeStyle = 'rgba(245,197,66,.25)'; vctx.lineWidth = .35;
          vctx.strokeRect(8, 8, 8, 8); vctx.strokeRect(20, 20, 8, 12);
        }
      }
      if (gridOn) {
        vctx.strokeStyle = 'rgba(255,255,255,.18)';
        vctx.lineWidth = Math.max(0.3, zoom / 24);
        for (let x = 0; x <= view.width; x++) { vctx.beginPath(); vctx.moveTo(x, 0); vctx.lineTo(x, view.height); vctx.stroke(); }
        for (let y = 0; y <= view.height; y++) { vctx.beginPath(); vctx.moveTo(0, y); vctx.lineTo(view.width, y); vctx.stroke(); }
      }
      view.style.transform = `translate(${pan.x}px, ${pan.y}px)`;
      zoomLabel.textContent = Math.round(zoom * 100) + '%';
    }

    function compositeSkin() {
      const c = makeCanvas(64, 64);
      const g = c.getContext('2d');
      g.drawImage(base, 0, 0);
      g.drawImage(overlay, 0, 0);
      return c;
    }
    function capeTexture() {
      const c = makeCanvas(64, 32);
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      // 标准披风贴图区域：10×16，放在左上角
      g.drawImage(cape, 0, 0, 16, 32, 1, 1, 10, 16);
      return c;
    }

    function sync3D() {
      if (!previewViewer) return;
      clearTimeout(previewTimer);
      previewTimer = setTimeout(async () => {
        try {
          if (!capeUrl && capeDirty) { try { capeUrl = cape.toDataURL(); } catch (_) { /* ignore */ } }
          await previewViewer.setSkin(compositeSkin().toDataURL());
          if (previewViewer.setCape) previewViewer.setCape(capeUrl || '');
        } catch (_) { /* ignore */ }
      }, 100);
    }

    function pos(ev) {
      const r = view.getBoundingClientRect();
      return {
        x: Math.floor((ev.clientX - r.left) / r.width * view.width),
        y: Math.floor((ev.clientY - r.top) / r.height * view.height)
      };
    }
    function stampOn(c, p) {
      if (!c || p.x < 0 || p.y < 0 || p.x >= c.width || p.y >= c.height) return;
      const g = c.getContext('2d');
      g.save();
      g.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : (blend === 'source-over' ? 'source-over' : blend);
      g.globalAlpha = opacity;
      g.fillStyle = color;
      const s = Math.max(1, size);
      g.fillRect(p.x - Math.floor(s / 2), p.y - Math.floor(s / 2), s, s);
      g.restore();
    }
    function paint(p) {
      const w = mode === 'cape' ? 16 : 64;
      const h = mode === 'cape' ? 32 : 64;
      if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) return;
      stampOn(activeCanvas(), p);
    }
    function modelStamp(p) {
      if (mode !== 'skin') return;
      stampOn(layer === 'overlay' ? overlay : base, p);
      renderView();
      sync3D();
    }
    function flood(start) {
      const c = activeCanvas();
      const g = c.getContext('2d');
      const img = g.getImageData(0, 0, c.width, c.height);
      const d = img.data;
      const p0 = (start.y * c.width + start.x) * 4;
      const from = [d[p0], d[p0 + 1], d[p0 + 2], d[p0 + 3]];
      const to = hexToRgba(color);
      if (from.every((v, i) => v === to[i])) return;
      const stack = [[start.x, start.y]];
      const seen = new Uint8Array(c.width * c.height);
      while (stack.length) {
        const [x, y] = stack.pop();
        if (x < 0 || y < 0 || x >= c.width || y >= c.height) continue;
        const p = y * c.width + x;
        if (seen[p]) continue; seen[p] = 1;
        const i = p * 4;
        if (Math.abs(d[i] - from[0]) > 18 || Math.abs(d[i + 1] - from[1]) > 18 || Math.abs(d[i + 2] - from[2]) > 18 || Math.abs(d[i + 3] - from[3]) > 18) continue;
        d[i] = to[0]; d[i + 1] = to[1]; d[i + 2] = to[2]; d[i + 3] = Math.round(255 * opacity);
        stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
      g.putImageData(img, 0, 0);
    }
    function hexToRgba(hex) {
      const h = String(hex).replace('#', '');
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 255];
    }

    // 空格拖动
    let spaceDown = false;
    const onKey = (e) => {
      if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName)) {
        spaceDown = e.type === 'keydown';
        viewport.classList.toggle('dragging', spaceDown || panMode);
        if (e.type === 'keydown') e.preventDefault();
      }
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('keyup', onKey);

    view.addEventListener('pointerdown', (e) => {
      if ((spaceDown || panMode || e.button === 1 || e.button === 2) && tool !== 'picker') {
        e.preventDefault();
        panning = true; last = { x: e.clientX, y: e.clientY };
        try { view.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      try { view.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      const p = pos(e);
      drawing = true;
      pushUndo();
      if (tool === 'fill') { flood(p); renderView(); sync3D(); return; }
      if (tool === 'picker') {
        const d = activeCtx().getImageData(p.x, p.y, 1, 1).data;
        if (d[3]) setColor('#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join(''));
        drawing = false; return;
      }
      last = p; paint(p);
    });
    view.addEventListener('pointermove', (e) => {
      if (panning) {
        pan.x += e.clientX - last.x; pan.y += e.clientY - last.y;
        last = { x: e.clientX, y: e.clientY };
        renderView();
        return;
      }
      if (!drawing || tool === 'fill' || tool === 'picker') return;
      const p = pos(e);
      if (last && (p.x !== last.x || p.y !== last.y)) {
        const steps = Math.max(Math.abs(p.x - last.x), Math.abs(p.y - last.y));
        for (let i = 1; i <= steps; i++) paint({ x: Math.round(last.x + (p.x - last.x) * i / steps), y: Math.round(last.y + (p.y - last.y) * i / steps) });
      } else paint(p);
      last = p;
    });
    const stop = (e) => {
      if (mode === 'cape' && e && e.type === 'pointerup') { capeDirty = true; try { capeUrl = cape.toDataURL(); } catch (_) { /* ignore */ } }
      if (drawing || panning) { renderView(); sync3D(); }
      drawing = false; panning = false; last = null;
    };
    view.addEventListener('pointerup', stop);
    view.addEventListener('pointercancel', stop);
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoom = Math.max(2.5, Math.min(16, zoom + (e.deltaY > 0 ? -1 : 1)));
      renderView();
    }, { passive: false });

    function setColor(c) {
      color = c; colorInput.value = c;
      document.querySelectorAll('.sp-swatch').forEach((b) => b.classList.toggle('active', b.dataset.c === c));
    }

    // 初始：史蒂夫
    async function loadSteve() {
      try {
        const url = '../assets/skins/steve.png?v=2';
        if (!url) return;
        const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
        base.getContext('2d').clearRect(0, 0, 64, 64);
        base.getContext('2d').drawImage(img, 0, 0, 64, 64);
        renderView(); sync3D();
      } catch (_) { /* ignore */ }
    }

    function switchMode(next) {
      if (next === mode) return;
      mode = next;
      if (next === 'skin') {
        capeDirty = false;
        capeUrl = '';
        try {
          capeCtx.clearRect(0, 0, cape.width, cape.height);
          capeCtx.fillStyle = '#ffffff';
          capeCtx.fillRect(0, 0, cape.width, cape.height);
        } catch (_) { /* ignore */ }
        if (previewViewer && previewViewer.setCape) previewViewer.setCape('');
      }
      layer = 'base';
      pan = { x: 0, y: 0 };
      zoom = mode === 'cape' ? 10 : 4.6;
      renderView(); sync3D(); paintTabs();
      modelPaint = mode === 'skin';
      if (previewViewer && previewViewer.setPaintMode) previewViewer.setPaintMode(modelPaint);
      if (previewViewer && previewViewer.setPaintLayer) previewViewer.setPaintLayer(layer);
      layerRow.style.display = mode === 'skin' ? '' : 'none';
      blendRow.style.display = mode === 'skin' ? '' : 'none';
    }

    const colorInput = el('input', { type: 'color', class: 'sp-color', value: color, oninput: (e) => setColor(e.target.value) });
    const opacityVal = el('span', { class: 'chip', text: '100%' });
    const opacityInput = el('input', { type: 'range', min: '10', max: '100', step: '1', value: '100', class: 'sp-opacity', oninput: (e) => { opacity = Number(e.target.value) / 100; opacityVal.textContent = e.target.value + '%'; } });
    const blendSel = el('select', { class: 'field sp-size', onchange: (e) => { blend = e.target.value; } },
      el('option', { value: 'source-over', text: '正常' }),
      el('option', { value: 'multiply', text: '正片叠底（颜色叠加）' }),
      el('option', { value: 'screen', text: '滤色（提亮）' }),
      el('option', { value: 'overlay', text: '叠加' })
    );
    const blendRow = el('div', {}, el('div', { class: 'sect-label', text: '颜色叠加' }), blendSel);
    const sizeSel = el('select', { class: 'field sp-size', onchange: (e) => { size = Number(e.target.value) || 1; } },
      el('option', { value: '1', text: '1 px' }), el('option', { value: '2', text: '2 px' }), el('option', { value: '3', text: '3 px' }), el('option', { value: '4', text: '4 px' }));
    const swatchRow = el('div', { class: 'sp-swatches' }, ...SWATCHES.map((c) => el('button', { class: 'sp-swatch' + (c === color ? ' active' : ''), 'data-c': c, style: { background: c }, onclick: () => setColor(c) })));

    function toolBtn(id, label, ic) {
      const b = el('button', { class: 'btn sm sp-tool' + (id === tool ? ' primary' : ''), 'data-tool': id, onclick: () => {
        tool = id;
        document.querySelectorAll('.sp-tool').forEach((x) => x.classList.toggle('primary', x.dataset.tool === id));
      } });
      b.appendChild(icon(ic, 14));
      b.appendChild(el('span', { text: label }));
      return b;
    }
    const PART_LIST = [['all', '全部'], ['head', '头部'], ['body', '身体'], ['armL', '左臂'], ['armR', '右臂'], ['legL', '左腿'], ['legR', '右腿']];
    let paintPart = 'all';
    const partBtns = PART_LIST.map(([id, name]) => el('button', { class: 'btn sm sp-part' + (id === 'all' ? ' primary' : ''), 'data-part': id, text: name, onclick: () => {
      paintPart = id;
      document.querySelectorAll('.sp-part').forEach((x) => x.classList.toggle('primary', x.dataset.part === id));
      if (previewViewer && previewViewer.setPaintPart) previewViewer.setPaintPart(id);
    } }));
    const partRow = el('div', { class: 'sp-part-row' }, ...partBtns);
    const tools = el('div', { class: 'sp-tools' },
      toolBtn('pencil', '画笔', 'edit'),
      toolBtn('eraser', '橡皮', 'close'),
      toolBtn('fill', '填充', 'paint'),
      toolBtn('picker', '吸色', 'eye')
    );

    function setGridUI(v) { if (gridBtn) { gridBtn.textContent = '网格：' + (v ? '开' : '关'); gridBtn.classList.toggle('primary', v); } if (previewViewer && previewViewer.setGrid) previewViewer.setGrid(v); }
    const layerBase = el('button', { class: 'btn sm primary', text: '基础层' });
    const layerOver = el('button', { class: 'btn sm', text: '第二层' });
    const layerRow = el('div', { class: 'sp-layer-row' }, layerBase, layerOver);
    layerBase.onclick = () => { layer = 'base'; layerBase.classList.add('primary'); layerOver.classList.remove('primary'); if (previewViewer && previewViewer.setOverlay) previewViewer.setOverlay(false);
      if (previewViewer && previewViewer.setPaintLayer) previewViewer.setPaintLayer('base');
      gridOn = false; setGridUI(false); renderView(); };
    const gridBtn = el('button', { class: 'btn sm ghost sp-grid-toggle', text: '网格：关' });
    function paintGridBtn() { gridBtn.textContent = '网格：' + (gridOn ? '开' : '关'); gridBtn.classList.toggle('primary', gridOn); }
    gridBtn.onclick = () => { gridOn = !gridOn; paintGridBtn(); renderView(); if (previewViewer && previewViewer.setGrid) previewViewer.setGrid(gridOn); };
    paintGridBtn();

    layerOver.onclick = () => { layer = 'overlay'; layerOver.classList.add('primary'); layerBase.classList.remove('primary'); if (previewViewer && previewViewer.setOverlay) previewViewer.setOverlay(true);
      if (previewViewer && previewViewer.setPaintLayer) previewViewer.setPaintLayer('overlay');
      gridOn = true; setGridUI(true); renderView(); };

    const panBtn = el('button', { class: 'btn sm', text: '移动画布' });
    panBtn.onclick = () => {
      panMode = !panMode;
      panBtn.classList.toggle('primary', panMode);
      viewport.classList.toggle('dragging', panMode || spaceDown);
    };
    const resetView = el('button', { class: 'btn sm ghost', text: '复位', onclick: () => { pan = { x: 0, y: 0 }; zoom = mode === 'cape' ? 10 : 4.6; renderView(); } });

    const undoBtn = el('button', { class: 'btn sm', text: '撤销', onclick: () => { const s = activeStack(); const d = s.undo.pop(); if (d) { s.redo.push(activeCtx().getImageData(0, 0, activeCanvas().width, activeCanvas().height)); restore(activeCanvas(), d); renderView(); sync3D(); } } });
    const redoBtn = el('button', { class: 'btn sm', text: '重做', onclick: () => { const s = activeStack(); const d = s.redo.pop(); if (d) { s.undo.push(activeCtx().getImageData(0, 0, activeCanvas().width, activeCanvas().height)); restore(activeCanvas(), d); renderView(); sync3D(); } } });
    const clearBtn = el('button', { class: 'btn sm ghost', text: '清空', onclick: async () => {
      if (!(await ui.confirm('清空当前层', '确定清空当前绘制内容？'))) return;
      pushUndo();
      const c = activeCanvas(); const g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height);
      if (mode === 'cape') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
      renderView(); sync3D();
    } });

    const right = el('div', { class: 'sp-right' },
      el('div', { class: 'sect-label', text: '颜色' }), colorInput,
      swatchRow,
      el('div', { class: 'sect-label', text: '绘制部位' }), partRow, el('div', { class: 'tiny faint', style: { marginTop: '2px' }, text: '选中部位后只显示该部位，方便绘制' }),
      el('div', { class: 'sect-label', text: '工具' }), tools,
      layerRow, gridBtn,
      el('div', { class: 'sect-label', text: '画笔不透明度' }), el('div', { class: 'row', style: { gap: '7px' } }, opacityInput, opacityVal),
      el('div', { class: 'sect-label', text: '笔刷大小' }), sizeSel,
      blendRow,
      el('div', { class: 'sp-view-actions' }, panBtn, resetView, el('span', { class: 'chip', text: '' }, zoomLabel)),
      el('div', { class: 'row', style: { gap: '6px', marginTop: '8px' } }, undoBtn, redoBtn, clearBtn),
      el('div', { class: 'tiny faint', style: { marginTop: '8px', lineHeight: '1.7' }, text: '第二层用于帽子 / 外套 / 袖子 / 裤腿，会叠加在基础层上。披风是竖版白色画布，保存时自动转换为游戏贴图。' })
    );

    const tabs = el('div', { class: 'segmented', style: { marginBottom: '8px' } });
    const tabSkin = el('button', { class: 'active', text: '绘制皮肤', onclick: () => switchMode('skin') });
    const tabCape = el('button', { text: '绘制披风', onclick: () => switchMode('cape') });
    tabs.appendChild(tabSkin); tabs.appendChild(tabCape);
    function paintTabs() { tabSkin.classList.toggle('active', mode === 'skin'); tabCape.classList.toggle('active', mode === 'cape'); }

    const body = el('div', { class: 'sp-wrap' }, el('div', { class: 'sp-left' }, viewport, status), previewCol, right);
    const modal = ui.modal({
      title: '皮肤工坊 · ' + acc.name,
      width: 1060,
      body: el('div', {}, tabs, body),
      actions: [
        { label: '取消' },
        { label: '导出 PNG', onClick: async () => { await exportPng(false); return false; } },
        { label: '保存并应用', kind: 'primary', onClick: async (ev, close) => { const ok = await exportPng(true); if (ok) close(); return false; } }
      ]
    });
    if (modal && modal.box) modal.box.classList.add('sp-body');

    setTimeout(() => {
      try {
        const factory = O.skin3d || O.skinViewer;
        previewViewer = factory && factory.createViewer ? factory.createViewer(previewStage, { scale: 4.2, overlay: false }) : null;
        if (previewViewer) {
          previewViewer.setModel(acc.skinModel || 'classic');
          if (previewViewer.setPaintHandler) previewViewer.setPaintHandler(modelStamp);
          if (previewViewer.setPaintMode) previewViewer.setPaintMode(modelPaint);
          if (previewViewer.setGrid) previewViewer.setGrid(gridOn);
          if (previewViewer.setOverlay) previewViewer.setOverlay(layer === 'overlay');
          if (previewViewer.setPaintLayer) previewViewer.setPaintLayer(layer);
          if (previewViewer.setPaintPart) previewViewer.setPaintPart(paintPart);
          setTimeout(() => { try { previewViewer.setScale(); } catch (_) { } sync3D(); }, 120);
        }
      } catch (_) { /* ignore */ }
    }, 200);

    async function exportPng(apply) {
      try {
        const isCape = mode === 'cape';
        const c = isCape ? capeTexture() : compositeSkin();
        const dataUrl = c.toDataURL('image/png');
        const res = await api.invoke('skin:save', { dataUrl, kind: isCape ? 'cape' : 'skin', name: acc.name });
        const url = (res && res.url) || '';
        if (apply && url) {
          const next = Object.assign({}, acc, isCape ? { cape: url } : { skin: url, skinModel: acc.skinModel || 'classic' });
          const saved = await api.invoke('account:set', next);
          O.state.current = (saved && saved.account) || next;
          if (O.state.config) O.state.config.account = O.state.current;
          if (O.reloadAccounts) await O.reloadAccounts();
          if (O.refresh) O.refresh();
          ui.toast(isCape ? '披风已保存' : '皮肤已保存并应用', 'ok');
        } else {
          ui.toast('已保存 PNG', 'ok');
        }
        return true;
      } catch (err) {
        ui.toast('保存失败：' + (err.message || err), 'error');
        return false;
      }
    }

    renderView();
    loadSteve();
    paintTabs();
    const offKey = () => { document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKey); };
    if (modal && modal.close) { /* modal close cleanup handled by page lifetime */ }
  }

  O.openSkinPaint = open;
})();
