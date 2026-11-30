/* 皮肤 3D 展台：纯 CSS 3D 渲染 64x64 皮肤 */
(function () {
  const O = (window.O = window.O || {});

  // 远程皮肤由主进程抓取成 data URL，避免 CORS 导致纹理识别失败
  const localSkinCache = new Map();
  function toLocalSkinUrl(url) {
    const u = String(url || '');
    if (!u) return Promise.resolve('');
    if (/^(data:|file:|blob:)/i.test(u)) return Promise.resolve(u);
    if (!/^https?:/i.test(u)) return Promise.resolve(u);
    if (localSkinCache.has(u)) return localSkinCache.get(u);
    const task = (O && O.api && typeof O.api.invoke === 'function')
      ? O.api.invoke('skin:fetchUrl', { url: u }).then((r) => (r && r.dataUrl) || u).catch(() => u)
      : Promise.resolve(u);
    localSkinCache.set(u, task);
    if (localSkinCache.size > 200) {
      const first = localSkinCache.keys().next().value;
      if (first !== undefined) localSkinCache.delete(first);
    }
    return task;
  }

  const REGIONS_CLASSIC = {
    head: { front: [8, 8, 8, 8], back: [24, 8, 8, 8], right: [0, 8, 8, 8], left: [16, 8, 8, 8], top: [8, 0, 8, 8], bottom: [16, 0, 8, 8] },
    hat: { front: [40, 8, 8, 8], back: [56, 8, 8, 8], right: [32, 8, 8, 8], left: [48, 8, 8, 8], top: [40, 0, 8, 8], bottom: [48, 0, 8, 8] },
    body: { front: [20, 20, 8, 12], back: [32, 20, 8, 12], right: [16, 20, 4, 12], left: [28, 20, 4, 12], top: [20, 16, 8, 4], bottom: [28, 16, 8, 4] },
    jacket: { front: [20, 36, 8, 12], back: [32, 36, 8, 12], right: [16, 36, 4, 12], left: [28, 36, 4, 12], top: [20, 32, 8, 4], bottom: [28, 32, 8, 4] },
    armR: { front: [44, 20, 4, 12], back: [52, 20, 4, 12], right: [40, 20, 4, 12], left: [48, 20, 4, 12], top: [44, 16, 4, 4], bottom: [48, 16, 4, 4] },
    armL: { front: [36, 52, 4, 12], back: [44, 52, 4, 12], right: [32, 52, 4, 12], left: [40, 52, 4, 12], top: [36, 48, 4, 4], bottom: [40, 48, 4, 4] },
    legR: { front: [4, 20, 4, 12], back: [12, 20, 4, 12], right: [0, 20, 4, 12], left: [8, 20, 4, 12], top: [4, 16, 4, 4], bottom: [8, 16, 4, 4] },
    legL: { front: [20, 52, 4, 12], back: [28, 52, 4, 12], right: [16, 52, 4, 12], left: [24, 52, 4, 12], top: [20, 48, 4, 4], bottom: [24, 48, 4, 4] },
    sleeveR: { front: [44, 36, 4, 12], back: [56, 36, 4, 12], right: [40, 36, 4, 12], left: [48, 36, 4, 12], top: [44, 32, 4, 4], bottom: [48, 32, 4, 4] },
    sleeveL: { front: [52, 52, 4, 12], back: [60, 52, 4, 12], right: [48, 52, 4, 12], left: [56, 52, 4, 12], top: [52, 48, 4, 4], bottom: [56, 48, 4, 4] },
    pantsR: { front: [4, 36, 4, 12], back: [12, 36, 4, 12], right: [0, 36, 4, 12], left: [8, 36, 4, 12], top: [4, 32, 4, 4], bottom: [8, 32, 4, 4] },
    pantsL: { front: [4, 52, 4, 12], back: [12, 52, 4, 12], right: [0, 52, 4, 12], left: [8, 52, 4, 12], top: [4, 48, 4, 4], bottom: [8, 48, 4, 4] }
  };

  const REGIONS_SLIM = JSON.parse(JSON.stringify(REGIONS_CLASSIC));
  REGIONS_SLIM.armR = { front: [44, 20, 3, 12], back: [51, 20, 3, 12], right: [40, 20, 4, 12], left: [47, 20, 4, 12], top: [44, 16, 3, 4], bottom: [47, 16, 3, 4] };
  REGIONS_SLIM.armL = { front: [36, 52, 3, 12], back: [43, 52, 3, 12], right: [32, 52, 4, 12], left: [39, 52, 4, 12], top: [36, 48, 3, 4], bottom: [39, 48, 3, 4] };
  REGIONS_SLIM.sleeveR = { front: [44, 36, 3, 12], back: [55, 36, 3, 12], right: [40, 36, 4, 12], left: [47, 36, 4, 12], top: [44, 32, 3, 4], bottom: [47, 32, 3, 4] };
  REGIONS_SLIM.sleeveL = { front: [52, 52, 3, 12], back: [59, 52, 3, 12], right: [48, 52, 4, 12], left: [55, 52, 4, 12], top: [52, 48, 3, 4], bottom: [55, 48, 3, 4] };

  /* 生成一张默认皮肤（离线账号 / 加载失败时使用） */
  function defaultSkin(seed) {
    const c = document.createElement('canvas');
    c.width = 64; c.height = 64;
    const g = c.getContext('2d');
    let h = 0;
    for (const ch of String(seed || 'steve')) h = (h * 31 + ch.charCodeAt(0)) % 360;
    const hsl = (l, s = 58) => `hsl(${h}, ${s}%, ${l}%)`;
    const skin = '#d3a179';
    const skinDark = '#b7885f';
    const shirt = hsl(48);
    const shirtDark = hsl(38);
    const pants = hsl(26, 40);
    const shoe = hsl(22, 30);

    g.fillStyle = skin; g.fillRect(0, 0, 64, 64);
    // 头
    g.fillStyle = skin; g.fillRect(0, 0, 32, 16);
    g.fillStyle = hsl(12, 38); g.fillRect(0, 0, 32, 4);        // 头发
    g.fillStyle = hsl(12, 38); g.fillRect(8, 4, 8, 2);
    g.fillStyle = '#2b2b2b';
    g.fillRect(10, 11, 2, 2); g.fillRect(14, 11, 2, 2);       // 眼睛
    g.fillStyle = skinDark; g.fillRect(11, 15, 3, 1);          // 嘴
    // 身体
    g.fillStyle = shirt; g.fillRect(16, 16, 24, 16);
    g.fillStyle = shirtDark; g.fillRect(16, 28, 24, 4);
    // 手臂
    g.fillStyle = shirt; g.fillRect(40, 16, 16, 16);
    g.fillStyle = skin; g.fillRect(40, 24, 16, 8);
    // 腿
    g.fillStyle = pants; g.fillRect(0, 16, 16, 16);
    g.fillStyle = shoe; g.fillRect(0, 28, 16, 4);
    g.fillStyle = pants; g.fillRect(16, 48, 16, 16);
    g.fillStyle = shoe; g.fillRect(16, 60, 16, 4);
    g.fillStyle = pants; g.fillRect(0, 48, 16, 16);
    g.fillStyle = shoe; g.fillRect(0, 60, 16, 4);
    return c.toDataURL('image/png');
  }

  // 纹理坐标按 64×64 设计；HD 皮肤（128/256）要按比例放大区域
  function scaleRegion(region, k) {
    if (!region || k === 1) return region;
    return region.map((v) => Math.round(v * k));
  }

  function faceBg(url, texW, texH, region) {
    const k = (texW || 64) / 64;
    const [x, y, w, h] = scaleRegion(region, k);
    const sizeW = (texW / w) * 100;
    const sizeH = (texH / h) * 100;
    const denomW = texW - w;
    const denomH = texH - h;
    const posX = denomW > 0 ? (x / denomW) * 100 : 0;
    const posY = denomH > 0 ? (y / denomH) * 100 : 0;
    return {
      backgroundImage: `url("${url}")`,
      backgroundSize: `${sizeW}% ${sizeH}%`,
      backgroundPosition: `${posX}% ${posY}%`
    };
  }

  /**
   * 统一皮肤纹理：把 64×32 旧版皮肤转成 64×64（补齐左臂左腿），HD 保持原样并返回真实尺寸。
   * 返回 Promise<{url, width, height, legacy}>
   */
  const prepared = new Map();
  /**
   * 统一皮肤纹理：64×32 / 128×64 旧版会补齐左臂左腿；HD 保持原样。
   * 远程地址先经主进程转 data URL（LittleSkin 不带 CORS，否则尺寸识别会失败导致缺肢体）。
   */
  // 检查纹理区域是否有不透明像素
  function regionHasPixels(g, x, y, w, h, k) {
    try {
      const data = g.getImageData(x * k, y * k, w * k, h * k).data;
      let opaque = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 25) opaque++;
      return opaque > (w * h * k * k) * 0.02;
    } catch (_) {
      return true; // 读不到就当作有（避免误改）
    }
  }

  // 把 right 区域水平镜像到 left 区域（base 层）
  function mirrorRegion(g, img, src, dst, k) {
    try {
      g.save();
      g.translate((dst[0] + dst[2]) * k, dst[1] * k);
      g.scale(-1, 1);
      g.drawImage(img, src[0] * k, src[1] * k, src[2] * k, src[3] * k, 0, 0, src[2] * k, src[3] * k);
      g.restore();
      return true;
    } catch (_) { return false; }
  }

  // 方形皮肤：若左臂/左腿全透明，用右侧镜像补上（修复「缺胳膊少腿」）
  function repairLimbs(img, w) {
    try {
      const k = Math.max(1, Math.round(w / 64));
      const c = document.createElement('canvas');
      c.width = w; c.height = w;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 0, 0, w, w);
      let repaired = false;
      // 左臂 base 区域 (32,48,16,16) ← 右臂 (40,16,16,16) 镜像
      if (!regionHasPixels(g, 32, 48, 16, 16, k) && regionHasPixels(g, 40, 16, 16, 16, k)) {
        repaired = mirrorRegion(g, img, [40, 16, 16, 16], [32, 48, 16, 16], k) || repaired;
      }
      // 左腿 base 区域 (16,48,16,16) ← 右腿 (0,16,16,16) 镜像
      if (!regionHasPixels(g, 16, 48, 16, 16, k) && regionHasPixels(g, 0, 16, 16, 16, k)) {
        repaired = mirrorRegion(g, img, [0, 16, 16, 16], [16, 48, 16, 16], k) || repaired;
      }
      // 反向：右臂/右腿缺失时用左侧补（极少见但兼容）
      if (!regionHasPixels(g, 40, 16, 16, 16, k) && regionHasPixels(g, 32, 48, 16, 16, k)) {
        repaired = mirrorRegion(g, img, [32, 48, 16, 16], [40, 16, 16, 16], k) || repaired;
      }
      if (!regionHasPixels(g, 0, 16, 16, 16, k) && regionHasPixels(g, 16, 48, 16, 16, k)) {
        repaired = mirrorRegion(g, img, [16, 48, 16, 16], [0, 16, 16, 16], k) || repaired;
      }
      return repaired ? c.toDataURL('image/png') : '';
    } catch (_) { return ''; }
  }

  function prepareSkin(url) {
    if (!url) return Promise.resolve({ url: '', width: 64, height: 64, legacy: false });
    if (prepared.has(url)) return prepared.get(url);
    const task = (async () => {
      const src = await toLocalSkinUrl(url);
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const w = img.naturalWidth || 64;
          const h = img.naturalHeight || 64;
          const square = w === h && w >= 64;
          const legacy = !square && w >= 64 && h * 2 === w; // 64×32、128×64 等旧版
          if (!legacy) {
            // 方形纹理：检查并修复缺失的左侧肢体（很多 LittleSkin 皮肤是旧版转换来的）
            if (w === h && w >= 64) {
              const fixed = repairLimbs(img, w);
              if (fixed) { resolve({ url: fixed, width: w, height: h, legacy: false, repaired: true }); return; }
            }
            resolve({ url: src, width: w, height: h, legacy: false });
            return;
          }
          const k = Math.max(1, Math.round(w / 64));
          const c = document.createElement('canvas');
          c.width = w; c.height = w;
          const g = c.getContext('2d');
          g.imageSmoothingEnabled = false;
          try {
            g.drawImage(img, 0, 0, w, h);
            // 左臂 = 右臂镜像（现代布局 32,48）
            g.save();
            g.translate((32 + 16) * k, 48 * k);
            g.scale(-1, 1);
            g.drawImage(img, 40 * k, 16 * k, 16 * k, 16 * k, 0, 0, 16 * k, 16 * k);
            g.restore();
            // 左腿 = 右腿镜像（现代布局 16,48）
            g.save();
            g.translate((16 + 16) * k, 48 * k);
            g.scale(-1, 1);
            g.drawImage(img, 0, 16 * k, 16 * k, 16 * k, 0, 0, 16 * k, 16 * k);
            g.restore();
            resolve({ url: c.toDataURL('image/png'), width: w, height: w, legacy: true });
          } catch (_) {
            // 纹理被污染等情况：退回原地址（至少头像可用）
            resolve({ url: src, width: w, height: h, legacy: false });
          }
        };
        img.onerror = () => resolve({ url: src, width: 64, height: 64, legacy: false });
        img.src = src;
      });
    })();
    prepared.set(url, task);
    if (prepared.size > 300) {
      const firstKey = prepared.keys().next().value;
      if (firstKey !== undefined) prepared.delete(firstKey);
    }
    return task;
  }

  function collectorSupported(w, h) {
    return w === h && w >= 64 && (w === 64 || w === 128 || w === 256 || w === 512);
  }

  function buildBox(part, box, regions, url, texW, texH, opts = {}) {
    const { w, h, d } = box;
    const pad = opts.pad || 0;
    const defs = [
      ['front', w, h, 0],
      ['back', w, h, 0],
      ['left', d, h, 0],
      ['right', d, h, 0],
      ['top', w, d, 0],
      ['bottom', w, d, 0]
    ];
    for (const [face, fw, fh] of defs) {
      const region = regions[face];
      if (!region) continue;
      const f = document.createElement('div');
      f.className = 'f';
      Object.assign(f.style, faceBg(url, texW, texH, region), {
        width: fw + 'px', height: fh + 'px',
        left: '50%', top: '50%',
        marginLeft: -(fw / 2) + 'px', marginTop: -(fh / 2) + 'px'
      });
      let t = '';
      if (face === 'front') t = `translateZ(${d / 2 + pad}px)`;
      else if (face === 'back') t = `rotateY(180deg) translateZ(${d / 2 + pad}px)`;
      else if (face === 'left') t = `rotateY(-90deg) translateZ(${w / 2 + pad}px)`;
      else if (face === 'right') t = `rotateY(90deg) translateZ(${w / 2 + pad}px)`;
      else if (face === 'top') t = `rotateX(90deg) translateZ(${h / 2 + pad}px)`;
      else if (face === 'bottom') t = `rotateX(-90deg) translateZ(${h / 2 + pad}px)`;
      f.style.transform = t;
      part.appendChild(f);
    }
  }

  function createViewer(stage, options = {}) {
    let showOverlay = options.overlay !== false;
    let skin = options.skin || defaultSkin(options.name);
    let model = options.model === 'slim' ? 'slim' : 'classic';
    let pose = options.pose || 'stand';
    let poseTimer = null;
    let posePhase = 0;
    let yaw = -22;
    let spinning = options.spin !== false;
    let spinRaf = null;
    let spinLast = 0;
    let scale = options.scale || 3;
    let texW = 64;
    let texH = 64;
    let raf = null;

    const viewport = document.createElement('div');
    viewport.className = 'skin-viewport js-rotate';
    const modelEl = document.createElement('div');
    modelEl.className = 'skin-model';
    viewport.appendChild(modelEl);

    function clear() { modelEl.innerHTML = ''; }

    function spinTick(now) {
      if (!spinLast) spinLast = now;
      const dt = Math.min(80, now - spinLast);
      spinLast = now;
      if (spinning) yaw = (yaw + dt * 0.022) % 360;
      viewport.style.transform = 'rotateX(-8deg) rotateY(' + yaw + 'deg)';
      spinRaf = requestAnimationFrame(spinTick);
    }

    function limb(name, x, y, box, regions, swingClass, overlayRegions, parent) {
      const wrap = document.createElement('div');
      wrap.className = 'skin-limb';
      Object.assign(wrap.style, {
        position: 'absolute',
        left: '0px',
        top: '0px',
        width: box.w + 'px',
        height: box.h + 'px',
        marginLeft: -(box.w / 2) + 'px',
        transformStyle: 'preserve-3d',
        transform: `translate3d(${x}px, ${y}px, 0)`
      });
      const part = document.createElement('div');
      part.className = 'skin-part ' + name + ' ' + (swingClass || '');
      Object.assign(part.style, {
        position: 'absolute',
        left: '0px',
        top: '0px',
        width: box.w + 'px',
        height: box.h + 'px',
        transformStyle: 'preserve-3d',
        transformOrigin: 'center top'
      });
      buildBox(part, box, regions, skin, texW, texH, {});
      if (overlayRegions && texH >= 64 && showOverlay) {
        const overlay = document.createElement('div');
        overlay.className = 'skin-part skin-overlay';
        Object.assign(overlay.style, {
          width: box.w + 'px',
          height: box.h + 'px',
          left: '0px',
          top: '0px'
        });
        buildBox(overlay, box, overlayRegions, skin, texW, texH, { pad: 0.55 });
        part.appendChild(overlay);
      }
      wrap.appendChild(part);
      (parent || modelEl).appendChild(wrap);
      return part;
    }

    function render() {
      clear();
      modelEl.className = 'skin-model pose-' + pose;
      const regions = model === 'slim' ? REGIONS_SLIM : REGIONS_CLASSIC;
      const armW = model === 'slim' ? 3 : 4;
      const S = scale;
      // 单位换算：1 像素单位 = S px
      const head = { w: 8 * S, h: 8 * S, d: 8 * S };
      const body = { w: 8 * S, h: 12 * S, d: 4 * S };
      const arm = { w: armW * S, h: 12 * S, d: 4 * S };
      const leg = { w: 4 * S, h: 12 * S, d: 4 * S };

      // 模型整体垂直居中（总高 32 单位 = 32 * S）
      modelEl.style.transform = `translate3d(0, ${-16 * S}px, 0)`;

      const upper = document.createElement('div');
      upper.className = 'skin-upper';
      Object.assign(upper.style, {
        position: 'absolute', left: '0px', top: '0px', width: '0px', height: '0px',
        transformStyle: 'preserve-3d', transformOrigin: '0px ' + (20 * S) + 'px'
      });
      modelEl.appendChild(upper);

      // 头（含帽子层）
      const headWrap = limb('head', 0, 0, head, regions.head, undefined, undefined, upper);
      if (texH >= 64 && showOverlay) {
        const hat = document.createElement('div');
        hat.className = 'skin-part';
        Object.assign(hat.style, { width: head.w + 'px', height: head.h + 'px', left: '0px', top: '0px' });
        buildBox(hat, head, regions.hat, skin, texW, texH, { pad: 0.55 });
        headWrap.appendChild(hat);
      }
      // 身体 + 外套层
      const bodyWrap = limb('body', 0, 8 * S, body, regions.body, undefined, undefined, upper);
      if (texH >= 64 && showOverlay) {
        const jacket = document.createElement('div');
        jacket.className = 'skin-part';
        Object.assign(jacket.style, { width: body.w + 'px', height: body.h + 'px', left: '0px', top: '0px' });
        buildBox(jacket, body, regions.jacket, skin, texW, texH, { pad: 0.55 });
        bodyWrap.appendChild(jacket);
      }
      // 四肢
      limb('arm-r', -(4 * S + arm.w / 2), 8 * S, arm, regions.armR, 'swing-arm-r', regions.sleeveR, upper);
      limb('arm-l', (4 * S + arm.w / 2), 8 * S, arm, regions.armL, 'swing-arm-l', regions.sleeveL, upper);
      limb('leg-r', -(2 * S), 20 * S, leg, regions.legR, 'swing-leg-r', regions.pantsR);
      limb('leg-l', (2 * S), 20 * S, leg, regions.legL, 'swing-leg-l', regions.pantsL);

      // 四肢摆动轴心在顶部
      modelEl.querySelectorAll('.swing-arm-r, .swing-arm-l, .swing-leg-r, .swing-leg-l').forEach((el) => {
        el.style.transformOrigin = 'center top';
      });
      startPose();
    }
    function applyPose(angle = 0) {
      const armL = modelEl.querySelector('.swing-arm-l');
      const armR = modelEl.querySelector('.swing-arm-r');
      const legL = modelEl.querySelector('.swing-leg-l');
      const legR = modelEl.querySelector('.swing-leg-r');
      const upper = modelEl.querySelector('.skin-upper');
      for (const el of [armL, armR, legL, legR, upper]) { if (el) el.style.transform = ''; }
      modelEl.style.translate = '';
      modelEl.style.rotate = '';
      modelEl.style.scale = '';
      if (pose === 'walk') {
        if (armL) armL.style.transform = 'rotateX(' + angle + 'deg)';
        if (armR) armR.style.transform = 'rotateX(' + (-angle) + 'deg)';
        if (legL) legL.style.transform = 'rotateX(' + (-angle * 0.9) + 'deg)';
        if (legR) legR.style.transform = 'rotateX(' + (angle * 0.9) + 'deg)';
        if (upper) upper.style.transform = 'rotateY(' + (Math.sin(posePhase * 0.5) * 3.2) + 'deg)';
      } else if (pose === 'sneak') {
        modelEl.style.translate = '0 18px';
        if (upper) upper.style.transform = 'rotateX(-20deg)';
        if (armL) armL.style.transform = 'rotateX(32deg)';
        if (armR) armR.style.transform = 'rotateX(32deg)';
        if (legL) legL.style.transform = 'rotateX(20deg)';
        if (legR) legR.style.transform = 'rotateX(20deg)';
      }
    }
    function startPose() {
      if (poseTimer) { clearInterval(poseTimer); poseTimer = null; }
      if (pose === 'walk') {
        posePhase = 0;
        poseTimer = setInterval(() => {
          posePhase += 0.18;
          const a = Math.sin(posePhase) * 24;
          applyPose(a);
          modelEl.style.translate = '0 ' + Math.abs(Math.sin(posePhase)) * 3 + 'px';
        }, 50);
      } else {
        applyPose(0);
      }
    }

    function mount() {
      stage.innerHTML = '';
      stage.appendChild(viewport);
      render();
    }

    async function loadTexture(url) {
      const src = await toLocalSkinUrl(url);
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => { texW = img.naturalWidth || 64; texH = img.naturalHeight || 64; resolve({ w: texW, h: texH }); };
        img.onerror = () => resolve(null);
        img.src = src;
      });
    }

    const api = {
      get element() { return stage; },
      async setSkin(url) {
        const prep = await prepareSkin(url);
        const info = await loadTexture(prep.url);
        skin = prep.url;
        if (info) { texW = info.w; texH = info.h; }
        render();
      },
      setModel(m) { model = m === 'slim' ? 'slim' : 'classic'; render(); },
      setPose(p) { pose = ['stand', 'walk', 'sneak'].includes(p) ? p : 'stand'; render(); },
      setSpin(v) { spinning = !!v; },
      setOverlay(v) { showOverlay = !!v; render(); },
      setScale(s) { scale = s; render(); },
      get skin() { return skin; },
      get model() { return model; },
      destroy() { if (poseTimer) clearInterval(poseTimer); poseTimer = null; if (spinRaf) cancelAnimationFrame(spinRaf); spinRaf = null; try { stage.innerHTML = ''; } catch (_) { /* ignore */ } }
    };

    skin = options.skin || '';
    mount();
    spinRaf = requestAnimationFrame(spinTick);
    if (skin) {
      loadTexture(skin).then((info) => { if (info) { texW = info.w; texH = info.h; } render(); });
    } else {
      skin = defaultSkin(options.name);
      api.setSkin(skin);
    }
    return api;
  }

  /**
   * PCL2 风格的皮肤头：取头部正面 8x8（含帽子覆盖层），像素放大，端正不倾斜
   */
  async function head3D(url, size = 32) {
    try {
      if (!url) return null;
      const prep = await prepareSkin(url);
      const src = prep && prep.url ? prep.url : url;
      const img = await new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = src;
      });
      if (!img) return null;
      const W = img.naturalWidth || 64;
      const sc = W / 64;
      // 像素放大倍数（8px 头 -> size 像素）
      const zoom = Math.max(1, Math.round(size / 8));
      const px = 8 * zoom;
      const c = document.createElement('canvas');
      c.width = px; c.height = px;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      // 正面脸
      g.drawImage(img, 8 * sc, 8 * sc, 8 * sc, 8 * sc, 0, 0, px, px);
      // 帽子/外层面（透明的部分自然不覆盖）
      try { g.drawImage(img, 40 * sc, 8 * sc, 8 * sc, 8 * sc, 0, 0, px, px); } catch (_) { /* ignore */ }
      c.style.width = size + 'px';
      c.style.height = size + 'px';
      c.style.imageRendering = 'pixelated';
      return c;
    } catch (_) { return null; }
  }

  O.skinViewer = { createViewer, defaultSkin, prepareSkin, faceBg, head3D };
})();
