'use strict';
/* skinview3d 封装：成熟库负责 UV、左右肢体、头部、法线光照与动画。 */
(function () {
  const O = (window.O = window.O || {});

  function createViewer(stage, options = {}) {
    if (!window.skinview3d) return null;
    try {
      stage.innerHTML = '';
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
      stage.appendChild(canvas);
      const w = Math.max(80, stage.clientWidth);
      const h = Math.max(80, stage.clientHeight);
      const viewer = new window.skinview3d.SkinViewer({
        canvas,
        width: w,
        height: h,
        alpha: true,
        preserveDrawingBuffer: true
      });
      viewer.background = null;
      viewer.fov = 50;
      viewer.zoom = 0.92;

      let spin = false;
      let pose = options.pose || 'stand';
      let overlayOn = options.overlay === true;
      let destroyed = false;
      let currentSkin = '';
      let walkTimer = null;
      let walkPhase = 0;

      let controls = null;
      try {
        controls = window.skinview3d.createOrbitControls(viewer);
        controls.enableZoom = false;
        controls.enablePan = false;
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.autoRotateSpeed = 2.2;
        controls.addEventListener('start', () => {
          spin = false;
          if (controls) controls.autoRotate = false;
          emitSpin(false);
        });
        viewer.controls = controls;
      } catch (_) { /* ignore */ }

      function emitSpin(v) {
        try { stage.dispatchEvent(new CustomEvent('skin-spin-change', { detail: !!v })); } catch (_) { }
      }

      function applyOuter() {
        try { viewer.playerObject.skin.setOuterLayerVisible(overlayOn); } catch (_) { }
      }

      function idleAnimation(player) {
        if (!player || !player.skin) return;
        player.rotation.set(0, 0, 0);
        player.position.set(0, 0, 0);
        player.skin.head.rotation.set(0, 0, 0);
        player.skin.body.rotation.set(0, 0, 0);
        player.skin.leftArm.rotation.set(0, 0, 0.04);
        player.skin.rightArm.rotation.set(0, 0, -0.04);
        player.skin.leftLeg.rotation.set(0, 0, 0);
        player.skin.rightLeg.rotation.set(0, 0, 0);
        player.skin.leftLeg.position.z = 0;
        player.skin.rightLeg.position.z = 0;
      }

      function sneakAnimation(player) {
        if (!player || !player.skin) return;
        player.rotation.x = 0.42;
        player.position.set(0, -0.45, 0);
        player.skin.head.rotation.x = -0.2;
        player.skin.body.rotation.x = 0;
        player.skin.leftArm.rotation.x = -0.25;
        player.skin.rightArm.rotation.x = -0.25;
        player.skin.leftLeg.rotation.x = 0;
        player.skin.rightLeg.rotation.x = 0;
      }

      function stopWalk() { if (walkTimer) { clearInterval(walkTimer); walkTimer = null; } }

      function applyPose() {
        if (!window.skinview3d) return;

        stopWalk();
        const p = viewer.playerObject;
        if (pose === 'sneak') { sneakAnimation(p); return; }
        idleAnimation(p);
        if (pose === 'walk') {
          walkPhase = 0;
          walkTimer = setInterval(() => {
            const pl = viewer.playerObject; if (!pl || !pl.skin) return;
            walkPhase += 0.12;
            const a = Math.sin(walkPhase) * 0.5;
            pl.skin.leftArm.rotation.x = a;
            pl.skin.rightArm.rotation.x = -a;
            pl.skin.leftLeg.rotation.x = -a;
            pl.skin.rightLeg.rotation.x = a;
            pl.position.y = Math.abs(Math.sin(walkPhase)) * 0.4;
          }, 33);
        }
      }

      async function setSkin(url) {
        if (!url) return;
        try {
          const prep = await O.skinViewer.prepareSkin(url);
          currentSkin = (prep && prep.url) || url;
          await viewer.loadSkin(currentSkin, 'auto-detect');
          applyOuter();
          applyPose();
        } catch (_) { /* ignore */ }
      }

      function setModel() { /* skinview3d auto-detects slim/classic */ }
      function setPose(p) { pose = ['stand', 'walk', 'sneak'].includes(p) ? p : 'stand'; applyPose(); }
      function setOverlay(v) { overlayOn = !!v; applyOuter(); }
      function setSpin(v) {
        spin = !!v;
        try {
          if (controls) controls.autoRotate = spin;
          else viewer.autoRotate = spin;
        } catch (_) { }
      }
      function setScale() { resize(); }
      function resize() {
        if (destroyed || !stage.isConnected) return;
        const w = Math.max(80, stage.clientWidth);
        const h = Math.max(80, stage.clientHeight);
        try { viewer.setSize(w, h); } catch (_) { }
      }
      const ro = new ResizeObserver(resize);
      ro.observe(stage);
      resize();

      function destroy() {
        destroyed = true;
        stopWalk();
        try { ro.disconnect(); } catch (_) { }
        try { viewer.dispose(); } catch (_) { }
        try { stage.innerHTML = ''; } catch (_) { }
      }

      setTimeout(() => { if (!destroyed) resize(); }, 30);
      setOverlay(overlayOn);
      applyPose();

      return {
        element: stage,
        setSkin, setModel, setPose, setOverlay, setScale, setSpin,
        get skin() { return currentSkin; }, get model() { return 'auto'; },
        destroy
      };
    } catch (err) {
      console.error('[skinview]', err);
      return null;
    }
  }

  O.skinview = { createViewer };
})();
