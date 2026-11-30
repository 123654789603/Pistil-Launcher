/* 内置插件：3D 种子雷达 / 存档守卫 / 模组体检 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtBytes } = O.util;
  const ui = O.ui;
  const api = O.api;

  function hashSeed(str) {
    let h = 2166136261;
    for (const ch of String(str)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function noise2(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const h = (ix, iy) => {
      let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
    };
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  function fbm(x, y, seed) {
    let sum = 0, amp = 1, freq = 1, norm = 0;
    for (let i = 0; i < 4; i++) { sum += noise2(x * freq, y * freq, seed + i * 17) * amp; norm += amp; amp *= .5; freq *= 2; }
    return sum / norm;
  }

  const BASE_CATS = [
    { id: 'village', label: '村庄', short: '村庄', color: 0x63e6a5, count: 14 },
    { id: 'ruin', label: '废弃遗迹 / 传送门', short: '遗迹', color: 0xf5c542, count: 12 },
    { id: 'temple', label: '沙漠 / 丛林神殿', short: '神殿', color: 0xffb347, count: 8 },
    { id: 'stronghold', label: '要塞', short: '要塞', color: 0xc084fc, count: 4 },
    { id: 'ancient', label: '远古城市', short: '古城', color: 0x7dd3fc, count: 4 },
    { id: 'monument', label: '海底神殿', short: '海底', color: 0x38bdf8, count: 4 },
    { id: 'outpost', label: '掠夺者前哨', short: '前哨', color: 0xfb7185, count: 6 },
    { id: 'mineshaft', label: '废弃矿井', short: '矿井', color: 0xa3a3a3, count: 8 },
    { id: 'boss', label: 'Boss 巢穴', short: 'Boss', color: 0xff5d8f, count: 7 }
  ];
  const MOD_COLORS = [0x60a5fa, 0x34d399, 0xf472b6, 0xfbbf24, 0xa78bfa, 0x2dd4bf, 0xf87171, 0x93c5fd];

  function seedRadar() {
    let disposed = false;
    let raf = 0;
    let renderer = null;
    const seedInput = el('input', { class: 'field seed-input', value: String(Math.floor(Math.random() * 900000) + 100000), placeholder: '输入种子' });
    const scanBtn = el('button', { class: 'btn sm primary', text: '扫描种子' });
    const randomBtn = el('button', { class: 'btn sm ghost', text: '随机' });
    const stage = el('div', { class: 'seed-stage' });
    const sideScroll = el('div', { class: 'seed-side-scroll' });
    const info = el('div', { class: 'tiny faint seed-info', text: '正在准备 3D 地形…' });
    const body = el('div', { class: 'seed-wrap' },
      el('div', { class: 'seed-left' }, stage, el('div', { class: 'seed-hint', text: '左键拖动旋转 · 滚轮缩放 · 点击标记查看坐标' })),
      el('div', { class: 'seed-side' },
        el('div', { class: 'seed-search' }, seedInput, scanBtn, randomBtn),
        el('div', { class: 'tiny faint', style: { margin: '6px 2px' }, text: '勾选显示分类，点击分类显示名称标签；坐标为种子雷达估算，供探索参考。' }),
        sideScroll,
        info
      )
    );

    const modal = ui.modal({
      title: '3D 种子雷达', width: Math.min(1500, window.innerWidth - 24), body,
      onClose: () => { disposed = true; cancelAnimationFrame(raf); try { renderer.dispose(); } catch (_) { } }
    });

    let scene = null, camera = null, terrainGroup = null, water = null;
    let yaw = -0.7, pitch = 0.62, distance = 320;
    let currentSeed = hashSeed(seedInput.value);
    let structureData = { categories: [], bosses: [] };
    let activeCat = 'village';
    const markerGroups = new Map();
    const cats = [];
    let sidebarRows = new Map();

    function initThree() {
      if (!window.THREE) { stage.textContent = 'Three.js 未加载'; return false; }
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setClearColor(0x000000, 0);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.82;
      if (THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
      stage.appendChild(renderer.domElement);
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(42, 1, .1, 2400);
      const amb = new THREE.AmbientLight(0xffffff, .34); scene.add(amb);
      const hemi = new THREE.HemisphereLight(0xbfe3ff, 0x18212e, .48); scene.add(hemi);
      const sun = new THREE.DirectionalLight(0xfff1d8, .88); sun.position.set(80, 120, 50); scene.add(sun);
      const waterGeo = new THREE.PlaneGeometry(285, 285);
      water = new THREE.Mesh(waterGeo, new THREE.MeshStandardMaterial({ color: 0x155078, transparent: true, opacity: .42, roughness: .15, metalness: .2 }));
      water.rotation.x = -Math.PI / 2; water.position.y = .28; scene.add(water);
      resize();
      return true;
    }

    function resize() {
      if (!renderer || !stage) return;
      const w = Math.max(320, stage.clientWidth), h = Math.max(280, stage.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h; camera.updateProjectionMatrix();
    }

    function heightAt(x, z, seed) {
      return (fbm((x + 150) / 52, (z + 150) / 52, seed) - .44) * 17;
    }

    function buildTerrain(seed) {
      if (terrainGroup) { scene.remove(terrainGroup); terrainGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); }
      terrainGroup = new THREE.Group();
      const N = 140;
      const geo = new THREE.PlaneGeometry(260, 260, N, N);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i);
        const h = heightAt(x, z, seed) + (noise2(x / 9, z / 9, seed + 9) - .5) * 2.0;
        pos.setY(i, h);
        let c;
        if (h < .2) c = new THREE.Color(0x1f5278);
        else if (h < 1.1) c = new THREE.Color(0xa8945e);
        else if (h < 3.4) c = new THREE.Color(0x2f6f3a).lerp(new THREE.Color(0x548f45), (h - 1.1) / 2.3);
        else if (h < 6.6) c = new THREE.Color(0x4d5b53).lerp(new THREE.Color(0x77837b), (h - 3.4) / 3.2);
        else if (h < 9.6) c = new THREE.Color(0xb8c4cc).lerp(new THREE.Color(0xdbe4ea), (h - 6.6) / 3.0);
        else c = new THREE.Color(0xf2f6fa);
        colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92, metalness: .02 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      terrainGroup.add(mesh);
      scene.add(terrainGroup);
    }

    function pickPositions(seed, key, count) {
      const rnd = mulberry32((seed ^ hashSeed(key)) >>> 0);
      const out = [];
      for (let i = 0; i < count; i++) {
        const a = rnd() * Math.PI * 2, r = 12 + Math.sqrt(rnd()) * 116;
        out.push({ x: Math.cos(a) * r, z: Math.sin(a) * r });
      }
      return out;
    }

    function labelSprite(text) {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 64;
      const g = c.getContext('2d');
      g.fillStyle = 'rgba(8,13,20,.82)';
      g.strokeStyle = 'rgba(255,255,255,.38)';
      g.lineWidth = 2;
      const r = 12;
      g.beginPath();
      g.moveTo(r, 2); g.lineTo(254 - r, 2); g.arcTo(254, 2, 254, 2 + r, r);
      g.lineTo(254, 62 - r); g.arcTo(254, 62, 254 - r, 62, r);
      g.lineTo(r, 62); g.arcTo(2, 62, 2, 62 - r, r);
      g.lineTo(2, 2 + r); g.arcTo(2, 2, 2 + r, 2, r);
      g.closePath(); g.fill(); g.stroke();
      g.fillStyle = '#eef4ff';
      g.font = '700 32px "Microsoft YaHei UI", system-ui';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(text || '').slice(0, 8), 128, 33);
      const tex = new THREE.CanvasTexture(c);
      tex.encoding = THREE.sRGBEncoding;
      tex.magFilter = THREE.NearestFilter;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true, depthWrite: false }));
      sp.scale.set(16, 4.2, 1);
      sp.center.set(.5, 0);
      sp.position.y = 7.6;
      return sp;
    }

    function markerMesh(label, catId) {
      const g = new THREE.Group();
      const color = 0xe8eef5;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(.22, .22, 4.4, 5), new THREE.MeshBasicMaterial({ color }));
      pole.position.y = 2.2; g.add(pole);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.35, 2.6, 4), new THREE.MeshBasicMaterial({ color }));
      cone.position.y = 5.6; cone.rotation.y = Math.PI / 4; g.add(cone);
      const lbl = labelSprite(label);
      lbl.userData.isLabel = true;
      lbl.userData.cat = catId || '';
      lbl.visible = false;
      g.add(lbl);
      return g;
    }

    function buildMarkers(seed) {
      markerGroups.forEach((g) => scene.remove(g));
      markerGroups.clear();
      for (const c of cats) {
        if (markerGroups.has(c.id)) continue;
        const group = new THREE.Group();
        c.positions.forEach((p) => {
          const m = markerMesh(c.short || c.label, c.id);
          m.position.set(p.x, Math.max(.5, heightAt(p.x, p.z, seed)), p.z);
          m.userData = { label: c.label, x: p.x.toFixed(0), z: p.z.toFixed(0), category: c.id };
          group.add(m);
        });
        markerGroups.set(c.id, group);
        scene.add(group);
        group.visible = c.on !== false;
      }
      applyLabels();
    }

    function applyLabels() {
      for (const g of markerGroups.values()) {
        g.traverse((o) => {
          if (o.userData && o.userData.isLabel) o.visible = o.userData.cat === activeCat && g.visible;
        });
      }
    }

    function addCategory(c) {
      if (cats.some((x) => x.id === c.id)) return;
      c.on = c.on !== false;
      c.positions = pickPositions(currentSeed, c.id, c.count);
      cats.push(c);
      buildMarkers(currentSeed);
      renderSide();
    }

    function renderSide() {
      sideScroll.innerHTML = '';
      sidebarRows = new Map();
      for (const c of cats) {
        const sw = el('button', { class: 'seed-toggle' + (c.on ? ' on' : '') + (activeCat === c.id ? ' focused' : ''), title: '点击显示该分类标签' },
          el('span', { class: 'seed-glyph', text: (c.short || c.label).slice(0, 2) }),
          el('span', { class: 'seed-cat', text: c.label }),
          el('span', { class: 'seed-count', text: c.positions.length + '' }),
          el('span', { class: 'seed-knob' })
        );
        const knob = sw.querySelector('.seed-knob');
        knob.onclick = (ev) => {
          ev.stopPropagation();
          c.on = !c.on;
          sw.classList.toggle('on', c.on);
          const g = markerGroups.get(c.id); if (g) g.visible = c.on;
          applyLabels();
        };
        sw.onclick = () => {
          activeCat = c.id;
          c.on = true;
          const g = markerGroups.get(c.id); if (g) g.visible = true;
          sw.classList.add('on');
          applyLabels();
          renderSide();
        };
        sidebarRows.set(c.id, sw);
        sideScroll.appendChild(sw);
      }
      const bossNames = (structureData.bosses || []).map((b) => b.name).slice(0, 6);
      if (bossNames.length) sideScroll.appendChild(el('div', { class: 'seed-boss-list' },
        el('div', { class: 'sect-label', text: '模组 Boss' }),
        el('div', { class: 'tiny faint', text: bossNames.join(' · ') })
      ));
    }

    async function scan() {
      const seedText = seedInput.value.trim() || '0';
      currentSeed = hashSeed(seedText);
      info.textContent = '正在生成 3D 地形…';
      buildTerrain(currentSeed);
      buildMarkers(currentSeed);
      info.textContent = '种子 ' + seedText + ' · 拖动查看地形';
      camera.position.set(0, 0, distance);
    }

    function addBaseCats() {
      cats.length = 0; markerGroups.forEach((g) => scene.remove(g)); markerGroups.clear();
      for (const c of BASE_CATS) {
        cats.push({ ...c, on: true, positions: pickPositions(currentSeed, c.id, c.count) });
      }
      renderSide();
    }

    async function loadStructures() {
      try {
        const res = await api.invoke('builtin:structures');
        structureData = (res && res.v) || res || { categories: [], bosses: [] };
        const catsFromMods = (structureData.categories || []).slice(0, 8);
        catsFromMods.forEach((mod, idx) => {
          const color = MOD_COLORS[idx % MOD_COLORS.length];
          const count = Math.min(6, Math.max(2, mod.structures.length));
          addCategory({ id: 'mod-' + idx, label: '模组遗迹 · ' + mod.mod.slice(0, 18), short: mod.mod.slice(0, 4), color, count });
        });
        if (structureData.bosses && structureData.bosses.length) {
          addCategory({ id: 'modboss', label: '模组 Boss 巢穴', short: 'Boss', color: 0xff5d8f, count: 6 });
        }
        info.textContent = '已读取 ' + (structureData.categories || []).length + ' 个模组结构组';
      } catch (_) { /* ignore */ }
    }

    // orbit controls
    let drag = false, sx = 0, sy = 0;
    stage.addEventListener('pointerdown', (e) => { drag = true; sx = e.clientX; sy = e.clientY; try { stage.setPointerCapture(e.pointerId); } catch (_) { } });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      yaw -= (e.clientX - sx) * .006;
      pitch = Math.max(.18, Math.min(1.35, pitch + (e.clientY - sy) * .005));
      sx = e.clientX; sy = e.clientY;
    });
    stage.addEventListener('pointerup', () => { drag = false; });
    stage.addEventListener('pointercancel', () => { drag = false; });
    stage.addEventListener('wheel', (e) => { e.preventDefault(); distance = Math.max(90, Math.min(560, distance + e.deltaY * .16)); }, { passive: false });
    stage.addEventListener('click', (e) => {
      if (!camera || !scene) return;
      const r = stage.getBoundingClientRect();
      const click = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const ray = new THREE.Raycaster(); ray.setFromCamera(click, camera);
      const hits = ray.intersectObjects([...markerGroups.values()], true);
      if (hits.length) {
        let obj = hits[0].object;
        while (obj && !obj.userData.label) obj = obj.parent;
        if (obj && obj.userData.label) ui.toast(obj.userData.label + ' · X ' + obj.userData.x + ' Z ' + obj.userData.z, 'ok', 3000);
      }
    });

    function frame() {
      if (disposed || !renderer) return;
      raf = requestAnimationFrame(frame);
      const y = Math.sin(pitch) * distance, r = Math.cos(pitch) * distance;
      camera.position.set(Math.cos(yaw) * r, y + 10, Math.sin(yaw) * r);
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
    }

    seedInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') scan(); });
    scanBtn.onclick = scan;
    randomBtn.onclick = () => { seedInput.value = String(Math.floor(Math.random() * 900000) + 100000); scan(); };

    setTimeout(() => {
      if (disposed) return;
      if (!initThree()) return;
      addBaseCats();
      scan();
      loadStructures();
      resize();
      frame();
    }, 80);
    window.addEventListener('resize', resize);
    // cleanup resize listener on modal close
    const oldClose = modal.close;
    modal.close = () => { try { window.removeEventListener('resize', resize); } catch (_) { } oldClose(); };
  }

  function saveGuard() {
    const listBox = el('div', { class: 'plugin-list' });
    const backupsBox = el('div', { class: 'plugin-list' });
    const body = el('div', { class: 'col', style: { gap: '8px' } },
      el('div', { class: 'tiny faint', text: '备份当前版本的存档，误删或损坏时可恢复。' }),
      el('div', { class: 'row' }, el('b', { text: '存档' }), el('div', { class: 'spacer' }),
        el('button', { class: 'btn sm ghost', text: '刷新', onclick: () => load() })),
      listBox,
      el('div', { class: 'row', style: { marginTop: '8px' } }, el('b', { text: '备份记录' })),
      backupsBox
    );
    ui.modal({ title: '存档守卫', width: 760, body, actions: [{ label: '关闭' }] });
    async function load() {
      listBox.textContent = '读取中…';
      backupsBox.textContent = '读取中…';
      const res = await api.invoke('builtin:saves').catch(() => ({ saves: [] }));
      const saves = res.saves || [];
      listBox.innerHTML = '';
      if (!saves.length) listBox.appendChild(el('div', { class: 'tiny faint', text: '当前版本没有存档。' }));
      for (const s of saves) {
        const row = el('div', { class: 'plugin-list-row' },
          el('div', { class: 'plugin-list-main' }, el('b', { text: s.name }), el('div', { class: 'tiny faint', text: new Date(s.mtime).toLocaleString() + ' · ' + fmtBytes(s.size) })),
          el('button', { class: 'btn sm ghost', text: '打开', onclick: () => api.invoke('sys:openPath', s.path) }),
          el('button', { class: 'btn sm primary', text: '备份', onclick: async (e) => {
            e.target.disabled = true; e.target.textContent = '备份中…';
            try { await api.invoke('builtin:backup', { name: s.name }); ui.toast('已备份 ' + s.name, 'ok'); await load(); }
            catch (err) { ui.toast(err.message, 'error'); e.target.disabled = false; e.target.textContent = '备份'; }
          } })
        );
        listBox.appendChild(row);
      }
      const b = await api.invoke('builtin:backups').catch(() => []);
      const backups = Array.isArray(b) ? b : (b.backups || []);
      backupsBox.innerHTML = '';
      if (!backups.length) backupsBox.appendChild(el('div', { class: 'tiny faint', text: '还没有备份。' }));
      for (const bk of backups.slice(0, 20)) {
        backupsBox.appendChild(el('div', { class: 'plugin-list-row' },
          el('div', { class: 'plugin-list-main' }, el('b', { text: bk.name }), el('div', { class: 'tiny faint', text: bk.version + ' · ' + new Date(bk.mtime).toLocaleString() })),
          el('button', { class: 'btn sm ghost', text: '恢复到存档', onclick: async () => {
            if (!(await ui.confirm('恢复备份', '将备份复制到当前版本的 saves 目录？'))) return;
            try { await api.invoke('builtin:restoreBackup', { path: bk.path, name: bk.name }); ui.toast('已恢复存档', 'ok'); await load(); }
            catch (err) { ui.toast(err.message, 'error'); }
          } })
        ));
      }
    }
    load();
  }

  function modDoctor() {
    const box = el('div', { class: 'plugin-list' });
    const summary = el('div', { class: 'seed-summary' });
    const body = el('div', { class: 'col', style: { gap: '8px' } },
      el('div', { class: 'tiny faint', text: '扫描当前版本 mods 目录：重复模组、缺失依赖、损坏 jar。' }),
      el('div', { class: 'row' }, summary, el('div', { class: 'spacer' }), el('button', { class: 'btn sm ghost', text: '重新扫描', onclick: () => scan() })),
      box
    );
    ui.modal({ title: '模组体检', width: 780, body, actions: [{ label: '关闭' }] });
    async function scan() {
      box.textContent = '扫描中…';
      const res = await api.invoke('builtin:modDoctor').catch((e) => ({ error: e.message }));
      const r = res || {};
      summary.innerHTML = '';
      summary.appendChild(el('span', { class: 'chip', text: 'Jar ' + (r.jars || 0) }));
      summary.appendChild(el('span', { class: 'chip', text: '识别 ' + (r.mods || 0) }));
      summary.appendChild(el('span', { class: 'chip ' + ((r.duplicates || []).length ? 'err' : 'ok'), text: '重复 ' + (r.duplicates || []).length }));
      summary.appendChild(el('span', { class: 'chip ' + ((r.missing || []).length ? 'err' : 'ok'), text: '缺依赖 ' + (r.missing || []).length }));
      box.innerHTML = '';
      if ((r.duplicates || []).length) {
        box.appendChild(el('div', { class: 'sect-label', text: '重复模组' }));
        for (const d of r.duplicates) box.appendChild(el('div', { class: 'plugin-list-row' },
          el('div', { class: 'plugin-list-main' }, el('b', { text: d.id }), el('div', { class: 'tiny faint', text: d.files.join(' / ') }))
        ));
      }
      if ((r.missing || []).length) {
        box.appendChild(el('div', { class: 'sect-label', text: '缺失依赖' }));
        for (const m of r.missing.slice(0, 60)) box.appendChild(el('div', { class: 'plugin-list-row' },
          el('div', { class: 'plugin-list-main' }, el('b', { text: m.mod + ' 缺少 ' + m.dep }), el('div', { class: 'tiny faint', text: m.file }))
        ));
      }
      if (!(r.duplicates || []).length && !(r.missing || []).length) {
        box.appendChild(el('div', { class: 'plugins-empty-mini' }, icon('check', 24), el('div', { text: '没有发现重复或缺失依赖' })));
      }
      if ((r.errors || []).length) {
        box.appendChild(el('div', { class: 'sect-label', text: '无法识别的 Jar' }));
        box.appendChild(el('div', { class: 'tiny faint', text: r.errors.join(' · ') }));
      }
    }
    scan();
  }

  function aiPlugin() {
    const input = el('textarea', { class: 'field plugin-ai-input', rows: 5, placeholder: '描述你想要的插件，例如：给启动页加一个番茄钟，点击按钮开始 25 分钟倒计时。' });
    const micBtn = el('button', { class: 'btn sm ghost', text: '按住说话 / 点击语音' });
    const genBtn = el('button', { class: 'btn sm primary', text: 'AI 生成插件' });
    const status = el('div', { class: 'tiny faint', text: 'AI 会生成 plugin.json 和 index.js，预览确认后再安装。' });
    const preview = el('div', { class: 'plugin-ai-preview', style: { display: 'none' } });
    const installBtn = el('button', { class: 'btn sm primary', text: '安装并启用', style: { display: 'none' } });
    let generated = null;

    const body = el('div', { class: 'col', style: { gap: '8px' } },
      el('div', { class: 'tiny faint', text: '说出或输入需求，AI 读取后生成对应插件代码。插件会安装在本地插件目录。' }),
      input,
      el('div', { class: 'row', style: { gap: '6px' } }, micBtn, genBtn, el('div', { class: 'spacer' }), status),
      preview,
      el('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, installBtn),
      el('div', { class: 'tiny faint', text: '生成代码会在启动器内运行，拥有启动器同等权限；安装前请先阅读预览。' })
    );
    const modal = ui.modal({ title: 'AI 插件工坊', width: 760, body, actions: [{ label: '关闭' }], onClose: () => { stopSpeech(); try { api.invoke('speech:stop'); } catch (_) { /* ignore */ } } });

    let listening = false;
    let offs = [];
    function stopSpeech() {
      listening = false;
      micBtn.textContent = '按住说话 / 点击语音';
      for (const off of offs) { try { off(); } catch (_) { /* ignore */ } }
      offs = [];
    }
    micBtn.onclick = async () => {
      if (listening) {
        try { await api.invoke('speech:stop'); } catch (_) { /* ignore */ }
        stopSpeech();
        status.textContent = '已停止语音输入。';
        return;
      }
      stopSpeech();
      offs.push(api.on('speech:result', (p) => {
        const text = (p && p.text) || '';
        if (!text) return;
        input.value = (input.value + ' ' + text).trim();
        const conf = (p && p.confidence) || 0;
        status.textContent = '已识别（置信度 ' + Math.round(conf * 100) + '%）：' + text + '。如不准确可直接修改文字。';
      }));
      offs.push(api.on('speech:error', (p) => {
        const msg = (p && p.message) || '语音识别失败';
        status.textContent = '语音识别失败：' + msg;
        ui.toast('语音识别失败：' + msg + '，请直接输入文字', 'error', 7000);
      }));
      offs.push(api.on('speech:end', () => {
        listening = false;
        micBtn.textContent = '按住说话 / 点击语音';
        if (status.textContent.indexOf('已识别') < 0) status.textContent = '语音输入已结束。';
      }));
      try {
        await api.invoke('speech:start', { timeout: 25 });
        listening = true;
        micBtn.textContent = '正在听… 点击停止';
        status.textContent = '已启动 Windows 语音识别，请说话…';
      } catch (err) {
        stopSpeech();
        status.textContent = '语音识别启动失败：' + err.message;
        ui.toast('语音识别启动失败：' + err.message + '，请直接输入文字', 'error', 7000);
      }
    };

    genBtn.onclick = async () => {
      const text = input.value.trim();
      if (!text) return ui.toast('先描述你想要的插件', 'warn');
      genBtn.disabled = true; genBtn.textContent = '生成中…'; status.textContent = 'AI 正在生成插件…';
      try {
        const sys = [
          '你是 Pistil Launcher 的插件生成器。用户需求可能来自语音识别，个别词可能有误；请先按上下文理解真实意图，再生成插件。',
          '只输出一个 JSON 对象，不要 Markdown，不要解释。字段：id（小写英文+短横线）、name、description、code。',
          'code 是 index.js 的完整 JavaScript 内容，运行环境提供全局变量 PistilPlugin。',
          'PistilPlugin 可用方法：toast(msg, kind)、invoke(ipcName, args)、openPage(page)、registerTool({id,name,run})。',
          '插件会被立即执行；不要访问文件系统，不要发起网络请求，不要执行危险操作。',
          '如果需要界面，优先使用 PistilPlugin.toast 创建提示，或使用 window.O / PistilPlugin.openPage。',
          '示例：PistilPlugin.toast("插件已加载，点击启动器查看效果", "ok");'
        ].join('\n');
        const res = await api.invoke('assistant:chat', { messages: [{ role: 'system', content: sys }, { role: 'user', content: text }], withContext: false });
        const reply = (res && (res.reply || (res.v && res.v.reply))) || '';
        let raw = String(reply).trim();
        const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fence) raw = fence[1].trim();
        const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
        if (start >= 0 && end > start) raw = raw.slice(start, end + 1);
        const obj = JSON.parse(raw);
        if (!obj.code || !String(obj.code).trim()) throw new Error('AI 没有返回插件代码');
        generated = { id: obj.id || ('ai-' + Date.now()), name: obj.name || 'AI 插件', description: obj.description || text, code: String(obj.code) };
        preview.style.display = '';
        preview.innerHTML = '';
        preview.appendChild(el('div', { class: 'row', style: { gap: '8px' } }, el('b', { text: generated.name }), el('span', { class: 'chip', text: generated.id })));
        preview.appendChild(el('div', { class: 'tiny faint', text: generated.description }));
        preview.appendChild(el('pre', { class: 'plugin-code', text: generated.code }));
        installBtn.style.display = '';
        status.textContent = '生成完成，请确认代码后安装。';
      } catch (err) {
        status.textContent = '生成失败：' + (err.message || err);
        ui.toast('AI 生成失败：' + (err.message || err), 'error', 7000);
      } finally {
        genBtn.disabled = false; genBtn.textContent = 'AI 生成插件';
      }
    };

    installBtn.onclick = async () => {
      if (!generated) return;
      try {
        installBtn.disabled = true; installBtn.textContent = '安装中…';
        await api.invoke('plugins:create', generated);
        ui.toast('插件已安装并启用：' + generated.name, 'ok', 5000);
        modal.close();
        if (O.refresh) O.refresh();
      } catch (err) {
        ui.toast('安装失败：' + err.message, 'error', 7000);
        installBtn.disabled = false; installBtn.textContent = '安装并启用';
      }
    };
  }

  O.openBuiltinPlugin = function (id) {
    if (id === 'ai-plugin') aiPlugin();
    else if (id === 'seed-radar') seedRadar();
    else if (id === 'save-guard') saveGuard();
    else if (id === 'mod-doctor') modDoctor();
  };
})();
