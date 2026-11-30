/* AI 助手：启动器内置对话页
 * · 对话走主进程 assistant:chat（配置里的 ai.llm → 自动检测 → 内置免费通道）
 * · 自动携带现场上下文（版本、最近崩溃报告、日志尾巴），可直接问「分析最近一次崩溃」
 * · 顶部快捷能力：AI 整合包 / 分析崩溃日志
 */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, esc } = O.util;
  const ui = O.ui;
  const api = O.api;

  const CHIP_ACTIONS = [
    { id: 'mod', icon: 'cube', text: 'AI 造 Mod', action: () => openModFactory() },
    { id: 'composer', icon: 'sparkles', text: 'AI 整合包', action: () => O.openComposer && O.openComposer() },
    { id: 'crash', icon: 'alert', text: '分析崩溃日志', prompt: '请分析最近一次崩溃日志：先判断是加载器阶段崩溃还是进游戏/进世界后崩溃，指出最可能的模组或冲突，再给出按顺序的解决步骤（具体到删哪个文件/改哪个配置）。' }
  ];

  const MOD_FACTORY_MODELS = [
    ['deepseek-chat', 'DeepSeek'],
    ['deepseek-reasoner', 'DeepSeek Reasoner'],
    ['gpt-4o-mini', 'GPT-4o mini'],
    ['gpt-4o', 'GPT-4o'],
    ['qwen-plus', 'Qwen Plus'],
    ['moonshot-v1-8k', 'Moonshot'],
  ];
  const MOD_FACTORY_CONSENT = [
    ['full', '完全同意'],
    ['confirm', '逐步确认'],
    ['plan', '只出方案'],
  ];

  function chevronDown() {
    return O.util.frag('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>');
  }

  function mfPill({ className, iconLeft, options, value, onChange }) {
    let current = value;
    let open = false;
    const label = el('span', { class: 'mf-label' });
    const pop = el('div', { class: 'mf-pop' });
    const btn = el('button', { class: 'mf-pill ' + (className || ''), type: 'button' },
      iconLeft ? el('span', { class: 'mf-capsule' }) : null,
      label, chevronDown());
    const opts = options.map(([v, text]) => {
      const b = el('button', { class: 'mf-opt' + (v === current ? ' active' : ''), type: 'button', text });
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        current = v;
        label.textContent = text;
        opts.forEach((x) => x.classList.toggle('active', x === b));
        close();
        if (onChange) onChange(v, text);
      });
      pop.appendChild(b);
      return b;
    });
    const close = () => { open = false; pop.classList.remove('show'); };
    const sync = () => {
      const hit = options.find((o) => o[0] === current) || options[0];
      current = hit[0];
      label.textContent = hit[1];
      opts.forEach((x, i) => x.classList.toggle('active', options[i][0] === current));
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      document.querySelectorAll('.mf-pop.show').forEach((p) => { if (p !== pop) p.classList.remove('show'); });
      open = !open;
      pop.classList.toggle('show', open);
    });
    pop.addEventListener('click', (e) => e.stopPropagation());
    sync();
    return { wrap: el('div', { class: 'mf-wrap' }, btn, pop), get value() { return current; } };
  }

  function openModFactory() {
    const cfg = (O.state.config && O.state.config.ai) || {};
    const model = modelOverride || (MOD_FACTORY_MODELS.some((m) => m[0] === cfg.assistantModel) ? cfg.assistantModel : 'deepseek-chat');
    const consent = ['full', 'confirm', 'plan'].includes(consentMode) ? consentMode : 'full';

    const desc = el('textarea', {
      class: 'mf-desc', rows: 3,
      placeholder: '描述你想要的模组，例如：一把会发光的冰霜长剑，攻击时留下雪花；再做一个能在黑暗里发亮的月光灯。'
    });
    const generateBtn = el('button', { class: 'btn primary', text: '开始造 Mod' });
    const status = el('div', { class: 'mf-status', text: '输出：Forge 1.20.1 工程 · 贴图 / 模型 / 配方 / 用法' });
    const result = el('div', { class: 'mf-result' });
    const body = el('div', { class: 'mf-page' },
      desc,
      el('div', { class: 'mf-actions' }, generateBtn, status),
      result
    );
    const closePops = () => document.querySelectorAll('.mf-pop.show').forEach((p) => p.classList.remove('show'));
    document.addEventListener('click', closePops);
    const modal = ui.modal({
      title: 'AI 造 Mod', body, width: 780,
      onClose: () => document.removeEventListener('click', closePops),
      actions: [{ label: '关闭' }]
    });

    const setBusy = (on) => {
      generateBtn.disabled = !!on;
      generateBtn.classList.toggle('disabled', !!on);
    };

    function renderResult(res) {
      result.innerHTML = '';
      const head = el('div', { class: 'mf-result-head' },
        el('b', { text: res.spec && res.spec.name || 'AI 造物' }),
        el('span', { class: 'tiny faint', text: res.spec && res.spec.modId || '' }),
        el('span', { class: 'mf-badge' + (res.usedAI ? '' : ' local'), text: res.usedAI ? 'AI 设计' : '本地模板' })
      );
      const bits = [];
      if (res.plan) bits.push('只出方案，未写入文件');
      else if (res.folder) bits.push('工程目录：' + res.folder);
      if (res.files) bits.push(res.files.length + ' 个文件');
      if (res.aiError) bits.push('AI 失败已本地兜底：' + String(res.aiError).slice(0, 90));
      result.appendChild(head);
      if (bits.length) result.appendChild(el('div', { class: 'tiny faint', text: bits.join(' · ') }));
      result.appendChild(el('pre', { class: 'mf-readme', text: res.readme || '（没有用法说明）' }));
      if (!res.plan) {
        const fileLine = el('div', { class: 'mf-files', text: (res.files || []).map((f) => f.name).join('  ·  ') });
        result.appendChild(fileLine);
      }
      const actions = el('div', { class: 'mf-actions' });
      if (res.folder) {
        actions.appendChild(el('button', {
          class: 'btn sm primary', text: '打开工程目录',
          onclick: () => api.invoke('modfactory:open', { folder: res.folder }).catch((e) => ui.toast(e.message, 'error'))
        }));
      }
      actions.appendChild(el('button', {
        class: 'btn sm soft', text: '复制用法',
        onclick: async () => {
          try { await navigator.clipboard.writeText(res.readme || ''); ui.toast('用法已复制', 'ok'); }
          catch (_) { ui.toast('复制失败，请打开工程目录里的 README.md', 'warn'); }
        }
      }));
      actions.appendChild(el('button', {
        class: 'btn sm ghost', text: '重新生成',
        onclick: () => generate()
      }));
      result.appendChild(actions);
    }

    function appendFileCard(container, target, kind, subOverride) {
      if (!target) return;
      const isFolder = kind === 'folder';
      const name = String(target).split(/[\\/]/).pop() || target;
      const glyph = O.util.frag('<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.8h7l5 5V21H6z"/><path d="M13 2.8v5.2h5"/><path d="M9 13h6M9 16.5h4"/></svg>');
      const card = el('div', { class: 'mf-filecard', title: isFolder ? '点击打开工程目录' : '点击在文件夹中显示' },
        el('div', { class: 'mf-fileicon' }, glyph),
        el('div', { class: 'mf-filemeta' },
          el('div', { class: 'mf-filename', text: name }),
          el('div', { class: 'mf-filesub', text: subOverride || (isFolder ? '工程目录 · 点击打开' : '在文件夹中显示') })),
        el('div', { class: 'mf-filesplit' }, icon('chevron', 14)));
      card.addEventListener('click', () => {
        api.invoke('modfactory:open', isFolder ? { folder: target } : { file: target })
          .catch((e) => ui.toast(e.message || '打开失败', 'error'));
      });
      container.appendChild(card);
    }

    async function generate() {
      const text = desc.value.trim();
      if (!text) { ui.toast('先描述一下你想要的模组', 'warn'); desc.focus(); return; }
      if (consent === 'confirm') {
        const ok = await ui.confirm('开始造 Mod', '会创建完整的 Forge 1.20.1 工程文件夹，并生成贴图、模型、配方和用法说明。继续？', { okText: '继续生成' });
        if (!ok) return;
      }
      setBusy(true);
      result.innerHTML = '';
      status.textContent = (consent === 'plan' ? '正在规划' : '正在生成') + ' · ' + (MOD_FACTORY_MODELS.find((m) => m[0] === model) || ['', 'DeepSeek'])[1] + '…';
      try {
        const payloadConsent = consent === 'confirm' ? 'full' : consent;
        const res = await api.invoke('modfactory:generate', { description: text, model, consent: payloadConsent });
        if (!res || res.ok === false) throw new Error((res && res.error) || '生成失败');
        renderResult(res);
        const fileSlot = el('div', { class: 'mf-file-slot' });
        const readmeEl = result.querySelector('.mf-readme');
        result.insertBefore(fileSlot, readmeEl || null);
        if (!res.plan && res.folder) {
          status.textContent = '工程生成完成，正在自动测试…';
          const testBox = el('div', { class: 'mf-test', text: '自动测试中…' });
          result.appendChild(testBox);
          try {
            const tr = await api.invoke('modfactory:test', { folder: res.folder });
            testBox.innerHTML = '';
            testBox.appendChild(el('div', { class: 'mf-test-title', text: '自动测试 · ' + (tr.passed ? '通过' : '有问题') }));
            for (const c of (tr.checks || [])) {
              testBox.appendChild(el('div', { class: 'mf-test-row' },
                el('span', { class: c.ok ? 'ok' : 'bad', text: c.ok ? '✓' : '✗' }),
                el('span', { text: c.name + (c.detail ? '：' + c.detail : '') })));
            }
            if (tr.build) {
              testBox.appendChild(el('div', { class: 'mf-test-note' },
                '构建：' + (tr.build.status === 'ok' ? '通过' : tr.build.status === 'skipped' ? '跳过' : '失败') + (tr.build.detail ? ' · ' + tr.build.detail : '')));
            }
            if (tr.game) {
              testBox.appendChild(el('div', { class: 'mf-test-note' },
                '游戏内测试：' + (tr.game.status === 'ok' ? '通过' : tr.game.status === 'skipped' ? '跳过' : tr.game.status === 'running' ? '进行中' : '失败') + (tr.game.detail ? ' · ' + tr.game.detail : '')));
            }
            if (tr.build && tr.build.jar) {
              fileSlot.innerHTML = '';
              appendFileCard(fileSlot, tr.build.jar, 'file');
            } else {
              fileSlot.innerHTML = '';
              appendFileCard(fileSlot, res.zip || res.folder, res.zip ? 'file' : 'folder', '构建未成功 · 仅工程文件');
            }
            status.textContent = tr.passed ? '自动构建 + 游戏内测试通过' : '自动测试未完全通过，请查看结果';
          } catch (te) {
            testBox.textContent = '自动测试失败：' + (te.message || String(te));
            status.textContent = '工程已生成，自动测试失败';
            fileSlot.innerHTML = '';
            appendFileCard(fileSlot, res.zip || res.folder, res.zip ? 'file' : 'folder', '构建未成功 · 仅工程文件');
          }
        } else {
          status.textContent = res.plan ? '方案已生成（未写文件）' : '已生成工程，可直接打开目录';
        }
        ui.toast(res.plan ? '方案已生成' : 'Mod 工程已生成', 'ok');
      } catch (err) {
        status.textContent = '生成失败';
        result.innerHTML = '';
        result.appendChild(el('div', { class: 'tiny', style: { color: '#ff9a9a' }, text: '生成失败：' + (err.message || String(err)) }));
      } finally {
        setBusy(false);
      }
    }

    generateBtn.addEventListener('click', generate);
    desc.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); generate(); }
    });
    setTimeout(() => desc.focus(), 80);
  }

  O.openModFactory = openModFactory;

  let messages = [];
  let busy = false;
  let pendingPrompt = '';
  let status = { provider: '', model: '', source: '' };
  let modelOverride = '';   // '' = 用配置/自动检测到的模型
  let consentMode = 'full';
  let mirrorToastShown = false;
  const MODEL_CHOICES = ['', 'deepseek-chat', 'deepseek-reasoner', 'gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'qwen-plus', 'moonshot-v1-8k'];
  let loadedOnce = false;

  function cfgChat() {
    try { return (O.state.config && O.state.config.aiChat) || null; } catch (_) { return null; }
  }

  function persist() {
    try {
      O.setConfig({ aiChat: { messages: messages.slice(-16), updatedAt: Date.now() } }, { silent: true });
    } catch (_) { /* ignore */ }
  }

  function bubbleText(text) {
    // 极简 markdown：``` 代码块 → <pre>，其余保留换行
    const holder = el('div', { class: 'ai-text' });
    const parts = String(text || '').split(/```/);
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        holder.appendChild(el('pre', { class: 'ai-code', text: part.replace(/^[a-zA-Z0-9]*\n/, '') }));
      } else if (part.trim()) {
        const seg = el('div', { class: 'ai-seg' });
        seg.innerHTML = esc(part)
          .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
          .replace(/`([^`]+)`/g, '<code>$1</code>');
        holder.appendChild(seg);
      }
    });
    return holder;
  }

  function msgNode(m) {
    const isUser = m.role === 'user';
    const who = isUser ? (O.state.account && O.state.account.name) || '我' : 'AI 助手';
    return el('div', { class: 'ai-msg' + (isUser ? ' user' : '') },
      el('div', { class: 'ai-avatar' + (isUser ? ' me' : '') }, icon(isUser ? 'user' : 'sparkles', 15)),
      el('div', { class: 'ai-bubble-wrap' },
        el('div', { class: 'ai-role', text: who + (m.ts ? ' · ' + new Date(m.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '') }),
        el('div', { class: 'ai-bubble' }, bubbleText(m.content))));
  }

  function typingNode() {
    return el('div', { class: 'ai-msg typing' },
      el('div', { class: 'ai-avatar' }, icon('sparkles', 15)),
      el('div', { class: 'ai-bubble-wrap' },
        el('div', { class: 'ai-role', text: 'AI 助手 · 正在思考' }),
        el('div', { class: 'ai-bubble' }, el('span', { class: 'ai-dots' }, el('i'), el('i'), el('i')))));
  }

  /* ---------------- 页面 ---------------- */
  O.aiAsk = function aiAsk(text) {
    pendingPrompt = String(text || '');
    if (O.page !== 'assistant') O.go('assistant');
    else {
      const input = document.querySelector('.ai-input');
      if (input) { input.value = pendingPrompt; input.focus(); pendingPrompt = ''; }
    }
  };

  O.pages = O.pages || {};
  O.pages.assistant = {
    render(root) {
      if (!loadedOnce) {
        loadedOnce = true;
        const saved = cfgChat();
        if (saved && Array.isArray(saved.messages)) messages = saved.messages.slice(-16);
      }

      const chatBox = el('div', { class: 'ai-chat' });
      const input = el('textarea', { class: 'field ai-input', rows: 1, placeholder: '问点什么…（Enter 发送，Shift+Enter 换行）' });
      const sendBtn = el('button', { class: 'btn primary ai-send' }, icon('play', 15), el('span', { text: '发送' }));
      const inputRow = el('div', { class: 'ai-input-row' }, input, sendBtn);

      const cfgAi = (O.state.config && O.state.config.ai) || {};
      modelOverride = MOD_FACTORY_MODELS.some((m) => m[0] === cfgAi.assistantModel) ? cfgAi.assistantModel : 'deepseek-chat';
      consentMode = ['full', 'confirm', 'plan'].includes(cfgAi.modConsent) ? cfgAi.modConsent : 'full';
      const headerModelPill = mfPill({
        className: 'mf-model', iconLeft: true, options: MOD_FACTORY_MODELS, value: modelOverride,
        onChange: (v) => {
          modelOverride = v;
          try { O.setConfig({ ai: { ...(O.state.config.ai || {}), assistantModel: v } }, { silent: true }); } catch (_) { /* ignore */ }
          paintStatus();
        }
      });
      const headerConsentPill = mfPill({
        className: 'mf-permission', options: MOD_FACTORY_CONSENT, value: consentMode,
        onChange: (v) => {
          consentMode = v;
          try { O.setConfig({ ai: { ...(O.state.config.ai || {}), modConsent: v } }, { silent: true }); } catch (_) { /* ignore */ }
        }
      });

      const page = el('div', { class: 'ai-page' },
        el('div', { class: 'ai-head' },
          el('div', { class: 'ai-head-top' },
            el('div', { class: 'ai-title' }, icon('sparkles', 16), el('b', { text: 'AI 助手' })),
            el('div', { class: 'ai-status tiny faint', text: '正在读取模型状态…' }),
            el('div', { class: 'spacer' }),
            headerModelPill.wrap,
            headerConsentPill.wrap,
            el('button', { class: 'btn sm soft', text: '新对话', onclick: async () => {
              if (!messages.length) return;
              const sure = await ui.confirm('新对话', '清空当前对话记录？', { okText: '清空' });
              if (!sure) return;
              messages = [];
              persist();
              O.refresh();
            } })),
          el('div', { class: 'ai-quick' }, ...CHIP_ACTIONS.map((c) => el('button', {
            class: 'ai-chip',
            onclick: () => {
              if (c.action) { c.action(); return; }
              if (c.prompt) { input.value = c.prompt; input.focus(); autoGrow(input); }
            }
          }, icon(c.icon, 13), el('span', { text: c.text }))))),
        chatBox,
        inputRow);
      root.appendChild(page);

      const statusEl = page.querySelector('.ai-status');

      function autoGrow(t) {
        t.style.height = 'auto';
        t.style.height = Math.min(120, t.scrollHeight) + 'px';
      }

      function scrollBottom() {
        try { chatBox.scrollTop = chatBox.scrollHeight; } catch (_) { /* ignore */ }
      }

      function renderMessages() {
        chatBox.innerHTML = '';
        if (!messages.length) {
          chatBox.appendChild(el('div', { class: 'ai-empty' },
            el('div', { class: 'ai-empty-ico' }, icon('sparkles', 26)),
            el('div', { class: 'ai-empty-t', text: '我是 Pistil Launcher 的 AI 助手' }),
            el('div', { class: 'tiny faint', text: '可以问：最近一次崩溃为什么 / 这套整合包缺什么前置 / 想做个模组该怎么起步。' }),
            el('div', { class: 'ai-empty-tips' },
              ...['帮我看看最近一次崩溃日志', '这个整合包为什么启动就闪退', '我想做一个会发光的武器模组'].map((t) =>
                el('button', { class: 'ai-tip', text: t, onclick: () => { input.value = t; input.focus(); autoGrow(input); } })))));
        }
        for (const m of messages) chatBox.appendChild(msgNode(m));
        if (busy) chatBox.appendChild(typingNode());
        scrollBottom();
      }

      async function send() {
        const text = input.value.trim();
        if (!text || busy) return;
        input.value = '';
        autoGrow(input);
        messages.push({ role: 'user', content: text, ts: Date.now() });
        busy = true;
        renderMessages();
        try {
          const payload = messages.slice(-16).map((m) => ({ role: m.role, content: m.content }));
          const res = await api.invoke('assistant:chat', { messages: payload, withContext: messages.length <= 2, model: modelOverride || undefined });
          if (!res || res.ok === false) throw new Error((res && res.error) || 'AI 没有返回内容');
          messages.push({ role: 'assistant', content: res.reply || '（空回复）', ts: Date.now() });
          if (res.source) { status = { ...status, source: res.source, model: res.model || status.model }; paintStatus(); }
          if (res.mirror && !mirrorToastShown) {
            mirrorToastShown = true;
            ui.toast('该模型暂无官方 Key，已走免费镜像；实际模型可能不同', 'warn', 4200);
          }
        } catch (err) {
          messages.push({ role: 'assistant', content: '⚠️ 调用失败：' + (err.message || String(err)) + '\n\n可以检查网络，或确认 API Key 是否可用（内置免费通道每 45 秒只能请求一次）。', ts: Date.now() });
        } finally {
          busy = false;
          persist();
          renderMessages();
        }
      }

      function paintStatus() {
        const bits = [];
        if (status.source) bits.push(status.source);
        const shown = modelOverride || status.model;
        if (shown) bits.push(shown);
        statusEl.textContent = bits.length ? bits.join(' · ') : '模型状态未知';
      }

      sendBtn.addEventListener('click', send);
      input.addEventListener('input', () => autoGrow(input));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      });

      api.invoke('assistant:status').then((r) => {
        if (r && r.ok !== false) { status = r; paintStatus(); }
      }).catch(() => { /* ignore */ });

      renderMessages();
      if (pendingPrompt) {
        input.value = pendingPrompt;
        pendingPrompt = '';
        autoGrow(input);
        setTimeout(() => { send(); }, 60);
      } else {
        setTimeout(() => input.focus(), 80);
      }
      return () => { /* 保持对话在内存里，切页不丢 */ };
    }
  };
})();
