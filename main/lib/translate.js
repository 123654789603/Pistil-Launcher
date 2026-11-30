'use strict';
/* 轻量英文→中文简介翻译，使用 MyMemory 公共接口，带内存缓存。 */
const net = require('./net');

const cache = new Map();
const HAS_CN = /[\u4e00-\u9fff]/;

async function translate(text, from = 'en', to = 'zh-CN') {
  const src = String(text || '').trim();
  if (!src || HAS_CN.test(src)) return src;
  const key = from + '>' + to + '|' + src;
  if (cache.has(key)) return cache.get(key);
  try {
    const q = encodeURIComponent(src.slice(0, 480));
    const url = 'https://api.mymemory.translated.net/get?q=' + q + '&langpair=' + encodeURIComponent(from + '|' + to);
    const { buf, status } = await net.fetchBuffer(url, { timeout: 8000, headers: { accept: 'application/json' } });
    if (status !== 200) return src;
    const data = JSON.parse(buf.toString('utf8'));
    const out = (data && data.responseData && data.responseData.translatedText) || '';
    const clean = out && !/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(out) ? out : src;
    cache.set(key, clean);
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return clean;
  } catch (_) {
    return src;
  }
}

async function translateBatch(texts) {
  const list = [...new Set((texts || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 20);
  const out = {};
  for (let i = 0; i < list.length; i += 2) {
    const part = list.slice(i, i + 2);
    const vals = await Promise.all(part.map((t) => translate(t)));
    part.forEach((t, j) => { out[t] = vals[j]; });
  }
  return out;
}

module.exports = { translate, translateBatch };
