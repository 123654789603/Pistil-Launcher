'use strict';
/* Minecraft servers.dat：把开黑房写进多人游戏服务器列表
 * servers.dat 是未压缩 NBT：TAG_Compound { servers: [ {name, ip, icon, acceptTextures} ] }
 * 这里只实现服务器列表需要的 NBT 子集，避免额外依赖。
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');
const paths = require('./paths');

const TAG = { END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6, BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12 };

function readString(buf, off) {
  const len = buf.readUInt16BE(off); off += 2;
  return { value: buf.toString('utf8', off, off + len), off: off + len };
}
function readPayload(type, buf, off) {
  switch (type) {
    case TAG.BYTE: return { value: buf.readInt8(off), off: off + 1 };
    case TAG.SHORT: return { value: buf.readInt16BE(off), off: off + 2 };
    case TAG.INT: return { value: buf.readInt32BE(off), off: off + 4 };
    case TAG.LONG: return { value: buf.readBigInt64BE(off).toString(), off: off + 8 };
    case TAG.FLOAT: return { value: buf.readFloatBE(off), off: off + 4 };
    case TAG.DOUBLE: return { value: buf.readDoubleBE(off), off: off + 8 };
    case TAG.BYTE_ARRAY: {
      const len = buf.readInt32BE(off); off += 4;
      return { value: buf.subarray(off, off + len), off: off + len };
    }
    case TAG.STRING: return readString(buf, off);
    case TAG.LIST: {
      const elem = buf.readUInt8(off); off += 1;
      const len = buf.readInt32BE(off); off += 4;
      const arr = [];
      for (let i = 0; i < len; i++) {
        const r = readPayload(elem, buf, off);
        arr.push(r.value);
        off = r.off;
      }
      return { value: arr, off };
    }
    case TAG.COMPOUND: {
      const obj = {};
      for (;;) {
        const t = buf.readUInt8(off); off += 1;
        if (t === TAG.END) break;
        const n = readString(buf, off); off = n.off;
        const v = readPayload(t, buf, off);
        obj[n.value] = v.value;
        off = v.off;
      }
      return { value: obj, off };
    }
    case TAG.INT_ARRAY: {
      const len = buf.readInt32BE(off); off += 4;
      const arr = [];
      for (let i = 0; i < len; i++) { arr.push(buf.readInt32BE(off)); off += 4; }
      return { value: arr, off };
    }
    case TAG.LONG_ARRAY: {
      const len = buf.readInt32BE(off); off += 4;
      const arr = [];
      for (let i = 0; i < len; i++) { arr.push(buf.readBigInt64BE(off).toString()); off += 8; }
      return { value: arr, off };
    }
    default: throw new Error('未知 NBT 类型 ' + type);
  }
}
function parseNbt(buf) {
  if (!buf || buf.length < 3) throw new Error('NBT 为空');
  const type = buf.readUInt8(0);
  if (type !== TAG.COMPOUND) throw new Error('servers.dat 根节点不是 Compound');
  let off = 1;
  const name = readString(buf, off); off = name.off;
  const root = readPayload(TAG.COMPOUND, buf, off);
  return root.value;
}

function writeString(s) {
  const b = Buffer.from(String(s == null ? '' : s), 'utf8');
  const out = Buffer.alloc(2 + b.length);
  out.writeUInt16BE(Math.min(65535, b.length), 0);
  b.copy(out, 2, 0, Math.min(65535, b.length));
  return out;
}
function tag(type, name, payload) {
  return Buffer.concat([Buffer.from([type]), writeString(name), payload]);
}
function writeServers(servers) {
  const parts = [Buffer.from([TAG.COMPOUND]), writeString('')];
  const list = [];
  list.push(Buffer.from([TAG.LIST]), writeString('servers'), Buffer.from([TAG.COMPOUND]));
  const count = Buffer.alloc(4); count.writeInt32BE(servers.length, 0); list.push(count);
  for (const s of servers) {
    const f = [];
    f.push(tag(TAG.STRING, 'name', writeString(s.name)));
    f.push(tag(TAG.STRING, 'ip', writeString(s.ip)));
    if (s.icon) f.push(tag(TAG.STRING, 'icon', writeString(s.icon)));
    f.push(tag(TAG.BYTE, 'acceptTextures', Buffer.from([s.acceptTextures ? 1 : 0])));
    list.push(...f, Buffer.from([TAG.END]));
  }
  parts.push(...list);
  parts.push(Buffer.from([TAG.END]));
  return Buffer.concat(parts);
}

function serversFile() {
  return path.join(paths.minecraftDir(store.get()), 'servers.dat');
}
function readServers() {
  const file = serversFile();
  if (!fs.existsSync(file)) return [];
  const root = parseNbt(fs.readFileSync(file));
  const list = Array.isArray(root.servers) ? root.servers : [];
  return list
    .filter((s) => s && typeof s.ip === 'string')
    .map((s) => ({
      name: String(s.name || s.ip).slice(0, 64),
      ip: String(s.ip).trim(),
      icon: typeof s.icon === 'string' && s.icon.startsWith('data:image/png;base64,') ? s.icon : '',
      acceptTextures: !!s.acceptTextures
    }));
}
function normalizeAddress(address) {
  return String(address || '').trim().replace(/^(minecraft|https?):\/\//i, '').replace(/\/+$/, '');
}
function add({ name, address } = {}) {
  const ip = normalizeAddress(address);
  if (!ip) throw new Error('房间地址为空');
  const servers = readServers();
  const title = String(name || '开黑房').replace(/[\r\n\t]/g, ' ').trim().slice(0, 64) || '开黑房';
  const hit = servers.find((s) => s.ip.toLowerCase() === ip.toLowerCase());
  if (hit) {
    hit.name = title;
    hit.acceptTextures = true;
  } else {
    servers.unshift({ name: title, ip, icon: '', acceptTextures: true });
  }
  const file = serversFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, writeServers(servers.slice(0, 100)));
  return { ok: true, file, servers };
}
function list() { return readServers(); }

module.exports = { add, list, readServers, parseNbt, writeServers, serversFile };
