'use strict';
/* AI 助手（启动器内置对话）
 * - 复用 llm.js 的 OpenAI 兼容通道：优先用配置里的 ai.llm，其次自动检测环境变量/常见配置，最后走内置免费通道
 * - 自动带上一份启动器现场上下文（版本列表、选中版本、最近崩溃报告、最近的日志尾巴），让「分析崩溃日志」这类问题有据可依
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const paths = require('./paths');
const llm = require('./llm');

const MAX_MESSAGES = 18;
const MAX_CONTEXT_CHARS = 12000;

function llmOptions() {
  const cfg = store.get();
  const cur = (cfg.ai && cfg.ai.llm) || {};
  const hasKey = !!(cur.apiKey || cur.provider === 'pollinations' || /pollinations/i.test(String(cur.baseUrl || '')));
  if (hasKey) {
    return {
      provider: cur.provider || (cur.baseUrl ? 'custom' : ''),
      baseUrl: cur.baseUrl || '',
      model: cur.model || '',
      apiKey: cur.apiKey || '',
      source: '启动器配置'
    };
  }
  let detected = null;
  try { detected = llm.detectExisting(); } catch (_) { /* ignore */ }
  const found = detected && detected.found && detected.found[0];
  if (found) {
    return {
      provider: found.provider,
      baseUrl: found.baseUrl || (llm.DEFAULT_PRESETS[found.provider] && llm.DEFAULT_PRESETS[found.provider].baseUrl) || '',
      model: found.model,
      apiKey: found.apiKey,
      source: '自动检测（' + found.source + '）'
    };
  }
  return { provider: 'pollinations', baseUrl: 'https://text.pollinations.ai/openai', model: 'openai', apiKey: '', source: '内置免费通道' };
}

function tailFile(file, maxChars) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - maxChars);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(st.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch (_) { return ''; }
}

function newestFile(dir, re) {
  try {
    const files = fs.readdirSync(dir)
      .filter((n) => (re ? re.test(n) : true))
      .map((n) => {
        const p = path.join(dir, n);
        try { return { n, p, m: fs.statSync(p).mtimeMs }; } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => b.m - a.m);
    return files[0] || null;
  } catch (_) { return null; }
}

/** 组装给模型的现场信息（体积受控） */
function buildContext() {
  const cfg = store.get();
  const mcDir = paths.minecraftDir(cfg);
  const selected = cfg.selectedVersion || '';
  const roots = [mcDir];
  if (selected) roots.push(path.join(mcDir, 'versions', selected)); // 版本隔离时日志/崩溃落在版本目录
  const lines = [];
  lines.push('游戏目录：' + mcDir);
  lines.push('当前选中版本：' + (selected || '（未选择）'));
  lines.push('版本隔离：' + (cfg.launch && cfg.launch.isolation ? '开启' : '关闭') + '；内存上限：' + ((cfg.launch && cfg.launch.memoryMax) || 4096) + ' MB');

  // 版本列表
  try {
    const ids = fs.readdirSync(path.join(mcDir, 'versions'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    lines.push('已装版本（' + ids.length + '）：' + ids.slice(0, 20).join('、'));
  } catch (_) { lines.push('已装版本：读取失败'); }

  // 最近崩溃（游戏根目录 + 版本目录都找，取最新）
  const crashes = roots
    .map((r) => newestFile(path.join(r, 'crash-reports'), /\.txt$/))
    .filter(Boolean)
    .sort((a, b) => b.m - a.m);
  const crash = crashes[0];
  if (crash) {
    lines.push('');
    lines.push('最近一次崩溃报告：' + crash.n + '（' + new Date(crash.m).toLocaleString('zh-CN') + '）');
    const text = tailFile(crash.p, 12000);
    lines.push('```text');
    lines.push(text.length > 12000 ? text.slice(-12000) : text);
    lines.push('```');
  } else {
    lines.push('最近一次崩溃报告：无');
  }

  // 最近日志（游戏）
  const logs = roots
    .map((r) => {
      const p = path.join(r, 'logs', 'latest.log');
      try { return fs.existsSync(p) ? { p, m: fs.statSync(p).mtimeMs } : null; } catch (_) { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.m - a.m);
  if (logs.length) {
    lines.push('');
    lines.push('logs/latest.log 末尾：');
    lines.push('```text');
    lines.push(tailFile(logs[0].p, 5000));
    lines.push('```');
  }

  // 启动器日志
  const launcherLog = path.join(paths.dirs.logs(), 'launcher.log');
  if (fs.existsSync(launcherLog)) {
    lines.push('');
    lines.push('启动器日志末尾：');
    lines.push('```text');
    lines.push(tailFile(launcherLog, 3000));
    lines.push('```');
  }

  let out = lines.join('\n');
  if (out.length > MAX_CONTEXT_CHARS) out = out.slice(0, MAX_CONTEXT_CHARS) + '\n…（上下文已截断）';
  return out;
}

function systemPrompt(withContext) {
  const base = [
    '你是「Pistil Launcher」（一个 Minecraft Java 启动器）内置的 AI 助手。',
    '请用简体中文回答，条理清晰、直接给可执行的做法；先说最可能的原因，再给具体步骤。',
    '你可以帮助：分析游戏崩溃 / 报错日志、排查模组冲突、推荐与解释模组、资源包与数据包制作思路、开服与联机排查、版本/加载器问题。',
    '你不了解或当前启动器没有的功能，直接说明，不要编造菜单路径；涉及游戏内操作时说明需要在哪个界面完成。',
    '如果用户要「造模组」「自制资源包」，优先给出方案与目录/文件结构（如 fabric.mod.json、pack.mcmeta、pack_format），不要声称你已经生成并安装了文件。'
  ].join('\n');
  if (!withContext) return base;
  return base + '\n\n以下是启动器当前现场信息（用户未主动提供时也要参考，不要主动复述全部内容）：\n' + buildContext();
}

function normalize(messages) {
  const arr = Array.isArray(messages) ? messages : [];
  const out = [];
  for (const m of arr) {
    if (!m || typeof m.content !== 'string') continue;
    const role = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
    const content = m.content.slice(0, 8000);
    if (!content.trim()) continue;
    out.push({ role, content });
  }
  return out.slice(-MAX_MESSAGES);
}

function providerOptions(provider, model) {
  const cfg = store.get();
  const providers = (cfg.ai && cfg.ai.providers) || {};
  const cur = providers[provider] || {};
  const envKey = {
    openai: process.env.OPENAI_API_KEY,
    qwen: process.env.DASHSCOPE_API_KEY || process.env.QWEN_API_KEY,
    moonshot: process.env.MOONSHOT_API_KEY,
    deepseek: process.env.DEEPSEEK_API_KEY,
  }[provider] || '';
  const apiKey = cur.apiKey || envKey || '';
  const baseUrl = cur.baseUrl || {
    openai: 'https://api.openai.com/v1',
    qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    moonshot: 'https://api.moonshot.cn/v1',
    deepseek: 'https://api.deepseek.com/v1',
  }[provider] || '';
  return { provider, baseUrl, model: cur.model || model, apiKey, source: '启动器配置 · ' + provider };
}

/** 按模型选择通道：有官方 Key 走官方，没有则走免费 OpenAI 兼容镜像 */
function modelOptions(model) {
  const m = String(model || '').trim();
  const base = llmOptions();
  if (!m) return base;
  if (m === 'deepseek-chat' || m === 'deepseek-reasoner') {
    if (base.provider === 'deepseek' && base.apiKey) return { ...base, model: m };
    const official = providerOptions('deepseek', m);
    if (official.apiKey) return official;
    return { provider: 'pollinations', baseUrl: 'https://text.pollinations.ai/openai', model: 'openai-fast', apiKey: '', source: '免费镜像（实际模型可能不同）', mirror: true };
  }
  const provider = m.startsWith('gpt-') ? 'openai' : (m.startsWith('qwen') ? 'qwen' : (m.startsWith('moonshot') ? 'moonshot' : ''));
  if (provider) {
    const official = providerOptions(provider, m);
    if (official.apiKey) return official;
  }
  return { provider: 'pollinations', baseUrl: 'https://text.pollinations.ai/openai', model: 'openai-fast', apiKey: '', source: '免费镜像（实际模型可能不同）', mirror: true };
}

async function chat({ messages, withContext = true, model = '' } = {}) {
  const msgs = normalize(messages);
  if (!msgs.length) throw new Error('没有要发送的内容');
  const opts = modelOptions(model);
  const payload = [{ role: 'system', content: systemPrompt(withContext) }, ...msgs.filter((m) => m.role !== 'system')];
  const res = await llm.chat({
    provider: opts.provider,
    baseUrl: opts.baseUrl,
    model: opts.model,
    apiKey: opts.apiKey,
    messages: payload,
    temperature: 0.5,
    maxTokens: 1600,
    timeout: 90000
  });
  return {
    reply: String(res.content || '').trim(),
    model: opts.model,
    provider: opts.provider,
    source: opts.source,
    mirror: !!opts.mirror,
    usage: res.usage || null
  };
}

module.exports = { chat, buildContext, llmOptions, modelOptions };
