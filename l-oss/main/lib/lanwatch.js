'use strict';
/* PistilLink LAN 发现：监听 Minecraft 局域网世界广播（224.0.2.60:4445）。 */
const dgram = require('dgram');

const GROUP = '224.0.2.60';
const PORT = 4445;

let socket = null;
let started = false;
let latest = { ok: false, motd: '', port: 0, at: 0, from: '' };

function parse(text) {
  try {
    const motd = (text.match(/\[MOTD\]([\s\S]*?)\[\/MOTD\]/) || [])[1] || '';
    const port = Number((text.match(/\[AD\](\d+)\[\/AD\]/) || [])[1]) || 0;
    if (!port) return null;
    return { motd: motd.trim(), port };
  } catch (_) { return null; }
}

function onMessage(msg, rinfo) {
  const got = parse(msg.toString('utf8'));
  if (!got) return;
  latest = { ok: true, motd: got.motd, port: got.port, at: Date.now(), from: rinfo && rinfo.address };
}

function start() {
  if (started) return;
  started = true;
  try {
    socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', () => { /* ignore */ });
    socket.on('message', onMessage);
    socket.bind(PORT, () => {
      try { socket.addMembership(GROUP); } catch (_) { /* ignore */ }
    });
  } catch (_) { /* ignore */ }
}

function status() {
  start();
  const fresh = latest.ok && Date.now() - latest.at < 12000;
  return {
    ok: fresh,
    motd: fresh ? latest.motd : '',
    port: fresh ? latest.port : 0,
    from: fresh ? latest.from : '',
    at: latest.at
  };
}

module.exports = { status, start };
