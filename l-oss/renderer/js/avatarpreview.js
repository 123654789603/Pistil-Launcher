/* 头像悬停：展开完整 3D 皮肤，移开缩小消失 */
(function () {
  const O = (window.O = window.O || {});
  const { el } = O.util;
  let pop = null;
  let stage = null;
  let viewer = null;
  let showTimer = 0;
  let hideTimer = 0;
  let currentSkin = '';
  let pinned = false;
  let popupAnchor = null;

  function ensure() {
    if (pop) return;
    stage = el('div', { class: 'avatar-preview-stage' });
    pop = el('div', { class: 'avatar-preview' },
      stage,
      el('div', { class: 'avatar-preview-glow' }),
      el('button', { class: 'avatar-preview-close', text: '×', title: '关闭' })
    );
    document.body.appendChild(pop);
    pop.addEventListener('mouseenter', () => { clearTimeout(hideTimer); });
    pop.addEventListener('mouseleave', () => { if (!pinned) scheduleHide(120); });
    pop.querySelector('.avatar-preview-close').addEventListener('click', (e) => { e.stopPropagation(); pinned = false; hideNow(); });
  }

  function place(anchor) {
    if (!pop) return;
    const r = anchor.getBoundingClientRect();
    const w = 230, h = 330, gap = 12;
    let left = r.left - w - gap;
    if (left < 10) left = Math.min(window.innerWidth - w - 10, r.right + gap);
    let top = r.top - 12;
    top = Math.max(10, Math.min(window.innerHeight - h - 10, top));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    pop.style.transformOrigin = (left < r.left ? 'right top' : 'left top');
  }

  function show(anchor, skin, pin) {
    ensure();
    if (!pop) return;
    pinned = !!pin;
    popupAnchor = anchor;
    place(anchor);
    if (skin && skin !== currentSkin) {
      currentSkin = skin;
      try {
        if (viewer && viewer.destroy) viewer.destroy();
      } catch (_) { /* ignore */ }
      stage.innerHTML = '';
      try {
        const factory = O.skin3d || O.skinViewer;
        viewer = factory && factory.createViewer ? factory.createViewer(stage, { scale: 4.4, spin: true, overlay: true, skin }) : null;
      } catch (_) { viewer = null; }
    }
    pop.classList.remove('closing');
    pop.classList.toggle('pinned', pinned);
    requestAnimationFrame(() => pop.classList.add('show'));
  }

  function hideNow() {
    clearTimeout(hideTimer);
    if (!pop) return;
    pop.classList.remove('show');
    pop.classList.add('closing');
    setTimeout(() => { if (pop && !pop.classList.contains('show')) pop.classList.remove('closing'); }, 260);
  }

  function scheduleHide(ms) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!pop || pinned) return;
      pop.classList.remove('show');
      pop.classList.add('closing');
      setTimeout(() => { if (pop && !pop.classList.contains('show')) pop.classList.remove('closing'); }, 260);
    }, ms == null ? 140 : ms);
  }

  const selector = '[data-skin-hover]';

  function onEnter(e) {
    const anchor = e.target && e.target.closest ? e.target.closest(selector) : null;
    if (!anchor || (pop && pop.contains(anchor))) return;
    if (e.relatedTarget && anchor.contains(e.relatedTarget)) return;
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    const skin = anchor.getAttribute('data-skin') || anchor.getAttribute('data-skin-hover');
    if (!skin || skin === '1') return;
    showTimer = setTimeout(() => show(anchor, skin, false), 80);
  }

  function onLeave(e) {
    const anchor = e.target && e.target.closest ? e.target.closest(selector) : null;
    if (!anchor) return;
    if (e.relatedTarget && anchor.contains(e.relatedTarget)) return;
    clearTimeout(showTimer);
    scheduleHide(160);
  }

  document.addEventListener('pointerover', onEnter, true);
  document.addEventListener('pointerout', onLeave, true);

  document.addEventListener('click', (e) => {
    const anchor = e.target && e.target.closest ? e.target.closest(selector) : null;
    if (anchor) {
      const skin = anchor.getAttribute('data-skin') || anchor.getAttribute('data-skin-hover');
      if (!skin || skin === '1') return;
      e.preventDefault();
      e.stopPropagation();
      show(anchor, skin, true);
      return;
    }
    if (pinned && pop && !pop.contains(e.target)) { pinned = false; hideNow(); }
  }, true);

  window.addEventListener('scroll', () => { if (!pinned) scheduleHide(60); }, true);
  window.addEventListener('blur', () => scheduleHide(40));
})();
