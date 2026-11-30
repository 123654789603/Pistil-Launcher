/* 通用交互组件：Toast / Modal / Confirm / Prompt */
(function () {
  const O = (window.O = window.O || {});
  const { el } = O.util;

  const recentToasts = new Map();
function toast(message, kind = 'info', ttl = 3200) {
  const key = kind + '|' + String(message);
  const now = Date.now();
  if (recentToasts.get(key) && now - recentToasts.get(key) < 2500) return;
  recentToasts.set(key, now);
  if (recentToasts.size > 80) { for (const [k, v] of recentToasts) if (now - v > 10000) recentToasts.delete(k); }
    const layer = document.getElementById('layer-toast');
    if (!layer) return;
    const node = el('div', { class: `toast ${kind}` },
      el('div', { class: 'bar' }),
      el('div', { text: String(message) })
    );
    layer.appendChild(node);
    const close = () => {
      if (!node.isConnected) return;
      node.classList.add('out');
      setTimeout(() => node.remove(), 220);
    };
    node.addEventListener('click', close);
    setTimeout(close, ttl);
    while (layer.children.length > 5) layer.firstElementChild.remove();
    return close;
  }

  function modal({ title = '', body = '', actions = [], width, onClose } = {}) {
    const layer = document.getElementById('layer-modal');
    layer.innerHTML = '';
    const content = typeof body === 'string' ? el('div', { html: body }) : body;
    const foot = el('div', { class: 'modal-foot' });
    const box = el('div', { class: 'modal', style: width ? { width: width + 'px', maxWidth: 'calc(100vw - 60px)' } : null },
      el('div', { class: 'modal-head' },
        el('div', { class: 'mt', text: title }),
        el('button', { class: 'btn ghost icon', onclick: () => close(), html: '' }, O.util.icon('close', 14))
      ),
      el('div', { class: 'modal-body' }, content),
      foot
    );

    const close = () => {
      layer.classList.remove('show');
      layer.innerHTML = '';
      if (onClose) { try { onClose(); } catch (_) { /* ignore */ } }
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);

    for (const a of actions) {
      const btn = el('button', { class: `btn ${a.kind || ''}`, text: a.label, onclick: async (ev) => {
        if (a.onClick) {
          const keep = await a.onClick(ev, close);
          if (keep === false) return;
        }
        if (!a.keepOpen) close();
      } });
      foot.appendChild(btn);
    }
    if (!actions.length) foot.appendChild(el('button', { class: 'btn', text: '关闭', onclick: close }));
    layer.appendChild(box);
    layer.classList.add('show');
    layer.onclick = (e) => { if (e.target === layer) close(); };
    return { close, box, content };
  }

  function confirm(title, message, { danger = false, okText = '确定', cancelText = '取消' } = {}) {
    return new Promise((resolve) => {
      let answered = false;
      modal({
        title,
        body: el('div', { text: message, style: { lineHeight: '1.65' } }),
        onClose: () => { if (!answered) { answered = true; resolve(false); } },
        actions: [
          { label: cancelText, onClick: () => { answered = true; resolve(false); } },
          { label: okText, kind: danger ? 'danger' : 'primary', onClick: () => { answered = true; resolve(true); } }
        ]
      });
    });
  }

  function prompt({ title = '输入', label = '', value = '', placeholder = '', okText = '确定', multiline = false, type = 'text' } = {}) {
    return new Promise((resolve) => {
      let answered = false;
      const input = multiline
        ? el('textarea', { class: 'field', rows: 4, style: { width: '100%' }, placeholder })
        : el('input', { class: 'field', type, style: { width: '100%' }, placeholder });
      input.value = value || '';
      const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } },
        label ? el('div', { class: 'tiny muted', text: label }) : null,
        input
      );
      const done = (v) => { if (!answered) { answered = true; resolve(v); } };
      modal({
        title,
        body,
        onClose: () => done(null),
        actions: [
          { label: '取消', onClick: () => done(null) },
          { label: okText, kind: 'primary', onClick: () => done(input.value) }
        ]
      });
      setTimeout(() => { input.focus(); input.select && input.select(); }, 60);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !multiline) { done(input.value); document.getElementById('layer-modal').classList.remove('show'); document.getElementById('layer-modal').innerHTML = ''; }
      });
    });
  }

  async function busy(btn, fn) {
    if (!btn) return fn();
    const html = btn.innerHTML;
    const disabled = btn.disabled;
    btn.disabled = true;
    btn.innerHTML = '';
    btn.appendChild(el('span', { class: 'spin' }));
    try {
      return await fn();
    } finally {
      if (btn.isConnected) {
        btn.disabled = disabled;
        btn.innerHTML = html;
      }
    }
  }

  function empty(text, icon = 'package', sub = '') {
    return el('div', { class: 'empty' },
      el('div', { class: 'ico' }, O.util.icon(icon, 26)),
      el('div', { text }),
      sub ? el('div', { class: 'tiny', text: sub }) : null
    );
  }

  function switchEl(checked, onChange) {
    const node = el('div', { class: `switch ${checked ? 'on' : ''}` });
    node.addEventListener('click', () => {
      const next = !node.classList.contains('on');
      node.classList.toggle('on', next);
      try {
        node.classList.remove('pop');
        void node.offsetWidth;
        node.classList.add('pop');
        setTimeout(() => node.classList.remove('pop'), 460);
      } catch (_) { /* ignore */ }
      onChange(next);
    });
    return node;
  }

  function segmented(options, value, onChange) {
    const node = el('div', { class: 'segmented' });
    const render = (v) => {
      node.innerHTML = '';
      for (const opt of options) {
        node.appendChild(el('button', {
          class: opt.value === v ? 'active' : '',
          text: opt.label,
          onclick: () => { render(opt.value); onChange(opt.value); }
        }));
      }
    };
    render(value);
    return node;
  }

  function copy(text) {
    try {
      require('electron').clipboard.writeText(text);
      toast('已复制：' + (text.length > 42 ? text.slice(0, 42) + '…' : text), 'ok', 2000);
    } catch (_) {
      navigator.clipboard && navigator.clipboard.writeText(text).then(() => toast('已复制', 'ok'));
    }
  }

  O.ui = { toast, modal, confirm, prompt, busy, empty, switchEl, segmented, copy };
})();
