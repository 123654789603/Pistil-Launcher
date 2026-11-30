'use strict';
/* 资源网站可达性探测（用于资源网站页显示 可直连/打不开） */
const https = require('https');
const http = require('http');

function probeOne(url, timeout = 7000) {
  return new Promise((resolve) => {
    const started = Date.now();
    let done = false;
    const finish = (r) => { if (done) return; done = true; resolve(Object.assign({ url, ms: Date.now() - started }, r)); };
    let u;
    try { u = new URL(url); } catch (_) { finish({ ok: false, err: 'bad-url' }); return; }
    const mod = u.protocol === 'http:' ? http : https;
    let req;
    const timer = setTimeout(() => { try { req.destroy(); } catch (_) { } finish({ ok: false, err: 'timeout' }); }, timeout);
    req = mod.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: 'GET',
      timeout,
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', accept: 'text/html,*/*' }
    }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location) { res.resume(); clearTimeout(timer); finish({ ok: true, status }); return; }
      let n = 0;
      const end = (extra) => { clearTimeout(timer); finish(Object.assign({ ok: status < 500, status, bytes: n }, extra || {})); };
      res.on('data', (c) => { n += c.length; if (n > 20000) { try { res.destroy(); } catch (_) { } } });
      res.on('end', () => end());
      res.on('close', () => end());
      res.on('error', () => end());
      res.on('aborted', () => end());
    });
    req.on('error', (e) => { clearTimeout(timer); finish({ ok: false, err: e.code || e.message }); });
    req.on('timeout', () => { try { req.destroy(); } catch (_) { } clearTimeout(timer); finish({ ok: false, err: 'timeout' }); });
    req.end();
  });
}

/** 并发探测一批网址 */
async function probe(urls, { timeout = 7000, concurrency = 8 } = {}) {
  const list = (Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string' && /^https?:/i.test(u));
  const map = {};
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, list.length || 1) }, async () => {
    while (idx < list.length) {
      const u = list[idx++];
      try { map[u] = await probeOne(u, timeout); } catch (_) { map[u] = { url: u, ok: false, err: 'error' }; }
    }
  });
  await Promise.all(workers);
  return { at: Date.now(), map };
}

module.exports = { probe, probeOne };
