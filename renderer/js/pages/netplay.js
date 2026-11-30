/* 联机页：PistilLink / 开服 / 服务器 / 开黑房 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtAgo, debounce } = O.util;
  const ui = O.ui;
  const api = O.api;

  const serverState = { list: [], lines: {}, installing: false, consoleId: null };
  let pingCache = new Map();
  let unsubLog = null;
  let unsubState = null;
  let offRooms = null;
  let serverFilter = { edition: 'all', query: '' };

  const mcVersionOf = (versionId) => {
    const m = String(versionId || '').match(/(\d+\.\d+(?:\.\d+)?)/);
    return m ? m[1] : '';
  };

  async function rememberRoomInGame(room, address) {
    if (!address) return;
    const name = '开黑房 · ' + String((room && room.name) || '房间').slice(0, 40);
    try { await api.invoke('serverlist:add', { name, address }); } catch (_) { /* 游戏目录不可写时不影响开房 */ }
  }

  O.pages = O.pages || {};
  O.pages.netplay = {
    render(root) {
      const wrap = el('div', { class: 'netplay-wrap' });
      root.appendChild(wrap);

      const tabs = el('div', { class: 'netplay-tabs' });
      const roomPanel = el('div', { class: 'netplay-panel' });
      const serverPanel = el('div', { class: 'netplay-panel', style: { display: 'none' } });
      const listPanel = el('div', { class: 'netplay-panel', style: { display: 'none' } });
      const partyPanel = el('div', { class: 'netplay-panel', style: { display: 'none' } });
      const tabButtons = [];
      const showTab = (name) => {
        roomPanel.style.display = name === 'room' ? '' : 'none';
        serverPanel.style.display = name === 'server' ? '' : 'none';
        listPanel.style.display = name === 'list' ? '' : 'none';
        partyPanel.style.display = name === 'party' ? '' : 'none';
        for (const b of tabButtons) b.classList.toggle('primary', b.dataset.tab === name);
      };
      for (const [name, label] of [['room', '联机房间'], ['server', '开服'], ['list', '服务器'], ['party', '开黑房']]) {
        const b = el('button', { class: 'btn sm', 'data-tab': name, text: label, onclick: () => showTab(name) });
        tabButtons.push(b);
        tabs.appendChild(b);
      }
      wrap.appendChild(tabs);
      wrap.appendChild(roomPanel);
      wrap.appendChild(serverPanel);
      wrap.appendChild(listPanel);
      wrap.appendChild(partyPanel);

      roomPanel.appendChild(buildMethodSection(showTab));
      serverPanel.appendChild(buildServerCard());
      listPanel.appendChild(buildServersCard());
      if (O.party) partyPanel.appendChild(O.party.buildCard());
      showTab('room');

      // 服务器实时日志 / 运行状态（重复进页先解绑，避免叠加订阅）
      if (unsubLog) { try { unsubLog(); } catch (_) { /* ignore */ } }
      unsubLog = api.on('server:log', (p) => {
        if (!p) return;
        const arr = serverState.lines[p.id] || (serverState.lines[p.id] = []);
        arr.push({ line: p.line, level: p.level });
        if (arr.length > 500) arr.splice(0, arr.length - 500);
        const box = document.getElementById('console-' + p.id);
        if (box) {
          box.appendChild(el('div', { class: 'log-line ' + (p.level || ''), text: p.line }));
          box.scrollTop = box.scrollHeight;
        }
      });
      if (unsubState) { try { unsubState(); } catch (_) { /* ignore */ } }
      unsubState = api.on('server:state', () => refreshServerCard());

      // 房间状态变化时只重建 PistilLink 房间卡，避免整页重绘
      if (offRooms) { try { offRooms(); } catch (_) { /* ignore */ } }
      offRooms = O.on('rooms', () => {
        if (O.page !== 'netplay') return;
        refreshRoomCards();
      });

      refreshServers();
      return () => {
        if (unsubLog) { unsubLog(); unsubLog = null; }
        if (unsubState) { unsubState(); unsubState = null; }
        if (offRooms) { offRooms(); offRooms = null; }
      };
    }
  };

  function refreshRoomCards() {
    const rooms = document.getElementById('np-rooms-card');
    if (rooms) rooms.replaceWith(buildRoomsCard());
  }

  /* ---------------- 一键开服 ---------------- */
  function buildServerCard() {
    const card = el('div', { class: 'card', id: 'server-card' });
    card.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('server', 13), el('span', { text: '一键开服' })),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn soft sm', text: '部署新服务器', onclick: openDeployModal }, icon('plus', 12))
    ));
    const body = el('div', { class: 'card-body', id: 'server-list' });
    body.appendChild(el('div', { class: 'tiny faint', text: '正在读取…' }));
    card.appendChild(body);
    return card;
  }

  async function refreshServers() {
    try {
      const res = await api.invoke('server:list');
      serverState.list = res.servers || [];
    } catch (_) { serverState.list = []; }
    refreshServerCard();
  }

  function refreshServerCard() {
    const body = document.getElementById('server-list');
    if (!body) return;
    body.innerHTML = '';
    if (!serverState.list.length) {
      body.appendChild(ui.empty('还没有服务器', 'server', '点击右上角「部署新服务器」，一分钟起步'));
      return;
    }
    for (const s of serverState.list) {
      const row = el('div', { style: { padding: '9px 0', borderBottom: '1px dashed var(--card-border)' } });
      row.appendChild(el('div', { class: 'row' },
        el('span', { class: 'online-dot ' + (s.running ? '' : 'off') }),
        el('div', { style: { flex: '1', minWidth: '0' } },
          el('div', { style: { fontSize: '12.5px' }, text: s.name }),
          el('div', { class: 'tiny faint', text: `${s.kind} · ${s.mcVersion} · 端口 ${s.port} · ${s.memory} MB` })
        ),
        s.running
          ? el('button', { class: 'btn sm danger', text: '停止', onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = '停止中…';
            try { await api.invoke('server:stop', { id: s.id }); }
            catch (err) { ui.toast(err.message, 'error', 5000); btn.disabled = false; btn.textContent = '停止'; return; }
            let tries = 0;
            const tick = async () => {
              await refreshServers();
              const cur = serverState.list.find((x) => x.id === s.id);
              if (!cur || !cur.running || ++tries >= 12) clearInterval(timer);
            };
            const timer = setInterval(tick, 800);
            tick();
          } })
          : el('button', { class: 'btn sm primary', text: '启动', onclick: async (e) => {
            ui.busy(e.currentTarget, async () => {
              try { await api.invoke('server:start', { id: s.id }); ui.toast('服务器启动中…', 'ok'); setTimeout(refreshServers, 1200); }
              catch (err) { ui.toast(err.message, 'error', 6000); }
            });
          } }),
        el('button', { class: 'btn sm', text: '控制台', onclick: () => openConsole(s) }),
        el('button', { class: 'btn sm ghost', text: '目录', onclick: () => api.invoke('server:open', { id: s.id }) }),
        el('button', { class: 'btn ghost icon', title: '跨启动器联机（生成公开地址）', onclick: () => shareServer(s) }, icon('wifi', 13)),
        el('button', { class: 'btn ghost icon', title: '删除', onclick: async () => {
          const ok = await ui.confirm('删除服务器', `确定删除「${s.name}」及其世界数据吗？此操作不可恢复。`, { danger: true, okText: '删除' });
          if (!ok) return;
          await api.invoke('server:delete', { id: s.id });
          refreshServers();
        } }, icon('trash', 12))
      ));
      body.appendChild(row);
    }
  }

  async function openDeployModal() {
    const sel = (O.state.versions || []).find((v) => v.id === (O.state.config.selectedVersion || ''));
    const currentMc = sel ? (sel.mcVersion || mcVersionOf(sel.id)) : '';
    const mcSelect = el('select', { class: 'select', style: { width: '100%' } });
    const seenMc = new Set();
    const addMc = (id, installed) => {
      if (!id || seenMc.has(id)) return;
      seenMc.add(id);
      mcSelect.appendChild(el('option', { value: id, text: id + (installed ? ' · 已安装' : ' · 可下载') }));
    };
    for (const v of (O.state.versions || [])) addMc(v.mcVersion || mcVersionOf(v.id), true);
    addMc(currentMc, true);
    if (currentMc) mcSelect.value = currentMc;
    if (!mcSelect.options.length) mcSelect.appendChild(el('option', { value: '', text: '选择版本' }));

    const kindSeg = ui.segmented([
      { label: '原版', value: 'vanilla' },
      { label: 'Paper', value: 'paper' },
      { label: 'Purpur', value: 'purpur' },
      { label: 'Folia', value: 'folia' },
      { label: 'Fabric', value: 'fabric' },
      { label: 'Forge', value: 'forge' },
      { label: 'NeoForge', value: 'neoforge' },
    ], 'vanilla', () => {});
    kindSeg.style.flexWrap = 'wrap';
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '自动下载服务端核心、生成 eula.txt 与 server.properties，并注册到启动器。' }),
      el('div', { class: 'tiny faint', text: '服务器版本' }), mcSelect,
      el('div', { class: 'tiny faint', text: '选择未安装版本时，部署过程会自动下载对应服务端核心。' }),
      el('div', { class: 'tiny faint', text: '服务端类型' }), kindSeg,
      el('div', { class: 'row' },
        el('input', { class: 'field', id: 'svr-name', placeholder: '服务器名称（可选）', style: { flex: '1' } }),
        el('input', { class: 'field', id: 'svr-port', type: 'number', value: '25565', style: { width: '92px' }, title: '端口' }),
        el('input', { class: 'field', id: 'svr-mem', type: 'number', value: '2048', style: { width: '92px' }, title: '内存 MB' })
      ),
      el('div', { class: 'tiny faint', text: '默认 online-mode=false（离线可进），可在 server.properties 中修改。' })
    );
    api.invoke('versions:installable', { type: 'release', limit: 40 }).then((res) => {
      const before = mcSelect.value;
      for (const v of (res.versions || [])) addMc(v.id, false);
      if (!before) {
        const first = [...mcSelect.options].find((o) => o.value);
        if (first) mcSelect.value = first.value;
      }
    }).catch(() => { /* 离线时只用已安装版本 */ });
    ui.modal({
      title: '部署服务器',
      body,
      width: 560,
      actions: [
        { label: '取消' },
        { label: '开始部署', kind: 'primary', keepOpen: false, onClick: async () => {
          const mcVersion = mcSelect.value;
          if (!mcVersion) { ui.toast('先选择一个服务器版本', 'warn'); return false; }
          const kindBtn = kindSeg.querySelector('.active');
          const kind = kindBtn ? ({ '原版': 'vanilla', Paper: 'paper', Purpur: 'purpur', Folia: 'folia', Fabric: 'fabric', Forge: 'forge', NeoForge: 'neoforge' }[kindBtn.textContent.trim()] || 'vanilla') : 'vanilla';
          try {
            await api.invoke('server:install', {
              mcVersion,
              kind,
              name: document.getElementById('svr-name').value.trim(),
              port: Number(document.getElementById('svr-port').value) || 25565,
              memory: Number(document.getElementById('svr-mem').value) || 2048
            });
            ui.toast('服务器部署完成', 'ok');
            refreshServers();
          } catch (err) { ui.toast(err.message, 'error', 7000); return false; }
        } }
      ]
    });
  }

  function openConsole(s) {
    const box = el('div', { id: 'console-' + s.id, class: 'mono', style: { height: '300px', overflow: 'auto', background: 'rgba(0,0,0,.35)', border: '1px solid var(--card-border)', borderRadius: '9px', padding: '8px', fontSize: '11px', lineHeight: '1.55' } });
    for (const l of serverState.lines[s.id] || []) box.appendChild(el('div', { class: 'log-line ' + (l.level || ''), text: l.line }));
    const input = el('input', { class: 'field', placeholder: '输入服务器指令，例如 list / op Steve / say hi', style: { flex: '1' } });
    const sendCmd = async () => {
      if (!input.value.trim()) return;
      await api.invoke('server:command', { id: s.id, cmd: input.value.trim() });
      box.appendChild(el('div', { class: 'log-line', style: { color: 'var(--accent)' }, text: '> ' + input.value.trim() }));
      input.value = '';
      box.scrollTop = box.scrollHeight;
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCmd(); });
    const body = el('div', { class: 'col' }, box, el('div', { class: 'row', style: { gap: '6px' } }, input,
      el('button', { class: 'btn sm primary', text: '发送', onclick: sendCmd }),
      el('button', { class: 'btn sm', text: s.running ? '停止服务器' : '启动服务器', onclick: async () => {
        if (s.running) await api.invoke('server:stop', { id: s.id });
        else await api.invoke('server:start', { id: s.id }).catch((err) => ui.toast(err.message, 'error'));
      } })
    ));
    ui.modal({ title: '控制台 · ' + s.name, body, width: 640 });
    setTimeout(() => { box.scrollTop = box.scrollHeight; }, 80);
  }

  async function shareServer(s) {
    if (!s.running) {
      ui.toast('服务器还没有启动。先点「启动」，再开跨启动器房间。', 'warn', 6000);
      return;
    }
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', style: { lineHeight: '1.6' }, html: '把服务器端口注册到 TCP 中继，生成一个<b>任何启动器都能直接加入</b>的地址。服务器已使用 <span class="mono">online-mode=false</span>，PCL2 / HMCL / 官方启动器都可用离线账号进入。' }),
      el('input', { class: 'field', id: 'share-name', value: s.name, placeholder: '房间名' }),
      el('div', { class: 'tiny faint', text: '本机端口 ' + s.port + ' · ' + s.mcVersion + ' · 请确保中继在线' })
    );
    ui.modal({
      title: '跨启动器联机：' + s.name,
      body,
      actions: [{ label: '取消' }, { label: '生成地址', kind: 'primary', onClick: async () => {
        try {
          if (!(O.state.relay && O.state.relay.ok)) { try { await api.invoke('rooms:startRelay'); } catch (_) { } }
          const res = await api.invoke('rooms:create', { name: document.getElementById('share-name').value.trim() || s.name, localPort: s.port, mcVersion: s.mcVersion, maxPlayers: 10 });
          await rememberRoomInGame(res.room, res.address);
          O.reloadRooms().then(() => O.refresh());
          ui.modal({
            title: '跨启动器地址已生成',
            body: el('div', { class: 'col' },
              el('div', { class: 'tiny faint', text: '把这个地址发给好友。对方不需要安装 Pistil，在任意启动器的多人游戏里添加即可。' }),
              el('div', { class: 'mono', style: { fontSize: '16px', margin: '8px 0', wordBreak: 'break-all', color: 'var(--text)' }, text: res.address || '' }),
              el('div', { class: 'tiny faint', text: '服务器 online-mode=false；如果对方仍提示无效会话，检查是否连到了旧房间地址。' }),
              el('div', { class: 'tiny faint', text: '公网加入需要中继部署在公网，或把联机服务地址设为公网中继。' })
            ),
            actions: [
              { label: '复制地址', kind: 'primary', onClick: () => { ui.copy(res.address || ''); ui.toast('地址已复制', 'ok'); return false; } },
              { label: '关闭' }
            ]
          });
        } catch (err) { ui.toast(err.message, 'error', 7000); return false; }
      } }]
    });
  }

  const TC_NODES = ['tcp://225284.xyz:11010', 'tcp://et.sumnight.top:11010', 'wss://et.chinokou.cn', 'tcp://easytier.weiai.org.cn:11010'];

  function buildRoomsCard() {
    const card = el('div', { class: 'card', id: 'np-rooms-card' });
    const head = el('div', { class: 'card-head' });
    head.appendChild(el('div', { class: 'card-title' }, icon('wifi', 13), el('span', { text: '陶瓦跨启动器' }), el('span', { class: 'chip', id: 'tc-chip', text: '内置' })));
    head.appendChild(el('div', { class: 'spacer' }));
    head.appendChild(el('button', { class: 'btn ghost icon', title: '刷新', onclick: () => pollTc() }, icon('refresh', 13)));
    card.appendChild(head);
    const body = el('div', { class: 'card-body tight' });
    card.appendChild(body);
    let last = { running: false, state: { state: 'waiting' } };
    let ticking = false;
    async function call(name, payload) {
      try {
        ui.toast(name === 'terracotta:start' ? '正在启动陶瓦联机（首次会自动下载）…' : '正在处理…', 'info', 2600);
        await api.invoke(name, payload || {});
        await pollTc();
      } catch (err) { ui.toast(err.message || String(err), 'error', 7000); }
    }

    async function pollTc() {
      if (ticking) return;
      ticking = true;
      try {
        const r = await api.invoke('terracotta:status');
        last = r || last;
      } catch (_) { /* ignore */ }
      ticking = false;
      renderTc();
    }

    function openGame() {
      const versions = O.state.versions || [];
      const cur = versions.find((v) => v.id === (O.state.config && O.state.config.selectedVersion)) || versions[0];
      if (!cur) return ui.toast('还没有安装游戏版本', 'warn');
      api.invoke('launch:start', { versionId: cur.id }).catch((err) => ui.toast(err.message, 'error', 7000));
    }
    function openGuide() {
      ui.modal({
        title: '陶瓦跨启动器怎么用',
        width: 560,
        body: el('div', { class: 'col', style: { lineHeight: '1.7', fontSize: '12px' } },
          el('div', { text: '陶瓦是标准联机协议，HMCL / PCL2 / 官方启动器只要接入同一个邀请码，就在同一个虚拟局域网里。' }),
          el('div', { class: 'tiny faint', text: '房主：' }),
          el('div', { text: '1. 进入单人存档，按 Esc → 对局域网开放\n2. 回到这里点「创建房间」\n3. 复制 U/ 开头的邀请码发好友' }),
          el('div', { class: 'tiny faint', text: '好友：' }),
          el('div', { text: 'HMCL：设置 → 联机 → 陶瓦联机 → 输入邀请码\nPCL2：工具 → 联机 → 陶瓦联机 → 输入邀请码\n官方启动器：下载 Terracotta → 加入同一邀请码' }),
          el('div', { class: 'tiny faint', text: '加入成功后不用手填 IP，多人游戏里会直接出现房主的局域网世界。' }),
          el('div', { class: 'tiny faint', text: '如果好友启动器没有陶瓦：HMCL 请更新到 3.10.3+，PCL2 更新到最新版；旧版需要单独下载 Terracotta。' }),
          el('div', { class: 'tiny faint', text: '如果提示公共节点异常：EasyTier 官方节点近期不稳定，本启动器已附加 225284.xyz / et.sumnight.top 等可用节点；HMCL / PCL2 也更新到带修复的版本。' })
        ),
        actions: [{ label: '知道了' }]
      });
    }
    async function createNoTcAddress() {
      try {
        let port = O.state.lastLanPort;
        if (!port) {
          const d = await api.invoke('ai:detectPort');
          const v = (d && d.v) || d || {};
          port = v.port;
        }
        if (!port) return ui.toast('没有检测到局域网端口：先进入存档并对局域网开放', 'warn', 7000);
        if (!(O.state.relay && O.state.relay.ok)) { try { await api.invoke('rooms:startRelay'); } catch (_) { } }
        const res = await api.invoke('rooms:create', {
          name: (O.state.current && O.state.current.name ? O.state.current.name : '玩家') + ' 的联机房间',
          localPort: port,
          mcVersion: ((O.state.config && O.state.config.selectedVersion) || ''),
          maxPlayers: 10
        });
        const address = res.address || '';
        await rememberRoomInGame(res.room, address);
        ui.modal({
          title: '无陶瓦好友地址',
          width: 500,
          body: el('div', { class: 'col' },
            el('div', { class: 'tiny faint', text: '把这个地址发给没有陶瓦的启动器好友；对方不需要安装陶瓦，也不需要安装 Pistil。' }),
            el('div', { class: 'mono', style: { fontSize: '16px', margin: '8px 0', wordBreak: 'break-all', color: 'var(--text)' }, text: address }),
            el('div', { class: 'tiny faint', text: '对方在 PCL2 / HMCL / 官方启动器的多人游戏里添加这个地址。' }),
            el('div', { class: 'tiny faint', text: '本机中继适合同一局域网；公网好友需要把联机服务地址改成公网中继。' })
          ),
          actions: [
            { label: '复制地址', kind: 'primary', onClick: () => { ui.copy(address); ui.toast('地址已复制', 'ok'); return false; } },
            { label: '关闭' }
          ]
        });
      } catch (err) { ui.toast(err.message, 'error', 7000); }
    }

    let autoAddedGuest = '';
    async function autoGuestServer(url) {      if (!url || autoAddedGuest === url) return;
      autoAddedGuest = url;
      try { await api.invoke('serverlist:add', { name: '陶瓦联机', address: url }); } catch (_) { }
    }


    function renderTc() {
      if (!document.body.contains(body)) return;
      body.innerHTML = '';
      const st = (last && last.state) || {};
      const phase = last.running ? (st.state || 'waiting') : 'offline';
      const chip = document.getElementById('tc-chip');
      if (chip) {
        chip.textContent = phase === 'offline' ? '未启动' : (phase === 'host-ok' ? '房间已就绪' : phase === 'guest-ok' ? '已加入' : phase === 'exception' ? '异常' : '运行中');
        chip.className = 'chip ' + (phase === 'host-ok' || phase === 'guest-ok' ? 'ok' : phase === 'exception' ? 'err' : '');
      }

      if (phase === 'offline') {
        body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.7', marginBottom: '8px' }, text: '陶瓦跨启动器：房主进入存档 → 对局域网开放 → 创建房间；HMCL / PCL2 / 官方启动器加入同一个 U/ 邀请码即可，不需要手填 IP。' }));
        const steps = el('div', { class: 'tiny', style: { lineHeight: '1.7', marginBottom: '8px', color: 'var(--text-dim)' } },
          el('div', { text: '① 进入单人存档，Esc → 对局域网开放' }),
          el('div', { text: '② 回来点「启动陶瓦」→「创建房间」' }),
          el('div', { text: '③ 复制邀请码，好友在陶瓦里加入' })
        );
        body.appendChild(steps);
        const pg = (last && last.progress) || {};
        if (pg.phase && pg.phase !== 'idle') {
          const pct = pg.total ? Math.min(100, Math.round((pg.received || 0) / pg.total * 100)) : 0;
          const text = pg.phase === 'extracting' ? '正在解压陶瓦联机…'
            : pg.phase === 'starting-api' ? '正在启动本机陶瓦服务…'
              : '正在下载陶瓦联机 ' + (pg.total ? pct + '%' : '…') + (pg.total ? '（' + (pg.received / 1048576).toFixed(1) + ' / ' + (pg.total / 1048576).toFixed(1) + ' MB）' : '');
          body.appendChild(el('div', { class: 'tiny', style: { marginBottom: '5px' }, text }));
          if (pg.phase === 'download' && pg.total) {
            body.appendChild(el('div', { style: { height: '6px', borderRadius: '6px', background: 'rgba(255,255,255,.08)', overflow: 'hidden', marginBottom: '8px' } },
              el('div', { style: { width: pct + '%', height: '100%', background: 'var(--accent)', transition: 'width .2s ease' } })));
          }
          body.appendChild(el('button', { class: 'btn primary', text: '正在准备…', disabled: true }));
        } else {
          body.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
            el('button', { class: 'btn primary', text: '启动陶瓦', onclick: () => call('terracotta:start') }),
            el('button', { class: 'btn sm ghost', text: '跨启动器教程', onclick: openGuide })
          ));
        }
        return;
      }

      if (phase === 'waiting') {
        body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.7', marginBottom: '8px' }, text: '创建房间：先进入游戏「对局域网开放」，再点创建。加入房间：粘贴好友的陶瓦邀请码。开黑房负责语音/屏幕，陶瓦负责游戏网络，可同时开启。' }));
        body.appendChild(el('div', { class: 'row', style: { gap: '6px', marginBottom: '8px' } },
          el('button', { class: 'btn sm primary', style: { flex: '1' }, text: '创建房间', onclick: () => call('terracotta:host', { player: (O.state.current && O.state.current.name) || 'Pistil', nodes: TC_NODES }) }),
          el('button', { class: 'btn sm', text: '打开游戏', onclick: openGame }),
          el('button', { class: 'btn sm soft', text: '退出陶瓦', onclick: () => call('terracotta:stop') })
        ));
        const roomInput = el('input', { class: 'field', placeholder: '好友的陶瓦邀请码，例如 U/XXXX-XXXX-XXXX-XXXX', style: { flex: '1' } });
        body.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
          roomInput,
          el('button', { class: 'btn sm', text: '加入房间', onclick: () => call('terracotta:join', { room: roomInput.value.trim(), player: (O.state.current && O.state.current.name) || 'Pistil', nodes: TC_NODES }) }),
          el('button', { class: 'btn sm ghost', text: '教程', onclick: openGuide })
        ));
        return;
      }

      if (phase === 'host-scanning') {
        const port = O.state.lastLanPort;
        body.appendChild(el('div', { class: 'tiny', style: { lineHeight: '1.7', color: 'var(--gold, #f3d49a)' }, text: '还没有邀请码：先进入游戏存档，点「对局域网开放」，陶瓦扫描到端口后才会自动生成邀请码。' }));
        body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '5px' }, text: port ? '已检测到本机局域网端口 ' + port + '，正在等陶瓦扫描…' : '未检测到局域网端口：请先进入存档并对局域网开放。' }));
        body.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '8px', flexWrap: 'wrap' } },
          el('button', { class: 'btn sm primary', text: '打开游戏', onclick: openGame }),
          el('button', { class: 'btn sm', text: '重新扫描', onclick: () => call('terracotta:host', { player: (O.state.current && O.state.current.name) || 'Pistil', nodes: TC_NODES }) }),
          el('button', { class: 'btn sm soft', text: '取消', onclick: () => call('terracotta:reset') })
        ));
        return;
      }
      if (phase === 'host-starting') {
        body.appendChild(el('div', { class: 'tiny faint', text: '正在创建陶瓦房间，邀请码马上生成…' }));
        if (st.room) {
          body.appendChild(el('div', { class: 'mono', style: { fontSize: '15px', letterSpacing: '.08em', margin: '8px 0', color: 'var(--text)' }, text: st.room }));
          body.appendChild(el('button', { class: 'btn sm primary', text: '复制邀请码', onclick: () => { ui.copy(st.room); ui.toast('邀请码已复制', 'ok'); } }));
        }
        body.appendChild(el('button', { class: 'btn sm soft', style: { marginTop: '8px' }, text: '取消', onclick: () => call('terracotta:reset') }));
        return;
      }
      if (phase === 'host-ok') {
        body.appendChild(el('div', { class: 'tiny faint', text: '房间已就绪。把下面这个邀请码发给好友，HMCL / PCL2 / 官方启动器加入同一个码即可。' }));
        body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '6px' }, text: '跨启动器邀请码' }));
        body.appendChild(el('div', { class: 'mono', style: { fontSize: '17px', letterSpacing: '.1em', margin: '4px 0 8px', color: 'var(--text)', userSelect: 'all' }, text: st.room || '—' }));
        const members = (st.profiles || []).map((p) => p.name || p.machine_id).filter(Boolean);
        if (members.length) body.appendChild(el('div', { class: 'tiny faint', style: { marginBottom: '6px' }, text: '房内成员：' + members.join('、') }));
        body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.6', marginBottom: '6px' }, text: '好友在 HMCL：设置 → 联机 → 陶瓦联机；PCL2：工具 → 联机；官方启动器：Terracotta。加入同一邀请码后，多人游戏会直接出现你的局域网世界。' }));
        body.appendChild(el('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
          el('button', { class: 'btn sm primary', text: '复制邀请码', onclick: () => { ui.copy(st.room || ''); ui.toast('邀请码已复制，发给好友', 'ok'); } }),
          el('button', { class: 'btn sm', text: '导出好友加入包', title: '对方启动器没有陶瓦时，把这个文件夹发给他；双击 bat 就能加入', onclick: async () => {
            try {
              const r = await api.invoke('terracotta:exportGuest');
              const v = (r && r.v) || r || {};
              ui.toast('好友包已导出：' + (v.path || ''), 'ok', 8000);
            } catch (err) { ui.toast(err.message, 'error', 7000); }
          } }),
          el('button', { class: 'btn sm', text: '无陶瓦好友地址', title: '生成普通地址，PCL2 / HMCL 不加陶瓦也能进', onclick: createNoTcAddress }),
          el('button', { class: 'btn sm ghost', text: '教程', onclick: openGuide }),
          el('button', { class: 'btn sm danger', text: '关闭房间', onclick: () => call('terracotta:reset') })
        ));
        return;
      }
      if (phase === 'guest-connecting' || phase === 'guest-starting') {
        body.appendChild(el('div', { class: 'tiny faint', text: '正在加入房间' + (st.difficulty ? ' · 连接难度 ' + st.difficulty : '') + '…' }));
        body.appendChild(el('button', { class: 'btn sm soft', style: { marginTop: '8px' }, text: '取消', onclick: () => call('terracotta:reset') }));
        return;
      }
      if (phase === 'guest-ok') {
        const url = st.url || '127.0.0.1';
        autoGuestServer(url);
        body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.6' }, text: '已加入陶瓦虚拟局域网。重启游戏后，多人游戏里会直接出现房主的局域网世界；看不到就用下面的备用地址。' }));
        body.appendChild(el('div', { class: 'mono', style: { margin: '8px 0', fontSize: '13px' }, text: url }));
        body.appendChild(el('div', { class: 'row', style: { gap: '6px', flexWrap: 'wrap' } },
          el('button', { class: 'btn sm primary', text: '复制地址', onclick: () => ui.copy(url) }),
          el('button', { class: 'btn sm', text: '写入多人游戏', onclick: async () => {
            try {
              await api.invoke('serverlist:add', { name: '陶瓦联机', address: url });
              ui.toast('已写入多人游戏服务器列表，重启游戏后可见', 'ok', 5000);
            } catch (err) { ui.toast(err.message, 'error'); }
          } }),
          el('button', { class: 'btn sm ghost', text: '跨启动器教程', onclick: openGuide }),
          el('button', { class: 'btn sm danger', text: '离开房间', onclick: () => call('terracotta:reset') })
        ));
        return;
      }
      if (phase === 'exception') {
        const reasons = { 0: '连接不到房主，房间可能已关闭', 1: '与房主的连接中断', 2: '陶瓦网络崩溃', 3: '房主陶瓦网络崩溃', 4: '房主已退出存档', 5: '陶瓦协议错误' };
        body.appendChild(el('div', { style: { color: 'var(--red, #ff8b8b)', fontSize: '12px', marginBottom: '8px' }, text: reasons[st.type] || '陶瓦联机异常，请重试' }));
        body.appendChild(el('button', { class: 'btn sm', text: '返回待机', onclick: () => call('terracotta:reset') }));
      }
    }

    // 页面每次重建都清掉旧轮询
    if (window.__tcPoll) { clearInterval(window.__tcPoll); window.__tcPoll = 0; }
    window.__tcPoll = setInterval(() => { if (document.getElementById('np-rooms-card')) pollTc(); else { clearInterval(window.__tcPoll); window.__tcPoll = 0; } }, 1200);
    pollTc();
    return card;
  }


  /* ---------------- PistilLink ---------------- */
  async function openBuiltinTunnel(kind, showTab) {
    const isVox = kind === 'vox';
    const title = isVox ? 'VoxLink · 内置房间码联机' : 'Pistil 穿透 · 内置中继';
    const intro = isVox
      ? '不需要下载 VoxLink 客户端：启动器内置中继会生成房间码，好友在启动器里输入房间码即可加入。'
      : '不需要下载 frpc：启动器内置中继自动穿透 NAT，生成公网地址和房间码。';
    const log = el('div', { class: 'tiny faint', style: { lineHeight: '1.7', whiteSpace: 'pre-wrap', minHeight: '38px' }, text: '' });
    const joinInput = el('input', { class: 'field', placeholder: isVox ? '输入房间码，例如 AB12CD34' : '输入公网地址，例如 1.2.3.4:39501', style: { flex: '1' } });
    const joinBox = el('div', { class: 'col', style: { gap: '6px', marginTop: '8px' } },
      el('div', { class: 'sect-label', text: '好友加入' }),
      el('div', { class: 'row', style: { gap: '6px' } }, joinInput,
        el('button', { class: 'btn sm primary', text: '局域网加入', onclick: async () => {
          let raw = joinInput.value.trim().replace(/^(minecraft|https?):\/\//i, '');
          try {
            if (/^[A-Z0-9]{6,8}$/i.test(raw)) {
              await O.reloadRooms();
              const room = (O.state.roomList || []).find((r) => String(r.joinCode || '').toUpperCase() === raw.toUpperCase());
              if (!room) return ui.toast('没有找到这个房间码，房主需要先创建房间', 'warn', 6000);
              raw = room.address || (room.publicHost && room.publicPort ? room.publicHost + ':' + room.publicPort : '');
              if (!raw) return ui.toast('房间当前不在线，等房主重新上线后再试', 'warn', 6000);
            }
            if (!/^[^\s:]+:\d{1,5}$/.test(raw)) return ui.toast('请填写房间码或 IP:端口', 'warn', 6000);
            await api.invoke('pistil:guestStart', { address: raw, motd: isVox ? 'VoxLink' : 'Pistil 穿透' });
            ui.toast('已广播局域网世界，进入游戏后从「局域网世界」加入', 'ok', 6000);
          } catch (err) { ui.toast(err.message, 'error', 7000); }
        } })
      )
    );
    const body = el('div', { class: 'col', style: { gap: '8px' } },
      el('div', { class: 'tiny muted', style: { lineHeight: '1.65' }, text: intro }),
      el('div', { class: 'row', style: { gap: '6px' } },
        el('button', { class: 'btn sm primary', text: isVox ? '创建房间码' : '一键创建隧道', onclick: async (ev) => {
          ev.target.disabled = true;
          ev.target.textContent = '创建中…';
          try {
            let localPort = O.state.lastLanPort;
            if (!localPort) {
              const d = await api.invoke('ai:detectPort');
              localPort = (d && (d.v ? d.v.port : d.port)) || 0;
            }
            if (!localPort) throw new Error('没有检测到局域网端口：先在游戏里「对局域网开放」再试');
            try {
              const st = await api.invoke('rooms:status');
              if (!(st && (st.connected || (st.room && st.room.address)))) await api.invoke('rooms:startRelay');
            } catch (_) { try { await api.invoke('rooms:startRelay'); } catch (_) { } }
            const res = await api.invoke('rooms:create', {
              name: (isVox ? 'VoxLink' : 'Pistil 穿透') + ' · ' + ((O.state.current && O.state.current.name) || '玩家') + ' 的房间',
              localPort,
              mcVersion: (O.state.config && O.state.config.selectedVersion) || '',
              maxPlayers: 8
            });
            const address = res.address || '';
            const code = (res.room && res.room.joinCode) || res.joinCode || '';
            if (isVox) {
              try {
                const list = JSON.parse(localStorage.getItem('pistil.vox.rooms') || '[]') || [];
                list.unshift({ name: (res.room && res.room.name) || 'VoxLink 房间', code, address, on: true, at: Date.now() });
                localStorage.setItem('pistil.vox.rooms', JSON.stringify(list.slice(0, 20)));
              } catch (_) { /* ignore */ }
            }
            await rememberRoomInGame(res.room, address);
            log.innerHTML = '';
            log.appendChild(el('div', { class: 'tiny', text: '公网地址：' + (address || '生成失败') }));
            if (code) log.appendChild(el('div', { class: 'tiny', text: '房间码：' + code }));
            log.appendChild(el('div', { class: 'tiny faint', text: '好友不用下载任何东西；把地址或房间码发给他，在启动器里加入。' }));
            if (address) {
              log.appendChild(el('button', { class: 'btn sm', text: '复制地址', onclick: () => { ui.copy(address); ui.toast('地址已复制', 'ok'); } }));
            }
            ui.toast(isVox ? '房间已创建，把房间码发给好友' : '公网隧道已创建', 'ok', 6000);
            if (showTab) showTab('room');
          } catch (err) {
            log.textContent = '创建失败：' + err.message;
          } finally {
            ev.target.disabled = false;
            ev.target.textContent = isVox ? '创建房间码' : '一键创建隧道';
          }
        } }),
        el('span', { class: 'tiny faint', text: '房主需要先在游戏里对局域网开放' })
      ),
      joinBox,
      log
    );
    ui.modal({ title, width: 600, body, actions: [{ label: '关闭' }] });
  }

  /* ---------------- 联机方式选择 ---------------- */
  function buildJoinMethods(showTab) {
    const wrap = el('div', { class: 'card join-methods' });
    wrap.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('wifi', 13), el('span', { text: '选择联机方式' })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'chip', text: '推荐 PistilLink' })
    ));
    const body = el('div', { class: 'card-body tight join-method-grid' });
    const guide = (title, lines, link) => ui.modal({
      title, width: 540,
      body: el('div', { class: 'col', style: { lineHeight: '1.7', fontSize: '12px' } }, ...lines.map((x) => el('div', { class: 'tiny muted', text: x }))),
      actions: [
        link ? { label: '打开下载页', onClick: () => { api.invoke('sys:openExternal', link).catch(() => { }); return false; } } : null,
        { label: '知道了' }
      ].filter(Boolean)
    });
    const card = (title, desc, tag, primary, onClick) => {
      const b = el('button', { class: 'join-method' + (primary ? ' primary' : ''), onclick: onClick },
        el('div', { class: 'join-method-top' }, el('b', { text: title }), el('span', { class: 'chip' + (primary ? ' accent' : ''), text: tag })),
        el('div', { class: 'join-method-desc', text: desc }),
        el('div', { class: 'join-method-foot', html: '<span>选择</span><span>→</span>' })
      );
      return b;
    };
    body.appendChild(card('PistilLink', 'Pistil 自研内置联机：TCP 中继 + 局域网广播，邀请码 / 地址加入，无需第三方软件。', '内置中继', true, () => {
      showTab('room');
      const node = document.getElementById('np-self-card');
      if (node) node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    body.appendChild(card('Pistil 穿透', '以 SakuraFrp 为基础稍作修改的联机工具，启动器内置中继，无需额外客户端。', 'Pistil', false, () => {
      if (O.openFrpPanel) O.openFrpPanel();
      else openBuiltinTunnel('frp', showTab);
    }));
    body.appendChild(card('VoxLink 联机', 'VoxLink 式房间码联机，使用 Pistil 内置中继，无需安装 VoxLink 客户端。', '房间码', false, () => {
      openBuiltinTunnel('vox', showTab);
      return;
      guide('VoxLink 联机', [
        '1. 打开 VoxLink 客户端并创建房间。',
        '2. 把 6 位房间码发给好友。',
        '3. 好友输入房间码加入同一虚拟局域网。',
        '4. 在 Minecraft 多人游戏里连接房主的局域网地址。',
        'Pistil 目前内置 PistilLink 与陶瓦联机；VoxLink 以外部客户端方式接入。'
      ], 'https://github.com/voxelprism/VoxLink');
    }));
    body.appendChild(card('陶瓦联机', 'Terracotta + EasyTier 协议，跨 HMCL / PCL2 / 官方启动器，首次自动下载组件。', '跨启动器', false, () => {
      showTab('tc');
    }));
    wrap.appendChild(body);
    return wrap;
  }

  /* ---------------- 联机方式：独立房间选择 ---------------- */
  function buildMethodSection(showTab) {
    const card = el('div', { class: 'card method-section' });
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('wifi', 13), el('span', { text: '联机方式' })),
      el('div', { class: 'spacer' }),
      el('span', { class: 'chip accent', text: '每种方式独立房间' })
    );
    const tabs = el('div', { class: 'method-tabs' });
    const body = el('div', { class: 'method-body' });
    card.appendChild(head);
    card.appendChild(tabs);
    card.appendChild(body);
    const defs = [
      ['pistillink', 'PistilLink', '内置中继'],
      ['pistilfrp', 'Pistil 穿透', 'SakuraFrp 修改'],
      ['voxlink', 'VoxLink', '房间码'],
      ['terracotta', '陶瓦联机', '跨启动器']
    ];
    let active = 'pistillink';
    const btns = [];
    function select(name) {
      active = name;
      for (const b of btns) b.classList.toggle('active', b.dataset.m === name);
      body.innerHTML = '';
      if (name === 'pistillink') body.appendChild(buildSelfCard());
      else if (name === 'pistilfrp') body.appendChild(buildFrpRoomsCard());
      else if (name === 'voxlink') body.appendChild(buildVoxRoomsCard());
      else body.appendChild(buildRoomsCard());
    }
    for (const [id, label, tag] of defs) {
      const b = el('button', { class: 'method-tab', 'data-m': id, onclick: () => select(id) },
        el('b', { text: label }),
        el('span', { text: tag })
      );
      btns.push(b);
      tabs.appendChild(b);
    }
    select(active);
    return card;
  }

  function buildFrpRoomsCard() {
    const card = el('div', { class: 'method-rooms card' });
    let tunnels = [];
    try { tunnels = JSON.parse(localStorage.getItem('pistil.frp.tunnels') || '[]') || []; } catch (_) { tunnels = []; }
    card.appendChild(el('div', { class: 'method-room-head' },
      el('div', { class: 'method-room-title' }, el('b', { text: 'Pistil 穿透隧道' }), el('span', { class: 'chip', text: tunnels.length + ' 条' })),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm primary', text: '打开穿透面板', onclick: () => { if (O.openFrpPanel) O.openFrpPanel(); } })
    ));
    if (!tunnels.length) {
      card.appendChild(el('div', { class: 'method-room-empty' }, icon('server', 22), el('div', { text: '还没有创建穿透隧道' }), el('div', { class: 'tiny faint', text: '在 Pistil 穿透面板里创建，隧道会独立显示在这里。' })));
      return card;
    }
    const list = el('div', { class: 'method-room-list' });
    for (const t of tunnels.slice(0, 12)) {
      const row = el('div', { class: 'method-room-row' },
        el('span', { class: 'method-room-dot' + (t.on ? ' on' : '') }),
        el('div', { class: 'method-room-main' },
          el('b', { text: t.name || '未命名隧道' }),
          el('small', { text: (t.address ? t.address : '尚未启动') + ' · ' + (t.type || 'tcp') })
        ),
        el('button', { class: 'btn sm ghost', text: '复制', onclick: (e) => { e.stopPropagation(); if (t.address) { ui.copy(t.address); ui.toast('地址已复制', 'ok'); } else ui.toast('隧道尚未启动', 'warn'); } }),
        el('button', { class: 'btn sm', text: '打开', onclick: () => { if (O.openFrpPanel) O.openFrpPanel(); } })
      );
      list.appendChild(row);
    }
    card.appendChild(list);
    return card;
  }

  function buildVoxRoomsCard() {
    const card = el('div', { class: 'method-rooms card' });
    let rooms = [];
    try { rooms = JSON.parse(localStorage.getItem('pistil.vox.rooms') || '[]') || []; } catch (_) { rooms = []; }
    card.appendChild(el('div', { class: 'method-room-head' },
      el('div', { class: 'method-room-title' }, el('b', { text: 'VoxLink 房间码' }), el('span', { class: 'chip', text: rooms.length + ' 个' })),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm primary', text: '创建 / 加入房间', onclick: () => openBuiltinTunnel('vox', null) })
    ));
    if (!rooms.length) {
      card.appendChild(el('div', { class: 'method-room-empty' }, icon('wifi', 22), el('div', { text: '还没有 VoxLink 房间' }), el('div', { class: 'tiny faint', text: 'VoxLink 房间码和 PistilLink 房间分开显示。' })));
      return card;
    }
    const list = el('div', { class: 'method-room-list' });
    for (const r of rooms.slice(0, 12)) {
      list.appendChild(el('div', { class: 'method-room-row' },
        el('span', { class: 'method-room-dot' + (r.on ? ' on' : '') }),
        el('div', { class: 'method-room-main' },
          el('b', { text: r.name || 'VoxLink 房间' }),
          el('small', { text: '房间码 ' + (r.code || '—') + ' · ' + (r.address || '未启动') })
        ),
        el('button', { class: 'btn sm ghost', text: '复制码', onclick: () => { ui.copy(r.code || ''); ui.toast('房间码已复制', 'ok'); } }),
        el('button', { class: 'btn sm', text: '打开', onclick: () => openBuiltinTunnel('vox', null) })
      ));
    }
    card.appendChild(list);
    return card;
  }

  function buildSelfCard() {
    const card = el('div', { class: 'card', id: 'np-redstone-card' });
    const relay = O.state.relay || {};
    card.appendChild(el('div', { class: 'card-head' },
      el('div', { class: 'card-title' }, icon('wifi', 13), el('span', { text: 'PistilLink' }),
        el('span', { class: 'chip ' + (relay.ok ? 'ok' : 'err'), text: relay.ok ? '离线 + 正版' : '中继未连接' })),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn sm ghost', text: '设置', onclick: () => { O.go('settings'); setTimeout(() => O.settingsTab && O.settingsTab('netplay'), 60); } })
    ));
    const body = el('div', { class: 'card-body tight' });
    body.appendChild(el('div', { class: 'tiny faint', style: { lineHeight: '1.6', marginBottom: '8px' }, text: '只负责建房：游戏里对局域网开放后，PistilLink 自动发现世界名和端口并创建房间。好友在 PistilLink 输入邀请码后点「局域网加入」，再在游戏里扫描局域网世界进入；离线账号和正版账号都可以进。' }));

    const netCfg = (O.state.config && O.state.config.netplay) || {};
    let offlineOn = netCfg.disableOnlineMode !== false;
    const offlineChk = el('input', { type: 'checkbox', style: { accentColor: 'var(--accent)' } });
    offlineChk.checked = offlineOn;
    const offlineRow = el('label', { class: 'row', style: { gap: '6px', alignItems: 'center', marginBottom: '8px', cursor: 'pointer' } },
      offlineChk,
      el('span', { style: { fontSize: '12px' }, text: '关闭正版验证（离线 + 正版进入同一房间）' })
    );
    offlineChk.addEventListener('change', async () => {
      offlineOn = !!offlineChk.checked;
      try { O.setConfig({ netplay: { ...(O.state.config.netplay || {}), disableOnlineMode: offlineOn } }, { silent: true }); } catch (_) { /* ignore */ }
      if (offlineOn) {
        try {
          const r = await api.invoke('server:setOffline');
          const c = (r && r.v && r.v.count) || 0;
          ui.toast('已关闭正版验证' + (c ? '（' + c + ' 个服务器，重启后生效）' : ''), 'ok', 5000);
        } catch (err) { ui.toast(err.message, 'error', 5000); }
      }
    });
    body.appendChild(offlineRow);

    body.appendChild(el('div', { class: 'tiny faint', style: { marginBottom: '6px' }, text: '房主可以继续用正版账号：Minecraft 集成局域网世界本身就是离线验证，离线好友和正版好友都能进；PistilLink 只读取局域网端口建房。' }));

    async function showIPv6() {
      try {
        const port = O.state.lastLanPort;
        if (!port) return ui.toast('先进入存档并对局域网开放，或启动服务器后再试', 'warn', 6000);
        const r = await api.invoke('net:ipv6');
        const v = (r && r.v) || r || {};
        if (!v.ip) return ui.toast('本机没有检测到公网 IPv6，当前网络可能只有 IPv4', 'warn', 7000);
        const addr = '[' + v.ip + ']:' + port;
        ui.modal({
          title: 'IPv6 直连地址',
          width: 520,
          body: el('div', { class: 'col' },
            el('div', { class: 'tiny faint', text: '无需中继、无需陶瓦、对方不需要安装任何东西。只要对方网络支持 IPv6，就能直接进。' }),
            el('div', { class: 'mono', style: { fontSize: '15px', margin: '8px 0', wordBreak: 'break-all', color: 'var(--text)' }, text: addr }),
            el('div', { class: 'tiny faint', text: '对方在 PCL2 / HMCL / 官方启动器里添加这个地址。' }),
            el('div', { class: 'tiny faint', text: '如果连不上：检查 Windows 防火墙是否允许 Java，或路由器是否放行 IPv6 入站。' })
          ),
          actions: [
            { label: '复制地址', kind: 'primary', onClick: () => { ui.copy(addr); ui.toast('IPv6 地址已复制', 'ok'); return false; } },
            { label: '关闭' }
          ]
        });
      } catch (err) { ui.toast(err.message, 'error', 6000); }
    }


    if (!relay.ok) {
      body.appendChild(el('div', { class: 'tiny faint', style: { color: 'var(--warn, #d9a441)', marginBottom: '6px' }, text: '中继服务未连接：' + ((relay && relay.relay) || (O.state.config.netplay && O.state.config.netplay.relayUrl) || '') }));
      body.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
        el('button', { class: 'btn sm primary', text: '启动本机中继', onclick: async () => {
          try { const r = await api.invoke('rooms:startRelay'); ui.toast(r.message || '中继已启动', 'ok'); setTimeout(() => O.reloadRooms().then(() => O.refresh()), 1200); }
          catch (err) { ui.toast(err.message, 'error', 6000); }
        } })
      ));
      card.appendChild(body);
      return card;
    }

    let lanInfo = { ok: false, motd: '', port: 0 };
    const lanBox = el('div', { class: 'tiny faint', style: { marginBottom: '8px', padding: '7px 9px', borderRadius: '8px', background: 'rgba(255,255,255,.04)' }, text: '正在监听局域网世界…' });
    body.appendChild(lanBox);
    async function refreshLan() {
      try {
        const r = await api.invoke('pistil:lan');
        lanInfo = (r && r.v) || r || {};
        lanBox.textContent = lanInfo.ok
          ? '发现局域网世界：《' + (lanInfo.motd || '未命名') + '》 · 端口 ' + lanInfo.port
          : '等待游戏内对局域网开放…';
        lanBox.style.color = lanInfo.ok ? 'var(--ok, #6fcf97)' : '';
      } catch (_) { /* ignore */ }
    }
    refreshLan();
    const lanTimer = setInterval(() => {
      if (!card.isConnected) { clearInterval(lanTimer); return; }
      refreshLan();
    }, 2500);

    const roomState = O.state.rooms || {};

    async function openPlayers() {
      const list = el('div', { class: 'col', style: { gap: '6px', minHeight: '80px' } });
      const box = el('div', { class: 'col' },
        el('div', { class: 'tiny faint', text: '这里按 Minecraft 玩家名识别。离线账号和正版账号都会显示，也可以踢出或拉黑。' }),
        list
      );
      const refresh = async () => {
        list.innerHTML = '';
        const r = await api.invoke('rooms:players');
        const d = (r && r.v) || r || {};
        if (!d.ok) { list.appendChild(el('div', { class: 'tiny faint', text: d.error || '读取失败' })); return; }
        const players = d.players || [];
        if (!players.length) list.appendChild(el('div', { class: 'tiny faint', text: '当前还没有玩家进入。' }));
        for (const p of players) {
          list.appendChild(el('div', { class: 'row', style: { gap: '6px', padding: '6px 8px', borderRadius: '8px', background: 'rgba(255,255,255,.04)' } },
            el('span', { class: 'mono', style: { flex: '1' }, text: p.name + (p.count > 1 ? ' ×' + p.count : '') }),
            el('button', { class: 'btn sm ghost', text: '踢出', onclick: async () => { await api.invoke('rooms:moderate', { action: 'kick', name: p.name }); refresh(); } }),
            el('button', { class: 'btn sm danger', text: '拉黑', onclick: async () => { await api.invoke('rooms:moderate', { action: 'ban', name: p.name }); refresh(); } })
          ));
        }
        const bans = d.bans || [];
        if (bans.length) {
          list.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '4px' }, text: '已拉黑：' }));
          for (const name of bans) {
            list.appendChild(el('div', { class: 'row', style: { gap: '6px' } },
              el('span', { class: 'mono tiny', style: { flex: '1' }, text: name }),
              el('button', { class: 'btn sm ghost', text: '解除', onclick: async () => { await api.invoke('rooms:moderate', { action: 'unban', name }); refresh(); } })
            ));
          }
        }
      };
      ui.modal({
        title: 'PistilLink · 玩家管理',
        width: 520,
        body: box,
        actions: [
          { label: '刷新', onClick: () => { refresh(); return false; } },
          { label: '关闭' }
        ]
      });
      refresh();
    }

    if (roomState.connected && roomState.room) {
      const r = roomState.room;
      const lobbyRoom = (O.state.roomList || []).find((x) => x.id === r.id) || {};
      const joinCode = lobbyRoom.joinCode || '';
      body.appendChild(el('div', { style: { padding: '8px', borderRadius: '9px', background: 'color-mix(in srgb, var(--accent) 10%, transparent)', border: '1px solid var(--accent-line)', marginBottom: '8px' } },
        el('div', { class: 'row' }, el('span', { class: 'online-dot' }), el('div', { class: 'room-name', style: { flex: '1' }, text: r.name || 'PistilLink 房间' }), el('span', { class: 'chip ok', text: '已上线' })),
        joinCode ? el('div', { class: 'row', style: { margin: '6px 0', gap: '6px', alignItems: 'center' } },
          el('div', { class: 'tiny faint', text: '房间邀请码' }),
          el('div', { class: 'mono', style: { fontSize: '15px', letterSpacing: '.1em', color: 'var(--text)' }, text: joinCode }),
          el('button', { class: 'btn sm ghost', text: '复制邀请码', onclick: () => { ui.copy(joinCode); ui.toast('邀请码已复制', 'ok'); } })
        ) : null,
        el('div', { class: 'mono tiny', style: { margin: '6px 0', wordBreak: 'break-all' }, text: roomState.address || r.address || '等待分配地址…' }),
        el('div', { class: 'tiny faint', style: { marginBottom: '6px' }, text: '本机目标：127.0.0.1:' + (roomState.localPort || r.localPort || '?') + '（必须和游戏里局域网端口一致）' }),
        el('div', { class: 'row', style: { gap: '6px' } },
          el('button', { class: 'btn sm primary', text: '复制地址', onclick: () => { const a = roomState.address || r.address || ''; if (!a) return ui.toast('还没有分配到地址', 'warn'); ui.copy(a); ui.toast('地址已复制', 'ok'); } }),
          el('button', { class: 'btn sm', text: '玩家管理', onclick: openPlayers }),
          el('button', { class: 'btn sm danger', text: '关闭房间', onclick: async () => { await api.invoke('rooms:leave', {}); O.reloadRooms().then(() => O.refresh()); } })
        )
      ));
    } else {
      body.appendChild(el('button', { class: 'btn sm primary', text: '创建 PistilLink 房间', onclick: quickHost }));
      const mine = (roomState.rooms && roomState.rooms.mine) || [];
      if (mine.length) {
        body.appendChild(el('div', { class: 'tiny faint', style: { marginTop: '8px' }, text: '我的 PistilLink 房间（启动器重启后需要重新上线）' }));
        for (const rec of mine.slice(0, 3)) {
          body.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '4px' } },
            el('span', { class: 'tiny', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: rec.name + ' · 本机端口 ' + rec.localPort }),
            el('button', { class: 'btn sm', text: '重新上线', onclick: () => attachRoom(rec) }),
            el('button', { class: 'btn sm danger', text: '删除', onclick: async () => {
              const ok = await ui.confirm('删除 PistilLink 房间', '确定删除「' + rec.name + '」？删除后这个地址和加入码都会失效，好友将无法再通过它加入。', { danger: true, okText: '删除' });
              if (!ok) return;
              try {
                if (roomState.room && roomState.room.id === rec.id) await api.invoke('rooms:leave', {});
                await api.invoke('rooms:delete', { id: rec.id });
                ui.toast('房间已删除', 'ok');
                await O.reloadRooms();
                O.refresh();
              } catch (err) { ui.toast(err.message, 'error', 6000); }
            } })
          ));
        }
      }
    }

    const joinInput = el('input', { class: 'field', placeholder: '输入 8 位邀请码或中继地址，例如 AB12CD34 / 192.168.1.6:39501', style: { flex: '1' } });
    body.appendChild(el('div', { class: 'row', style: { gap: '6px', marginTop: '8px' } },
      joinInput,
      el('button', { class: 'btn sm primary', text: '局域网加入', onclick: async () => {
        let raw = joinInput.value.trim().replace(/^(minecraft|https?):\/\//i, '');
        try {
          if (/^[A-Z0-9]{8}$/i.test(raw)) {
            await O.reloadRooms();
            const room = (O.state.roomList || []).find((r) => String(r.joinCode || '').toUpperCase() === raw.toUpperCase());
            if (!room) return ui.toast('没有找到这个邀请码对应的房间', 'warn', 6000);
            raw = room.address || (room.publicHost && room.publicPort ? room.publicHost + ':' + room.publicPort : '');
            if (!raw) return ui.toast('房间当前不在线，等房主重新上线后再试', 'warn', 6000);
          }
          if (!/^[^\s:]+:\d{1,5}$/.test(raw)) return ui.toast('请填写 8 位邀请码或 IP:端口', 'warn', 6000);
          await api.invoke('pistil:guestStart', { address: raw, motd: 'PistilLink' });
          const tip = el('div', { class: 'tiny faint', text: '正在广播局域网世界…' });
          ui.modal({
            title: 'PistilLink · 局域网加入',
            width: 480,
            body: el('div', { class: 'col', style: { gap: '8px' } },
              el('div', { text: '保持启动器运行，然后进入 Minecraft：' }),
              el('div', { class: 'tiny', text: '多人游戏 → 扫描局域网世界 → 加入「PistilLink」' }),
              tip,
              el('div', { class: 'tiny faint', text: '不要直接添加服务器地址。通过局域网列表进入时，Minecraft 才允许离线账号绕过正版校验；离线账号和正版账号都能进。' })
            ),
            actions: [
              { label: '停止广播', onClick: async () => { await api.invoke('pistil:guestStop'); ui.toast('已停止局域网广播', 'ok'); } },
              { label: '关闭' }
            ]
          });
          setTimeout(async () => {
            const st = await api.invoke('pistil:guestStatus');
            const s = (st && st.v) || st || {};
            tip.textContent = s.ok ? '已广播：局域网世界「PistilLink」→ ' + raw : '广播未启动，请重试';
          }, 500);
        } catch (err) { ui.toast(err.message, 'error', 6000); }
      } })
    ));
    card.appendChild(body);
    return card;
  }

  /* ---------------- 全球服务器 ---------------- */
  function buildServersCard() {
    const card = el('div', { class: 'card', id: 'np-servers-card' });
    let collapsed = (O.state.config.netplay && O.state.config.netplay.collapseServers) !== false;
    const countChip = el('span', { class: 'chip accent', text: collapsed ? '点击展开' : '读取中…' });
    const collapseBtn = el('button', { class: 'btn ghost icon', title: collapsed ? '展开全球服务器' : '收起全球服务器', onclick: (e) => { e.stopPropagation(); toggle(); } }, icon('chevron', 13));
    collapseBtn.style.transform = collapsed ? 'rotate(0deg)' : 'rotate(90deg)';
    const head = el('div', { class: 'card-head' },
      el('div', { class: 'card-title', style: { cursor: 'pointer' }, onclick: () => toggle() },
        icon('server', 13), el('span', { text: '全球服务器' }), countChip),
      el('div', { class: 'spacer' }),
      collapseBtn,
      el('button', { class: 'btn ghost icon', title: '添加服务器', onclick: addServerModal }, icon('plus', 13)),
      el('button', { class: 'btn ghost icon', title: '刷新延迟', onclick: () => { pingCache.clear(); if (collapsed) toggle(); else O.refresh(); } }, icon('refresh', 13))
    );
    card.appendChild(head);

    const body = el('div', { class: 'card-body tight server-card-body' });
    body.style.display = collapsed ? 'none' : '';

    let loadingServers = false;
    function ensureServers() {
      if (O.state.servers) { renderList(); return; }
      if (loadingServers) return;
      loadingServers = true;
      countChip.textContent = '读取中…';
      api.invoke('servers:list').then((res) => {
        O.state.servers = res.servers || [];
        if (!collapsed) renderList();
      }).catch(() => {
        O.state.servers = [];
        if (!collapsed) renderList();
      }).finally(() => { loadingServers = false; });
    }
    function toggle() {
      collapsed = !collapsed;
      body.style.display = collapsed ? 'none' : '';
      countChip.textContent = collapsed ? '点击展开' : '读取中…';
      collapseBtn.title = collapsed ? '展开全球服务器' : '收起全球服务器';
      collapseBtn.style.transform = collapsed ? 'rotate(0deg)' : 'rotate(90deg)';
      try { O.setConfig({ netplay: { ...(O.state.config.netplay || {}), collapseServers: collapsed } }, { silent: true }); } catch (_) { /* ignore */ }
      if (!collapsed) ensureServers();
    }
    const seg = ui.segmented([
      { label: '全部', value: 'all' },
      { label: 'Java', value: 'java' },
      { label: '基岩', value: 'bedrock' }
    ], serverFilter.edition, (v) => { serverFilter.edition = v; renderList(); });
    const search = el('input', {
      class: 'field server-search',
      placeholder: '搜索服务器名 / 地址',
      value: serverFilter.query
    });
    search.addEventListener('input', debounce(() => {
      serverFilter.query = search.value.trim();
      renderList();
    }, 140));
    body.appendChild(el('div', { class: 'server-filter-row' }, seg, search,
      el('span', { class: 'tiny faint server-hint', text: '大型 / 中型 / 小型，点一行直接加入' })));
    const listBox = el('div', { class: 'server-list' });
    body.appendChild(listBox);
    card.appendChild(body);

    const queue = [];
    let active = 0;
    function paintStat(stat, res) {
      if (!stat.isConnected) return;
      stat.textContent = res && res.online ? `${res.players}/${res.max}` : (res && res.error === '超时' ? '超时' : '离线');
      stat.className = 'tiny ' + (res && res.online ? '' : 'faint');
      stat.style.color = res && res.online ? 'var(--ok)' : '';
    }
    function pump() {
      while (active < 4 && queue.length) {
        const job = queue.shift();
        if (!job.stat.isConnected) { pingCache.delete(job.key); continue; }
        active++;
        api.invoke('servers:ping', { address: job.s.address, edition: job.s.edition || 'java' })
          .then((res) => { pingCache.set(job.key, res); paintStat(job.stat, res); })
          .catch(() => { const r = { online: false, error: '失败' }; pingCache.set(job.key, r); paintStat(job.stat, r); })
          .finally(() => { active--; pump(); });
      }
    }
    function queuePing(s, stat) {
      const key = (s.edition || 'java') + '|' + String(s.address || '').toLowerCase();
      const cached = pingCache.get(key);
      if (cached && !cached.pending) { paintStat(stat, cached); return; }
      if (cached && cached.pending) pingCache.delete(key);
      pingCache.set(key, { pending: true });
      queue.push({ key, s, stat });
    }
    function renderList() {
      listBox.innerHTML = '';
      const all = O.state.servers || [];
      const q = serverFilter.query.toLowerCase();
      const list = all.filter((s) => {
        if (serverFilter.edition !== 'all' && (s.edition || 'java') !== serverFilter.edition) return false;
        if (!q) return true;
        return `${s.name || ''} ${s.address || ''} ${s.note || ''} ${s.region || ''}`.toLowerCase().includes(q);
      });
      countChip.textContent = serverFilter.edition === 'all' && !q
        ? `${all.length} 个 · 全球`
        : `${list.length} / ${all.length} 个`;
      if (!list.length) {
        listBox.appendChild(ui.empty(all.length ? '没有匹配的服务器' : '正在读取全球服务器…', 'server', all.length ? '换个关键词或切到「全部」' : ''));
        return;
      }
      for (const s of list) {
        const key = (s.edition || 'java') + '|' + String(s.address || '').toLowerCase();
        const row = el('div', { class: 'server-item', title: s.address || '' });
        row.appendChild(el('div', { class: 'server-icon', text: (s.name || 'S').slice(0, 1) }));
        const sub = el('div', { class: 'server-sub', text: [s.note, s.region, s.size].filter(Boolean).join(' · ') || s.address });
        row.appendChild(el('div', { class: 'server-main' },
          el('div', { class: 'server-name' },
            el('span', { text: s.name || s.address }),
            el('span', { class: 'server-tag ' + ((s.edition || 'java') === 'bedrock' ? 'bedrock' : 'java'), text: (s.edition || 'java') === 'bedrock' ? '基岩' : 'Java' })
          ),
          sub
        ));
        const cached = pingCache.get(key);
        const stat = el('div', { class: 'tiny faint', style: { textAlign: 'right', minWidth: '56px' } },
          cached && !cached.pending ? (cached.online ? `${cached.players}/${cached.max}` : '离线') : '…');
        row.appendChild(stat);
        row.addEventListener('click', () => joinServer(s));
        listBox.appendChild(row);
        queuePing(s, stat);
      }
      pump();
    }

    if (!collapsed) ensureServers();
    return card;
  }

  /* ---------------- 动作 ---------------- */
  function bindRoomPort() {
    const status = O.state.rooms || {};
    ui.prompt({ title: '改绑端口', label: '房间里转指向的本机端口（局域网世界端口 / 服务器端口）', value: String((status.room && status.room.localPort) || 25565) }).then(async (v) => {
      if (!v) return;
      await api.invoke('rooms:rebind', { port: Number(v) });
      O.reloadRooms().then(() => O.refresh());
    });
  }

  async function quickHost() {
    let lan = { ok: false, motd: '', port: 0 };
    try {
      const r = await api.invoke('pistil:lan');
      lan = (r && r.v) || r || {};
    } catch (_) { /* ignore */ }
    if (!lan.ok || !lan.port) {
      ui.toast('没有发现局域网世界：游戏里 ESC → 对局域网开放，再点一次', 'warn', 8000);
      return;
    }
    try {
      const chk = await api.invoke('net:portCheck', { port: lan.port });
      const open = (chk && chk.v && chk.v.open) || (chk && chk.open);
      if (!open) {
        ui.toast('检测到的局域网端口 ' + lan.port + ' 没有在监听，重新对局域网开放后再试', 'warn', 8000);
        return;
      }
    } catch (_) { /* ignore */ }
    const name = (lan.motd || 'PistilLink') + ' · 联机';
    try {
      const res = await api.invoke('rooms:create', {
        name,
        localPort: lan.port,
        maxPlayers: 8,
        mcVersion: '',
        motd: lan.motd || ''
      });
      await rememberRoomInGame(res.room, res.address);
      ui.toast('PistilLink 房间已创建：' + res.address + ' → 127.0.0.1:' + lan.port, 'ok', 8000);
      O.reloadRooms().then(() => O.refresh());
    } catch (err) { ui.toast(err.message, 'error', 7000); }
  }

  function openCreateRoom() {
    const cfg = O.state.config;
    const sel = (O.state.versions || []).find((v) => v.id === cfg.selectedVersion);
    const lan = O.state.lastLanPort;
    const portInput = el('input', { class: 'field', id: 'rm-port', placeholder: '自动识别中…', value: String(lan || ''), style: { flex: '1' } });
    const portHint = el('div', { class: 'tiny faint', text: lan ? `已识别到端口 ${lan}` : '启动游戏并「对局域网开放」后自动识别端口' });
    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', html: '房间会永久保留在好友列表里：你下线后房间标记为「房主离线」，重新上线即可继续进入。' }),
      el('input', { class: 'field', id: 'rm-name', placeholder: '房间名，例如「周末生存」' }),
      el('div', { class: 'row' },
        portInput,
        el('input', { class: 'field', id: 'rm-max', placeholder: '人数', value: '8', style: { width: '80px' } }),
        el('button', { class: 'btn sm', text: '重新识别', onclick: async () => { await detectRoomPort(); } })
      ),
      portHint
    );
    async function detectRoomPort() {
      try {
        const r = await api.invoke('ai:detectPort');
        const v = (r && r.v) || r || {};
        if (v.port) {
          portInput.value = String(v.port);
          portHint.textContent = '已自动识别到游戏端口 ' + v.port + (v.source ? '（' + v.source + '）' : '');
        } else {
          portHint.textContent = '没有识别到端口：请先在游戏里「对局域网开放」，再点重新识别';
        }
      } catch (err) { portHint.textContent = '识别端口失败：' + err.message; }
    }
    detectRoomPort();
    ui.modal({
      title: '创建联机房间',
      body,
      width: 440,
      actions: [
        { label: '取消' },
        { label: '创建并上线', kind: 'primary', keepOpen: false, onClick: async () => {
          const name = document.getElementById('rm-name').value.trim() || (O.state.current.name + ' 的房间');
          const port = Number(document.getElementById('rm-port').value) || O.state.lastLanPort || 25565;
          const maxPlayers = Number(document.getElementById('rm-max').value) || 8;
          try {
            const res = await api.invoke('rooms:create', { name, localPort: port, maxPlayers, mcVersion: sel ? mcVersionOf(sel.id) : '', motd: '' });
            await rememberRoomInGame(res.room, res.address);
            ui.toast('房间已上线：' + res.address, 'ok', 6000);
            O.reloadRooms().then(() => O.refresh());
          } catch (err) { ui.toast(err.message, 'error', 7000); return false; }
        } }
      ]
    });
  }

  async function attachRoom(rec) {
    const status = O.state.rooms || {};
    const port = status.room && status.room.localPort ? status.room.localPort : (O.state.lastLanPort || Number(rec.localPort) || 25565);
    try {
      const res = await api.invoke('rooms:attach', { id: rec.id, secret: rec.secret, localPort: port, name: rec.name, mcVersion: rec.mcVersion });
      await rememberRoomInGame(res.room, res.address);
      ui.toast('房间已重新上线：' + res.address, 'ok', 6000);
      O.reloadRooms().then(() => O.refresh());
    } catch (err) { ui.toast(err.message, 'error', 7000); }
  }

  async function joinRoom(id) {
    try {
      const res = await api.invoke('rooms:join', { id });
      const cfg = O.state.config;
      const sel = (O.state.versions || []).find((v) => v.id === cfg.selectedVersion);
      const ok = await ui.confirm('加入房间', `房间地址：${res.address}\n确定立即启动「${sel ? sel.id : '当前版本'}」并进入该房间吗？`, { okText: '启动并加入' });
      if (!ok) { ui.copy(res.address); return; }
      await rememberRoomInGame(res.room, res.address);
      await api.invoke('launch:start', { versionId: sel ? sel.id : undefined, server: res.address });
    } catch (err) { ui.toast(err.message, 'error', 7000); }
  }

  async function joinServer(s) {
    let ping = null;
    try { ping = await api.invoke('servers:ping', { address: s.address, edition: s.edition || 'java' }); } catch (_) { ping = null; }
    const pv = (ping && (ping.v || ping)) || {};
    const verText = String((pv.version && (pv.version.name || pv.version)) || pv.version || '');
    const mc = (verText.match(/\d+\.\d+(?:\.\d+)?/) || [])[1] || '';
    const versionNote = mc ? ('服务器版本：' + verText + '（' + mc + '）') : (s.edition === 'bedrock' ? '基岩版服务器' : '未能读取服务器版本');
    ui.modal({
      title: s.name,
      body: el('div', { class: 'col' },
        el('div', { class: 'mono tiny', text: s.address }),
        el('div', { class: 'tiny faint', text: s.note || '' }),
        el('div', { class: 'tiny faint', text: versionNote }),
        el('div', { class: 'tiny faint', text: '如果本机没有该游戏版本，启动前会自动下载对应版本。' })
      ),
      actions: [
        { label: '复制地址', keepOpen: true, onClick: () => { ui.copy(s.address); return false; } },
        { label: '取消' },
        { label: '启动并加入', kind: 'primary', onClick: async (ev) => {
          if (s.edition === 'bedrock') {
            const res = await api.invoke('bedrock:launch');
            ui.toast(res.ok ? '已启动基岩版，请在「服务器」中粘贴地址加入' : (res.message || '启动失败'), res.ok ? 'ok' : 'error');
            ui.copy(s.address);
            return;
          }
          ev.target.disabled = true;
          ev.target.textContent = '准备中…';
          try {
            let versionId = O.state.config.selectedVersion;
            let target = (O.state.versions || []).find((v) => v.mcVersion === mc);
            if (mc && !target) {
              ui.toast('服务器版本 ' + mc + ' 未安装，正在自动下载…', 'info', 8000);
              const r = await api.invoke('versions:installGame', { mcVersion: mc, kind: 'vanilla' });
              versionId = (r && r.id) || mc;
              if (O.reloadVersions) await O.reloadVersions();
              ui.toast('版本 ' + mc + ' 已下载完成，正在启动', 'ok', 5000);
            } else if (target) {
              versionId = target.id;
            }
            await api.invoke('launch:start', { versionId, server: s.address });
          } catch (err) {
            ui.toast(err.message, 'error', 9000);
            ev.target.disabled = false;
            ev.target.textContent = '启动并加入';
          }
        } }
      ]
    });
  }

  function addServerModal() {
    const body = el('div', { class: 'col' },
      el('input', { class: 'field', id: 'sv-name', placeholder: '服务器名称' }),
      el('input', { class: 'field', id: 'sv-addr', placeholder: '地址（例如 play.example.com:25565）' }),
      el('select', { class: 'select', id: 'sv-edition' }, el('option', { value: 'java', text: 'Java 版' }), el('option', { value: 'bedrock', text: '基岩版' }))
    );
    ui.modal({
      title: '添加服务器',
      body,
      actions: [{ label: '取消' }, { label: '添加', kind: 'primary', onClick: async () => {
        const name = document.getElementById('sv-name').value.trim();
        const address = document.getElementById('sv-addr').value.trim();
        const edition = document.getElementById('sv-edition').value;
        if (!address) { ui.toast('请填写地址', 'warn'); return false; }
        await api.invoke('servers:add', { name, address, edition });
        O.state.servers = null;
        pingCache.clear();
        ui.toast('已添加服务器', 'ok');
        O.refresh();
      } }]
    });
  }

  /* 兼容旧入口（AI 迁移等页面的「打开本地服务器面板」）：跳转到本页的一键开服 */
  O.openServerPanel = () => {
    if (O.page !== 'netplay') O.go('netplay');
    setTimeout(() => {
      const node = document.getElementById('server-card');
      if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };
})();
