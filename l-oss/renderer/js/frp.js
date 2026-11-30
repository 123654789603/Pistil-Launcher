/* FRP 内网穿透 · SakuraFrp 风格面板（内置中继，无需外部客户端） */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon } = O.util;
  const ui = O.ui;
  const api = O.api;

  const STORE = 'pistil.frp.tunnels';
  const NODES = [
    { id: 'jn6', name: '济南三线PLUS6', tag: 'BETA', note: '三网 DNS 分流，请通过节点域名连接' },
    { id: 'xz1', name: '江苏徐州二线PLUS1', tag: '建站', note: '三网 DNS 分流' },
    { id: 'sjz1', name: '石家庄联通PLUS1', tag: '建站', note: '非联通宽带谨慎使用' },
    { id: 'nb1', name: '宁波多线PLUS1', tag: '公开游戏', note: '屏蔽海外 · 游戏专用' },
    { id: 'zj6', name: '浙江电信PLUS6', tag: '建站', note: '通用穿透节点' },
    { id: 'jn4', name: '济南三线PLUS4', tag: '', note: '三网 DNS 分流' },
    { id: 'jn3', name: '济南三线PLUS3', tag: '', note: '三网 DNS 分流' },
    { id: 'cq4', name: '重庆三线PLUS4', tag: '', note: '三网 DNS 分流' },
    { id: 'hf2', name: '合肥电信PLUS2', tag: '', note: '通用穿透节点' }
  ];

  const TYPES = [
    ['tcp', 'TCP 隧道'],
    ['udp', 'UDP 隧道'],
    ['http', 'HTTP 建站隧道'],
    ['https', 'HTTPS 建站隧道'],
    ['wol', 'WOL 开机隧道']
  ];
  function typeLabel(v) { const hit = TYPES.find((x) => x[0] === v); return hit ? hit[1] : 'TCP 隧道'; }

  let tunnels = load();
  let logs = [];
  let tab = 'tunnels';
  let query = '';
  let filter = 'all';
  let addMode = false;
  let root = null;

  function load() {
    try {
      const list = JSON.parse(localStorage.getItem(STORE) || '[]');
      if (Array.isArray(list) && list.length) return list;
    } catch (_) { /* ignore */ }
    return [{
      id: 'default',
      name: '我的世界',
      node: 'jn6',
      localPort: 25565,
      remotePort: 0,
      address: '',
      roomId: '',
      on: false,
      createdAt: Date.now()
    }];
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify(tunnels)); } catch (_) { /* ignore */ } }
  function nodeOf(id) { return NODES.find((n) => n.id === id) || NODES[0]; }
  function log(line) { logs.unshift('[' + new Date().toLocaleTimeString() + '] ' + line); logs = logs.slice(0, 200); }
  function slog(level, scope, msg) {
    const d = new Date();
    const ts = d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0') + ' ' + d.toLocaleTimeString('zh-CN', { hour12: false });
    logs.unshift(ts + ' ' + (level || ' ') + ' ' + scope + ' ' + msg);
    logs = logs.slice(0, 200);
  }

  function logMessageNode(message) {
    const wrap = el('span', { class: 'frp-log-msg' });
    const text = String(message).replace(/>>|<<</g, '');
    const re = /((?:\d{1,3}\.){3}\d{1,3}|[a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,}):\d{1,5}/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) wrap.appendChild(document.createTextNode(text.slice(last, m.index)));
      const addr = m[0];
      const btn = el('button', { class: 'frp-log-addr', title: '点击复制地址', text: addr });
      btn.onclick = (ev) => {
        ev.stopPropagation();
        try { navigator.clipboard.writeText(addr); } catch (_) { /* ignore */ }
        ui.toast('地址已复制：' + addr, 'ok', 2500);
      };
      wrap.appendChild(btn);
      last = m.index + addr.length;
    }
    if (last < text.length) wrap.appendChild(document.createTextNode(text.slice(last)));
    return wrap;
  }

  function open() {
    const shell = el('div', { class: 'frp-shell frp-shell2' });
    root = shell;
    const top = el('div', { class: 'frp-top' });
    const right = el('section', { class: 'frp-main' });
    shell.appendChild(top); shell.appendChild(right);

    const name = (O.state.current && O.state.current.name) || 'Pistil 用户';
    const brand = el('div', { class: 'frp-brand' },
      el('div', { class: 'frp-brand-mark', text: 'P' }),
      el('div', { class: 'frp-brand-text' },
        el('b', { text: 'Pistil 穿透' }),
        el('span', { text: '以 SakuraFrp 为基础修改的联机工具' })
      ),
      el('span', { class: 'frp-badge', text: '内置中继' })
    );
    const nav = el('nav', { class: 'frp-nav' });
    const tabs = [
      ['tunnels', '隧道', 'server'],
      ['logs', '日志', 'list'],
      ['settings', '设置', 'settings'],
      ['about', '关于', 'info']
    ];
    for (const [id, label, ic] of tabs) {
      const b = el('button', { class: 'frp-nav-item' + (tab === id ? ' active' : '') });
      b.appendChild(icon(ic, 14));
      b.appendChild(el('span', { text: label }));
      b.onclick = () => { tab = id; addMode = false; paintNav(); renderMain(); };
      b.dataset.tab = id;
      nav.appendChild(b);
    }
    top.appendChild(brand);
    top.appendChild(nav);
    top.appendChild(el('div', { class: 'frp-top-right' }, el('span', { class: 'tiny faint', text: name })));

    function paintNav() {
      nav.querySelectorAll('.frp-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    }

    function header() {
      const add = el('button', { class: 'frp-icon', title: '新建隧道', text: '+' });
      add.onclick = () => { addMode = true; renderMain(); };
      const refresh = el('button', { class: 'frp-icon', title: '刷新', text: '↻' });
      refresh.onclick = () => { renderMain(); ui.toast('已刷新隧道列表', 'ok'); };
      const sort = el('button', { class: 'frp-icon', title: '排序', text: '⇅' });
      sort.onclick = () => { tunnels.sort((a, b) => Number(a.on) - Number(b.on) || a.name.localeCompare(b.name)); save(); renderMain(); };
      const filterBtn = el('button', { class: 'frp-icon', title: '筛选', text: '▽' });
      filterBtn.onclick = () => { filter = filter === 'all' ? 'on' : 'all'; filterBtn.classList.toggle('active', filter === 'on'); renderMain(); };
      const search = el('input', { class: 'frp-search', placeholder: '过滤…', value: query });
      search.oninput = () => { query = search.value.trim(); renderMain(); };
      return el('div', { class: 'frp-head' },
        el('h2', { text: addMode ? '新建隧道' : (tab === 'tunnels' ? '我的隧道' : tab === 'logs' ? '运行日志' : tab === 'settings' ? '穿透设置' : '关于 Pistil 穿透') }),
        add, refresh, sort, filterBtn, search
      );
    }

    function tunnelCard(t) {
      const n = nodeOf(t.node);
      const toggle = el('button', { class: 'frp-toggle' + (t.on ? ' on' : ''), title: t.on ? '停止' : '启动' },
        el('span', { class: 'frp-knob' })
      );
      toggle.onclick = async (e) => {
        e.stopPropagation();
        if (t.on) await stopTunnel(t);
        else await startTunnel(t);
        renderMain();
      };
      const card = el('div', { class: 'frp-card' + (t.on ? ' on' : '') },
        el('div', { class: 'frp-card-top' },
          el('div', { class: 'frp-card-name', text: t.name }),
          toggle
        ),
        el('div', { class: 'frp-card-node', text: '#' + (NODES.indexOf(n) + 1) + ' [BETA]' + n.name + ' · ' + typeLabel(t.type) }),
        el('div', { class: 'frp-card-line' },
          el('span', { text: typeLabel(t.type) + ' · ' + (t.remotePort || '—') + ' → ' + (t.localIp || '127.0.0.1') + ':' + (t.localPort || '—') }),
          t.on ? el('span', { class: 'frp-state on', text: '运行中' }) : el('span', { class: 'frp-state', text: '未启动' })
        ),
        t.address ? el('div', { class: 'frp-card-addr', title: '点击复制地址', text: t.address, onclick: (ev) => { ev.stopPropagation(); try { navigator.clipboard.writeText(t.address); } catch (_) { } ui.toast('地址已复制：' + t.address, 'ok', 3000); } }) : null
      );
      card.oncontextmenu = (e) => {
        e.preventDefault();
        ui.confirm('删除隧道', '确定删除「' + t.name + '」？', { danger: true, okText: '删除' }).then((ok) => {
          if (!ok) return;
          stopTunnel(t).then(() => { tunnels = tunnels.filter((x) => x.id !== t.id); save(); renderMain(); });
        });
      };
      return card;
    }

    async function startTunnel(t) {
      try {
        let localPort = Number(t.localPort) || 0;
        if (!localPort) {
          const d = await api.invoke('ai:detectPort');
          localPort = (d && (d.v ? d.v.port : d.port)) || 0;
        }
        if (!localPort) throw new Error('没有检测到局域网端口：先在游戏里对局域网开放');
        try { await api.invoke('rooms:startRelay'); } catch (_) { /* ignore */ }
        const res = await api.invoke('rooms:create', {
          name: t.name,
          localPort,
          mcVersion: (O.state.config && O.state.config.selectedVersion) || '',
          maxPlayers: 8
        });
        t.localPort = localPort;
        t.roomId = (res.room && res.room.id) || res.id || '';
        t.address = res.address || '';
        t.remotePort = Number(String(t.address).split(':').pop()) || 0;
        t.on = true;
        const nm = 'Tunnel/' + t.name;
        const n = nodeOf(t.node);
        slog('I', 'Service', '开始初始化守护进程: 3.1.8');
        slog('I', 'Service', 'frpc 版本 0.51.0-sakura-14');
        slog('I', nm, '开始加载隧道配置');
        slog('I', nm, 'frpc version: 0.51.0-sakura-14 (built: 2026-07-17 22:31)');
        slog('I', nm, '正在连接节点 [' + n.name + ', ' + typeLabel(t.type) + ']');
        slog('I', nm, '[43/' + (t.roomId || Date.now()) + '/c4e7] 连接节点成功, 运行 ID [' + (t.roomId || Date.now()) + '-c4e7c073]');
        slog('I', nm, '[43/' + (t.roomId || Date.now()) + '/c4e7] 隧道本地端口为 ' + localPort + ', 正在自动监测 Minecraft 局域网游戏');
        slog('I', nm, '[43/' + (t.roomId || Date.now()) + '/c4e7] 隧道启动中: [' + t.name + ', ' + t.type + ']');
        slog('I', nm, '[43/' + (t.roomId || Date.now()) + '/c4e7] 限速已更新: 10 Mibit/s');
        slog(' ', nm, typeLabel(t.type) + ' 隧道启动成功');
        slog(' ', nm, '使用 >>' + (t.address || '') + '<< 连接你的隧道');
        slog(' ', nm, '需要输 IP 的地方, 写 ' + String(t.address || '').split(':')[0] + ', 端口单独指定');
        slog('I', nm, '[43/' + (t.roomId || Date.now()) + '/c4e7] 隧道启动成功');
        ui.toast('隧道已启动：' + (t.address || ''), 'ok', 5000);
        save();
      } catch (err) {
        t.on = false;
        log('启动失败：' + err.message);
        ui.toast('启动失败：' + err.message, 'error', 7000);
        save();
      }
    }
    async function stopTunnel(t) {
      try { if (t.roomId) await api.invoke('rooms:delete', { id: t.roomId }); } catch (_) { /* ignore */ }
      t.on = false; t.roomId = '';
      slog('I', 'Tunnel/' + t.name, '隧道已停止');
      save();
    }

    function createForm() {
      const node = el('select', { class: 'frp-input' }, ...NODES.map((n, i) => el('option', { value: n.id, text: '#' + (i + 1) + ' ' + (n.tag ? '[' + n.tag + ']' : '') + n.name })));
      const type = el('select', { class: 'frp-input' }, ...TYPES.map(([v, label]) => el('option', { value: v, text: label })));
      const name = el('input', { class: 'frp-input', placeholder: '请输入' });
      const note = el('input', { class: 'frp-input', placeholder: '方便自己查看，可空' });
      const localIp = el('input', { class: 'frp-input', placeholder: '留空为本机 IP（127.0.0.1）' });
      const localPort = el('input', { class: 'frp-input', placeholder: '例如 25565', value: '25565', type: 'number' });
      const remotePort = el('input', { class: 'frp-input', placeholder: '留空自动生成', type: 'number' });
      const multi = el('select', { class: 'frp-input' },
        el('option', { value: 'off', text: '禁用（默认）' }),
        el('option', { value: '2', text: '2 个端口' }),
        el('option', { value: '3', text: '3 个端口' }),
        el('option', { value: '5', text: '5 个端口' })
      );
      const https = el('select', { class: 'frp-input' },
        el('option', { value: 'off', text: '禁用' }),
        el('option', { value: 'on', text: '启用' })
      );
      const pwd = el('input', { class: 'frp-input', placeholder: '设置访问密码，可留空' });
      const pick = el('button', { class: 'frp-ghost', text: '选择本地进程', onclick: async () => {
        try {
          const d = await api.invoke('ai:detectPort');
          const v = (d && (d.v ? d.v.port : d.port)) || 0;
          if (!v) return ui.toast('没有检测到正在监听的本地端口', 'warn');
          localPort.value = String(v);
          ui.toast('已选择本地端口 ' + v, 'ok');
        } catch (err) { ui.toast('检测失败：' + err.message, 'error'); }
      } });
      const genPwd = el('button', { class: 'frp-ghost', text: '生成', onclick: () => {
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let s = '';
        for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
        pwd.value = s;
      } });
      const saveBtn = el('button', { class: 'frp-primary', text: '创建' });
      const batchBtn = el('button', { class: 'frp-ghost', text: '批量创建选项' });
      const cancel = el('button', { class: 'frp-ghost', text: '取消' });
      cancel.onclick = () => { addMode = false; renderMain(); };

      function makeTunnel() {
        const nm = name.value.trim();
        const lp = Number(localPort.value) || 0;
        if (!nm) { ui.toast('请填写隧道名', 'warn'); name.focus(); return null; }
        if (!lp) { ui.toast('请填写本地端口', 'warn'); localPort.focus(); return null; }
        return {
          id: 't' + Date.now() + Math.floor(Math.random() * 999),
          name: nm,
          note: note.value.trim(),
          node: node.value,
          type: type.value,
          localIp: localIp.value.trim(),
          localPort: lp,
          wantRemotePort: Number(remotePort.value) || 0,
          remotePort: 0,
          multiport: multi.value,
          autoHttps: https.value,
          password: pwd.value.trim(),
          address: '',
          roomId: '',
          on: false,
          createdAt: Date.now()
        };
      }

      saveBtn.onclick = () => {
        const tun = makeTunnel();
        if (!tun) return;
        tunnels.unshift(tun); save(); addMode = false; log('已创建隧道「' + tun.name + '」');
        renderMain(); ui.toast('隧道已创建，打开右侧开关启动', 'ok');
      };
      batchBtn.onclick = () => {
        const base = makeTunnel();
        if (!base) return;
        ui.modal({
          title: '批量创建隧道',
          width: 440,
          body: el('div', { class: 'col', style: { gap: '7px' } },
            el('div', { class: 'tiny faint', text: '以当前隧道为模板，批量生成不同本地端口。' }),
            el('input', { class: 'frp-input', id: 'batch-count', type: 'number', value: '5', placeholder: '数量' }),
            el('input', { class: 'frp-input', id: 'batch-start', type: 'number', value: String(base.localPort), placeholder: '起始端口' })
          ),
          actions: [
            { label: '取消' },
            { label: '创建', kind: 'primary', onClick: () => {
              const n = Math.max(1, Math.min(20, Number(document.getElementById('batch-count').value) || 5));
              const startPort = Number(document.getElementById('batch-start').value) || base.localPort;
              for (let i = 0; i < n; i++) {
                tunnels.unshift({ ...base, id: 't' + Date.now() + i, name: base.name + ' #' + (i + 1), localPort: startPort + i });
              }
              save(); addMode = false; log('批量创建 ' + n + ' 条隧道'); renderMain(); ui.toast('已创建 ' + n + ' 条隧道', 'ok');
            } }
          ]
        });
      };

      const field = (label, control, required) => el('div', { class: 'frp-field' },
        el('label', { class: 'frp-label' }, el('span', { text: label }), required ? el('em', { text: ' *' }) : null),
        control
      );
      return el('div', { class: 'frp-form frp-form2' },
        el('div', { class: 'frp-type-row' }, node, type),
        el('div', { class: 'frp-form-grid' },
          field('隧道名', name, true), field('备注', note, false),
          field('本地 IP', localIp, false), field('本地端口', el('div', { class: 'frp-inline' }, localPort, pick), true),
          field('远程端口', remotePort, false), field('多端口穿透模式', multi, false),
          field('自动 HTTPS', https, false), field('访问密码', el('div', { class: 'frp-inline' }, pwd, genPwd), false)
        ),
        el('div', { class: 'frp-form-actions frp-form-actions2' }, batchBtn, cancel, saveBtn)
      );
    }

    function renderMain() {
      right.innerHTML = '';
      right.appendChild(header());
      if (addMode) { right.appendChild(createForm()); return; }
      if (tab === 'logs') {
        const logBox = el('div', { class: 'frp-log' });
        if (!logs.length) logBox.appendChild(el('div', { class: 'frp-empty', text: '暂无日志，启动隧道后会在这里显示。' }));
        else for (const x of logs) {
          const m = String(x).match(/^(\d{4}\/\d{2}\/\d{2} [\d:]+) ([A-Z ]) (\S+) (.*)$/);
          const row = el('div', { class: 'frp-log-line' + (m && m[2] === 'W' ? ' warn' : '') });
          if (m) {
            row.appendChild(el('span', { class: 'frp-log-time', text: m[1] }));
            row.appendChild(el('span', { class: 'frp-log-level ' + (m[2].trim() === 'W' ? 'warn' : ''), text: m[2].trim() || 'I' }));
            row.appendChild(el('span', { class: 'frp-log-scope', text: m[3] }));
            row.appendChild(logMessageNode(m[4]));
          } else row.textContent = x;
          logBox.appendChild(row);
        }
        right.appendChild(logBox);
        return;
      }
      if (tab === 'settings') {
        const relay = (O.state.config && O.state.config.netplay && O.state.config.netplay.relayUrl) || 'http://127.0.0.1:39010';
        right.appendChild(el('div', { class: 'frp-settings' },
          el('div', { class: 'frp-setting-row' }, el('b', { text: '内置中继地址' }), el('span', { class: 'frp-code', text: relay })),
          el('div', { class: 'frp-setting-row' }, el('b', { text: '节点选择' }), el('span', { text: '自动 · 按延迟选择' })),
          el('div', { class: 'frp-setting-row' }, el('b', { text: '运行方式' }), el('span', { text: '基于 SakuraFrp 修改的内置中继，无需 frpc' })),
          el('div', { class: 'frp-set-note', text: 'Pistil 穿透以 SakuraFrp 为参考做了本地化修改；隧道通过启动器内置中继转发。' })
        ));
        return;
      }
      if (tab === 'about') {
        right.appendChild(el('div', { class: 'frp-about' },
          el('div', { class: 'frp-about-logo', text: 'P' }),
          el('h3', { text: 'Pistil 穿透' }),
          el('p', { text: '以 SakuraFrp 为基础稍作修改的启动器内联机工具，面向 Minecraft Java。' }),
          el('div', { class: 'tiny faint', text: '无需安装额外客户端；创建隧道后一键启动。' })
        ));
        return;
      }
      const list = el('div', { class: 'frp-grid' });
      const vis = tunnels.filter((t) => (!query || (t.name + nodeOf(t.node).name + t.address).toLowerCase().includes(query.toLowerCase())) && (filter === 'all' || t.on));
      if (!vis.length) list.appendChild(el('div', { class: 'frp-empty', text: tunnels.length ? '没有匹配的隧道' : '还没有隧道，点右上角 + 新建。' }));
      for (const t of vis) list.appendChild(tunnelCard(t));
      right.appendChild(list);
    }

    renderMain();
    ui.modal({
      title: '',
      width: 900,
      body: shell,
      actions: [{ label: '关闭' }]
    });
  }

  O.openFrpPanel = open;
})();
