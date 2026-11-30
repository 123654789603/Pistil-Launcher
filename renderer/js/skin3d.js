'use strict';
/* 3D 皮肤预览：Three.js + 真实法线光照。
 * 六个面各自使用独立材质，MeshStandardMaterial 按法线接受平行光/环境光，
 * 与 CSS 亮度滤镜不是同一条渲染路径。 */
(function () {
  if (!window.THREE) return;
  const THREE = window.THREE;

  const REGIONS = {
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
  const SLIM = JSON.parse(JSON.stringify(REGIONS));
  SLIM.armR = { front: [44, 20, 3, 12], back: [51, 20, 3, 12], right: [40, 20, 4, 12], left: [47, 20, 4, 12], top: [44, 16, 3, 4], bottom: [47, 16, 3, 4] };
  SLIM.armL = { front: [36, 52, 3, 12], back: [43, 52, 3, 12], right: [32, 52, 4, 12], left: [39, 52, 4, 12], top: [36, 48, 3, 4], bottom: [39, 48, 3, 4] };
  SLIM.sleeveR = { front: [44, 36, 3, 12], back: [55, 36, 3, 12], right: [40, 36, 4, 12], left: [47, 36, 4, 12], top: [44, 32, 3, 4], bottom: [47, 32, 3, 4] };
  SLIM.sleeveL = { front: [52, 52, 3, 12], back: [59, 52, 3, 12], right: [48, 52, 4, 12], left: [55, 52, 4, 12], top: [52, 48, 3, 4], bottom: [55, 48, 3, 4] };

  const ORDER = ['right', 'left', 'top', 'bottom', 'front', 'back'];

  function createViewer(stage, options = {}) {
    try {
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      renderer.setClearColor(0x000000, 0);
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 0.95;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
      stage.innerHTML = '';
      stage.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 1000);
      camera.position.set(0, 20, 100);
      camera.lookAt(0, 17, 0);

      const root = new THREE.Group();
      root.scale.setScalar(1.25);
      root.rotation.y = THREE.MathUtils.degToRad(0);
      scene.add(root);

      const ambient = new THREE.AmbientLight(0xffffff, 0.38);
      scene.add(ambient);
      const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x3a414c, 0.45);
      scene.add(hemi);
      const key = new THREE.DirectionalLight(0xfff1dc, 1.15);
      key.position.set(16, 42, 52);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.left = -60;
      key.shadow.camera.right = 60;
      key.shadow.camera.top = 80;
      key.shadow.camera.bottom = -20;
      key.shadow.camera.near = 1;
      key.shadow.camera.far = 220;
      key.shadow.bias = -0.0005;
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x9fc4ff, 0.38);
      rim.position.set(-42, 22, -48);
      scene.add(rim);

      const shadowGeo = new THREE.PlaneGeometry(180, 180);
      const shadowMat = new THREE.ShadowMaterial({ opacity: 0.22 });
      const floor = new THREE.Mesh(shadowGeo, shadowMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.6;
      floor.receiveShadow = true;
      scene.add(floor);

      let skinImage = null;
      let capeImage = null;
      let capeMesh = null;
      let capeClock = 0;
      let paintLayer = 'base';
      let paintPart = 'all';
      let gridOn = false;
      let texW = 64, texH = 64;
      let model = options.model === 'slim' ? 'slim' : 'classic';
      let pose = options.pose || 'stand';
      let overlayOn = options.overlay === true;
      let spinning = options.spin === true;
      let spinRate = spinning ? 1 : 0;
      let overlayFade = 1;
      let overlayTarget = null;
      let skinPulse = 0;
      let skinToken = 0;
      let togglePulse = 0;
      let flashTimer = 0;
      let yaw = 0;
      let pitch = 0;
      let destroyed = false;
      let frame = 0;
      let last = 0;
      let phase = 0;
      let upper = null;
      let headPivot = null;
      const arms = {};
      const legs = {};

      function disposeGroup(g) {
        g.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) { if (m.map) m.map.dispose(); m.dispose(); }
          }
        });
      }

      function regionTexture(regions, face, overlay, flip) {
        const reg = regions[face];
        if (!reg) return null;
        const [x, y, w, h] = reg;
        const kx = texW / 64;
        const ky = texH / 64;
        const sw = Math.max(1, Math.round(w * kx));
        const sh = Math.max(1, Math.round(h * ky));
        const canvas = document.createElement('canvas');
        canvas.width = sw;
        canvas.height = sh;
        const g = canvas.getContext('2d');
        g.imageSmoothingEnabled = false;
        try {
          if (flip) { g.translate(sw, 0); g.scale(-1, 1); }
          g.drawImage(skinImage, Math.round(x * kx), Math.round(y * ky), sw, sh, 0, 0, sw, sh);
        } catch (_) { /* ignore */ }
        const t = new THREE.CanvasTexture(canvas);
        t.encoding = THREE.sRGBEncoding;
        t.magFilter = THREE.NearestFilter;
        t.minFilter = THREE.NearestFilter;
        t.generateMipmaps = false;
        return t;
      }

      function faceMaterial(regions, face, overlay, flip) {
        const map = regionTexture(regions, face, overlay, flip);
        return new THREE.MeshStandardMaterial({
          map: map || undefined, color: map ? 0xffffff : 0x000000,
          roughness: 0.82, metalness: 0.02,
          transparent: !!overlay, opacity: 1,
          alphaTest: overlay ? 0.02 : 0,
          depthWrite: !overlay, side: THREE.FrontSide
        });
      }

      function faceGrid(w, h) {
        const pts = [];
        for (let x = 0; x <= w; x += 1) { pts.push(new THREE.Vector3(x - w / 2, -h / 2, 0), new THREE.Vector3(x - w / 2, h / 2, 0)); }
        for (let y = 0; y <= h; y += 1) { pts.push(new THREE.Vector3(-w / 2, y - h / 2, 0), new THREE.Vector3(w / 2, y - h / 2, 0)); }
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        const mat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false });
        return new THREE.LineSegments(geo, mat);
      }

      function boxMesh(w, h, d, regions, overlay, frontFlip, part) {
        const group = new THREE.Group();
        const pad = overlay ? 0.28 : 0;
        const faces = [
          ['front', w, h, 0, 0, d / 2 + pad, 0, 0, 0, false],
          ['back', w, h, 0, 0, -d / 2 - pad, 0, Math.PI, 0, true],
          ['left', d, h, -w / 2 - pad, 0, 0, 0, -Math.PI / 2, 0, false],
          ['right', d, h, w / 2 + pad, 0, 0, 0, Math.PI / 2, 0, false],
          ['top', w, d, 0, h / 2 + pad, 0, -Math.PI / 2, 0, 0, false],
          ['bottom', w, d, 0, -h / 2 - pad, 0, Math.PI / 2, 0, 0, false]
        ];
        for (const [face, fw, fh, px, py, pz, rx, ry, rz, flip] of faces) {
          const flipped = !!(flip || (frontFlip && face === 'front'));
          const mat = faceMaterial(regions, face, overlay, flipped);
          const mesh = new THREE.Mesh(new THREE.PlaneGeometry(fw, fh), mat);
          const reg = regions[face] || [0, 0, 0, 0];
          mesh.userData.skinRegion = { x: reg[0], y: reg[1], w: reg[2], h: reg[3], overlay: !!overlay, flip: flipped, face, part: part || 'body' };
          mesh.position.set(px, py, pz);
          mesh.rotation.set(rx, ry, rz);
          mesh.castShadow = !overlay;
          mesh.receiveShadow = !overlay;
          group.add(mesh);
          if (gridOn && ((paintLayer === 'overlay') === !!overlay)) {
            try {
              const gm = faceGrid(fw, fh);
              gm.position.copy(mesh.position);
              gm.rotation.copy(mesh.rotation);
              const normal = new THREE.Vector3(0, 0, 1).applyEuler(mesh.rotation);
              gm.position.addScaledVector(normal, overlay ? 0.34 : 0.02);
              gm.userData.gridPart = part || 'body';
              group.add(gm);
            } catch (_) { /* ignore */ }
          }
        }
        return group;
      }

      function buildModel() {
        if (!skinImage) return;
        capeMesh = null;
        const old = root.children.slice();
        for (const c of old) { root.remove(c); disposeGroup(c); }
        const R = model === 'slim' ? SLIM : REGIONS;
        const armW = model === 'slim' ? 3 : 4;
        const armX = model === 'slim' ? 5.5 : 6;

        upper = new THREE.Group();
        upper.position.set(0, 12, 0);
        root.add(upper);

        headPivot = new THREE.Group();
        headPivot.position.set(0, 16, 0);
        upper.add(headPivot);
        const head = boxMesh(8, 8, 8, R.head, false, false, 'head');
        headPivot.add(head);
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(new THREE.BoxGeometry(8, 8, 8)),
          new THREE.LineBasicMaterial({ color: 0x18324a, transparent: true, opacity: 0.55 })
        );
        headPivot.add(outline);

        if (overlayOn) {
          const hat = boxMesh(8.6, 8.6, 8.6, R.hat, true, false, 'head');
          headPivot.add(hat);
        }

        const body = boxMesh(8, 12, 4, R.body, false, false, 'body');
        body.position.set(0, 6, 0);
        upper.add(body);

        if (overlayOn) {
          const jacket = boxMesh(8.6, 12.6, 4.6, R.jacket, true, false, 'body');
          jacket.position.set(0, 6, 0);
          upper.add(jacket);
        }

        function arm(sign, regions, overlayRegions, part) {
          const g = new THREE.Group();
          g.position.set(sign * armX, 12, 0);
          upper.add(g);
          const m = boxMesh(armW, 12, 4, regions, false, false, part);
          m.position.set(0, -6, 0);
          g.add(m);
          if (overlayOn) {
            const o = boxMesh(armW + 0.55, 12.55, 4.55, overlayRegions, true, false, part);
            o.position.set(0, -6, 0);
            g.add(o);
          }
          return g;
        }
        arms.r = arm(-1, R.armL, R.sleeveL, 'armL');
        arms.l = arm(1, R.armR, R.sleeveR, 'armR');

        function leg(sign, regions, overlayRegions, part) {
          const g = new THREE.Group();
          g.position.set(sign * 2, 12, 0);
          root.add(g);
          const m = boxMesh(4, 12, 4, regions, false, false, part);
          m.position.set(0, -6, 0);
          g.add(m);
          if (overlayOn) {
            const o = boxMesh(4.55, 12.55, 4.55, overlayRegions, true, false, part);
            o.position.set(0, -6, 0);
            g.add(o);
          }
          return g;
        }
        legs.r = leg(-1, R.legL, R.pantsL, 'legL');
        legs.l = leg(1, R.legR, R.pantsR, 'legR');

        if (capeImage) {
          try {
            const tex = new THREE.Texture(capeImage);
            tex.needsUpdate = true;
            tex.magFilter = THREE.NearestFilter;
            tex.minFilter = THREE.NearestFilter;
            tex.encoding = THREE.sRGBEncoding;
            const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, alphaTest: 0.05, roughness: 1, metalness: 0 });
            const cape = new THREE.Mesh(new THREE.PlaneGeometry(10, 16, 8, 12), mat);
            cape.position.set(0, 15.6, -2.72);
            cape.userData.base = new Float32Array(cape.geometry.attributes.position.array);
            capeMesh = cape;
            root.add(cape);
          } catch (_) { /* ignore */ }
        }
        applyPartVisibility();
        applyPose();
      }

      function clearPose() {
        if (upper) { upper.rotation.set(0, 0, 0); upper.position.set(0, 12, 0); }
        if (headPivot) headPivot.rotation.set(0, 0, 0);
        for (const g of [arms.r, arms.l]) if (g) g.rotation.set(0, 0, 0);
        for (const g of [legs.r, legs.l]) if (g) { g.rotation.set(0, 0, 0); g.position.z = 0; }
        root.position.y = 0;
      }

      function applyPose() {
        if (!upper) return;
        clearPose();
        if (pose === 'walk') return; // 由帧循环驱动
        if (pose === 'sneak') {
          root.position.y = -0.55;
          upper.rotation.x = 0.50;
          if (headPivot) headPivot.rotation.x = -0.34;
          if (arms.r) arms.r.rotation.x = -0.42;
          if (arms.l) arms.l.rotation.x = -0.42;
          if (legs.r) { legs.r.rotation.x = 0; legs.r.position.z = 2.0; }
          if (legs.l) { legs.l.rotation.x = 0; legs.l.position.z = 2.0; }
        }
      }

      function animate(now) {
        if (destroyed) return;
        if (!last) last = now;
        const dt = Math.min(64, now - last);
        last = now;
        spinRate += ((spinning ? 1 : 0) - spinRate) * Math.min(1, dt / 130);
        if (spinRate > 0.002) yaw = (yaw + spinRate * dt * 0.018) % 360;
        if (!dragging && (Math.abs(yawVel) > 0.02 || Math.abs(pitchVel) > 0.001)) {
          yaw += yawVel * (dt / 16);
          pitch = Math.max(-1.1, Math.min(1.1, pitch + pitchVel * (dt / 16)));
          yawVel *= 0.93;
          pitchVel *= 0.9;
          if (Math.abs(yawVel) < 0.02) yawVel = 0;
          if (Math.abs(pitchVel) < 0.001) pitchVel = 0;
        }
        root.rotation.y = THREE.MathUtils.degToRad(yaw);
        if (capeMesh && capeMesh.userData.base) {
          capeClock += (dt || 16) / 1000;
          const pos = capeMesh.geometry.attributes.position;
          const arr = pos.array;
          const baseArr = capeMesh.userData.base;
          for (let i = 0; i < arr.length; i += 3) {
            const bx = baseArr[i], by = baseArr[i + 1];
            const top = Math.max(0, Math.min(1, (by + 8) / 16));
            const sway = (1 - top) * (1 - top);
            arr[i] = bx + Math.sin(capeClock * 1.6 + by * 0.6) * 0.22 * sway;
            arr[i + 2] = -Math.abs(Math.sin(capeClock * 2.4 + bx * 0.7 + (8 - by) * 0.5)) * 0.55 * sway;
          }
          pos.needsUpdate = true;
          capeMesh.geometry.computeVertexNormals();
        }
        if (overlayTarget !== null) {
          overlayFade += (overlayTarget - overlayFade) * Math.min(1, dt / 170);
          root.traverse((o) => {
            const meta = o.userData && o.userData.skinRegion;
            if (!meta || !meta.overlay || !o.material) return;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) { m.transparent = true; m.opacity = Math.max(0, Math.min(1, overlayFade)); }
          });
          if (Math.abs(overlayTarget - overlayFade) < 0.02) {
            if (overlayTarget === 0) { overlayOn = false; overlayFade = 1; buildModel(); }
            overlayTarget = null;
          }
        }
        if (skinPulse > 0) skinPulse = Math.max(0, skinPulse - dt / 380);
        if (togglePulse > 0) togglePulse = Math.max(0, togglePulse - dt / 430);
        const pulse = 1 + skinPulse * 0.18 + togglePulse * 0.14;
        root.scale.setScalar(1.25 * viewZoom * pulse);
        root.rotation.z = Math.sin(togglePulse * Math.PI) * 0.09 + Math.sin(skinPulse * Math.PI) * 0.05;
        root.rotation.x = pitch;
        if (pose === 'walk' && upper) {
          phase += dt * 0.007;
          const a = Math.sin(phase) * 0.5;
          if (arms.r) arms.r.rotation.x = a;
          if (arms.l) arms.l.rotation.x = -a;
          if (legs.r) legs.r.rotation.x = -a * 0.9;
          if (legs.l) legs.l.rotation.x = a * 0.9;
          upper.rotation.y = Math.sin(phase * 0.5) * 0.05;
          root.position.y = Math.abs(Math.sin(phase)) * 0.5;
        }
        renderer.render(scene, camera);
        frame = requestAnimationFrame(animate);
      }

      let dragging = false;
      let dragX = 0;
      let dragY = 0;
      let dragYaw = 0;
      let dragPitch = 0;
      let paintMode = false;
      let paintHandler = null;
      let painting = false;
      let viewPanning = false;
      let viewDragX = 0;
      let viewDragY = 0;
      let viewZoom = 1;
      let yawVel = 0;
      let pitchVel = 0;
      let moveYaw = 0;
      let movePitch = 0;
      let lastMoveAt = 0;
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      function paintAt(e) {
        if (!paintHandler) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(root.children, true);
        for (const h of hits) {
          const meta = h.object.userData && h.object.userData.skinRegion;
          if (!meta || !h.uv) continue;
          if (paintLayer === 'overlay' ? !meta.overlay : meta.overlay) continue;
          if (paintPart !== 'all' && meta.part !== paintPart) continue;
          const u = meta.flip ? (1 - h.uv.x) : h.uv.x;
          const px = meta.x + u * meta.w;
          const py = meta.y + (1 - h.uv.y) * meta.h;
          try { paintHandler({ x: Math.floor(px), y: Math.floor(py), meta }); } catch (_) { /* ignore */ }
          break;
        }
      }

      function emitSpin(v) { try { stage.dispatchEvent(new CustomEvent('skin-spin-change', { detail: v })); } catch (_) { } }

      const canvas = renderer.domElement;
      canvas.style.touchAction = 'none';
      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        viewZoom = Math.max(0.55, Math.min(2.4, viewZoom * (e.deltaY > 0 ? 0.92 : 1.08)));
        root.scale.setScalar(1.25 * viewZoom);
      }, { passive: false });

      canvas.addEventListener('pointerdown', (e) => {
        if (e.shiftKey || e.button === 1) {
          viewPanning = true;
          viewDragX = e.clientX; viewDragY = e.clientY;
          try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
          e.preventDefault();
          return;
        }
        if (paintMode && e.button === 0) {
          painting = true;
          try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
          e.preventDefault();
          paintAt(e);
          return;
        }
        dragging = true;
        dragX = e.clientX;
        dragY = e.clientY;
        dragYaw = yaw;
        dragPitch = pitch;
        yawVel = 0; pitchVel = 0; moveYaw = yaw; movePitch = pitch; lastMoveAt = performance.now();
        spinning = false;
        emitSpin(false);
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
        e.preventDefault();
      });
      canvas.addEventListener('pointermove', (e) => {
        if (viewPanning) {
          root.position.x += (e.clientX - viewDragX) * 0.055;
          root.position.y -= (e.clientY - viewDragY) * 0.055;
          viewDragX = e.clientX; viewDragY = e.clientY;
          return;
        }
        if (painting) { paintAt(e); return; }
        if (!dragging) return;
        yaw = dragYaw + (e.clientX - dragX) * 0.38;
        pitch = Math.max(-1.1, Math.min(1.1, dragPitch + (e.clientY - dragY) * 0.004));
        const now = performance.now();
        const dtMove = Math.max(1, now - (lastMoveAt || now));
        yawVel = (yaw - moveYaw) / dtMove * 16;
        pitchVel = (pitch - movePitch) / dtMove * 16;
        moveYaw = yaw; movePitch = pitch; lastMoveAt = now;
      });
      function endDrag() { dragging = false; painting = false; viewPanning = false; }
      canvas.addEventListener('pointerup', endDrag);
      canvas.addEventListener('pointercancel', endDrag);
      canvas.addEventListener('pointerleave', endDrag);
      canvas.addEventListener('dblclick', () => { resetView(); });

      function resize() {
        const w = Math.max(80, stage.clientWidth);
        const h = Math.max(80, stage.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }

      const ro = new ResizeObserver(resize);
      ro.observe(stage);
      resize();

      function flash() {
        clearTimeout(flashTimer);
        try {
          stage.classList.add('skin-anim');
          flashTimer = setTimeout(() => stage.classList.remove('skin-anim'), 420);
        } catch (_) { /* ignore */ }
      }

      async function setSkin(url) {
        const prep = await window.O.skinViewer.prepareSkin(url || window.O.skinViewer.defaultSkin(options.name));
        const src = (prep && prep.url) || url;

        const img = await new Promise((resolve) => {
          const im = new Image();
          try { im.crossOrigin = 'anonymous'; } catch (_) { }
          im.onload = () => resolve(im);
          im.onerror = () => resolve(null);
          im.src = src;
        });
        if (!img) return;
        skinImage = img;
        texW = img.naturalWidth || (prep && prep.width) || 64;
        texH = img.naturalHeight || (prep && prep.height) || 64;
        buildModel();
      }

      function setCape(url) {
        if (!url) { capeImage = null; buildModel(); return; }
        const img = new Image();
        img.onload = () => { capeImage = img; buildModel(); };
        img.onerror = () => { capeImage = null; };
        img.src = url;
      }
      function setModel(m) { model = m === 'slim' ? 'slim' : 'classic'; buildModel(); }
      async function setSkinSmooth(url) {
        const token = ++skinToken;
        let overlay = null;
        try {
          while (stage.querySelector('.skin-snapshot')) stage.querySelector('.skin-snapshot').remove();
          const data = renderer.domElement.toDataURL('image/png');
          overlay = new Image();
          overlay.className = 'skin-snapshot';
          overlay.src = data;
          stage.appendChild(overlay);
        } catch (_) { overlay = null; }
        try { await setSkin(url); } catch (_) { /* ignore */ }
        if (!overlay || token !== skinToken) { if (overlay) overlay.remove(); return; }
        requestAnimationFrame(() => {
          overlay.style.opacity = '0';
          setTimeout(() => { try { overlay.remove(); } catch (_) { } }, 360);
        });
      }

      function setPose(p) { pose = ['stand', 'walk', 'sneak'].includes(p) ? p : 'stand'; phase = 0; applyPose(); togglePulse = 0.7; flash(); }
      function setOverlay(v) {
        const want = !!v;
        if (want === overlayOn && overlayTarget === null) return;
        togglePulse = 1;
        yawVel += 3.2;
        flash();
        if (want) {
          overlayOn = true;
          buildModel();
          overlayFade = 0;
          overlayTarget = 1;
          root.traverse((o) => {
            const meta = o.userData && o.userData.skinRegion;
            if (!meta || !meta.overlay || !o.material) return;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) { m.transparent = true; m.opacity = 0; }
          });
        } else {
          overlayTarget = 0;
          overlayFade = 1;
        }
      }
      function setScale() { resize(); }
      function setSpin(v) {
        if (spinning === !!v) return;
        spinning = !!v;
        togglePulse = 1;
        yawVel += spinning ? 4 : 1.5;
        flash();
      }
      function destroy() {
        destroyed = true;
        cancelAnimationFrame(frame);
        try { ro.disconnect(); } catch (_) { }
        renderer.dispose();
        try { stage.innerHTML = ''; } catch (_) { }
      }

      setTimeout(() => { if (!destroyed) frame = requestAnimationFrame(animate); }, 30);
      setTimeout(() => { if (!skinImage) setSkin(options.skin || window.O.skinViewer.defaultSkin(options.name)); }, 0);

      function setPaintMode(v) {
        paintMode = !!v;
        canvas.style.cursor = paintMode ? 'crosshair' : 'grab';
      }
      function setPaintHandler(fn) { paintHandler = typeof fn === 'function' ? fn : null; }
      function resetView() { yaw = 0; pitch = 0; yawVel = 0; pitchVel = 0; viewZoom = 1; root.position.set(0, 0, 0); root.scale.setScalar(1.25); }
      function setPaintLayer(v) { paintLayer = v === 'overlay' ? 'overlay' : 'base'; if (gridOn) buildModel(); }
      function applyPartVisibility() {
        root.traverse((o) => {
          const meta = o.userData && o.userData.skinRegion;
          if (meta) { o.visible = paintPart === 'all' || meta.part === paintPart; return; }
          if (o.userData && o.userData.gridPart) o.visible = paintPart === 'all' || o.userData.gridPart === paintPart;
        });
        if (capeMesh) capeMesh.visible = paintPart === 'all';
      }
      function setPaintPart(v) { paintPart = v || 'all'; applyPartVisibility(); }
      function setGrid(v) { gridOn = !!v; buildModel(); }

      return {
        element: stage,
        setSkin, setSkinSmooth, setCape, setModel, setPose, setOverlay, setScale, setSpin, setPaintMode, setPaintHandler, setPaintLayer, setPaintPart, setGrid, resetView,
        get skin() { return ''; }, get model() { return model; },
        destroy
      };
    } catch (err) {
      console.error('[skin3d]', err);
      return null;
    }
  }

  O.skin3d = { createViewer };
})();
