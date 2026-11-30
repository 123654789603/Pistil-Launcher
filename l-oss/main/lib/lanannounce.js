'use strict';
/* PistilLink 加入端：本地 TCP 代理 + 向本机游戏广播一个局域网世界。
 * Minecraft 只有当世界来自“扫描局域网世界”列表时才允许离线账号进入。 */
const net = require('net');
const dgram = require('dgram');
const os = require('os');

let state = null;

function splitAddress(address) {
  const raw = String(address || '').trim().replace(/^minecraft:\/\//i, '');
  const m = raw.match(/^\[([^\]]+)\]:(\d+)$/);
  if (m) return { host: m[1], port: Number(m[2]) };
  const i = raw.lastIndexOf(':');
  if (i > 0) return { host: raw.slice(0, i), port: Number(raw.slice(i + 1)) };
  return { host: raw, port: 25565 };
}

function lanAddress() {
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const list of Object.values(ifaces)) {
    for (const it of list || []) {
      if (!it || it.family !== 'IPv4' || it.internal) continue;
      const ip = it.address;
      if (/^169\.254\./.test(ip)) continue;
      let score = 0;
      if (/^192\.168\./.test(ip)) score = 3;
      else if (/^10\./.test(ip)) score = 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score = 2;
      if (score) out.push({ ip, score });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out[0] ? out[0].ip : '127.0.0.1';
}

function stop() {
  if (!state) return { ok: true };
  if (state.announce) clearInterval(state.announce);
  try { state.udp.close(); } catch (_) { /* ignore */ }
  try { state.server.close(); } catch (_) { /* ignore */ }
  for (const s of state.sockets) { try { s.destroy(); } catch (_) { /* ignore */ } }
  state = null;
  return { ok: true };
}

function start({ address, motd } = {}) {
  stop();
  const target = splitAddress(address);
  if (!target.host || !target.port) throw new Error('房间地址无效');
  const lan = lanAddress();
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: target.host, port: target.port });
    sockets.add(client);
    sockets.add(upstream);
    const close = () => { try { client.destroy(); } catch (_) { /* ignore */ } try { upstream.destroy(); } catch (_) { /* ignore */ } };
    client.on('error', close);
    upstream.on('error', close);
    client.on('close', () => { sockets.delete(client); try { upstream.destroy(); } catch (_) { /* ignore */ } });
    upstream.on('close', () => { sockets.delete(upstream); try { client.destroy(); } catch (_) { /* ignore */ } });
    client.pipe(upstream);
    upstream.pipe(client);
  });
  server.on('error', () => { /* ignore */ });
  // 让 Minecraft 从局域网地址连进来，而不是只监听回环。
  server.listen(0, '0.0.0.0', () => {
    const proxyPort = server.address().port;
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const text = '[MOTD]' + String(motd || 'PistilLink').slice(0, 40) + '[/MOTD][AD]' + proxyPort + '[/AD]';
    const payload = Buffer.from(text);
    let ready = false;
    udp.on('listening', () => {
      ready = true;
      try {
        udp.setMulticastInterface(lan);
        udp.setMulticastTTL(1);
        udp.setMulticastLoopback(true);
      } catch (_) { /* ignore */ }
      send();
    });
    udp.on('error', () => { /* ignore */ });
    function send() {
      if (!ready) return;
      for (const to of ['224.0.2.60', lan, '127.0.0.1']) {
        try { udp.send(payload, 4445, to, () => {}); } catch (_) { /* ignore */ }
      }
    }
    try { udp.bind(0, lan); } catch (_) { try { udp.bind(0, '0.0.0.0'); } catch (_) { /* ignore */ } }
    setTimeout(send, 120);
    const announce = setInterval(send, 1500);
    state = { server, udp, announce, sockets, proxyPort, target, lan, motd: String(motd || 'PistilLink') };
  });
  return { ok: true, target };
}

function status() {
  if (!state) return { ok: false };
  return { ok: true, proxyPort: state.proxyPort, target: state.target, motd: state.motd, lan: state.lan };
}

module.exports = { start, stop, status, splitAddress };
