'use strict';
const net = require('net');
const http = require('http');

function req(method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: 39010, path, method, headers: { 'content-type': 'application/json', ...(headers || {}), ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = '';
      res.on('data', (c) => s += c);
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error(s)); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function varint(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
}
function frame(payload) { return Buffer.concat([varint(payload.length), payload]); }
function mcString(s) { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varint(b.length), b]); }

async function main() {
  const fake = net.createServer((s) => { s.on('data', () => {}); });
  await new Promise((r) => fake.listen(25599, '127.0.0.1', r));
  const created = await req('POST', '/api/rooms', { name: 'protocol-test', host: 'tester', maxPlayers: 8 });
  console.log('created', created.room && created.room.id);
  const id = created.room.id, secret = created.secret || created.room.secret;

  const ctl = net.connect({ host: '127.0.0.1', port: 39011 });
  let line = '';
  const info = await new Promise((resolve, reject) => {
    ctl.on('connect', () => ctl.write(JSON.stringify({ type: 'host', roomId: id, secret, localPort: 25599, edition: 'java' }) + '\n'));
    ctl.on('data', (chunk) => {
      line += chunk.toString('utf8');
      const i = line.indexOf('\n');
      if (i >= 0) resolve(JSON.parse(line.slice(0, i)));
    });
    ctl.on('error', reject);
    setTimeout(() => reject(new Error('host timeout')), 5000);
  });
  console.log('host ok', info.publicPort);

  const guest = net.connect({ host: '127.0.0.1', port: info.publicPort });
  await new Promise((r) => guest.on('connect', r));
  const hs = Buffer.concat([varint(0), varint(765), mcString('127.0.0.1'), Buffer.from([0x63, 0xdd]), varint(2)]);
  const login = Buffer.concat([varint(0), mcString('OfflineSteve')]);
  guest.write(Buffer.concat([frame(hs), frame(login)]));
  await new Promise((r) => setTimeout(r, 500));

  const players = await req('GET', `/api/rooms/${id}/players?secret=${encodeURIComponent(secret)}`);
  console.log('players', JSON.stringify(players));
  const banned = await req('POST', `/api/rooms/${id}/players`, { secret, action: 'ban', name: 'OfflineSteve' });
  console.log('ban', JSON.stringify(banned));

  guest.destroy(); ctl.destroy(); fake.close();
  await req('DELETE', `/api/rooms/${id}`, { secret });
}
main().catch((e) => { console.error(e); process.exit(1); });
