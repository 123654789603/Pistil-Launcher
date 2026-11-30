'use strict';
/**
 * AI 大模型（OpenAI 兼容接口）：用于 AI 组包的智能选包 / AI 修复建议
 * 支持 DeepSeek / OpenAI / 自定义中转
 */
const DEFAULT_PRESETS = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  openai: { baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'] },
  custom: { baseUrl: '', models: [] },
  pollinations: { baseUrl: 'https://text.pollinations.ai/openai', models: ['openai', 'mistral'], free: true }
};

async function chat({ baseUrl, apiKey, model, messages, provider = '', temperature = 0.3, maxTokens = 1200, timeout = 45000 }) {
  const isFree = provider === 'pollinations' || /pollinations/i.test(String(baseUrl || ''));
  if (!baseUrl) throw new Error('请先在 设置 → AI 大模型 里填写接口地址');
  if (!apiKey && !isFree) throw new Error('请先填写 API Key');
  if (!model) throw new Error('请先选择或填写模型名');
  const url = isFree ? String(baseUrl).replace(/\/+$/, '') : String(baseUrl).replace(/\/+$/, '') + '/chat/completions';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: Object.assign(
        { 'content-type': 'application/json' },
        isFree ? {} : { authorization: 'Bearer ' + apiKey }
      ),
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: false }),
      signal: ctrl.signal
    });
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 402 || /FREE_LIMIT|free limit/i.test(text)) {
        const m = text.match(/Retry after (\d+)\s*s/i);
        const wait = m ? m[1] + ' 秒' : '约 45 秒';
        throw new Error('内置免费通道限速：每个 IP 45 秒只能请求一次，请 ' + wait + '后再试；或到 设置 → AI 大模型 填自己的 Key');
      }
      throw new Error('模型接口 HTTP ' + res.status + '：' + text.slice(0, 200));
    }
    let data = null;
    try { data = JSON.parse(text); } catch (_) { throw new Error('模型返回不是 JSON：' + text.slice(0, 120)); }
    const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    if (!content) throw new Error('模型返回为空');
    return { content, usage: data.usage || null, raw: data };
  } finally {
    clearTimeout(timer);
  }
}

async function test(opts = {}) {
  const r = await chat({
    ...opts,
    maxTokens: 16,
    messages: [
      { role: 'system', content: '你是连通性测试。只回复 OK。' },
      { role: 'user', content: 'ping' }
    ]
  });
  return { ok: true, reply: String(r.content).slice(0, 40), usage: r.usage };
}

/** 让模型把一句话需求拆成搜索关键词（AI 组包用） */
async function plan({ idea, count = 20, ...opts } = {}) {

  const prompt = [
    '你是 Minecraft 整合包策划。根据玩家的一句话需求，给出用于在 Modrinth 搜索模组的英文关键词数组。',
    '要求：只输出 JSON 数组，元素是英文搜索词（每个 1~4 个单词），最多 12 个，覆盖玩法、科技/魔法、装饰、优化、存储等；不要任何解释。',
    '玩家需求：' + String(idea || '').slice(0, 500),
    '目标模组数量：' + Number(count || 20)
  ].join('\n');
  const r = await chat({ ...opts, messages: [{ role: 'user', content: prompt }] });
  let text = String(r.content).trim();
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) throw new Error('模型没有返回 JSON 数组：' + text.slice(0, 120));
  let arr = null;
  try { arr = JSON.parse(m[0]); } catch (_) { throw new Error('模型返回的 JSON 无法解析'); }
  const queries = (Array.isArray(arr) ? arr : []).map((x) => String(x || '').trim()).filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 12);
  if (!queries.length) throw new Error('模型没有给出有效关键词');
  return { queries, usage: r.usage };
}

/** 自动检测本机已有的 API Key（环境变量 / 常见启动器配置） */
function detectExisting() {
  const fs = require('fs');
  const path = require('path');
  const found = [];
  const push = (source, provider, key, baseUrl, model) => {
    const k = String(key || '').trim();
    if (!k || k.length < 8) return;
    if (found.some((f) => f.apiKey === k)) return;
    found.push({ source, provider, apiKey: k, baseUrl: baseUrl || '', model: model || '' });
  };
  // 1) 环境变量
  for (const [env, provider, base, model] of [
    ['DEEPSEEK_API_KEY', 'deepseek', 'https://api.deepseek.com/v1', 'deepseek-chat'],
    ['OPENAI_API_KEY', 'openai', 'https://api.openai.com/v1', 'gpt-4o-mini'],
    ['DASHSCOPE_API_KEY', 'custom', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus'],
    ['MOONSHOT_API_KEY', 'custom', 'https://api.moonshot.cn/v1', 'moonshot-v1-8k'],
    ['SILICONFLOW_API_KEY', 'custom', 'https://api.siliconflow.cn/v1', 'deepseek-ai/DeepSeek-V3']
  ]) {
    if (process.env[env]) push('环境变量 ' + env, provider, process.env[env], base, model);
  }
  // 2) 常见启动器/工具配置文件里扫 sk- 形式的 key
  const candidates = [
    path.join(process.env.APPDATA || '', 'PCL', 'Setup.ini'),
    path.join(process.env.APPDATA || '', 'PCL2', 'Setup.ini'),
    path.join(process.env.APPDATA || '', 'PistilLauncher', 'config.json'),
    path.join(process.env.USERPROFILE || '', '.env'),
    path.join(process.env.USERPROFILE || '', 'openai.env')
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(/(?:sk-[A-Za-z0-9_\-]{16,})/);
      if (m) {
        const base = /api\.deepseek\.com|deepseek/i.test(text) ? 'https://api.deepseek.com/v1'
          : /api\.openai\.com|openai/i.test(text) ? 'https://api.openai.com/v1' : '';
        push(path.basename(file), base.includes('deepseek') ? 'deepseek' : base.includes('openai') ? 'openai' : 'custom', m[0], base, base.includes('deepseek') ? 'deepseek-chat' : 'gpt-4o-mini');
      }
    } catch (_) { /* ignore */ }
  }
  const scanned = candidates.filter((f) => { try { return fs.existsSync(f); } catch (_) { return false; } });
  const free = { provider: 'pollinations', apiKey: '', baseUrl: 'https://text.pollinations.ai/openai', model: 'openai', label: '内置免费通道（Pollinations，无需 Key）' };
  return { found, scanned, free, useFree: !found.length };
}

module.exports = { chat, test, plan, detectExisting, DEFAULT_PRESETS };
