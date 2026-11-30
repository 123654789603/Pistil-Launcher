/* AI 组包：按一句想法推荐模组 / 数据包（规则化关键词 + Modrinth 排序） */
(function () {
  const O = (window.O = window.O || {});
  const { el, icon, fmtNum } = O.util;
  const ui = O.ui;
  const api = O.api;

  // 关键词 -> Modrinth 分类（可叠加）
  const RULES = [
    { keys: ['科技', '机械', '工业', '能源', '自动化', 'tech'], cats: ['technology'], weight: 3 },
    { keys: ['魔法', '法术', '魔幻', 'magic'], cats: ['magic'], weight: 3 },
    { keys: ['冒险', '探索', '地牢', '副本', 'adventure'], cats: ['adventure', 'worldgen'], weight: 2 },
    { keys: ['建筑', '装饰', '家具', '建筑党'], cats: ['decoration'], weight: 2 },
    { keys: ['优化', '流畅', '帧数', '轻量', '低配', '性能'], cats: ['optimization'], weight: 3 },
    { keys: ['光影', '画质', '画面', '好看', 'shader'], cats: ['optimization', 'decoration'], weight: 1 },
    { keys: ['农业', '种田', '食物', '料理'], cats: ['food'], weight: 2 },
    { keys: ['生物', '怪物', 'boss', 'boss战'], cats: ['mobs'], weight: 2 },
    { keys: ['存储', '仓库', '背包', '物品管理'], cats: ['storage', 'utility'], weight: 2 },
    { keys: ['工具', '实用', '便利', '辅助'], cats: ['utility'], weight: 2 },
    { keys: ['地图', '小地图', '导航'], cats: ['utility'], weight: 1 },
    { keys: ['生存', '原版', 'vanilla'], cats: ['adventure'], weight: 1 }
  ];

  const LOADERS = [
    { id: 'fabric', label: 'Fabric' },
    { id: 'neoforge', label: 'NeoForge' },
    { id: 'forge', label: 'Forge' },
    { id: 'quilt', label: 'Quilt' }
  ];

  function detectCategories(idea) {
    const text = String(idea || '').toLowerCase();
    const score = new Map();
    const hits = [];
    for (const r of RULES) {
      if (r.keys.some((k) => text.includes(k))) {
        hits.push(r.keys.find((k) => text.includes(k)));
        for (const c of r.cats) score.set(c, (score.get(c) || 0) + r.weight);
      }
    }
    return {
      hits: [...new Set(hits)],
      categories: [...score.entries()].sort((a, b) => b[1] - a[1]).map(([c, w]) => ({ category: c, weight: w }))
    };
  }

  const BLOCK_FOR_FORGE = ['fabric-api', 'fabric_api', 'sinytra-connector', 'connector', 'connectorextras', 'fabric-language-kotlin', 'qsl'];
  function modAllowed(hit, loader, idea) {
    const text = String((hit && (hit.slug || '') + ' ' + (hit.title || ''))).toLowerCase();
    if (loader !== 'fabric' && loader !== 'quilt' && BLOCK_FOR_FORGE.some((x) => text.includes(x))) return false;
    if (/cobblemon|宝可梦|精灵宝可梦/i.test(text) && !/宝可梦|cobblemon|pokemon/i.test(String(idea || ''))) return false;
    if (loader !== 'fabric' && /^create/i.test(String(hit && hit.slug || '')) && !/create|机械动力/i.test(String(idea || ''))) return false;
    if (/blockfront|alexscaves|cobblemon|immersive.?vehicles|mts/i.test(text) && !/blockfront|alexscaves|宝可梦|cobblemon|载具|vehicle/i.test(String(idea || ''))) return false;
    return true;
  }
  function open(versionId) {
    const cfg = O.state.config;
    const versions = (O.state.versions || []);
    const sel = versions.find((v) => v.id === (versionId || cfg.selectedVersion)) || versions[0];
    const mc = sel ? (sel.mcVersion || '') : '';
    const currentLoader = sel ? (sel.loader === 'vanilla' ? 'fabric' : sel.loader) : 'fabric';

    const idea = el('textarea', { class: 'field', rows: 3, placeholder: '例如：轻量的科技生存，带点魔法和更好的村庄，画面要好看一点' });
    const countInput = el('input', { class: 'field', type: 'number', min: '1', max: '30', value: '12', style: { width: '96px' }, title: '推荐数量（1~30）' });
    const mcSelect = el('select', { class: 'select', style: { flex: '1' } },
      ...[...new Set([mc, '1.21.4', '1.21.1', '1.20.6', '1.20.4', '1.20.1', '1.19.2', '1.18.2', '1.16.5'].filter(Boolean))].map((v) => el('option', { value: v, text: v })));
    const loaderSeg = ui.segmented(LOADERS.map((l) => ({ label: l.label, value: l.id })), currentLoader, () => {});
    const resultBox = el('div', { class: 'col', style: { gap: '6px' } });
    const status = el('div', { class: 'tiny faint', text: '输入想法后点「生成方案」，会按关键词匹配 Modrinth 分类并挑下载量最高的模组。' });
    let plan = [];

    const body = el('div', { class: 'col' },
      el('div', { class: 'tiny faint', text: '① 选版本与加载器' }),
      el('div', { class: 'row', style: { gap: '6px' } }, mcSelect, loaderSeg),
      el('div', { class: 'tiny faint', text: '② 用一句话描述你想要的世界' }),
      idea,
      el('div', { class: 'row', style: { gap: '6px' } },
        el('span', { class: 'tiny faint', style: { alignSelf: 'center' }, text: '推荐数量（1~30，越少越稳）' }),
        countInput,
        el('span', { class: 'tiny faint', style: { alignSelf: 'center' }, text: '越多越杂，建议 12~60' })
      ),
      el('div', { class: 'row', style: { gap: '6px' } },
        el('button', { class: 'btn sm primary', text: '生成方案', onclick: async (e) => {
          const btn = e.currentTarget;
          const loader = (loaderSeg.querySelector('.active') || {}).value || currentLoader;
          const loaderId = (loaderSeg.querySelector('.active') || {}).textContent;
          const loaderKey = { Fabric: 'fabric', NeoForge: 'neoforge', Forge: 'forge', Quilt: 'quilt' }[loaderId] || 'fabric';
          await ui.busy(btn, async () => {
            const det = detectCategories(idea.value);
            if (!det.categories.length) { ui.toast('没听懂想要什么，试试写「科技 / 魔法 / 冒险 / 优化 / 装饰」等关键词', 'warn', 5000); return; }
            const want = Math.max(1, Math.min(30, Number(countInput.value) || 12));
            status.textContent = `识别到关键词：${det.hits.join('、')} · 目标 ${want} 项 · 正在挑选…`;
            const picked = new Map();
            // AI 大模型（已配置时）：把一句话需求拆成搜索词，按词挑模组（失败自动退回关键词匹配）
            const llmCfg = (O.state.config.ai && O.state.config.ai.llm) || {};
            let llmNote = '';
            const llmReady = !!(llmCfg.apiKey || llmCfg.provider === 'pollinations' || /pollinations/i.test(String(llmCfg.baseUrl || '')));
            if (llmReady) {
              try {
                status.textContent = 'AI 大模型正在拆解需求…';
                const pr = await api.invoke('ai:llmPlan', { idea: idea.value, count: want, baseUrl: llmCfg.baseUrl, model: llmCfg.model, apiKey: llmCfg.apiKey, provider: llmCfg.provider });
                const queries = pr.queries || [];
                llmNote = 'AI 拆词：' + queries.slice(0, 6).join(' / ');
                // 搜索词并发查询（最多 8 个并发），不再逐个等待
                const qResults = await Promise.all(queries.slice(0, 8).map((q) => api.invoke('download:search', { query: q, type: 'mod', gameVersion: mcSelect.value, loader: loaderKey, sort: 'relevance', limit: 20, offset: 0 }).catch(() => ({ hits: [] }))));
                for (const r of qResults) {
                  if (picked.size >= want) break;
                  for (const h of (r.hits || [])) {
                    if (picked.size >= want) break;
                    if (!picked.has(h.id) && modAllowed(h, loaderKey, idea.value)) picked.set(h.id, { ...h, reason: 'AI 选包' });
                  }
                }
                status.textContent = llmNote + ' · 已选 ' + picked.size + '/' + want;
              } catch (err) {
                llmNote = 'AI 大模型不可用（' + String(err.message).slice(0, 36) + '），已退回关键词匹配';
                status.textContent = llmNote;
              }
            }
            const catList = det.categories.map((c) => c.category);
            const perCatLimit = Math.min(500, Math.max(50, Math.ceil(want / Math.max(1, catList.length)) + 50));
            status.textContent = '识别到关键词：' + det.hits.join('、') + ' · 已选 ' + picked.size + '/' + want + ' · 正在并发挑选…';
            const catPages = await Promise.all(catList.map(async (c) => {
              try {
                const res = await api.invoke('download:search', { type: 'mod', gameVersion: mcSelect.value, loader: loaderKey, category: c, sort: 'downloads', limit: Math.min(50, perCatLimit), offset: 0 });
                return { c, hits: res.hits || [] };
              } catch (_) { return { c, hits: [] }; }
            }));
            for (const { c, hits } of catPages) {
              for (const h of hits) {
                if (picked.size >= want) break;
                if (picked.has(h.id)) continue;
                picked.set(h.id, Object.assign({}, h, { reason: c }));
              }
            }

            // 数量补齐：分类轮换 + 全站下载量榜分页，直到取满 want 或没更多
            let catPage = 0;
            let globalPage = 0;
            let catExhausted = 0;
            let globalExhausted = 0;
            const MAX_PAGES = 40;
            const addHits = (hits, reason) => {
              for (const h of hits || []) {
                if (picked.size >= want) break;
                if (picked.has(h.id)) continue;
                if (!modAllowed(h, loaderKey, idea.value)) continue;
                picked.set(h.id, Object.assign({}, h, { reason }));
              }
            };
            while (picked.size < want && catExhausted < 2 && catPage < MAX_PAGES) {
              const tasks = [];
              if (catExhausted < 2 && catList.length && catPage < MAX_PAGES) {
                const c = catList[catPage % catList.length];
                const offset = Math.floor(catPage / catList.length) * 50;
                tasks.push(api.invoke('download:search', { type: 'mod', gameVersion: mcSelect.value, loader: loaderKey, category: c, sort: 'downloads', limit: 50, offset })
                  .then((r) => ({ scope: 'cat', c, hits: r.hits || [], total: r.total || 0, offset }))
                  .catch(() => ({ scope: 'cat', hits: [], total: 0, offset })));
                catPage++;
              } else catExhausted = 2;
              if (!tasks.length) break;
              const results = await Promise.all(tasks);
              for (const r of results) {
                addHits(r.hits, r.scope === 'cat' ? r.c : '热门');
                const done = !r.hits.length || (r.total && r.offset + 50 >= r.total);
                if (r.scope === 'cat') catExhausted = done ? catExhausted + 1 : 0;
                if (picked.size >= want) break;
              }
              status.textContent = '识别到关键词：' + det.hits.join('、') + ' · 已选 ' + picked.size + '/' + want + ' · 正在补齐…';
            }
            // 视觉相关：光影 + 资源包（数量随 want 放大）
            let packs = [];
            const visual = [];
            if (/光影|画质|着色器|材质|资源包|高清|好看|画面/i.test(idea.value)) {
              const visualN = Math.max(4, Math.min(40, Math.round(want * 0.04)));
              const visGroups = await Promise.all([['shader', visualN, '光影'], ['resourcepack', visualN, '资源包']].map(async ([t2, n2, reason2]) => {
                try {
                  const r2 = await api.invoke('download:search', { type: t2, gameVersion: mcSelect.value, sort: 'downloads', limit: n2 });
                  return (r2.hits || []).slice(0, n2).map((h) => ({ ...h, kind: t2, reason: reason2 }));
                } catch (_) { return []; }
              }));
              for (const g of visGroups) visual.push(...g);
            }
            try {
              const dpLimit = Math.max(20, Math.min(50, Math.round(want * 0.1)));
              const dp = await api.invoke('download:search', { type: 'datapack', gameVersion: mcSelect.value, sort: 'downloads', limit: dpLimit });
              packs = (dp.hits || []).slice(0, Math.min(50, Math.max(2, dpLimit))).map((h) => ({ ...h, kind: 'datapack', reason: '数据包' }));
            } catch (_) { /* ignore */ }
            const modItems = [...picked.values()].map((h) => ({ ...h, kind: h.kind || 'mod' }));
            const room = Math.max(0, want - visual.length - packs.length);
            plan = [...modItems.slice(0, room), ...visual, ...packs].slice(0, want);
            resultBox.innerHTML = '';
            resultBox.style.maxHeight = '320px';
            resultBox.style.overflow = 'auto';
            for (const it of plan) {
              resultBox.appendChild(el('div', { class: 'row', style: { gap: '6px', padding: '4px 0', borderBottom: '1px dashed var(--card-border)' } },
                it.icon ? el('img', { src: it.icon, style: { width: '22px', height: '22px', borderRadius: '6px' } }) : null,
                el('div', { style: { flex: '1', minWidth: '0' } },
                  el('div', { style: { fontSize: '12px' }, text: it.title }),
                  el('div', { class: 'tiny faint', text: `${({ datapack: '数据包', shader: '光影', resourcepack: '资源包', mod: '模组' }[it.kind] || '模组')} · ${it.reason} · ${fmtNum(it.downloads)} 下载` })
                ),
                el('button', { class: 'btn ghost icon', title: '移除', onclick: (e) => { e.currentTarget.parentElement.remove(); plan = plan.filter((x) => x.id !== it.id); } }, icon('close', 12))
              ));
            }
            const byKind = plan.reduce((m, x) => { const k = x.kind || 'mod'; m[k] = (m[k] || 0) + 1; return m; }, {});
            const kindText = [['mod', '模组'], ['datapack', '数据包'], ['shader', '光影'], ['resourcepack', '资源包']].filter((pair) => byKind[pair[0]]).map((pair) => pair[1] + ' ' + byKind[pair[0]]).join(' · ');
            status.textContent = '方案：' + plan.length + ' 项（目标 ' + want + '；' + kindText + '）' + (plan.length < want ? '。可选资源已取尽，少了 ' + (want - plan.length) + ' 项' : '') + '。可以直接安装，也可以先移除不想要的。';
          });
        } }),
        el('button', { class: 'btn sm', text: '一键安装这个方案', onclick: async (e) => {
          const btn = e.currentTarget;
          if (!plan.length) { ui.toast('先生成方案', 'warn'); return; }
          await ui.busy(btn, async () => {
            const mcVersion = mcSelect.value;
            if (!mcVersion) { ui.toast('先选择 Minecraft 版本', 'warn'); return; }
            const loaderLabel = (loaderSeg.querySelector('.active') || {}).textContent || 'Fabric';
            const loaderKey = { Fabric: 'fabric', NeoForge: 'neoforge', Forge: 'forge', Quilt: 'quilt' }[loaderLabel] || 'fabric';
            const slug = String(idea.value || 'AI 整合包').replace(/[\\/:*?"<>|\s]+/g, ' ').trim().slice(0, 14) || 'AI 整合包';
            try {
              // 1) 装游戏本体 + 加载器（已装过会直接复用）
              status.textContent = `准备 ${mcVersion} + ${loaderLabel}…`;
              const base = await api.invoke('versions:installGame', { mcVersion, kind: loaderKey });
              // 2) 复制成独立整合包，名字自动去重
              status.textContent = '创建整合包…';
              const pack = await api.invoke('versions:clone', { baseId: base.id, name: `AI · ${slug}`, title: idea.value });
              await api.invoke('versions:select', { id: pack.id });
              // 3) 装进这个整合包：限并发 + 单项超时 + 可取消，保证不会无限转圈
              let okCount = 0, failCount = 0, skipCount = 0, timeouts = 0;
              const skipped = [];
              const failed = [];
              let cancelled = false;
              const runWithTimeout = (p, ms) => Promise.race([
                p.then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, err: e.message })),
                new Promise((r) => setTimeout(() => r({ timedOut: true }), ms))
              ]);
              // 取消按钮
              const cancelBtn = el('button', { class: 'btn sm ghost', text: '取消安装', onclick: async () => { cancelled = true; status.textContent = '正在取消…'; cancelBtn.disabled = true; try { const tl = await api.invoke('task:list'); for (const tk of (tl.tasks || [])) { if (/^安装/.test(tk.title || '')) await api.invoke('task:cancel', { id: tk.id }).catch(() => {}); } } catch (_) { /* ignore */ } } });
              status.appendChild(document.createTextNode(' '));
              status.appendChild(cancelBtn);

              const doOne = async (it) => {
                if (cancelled) return;
                // 大方案跳过逐项预检（前置问题交给装完后的统一校验，省掉一半 API 请求）
                if (plan.length <= 25) {
                  const chk = await runWithTimeout(api.invoke('download:check', {
                    projectId: it.id,
                    gameVersion: mcVersion,
                    loader: loaderKey,
                    kind: it.kind || 'mod'
                  }), 8000);
                  if (chk.ok && chk.v && chk.v.missing && chk.v.missing.length) { skipCount++; skipped.push(it.title); return; }
                }
                const r = await api.invoke('download:install', {
                  projectId: it.id,
                  kind: it.kind || 'mod',
                  targetVersion: pack.id,
                  gameVersion: mcVersion,
                  loader: loaderKey,
                  skipDedupe: true,
                  timeoutMs: 300000
                }).then((v) => ({ ok: true, v })).catch((e) => ({ ok: false, err: e.message }));
                if (r.ok) okCount++;
                else if (/超时|timeout/i.test(String(r.err))) { timeouts++; failed.push(it.title); }
                else { failCount++; failed.push(it.title); }
              };

              let next = 0;
              const CONCURRENCY = 12;
              const worker = async () => {
                while (!cancelled) {
                  const i = next++;
                  if (i >= plan.length) return;
                  const it = plan[i];
                  const doneCnt = okCount + failCount + timeouts + skipCount;
                  const pct = Math.round((doneCnt / Math.max(1, plan.length)) * 100);
                  status.firstChild ? (status.firstChild.textContent = `安装整合包「${pack.id}」 ${doneCnt}/${plan.length} （${pct}%）`): null;
                  try { await doOne(it); } catch (_) { failCount++; }
                  if (timeouts >= 10) { cancelled = true; }
                }
              };
              await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plan.length) }, () => worker()));

              // 装完立刻校验：去掉加载器不匹配 / 缺前置 / 版本冲突 / 重复的模组
              status.firstChild ? (status.firstChild.textContent = `校验整合包「${pack.id}」…`) : null;
              let fix = null;
              try { fix = await runWithTimeout(api.invoke('versions:fixPack', { versionId: pack.id }), 60000); } catch (_) { /* ignore */ }
              const fixData = fix && fix.ok ? fix.v : null;
              const fixedCount = fixData ? ((fixData.wrongLoader || []).length + (fixData.missingDeps || []).length + (fixData.versionConflicts || []).length + (fixData.duplicates || []).length) : 0;
              // 自动修复（无需点击）：自动跑一次 AI 修复 + 再跑一次一键修复，然后重新选中整合包
              status.firstChild ? (status.firstChild.textContent = `自动修复整合包「${pack.id}」…`) : null;
              try { await runWithTimeout(api.invoke('versions:aiFix', { versionId: pack.id }), 90000); } catch (_) { }
              try { await runWithTimeout(api.invoke('versions:fixPack', { versionId: pack.id }), 60000); } catch (_) { }
              try { await api.invoke('versions:select', { id: pack.id }); } catch (_) { }
                            try { cancelBtn.remove(); } catch (_) { /* ignore */ }
              await O.reloadVersions();
              const summary = `已创建整合包「${pack.id}」：成功 ${okCount} 项${skipCount ? '，跳过 ' + skipCount + ' 项（缺前置）' : ''}${failCount || timeouts ? '，失败 ' + (failCount + timeouts) + ' 项' : ''}${fixedCount ? '，自动清理 ' + fixedCount + ' 个冲突模组' : ''}${cancelled ? '（已取消）' : ''}，已在启动页选中`;
              status.firstChild ? (status.firstChild.textContent = summary) : (status.textContent = summary);
              if (skipped.length) ui.toast('已跳过缺少前置的模组：' + skipped.slice(0, 6).join('、') + (skipped.length > 6 ? ' 等' : ''), 'warn', 9000);
              if (failed.length) ui.toast('安装失败：' + failed.slice(0, 6).join('、') + (failed.length > 6 ? ' 等' : ''), 'error', 9000);
              ui.toast(`整合包已创建：${pack.id}`, 'ok', 7000);
            } catch (err) {
              status.textContent = '安装失败：' + err.message;
              ui.toast(err.message, 'error', 9000);
            }
          });
        } })
      ),
      status,
      resultBox
    );

    ui.modal({ title: 'AI 组包 · 一句话配模组', body, width: 620, actions: [{ label: '关闭' }] });
  }

  O.openComposer = open;
})();
