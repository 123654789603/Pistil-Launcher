/* AI 伙伴 / PCL2 迁移 面板 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtBytes } = O.util;
  const ui = O.ui;
  const api = O.api;

  /* ---------------- AI 伙伴 ---------------- */
  function openAI() {
    const cfg = O.state.config;
    const server = cfg.servers || [];
    const addrInput = el('input', { class: 'field', placeholder: '服务器地址 host:port（离线模式）', value: '127.0.0.1:25565', style: { flex: '1' } });
    const nameInput = el('input', { class: 'field', placeholder: '机器人名字', value: '花蕊AI', style: { width: '120px' } });
    const behaviorSeg = ui.segmented([{ label: '自动生存', value: 'survive' }, { label: '跟随我', value: 'follow' }, { label: '待命', value: 'idle' }], 'survive', () => {});
    const followInput = el('input', { class: 'field', placeholder: '跟随目标玩家名', value: (O.state.current && O.state.current.name) || 'Steve', style: { width: '160px' } });
    const logBox = el('pre', {
      class: 'mono',
      style: {
        height: '210px', overflow: 'auto', fontSize: '11px', lineHeight: '1.5', whiteSpace: 'pre-wrap',
        margin: '0', background: 'rgba(0,0,0,.35)', border: '1px solid var(--card-border)', borderRadius: '9px', padding: '8px'
      }
    });
    const stateLine = el('div', { class: 'tiny faint', text: '未连接' });
    const push = (line, level) => {
      const d = document.createElement('div');
      d.textContent = line;
      if (level === 'error') d.style.color = '#ff8b8b';
      else if (level === 'chat') d.style.color = 'var(--accent)';
      logBox.appendChild(d);
      while (logBox.children.length > 400) logBox.firstElementChild.remove();
      logBox.scrollTop = logBox.scrollHeight;
    };
    const offLog = api.on('ai:log', (p) => { if (p && p.line) push(p.line, p.level); });
    const offState = api.on('ai:state', (s) => {
      if (!s) return;
      stateLine.textContent = s.connected
        ? `已连接 · ${s.username || ''} · 生命 ${Math.round(s.health || 0)} · 饥饿 ${Math.round(s.food || 0)} · 行为 ${s.behavior || '-'}`
        : '未连接';
    });

    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: 'AI 玩家会以普通玩家身份加入离线服务器，自动砍树、做工具、挖矿、吃东西、捡掉落物，并跟随/避让。' }),
      el('div', { class: 'tiny faint', text: '在游戏聊天里直接说：过来 / 停下 / 自由活动 / 坐标 / 血量 / 背包 / 谢谢，它会执行并回复。' }),
      el('div', { class: 'tiny faint', style: { color: 'var(--warn, #d9a441)' }, text: '性能保护：AI 玩家视野固定 2 区块，寻路预算已下调；当前整合包超过 60 个模组时会拒绝启动 AI，避免进服后严重卡顿。' }),
      el('div', { class: 'tiny faint', style: { color: 'var(--warn, #d9a441)' }, text: '兼容性：支持原版 / Fabric 协议服务器（含单人世界「对局域网开放」）；Forge 服务器需要 FML 握手、26.2 及更新的版本暂缺协议数据，这两种情况 AI 无法加入。' }),
      el('div', { class: 'row', style: { gap: '6px' } }, addrInput, nameInput),
      el('div', { class: 'row', style: { gap: '6px' } }, behaviorSeg, followInput),
      el('div', { class: 'row', style: { gap: '6px' } },
        el('button', { class: 'btn sm primary', text: '启动 AI', onclick: async (e) => {
          const btn = e.currentTarget;
          const [host, portRaw] = addrInput.value.trim().split(':');
          const b = (behaviorSeg.querySelector('.active') || {}).textContent || '自动生存';
          const behavior = { '自动生存': 'survive', '跟随我': 'follow', '待命': 'idle' }[b] || 'survive';
          await ui.busy(btn, async () => {
            const connect = async (port) => {
              push(`连接 ${host}:${port} …`, 'info');
              return api.invoke('ai:start', { host, port, username: nameInput.value.trim() || '花蕊AI', behavior, followTarget: followInput.value.trim() });
            };
            try {
              let port = Number(portRaw) || 0;
              if (!port) { const d = await api.invoke('ai:detectPort'); if (d && d.port) { port = d.port; addrInput.value = host + ':' + port; push('自动检测到局域网端口 ' + port, 'info'); } }
              if (!port) port = 25565;
              try {
                await connect(port);
              } catch (err) {
                const d = await api.invoke('ai:detectPort').catch(() => null);
                if (d && d.port && d.port !== port) {
                  push('端口 ' + port + ' 连不上，改用检测到的 ' + d.port + ' 重试…', 'warn');
                  addrInput.value = host + ':' + d.port;
                  await connect(d.port);
                } else { throw err; }
              }
              ui.toast('AI 已加入游戏', 'ok');
            } catch (err) { push(err.message, 'error'); ui.toast(err.message, 'error', 8000); }
          });
        } }),
        el('button', { class: 'btn sm soft', text: '自动检测端口', title: '从游戏日志里找出「对局域网开放」的实际端口', onclick: async (e) => {
          const btn = e.currentTarget;
          await ui.busy(btn, async () => {
            const d = await api.invoke('ai:detectPort').catch(() => null);
            if (d && d.port) {
              addrInput.value = '127.0.0.1:' + d.port;
              push('检测到局域网端口 ' + d.port + '（来自 ' + d.source + '）', 'info');
              ui.toast('已填入端口 ' + d.port, 'ok');
            } else {
              ui.toast('没检测到端口：先在游戏里「对局域网开放」再试', 'warn', 6000);
            }
          });
        } }),
        el('button', { class: 'btn sm danger', text: '停止', onclick: async () => { await api.invoke('ai:stop'); push('已停止', 'info'); } }),
        el('button', { class: 'btn sm ghost', text: '打开本地服务器面板', onclick: () => { document.getElementById('layer-modal').classList.remove('show'); O.openServerPanel && O.openServerPanel(); } })
      ),
      stateLine,
      logBox,
      el('div', { class: 'row', style: { gap: '6px' } },
        el('input', { class: 'field', placeholder: '对 AI 说点什么…', id: 'ai-chat', style: { flex: '1' }, onkeydown: (e) => { if (e.key === 'Enter') sendChat(); } }),
        el('button', { class: 'btn sm', text: '发送', onclick: () => sendChat() })
      )
    );
    const sendChat = async () => {
      const input = document.getElementById('ai-chat');
      if (!input || !input.value.trim()) return;
      await api.invoke('ai:chat', { text: input.value.trim() });
      input.value = '';
    };
    ui.modal({ title: 'AI 伙伴 · 一起生存', body, width: 640, onClose: () => { offLog(); offState(); }, actions: [{ label: '关闭' }] });
    // 打开面板时自动检测一次局域网端口（静默预填）
    api.invoke('ai:detectPort').then((d) => {
      if (d && d.port && /127.0.0.1|localhost|^$/.test((addrInput.value.split(':')[0] || '').trim())) {
        addrInput.value = '127.0.0.1:' + d.port;
        stateLine.textContent = '已检测到局域网端口 ' + d.port + '，可直接启动 AI';
      }
    }).catch(() => {});
  }

  /* ---------------- PCL2 资源迁移 ---------------- */
  function openMigrate() {
    const sourceInput = el('input', { class: 'field', placeholder: 'PCL2 的 .minecraft 目录', style: { flex: '1' } });
    const candBox = el('div', { class: 'col', style: { gap: '4px' } });
    const scanBox = el('div', { class: 'tiny faint', text: '选择来源后点击「扫描」' });
    const partDefs = [
      ['versions', '版本（含模组）'], ['mods', '全局模组'], ['saves', '存档'],
      ['resourcepacks', '资源包'], ['shaderpacks', '光影包'], ['config', '配置'],
      ['datapacks', '数据包'], ['options', 'options.txt'], ['servers', '服务器列表'],
      ['assets', '游戏资源 assets（大）'], ['libraries', '依赖库 libraries（大）']
    ];
    const parts = new Map();
    const partGrid = el('div', { class: 'row wrap', style: { gap: '6px' } });
    for (const [key, label] of partDefs) {
      const on = ['versions', 'mods', 'saves', 'resourcepacks', 'shaderpacks', 'config', 'datapacks', 'options', 'servers'].includes(key);
      parts.set(key, on);
      partGrid.appendChild(el('button', {
        class: 'chip ' + (on ? 'accent' : ''),
        text: label,
        onclick: (e) => {
          const next = !parts.get(key);
          parts.set(key, next);
          e.currentTarget.className = 'chip ' + (next ? 'accent' : '');
        }
      }));
    }
    const progress = el('div', { class: 'progress', style: { display: 'none' } }, el('i', { style: { width: '0%' } }));
    const progressText = el('div', { class: 'tiny faint', text: '' });
    const offProgress = api.on('pcl:progress', (p) => {
      if (!p) return;
      progress.style.display = '';
      progress.firstElementChild.style.width = (p.percent || 0) + '%';
      progressText.textContent = `${p.part || ''} · ${p.copied || 0} 个文件 · ${fmtBytes(p.bytes || 0)}${p.cancelled ? '（已取消）' : ''}`;
    });

    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '把 PCL2 里已有的版本、模组、存档、资源包搬到 Pistil Launcher（默认复制，不动原文件）。' }),
      el('div', { class: 'row', style: { gap: '6px' } }, sourceInput,
        el('button', { class: 'btn sm', text: '浏览', onclick: async () => {
          const res = await api.invoke('sys:pickFolder');
          if (res.path) { sourceInput.value = res.path; candBox.innerHTML = ''; }
        } }),
        el('button', { class: 'btn sm', text: '自动探测', onclick: async (e) => {
          const btn = e.currentTarget;
          await ui.busy(btn, async () => {
            try {
              const res = await api.invoke('pcl:detect');
              candBox.innerHTML = '';
              const list = res.candidates || [];
              if (!list.length) { ui.toast('没找到 PCL2 的 .minecraft，请手动浏览选择', 'warn', 5000); return; }
              for (const c of list) {
                candBox.appendChild(el('div', { class: 'pack-version', style: { cursor: 'pointer' }, onclick: () => { sourceInput.value = c.path; ui.toast('已选择：' + c.path, 'ok'); } },
                  el('div', { style: { flex: '1', minWidth: '0' } },
                    el('div', { class: 'tiny mono', text: c.path }),
                    el('div', { class: 'tiny faint', text: `${c.versions || 0} 个版本 · ${fmtBytes(c.sizeBytes || 0)} · 来源 ${c.source || 'scan'}` })
                  )
                ));
              }
            } catch (err) { ui.toast(err.message, 'error', 6000); }
          });
        } }),
        el('button', { class: 'btn sm', text: '扫描', onclick: async () => {
          if (!sourceInput.value.trim()) { ui.toast('请先选择来源目录', 'warn'); return; }
          try {
            const res = await api.invoke('pcl:scan', { sourceDir: sourceInput.value.trim() });
            const s = res.scan || {};
            scanBox.textContent = `版本 ${(s.versions || []).length} 个 · 模组 ${s.mods || 0} · 存档 ${s.saves || 0} · 资源包 ${s.resourcepacks || 0} · 光影 ${s.shaderpacks || 0} · 总计 ${fmtBytes(s.totalBytes || 0)}`;
          } catch (err) { ui.toast(err.message, 'error', 6000); }
        } })
      ),
      candBox,
      el('div', { class: 'tiny faint', text: '要迁移的内容（点选切换）' }),
      partGrid,
      scanBox,
      progress, progressText
    );

    ui.modal({
      title: '从 PCL2 迁移资源',
      body,
      width: 620,
      onClose: () => offProgress(),
      actions: [
        { label: '取消迁移', keepOpen: true, onClick: () => { api.invoke('pcl:cancel').catch(() => {}); return false; } },
        { label: '关闭' },
        { label: '开始迁移', kind: 'primary', keepOpen: true, onClick: async () => {
          if (!sourceInput.value.trim()) { ui.toast('请先选择来源目录', 'warn'); return false; }
          const parts_ = [...parts.entries()].filter(([, v]) => v).map(([k]) => k);
          if (!parts_.length) { ui.toast('至少选一项', 'warn'); return false; }
          try {
            const res = await api.invoke('pcl:migrate', { sourceDir: sourceInput.value.trim(), parts: parts_ });
            progress.firstElementChild.style.width = '100%';
            progressText.textContent = `完成：复制 ${res.copied} 个文件，跳过 ${res.skipped}，共 ${fmtBytes(res.bytes || 0)}`;
            ui.toast('迁移完成，刷新版本列表即可看到', 'ok', 6000);
            await O.reloadVersions();
          } catch (err) { ui.toast(err.message, 'error', 8000); }
          return false;
        } }
      ]
    });
  }

  O.openAIPanel = openAI;
  O.openMigrate = openMigrate;
})();
