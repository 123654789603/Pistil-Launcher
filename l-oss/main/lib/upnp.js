'use strict';
/* 极简 UPnP IGD 端口映射：路由器开启 UPnP 时，可一键把本机 TCP 端口暴露到公网。
 * 只依赖 Node 内置模块，不引入第三方库。 */
const dgram = require('dgram');
const http = require('http');
const os = require('os');

function lanIp() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) list.push(n.address);
    }
  }
  return list.find((a) => a.startsWith('192.168.')) || list.find((a) => a.startsWith('10.')) || list[0] || '127.0.0.1';
}

function discover(timeout = 3000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    let done = false;
    const finish = (err, loc) => {
      if (done) return;
      done = true;
      try { sock.close(); } catch (_) { }
      if (err) reject(err); else resolve(loc);
    };
    const msg = Buffer.from(
      'M-SEARCH * HTTP/1.1\r\n' +
      'HOST: 239.255.255.250:1900\r\n' +
      'MAN: "ssdp:discover"\r\n' +
      'MX: 2\r\n' +
      'ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n\r\n'
    );
    sock.on('message', (buf) => {
      const text = buf.toString('utf8');
      const m = /^location:\s*(.+)$/im.exec(text);
      if (m) finish(null, m[1].trim());
    });
    sock.on('error', (err) => finish(err));
    sock.bind(() => {
      try {
        sock.setBroadcast(true);
        sock.send(msg, 0, msg.length, 1900, '239.255.255.250');
      } catch (err) { finish(err); }
    });
    setTimeout(() => finish(new Error('没有发现支持 UPnP 的路由器')), timeout);
  });
}

function getText(url, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return getText(new URL(res.headers.location, url).toString(), timeout).then(resolve, reject);
      }
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => resolve(s));
    });
    req.on('timeout', () => req.destroy(new Error('UPnP 描述超时')));
    req.on('error', reject);
  });
}

function serviceInfo(xml, base) {
  const blocks = [...xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)].map((m) => m[1]);
  for (const type of ['WANIPConnection', 'WANPPPConnection']) {
    for (const b of blocks) {
      const st = /<serviceType>([^<]+)<\/serviceType>/i.exec(b);
      const cu = /<controlURL>([^<]+)<\/controlURL>/i.exec(b);
      if (st && cu && st[1].includes(type)) {
        return { serviceType: st[1].trim(), controlURL: new URL(cu[1].trim(), base).toString() };
      }
    }
  }
  return null;
}

function soap(controlURL, serviceType, action, args) {
  const inner = Object.entries(args).map(([k, v]) => `<${k}>${String(v)}</${k}>`).join('');
  const body = '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body><u:' + action + ' xmlns:u="' + serviceType + '">' + inner + '</u:' + action + '></s:Body></s:Envelope>';
  return new Promise((resolve, reject) => {
    const u = new URL(controlURL);
    const req = http.request({
      hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
      method: 'POST', timeout: 5000,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        'Content-Length': Buffer.byteLength(body),
        SOAPACTION: '"' + serviceType + '#' + action + '"'
      }
    }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { s += d; });
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(s);
        else reject(new Error('路由器拒绝端口映射（HTTP ' + res.statusCode + '）'));
      });
    });
    req.on('timeout', () => req.destroy(new Error('端口映射超时')));
    req.on('error', reject);
    req.end(body);
  });
}

async function mapPort({ port, externalPort, description = 'Pistil Launcher' } = {}) {
  const internalPort = Number(port) || 25565;
  const loc = await discover();
  const base = new URL(loc);
  const xml = await getText(loc);
  const svc = serviceInfo(xml, base);
  if (!svc) throw new Error('路由器没有开放的 WAN 连接服务');
  const ext = Number(externalPort) || internalPort;
  const ip = lanIp();
  await soap(svc.controlURL, svc.serviceType, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: ext,
    NewProtocol: 'TCP',
    NewInternalPort: internalPort,
    NewInternalClient: ip,
    NewEnabled: 1,
    NewPortMappingDescription: description,
    NewLeaseDuration: 0
  });
  let publicIp = '';
  try {
    const out = await soap(svc.controlURL, svc.serviceType, 'GetExternalIPAddress', {});
    const m = /<NewExternalIPAddress>([^<]+)<\/NewExternalIPAddress>/i.exec(out);
    if (m) publicIp = m[1].trim();
  } catch (_) { /* ignore */ }
  return { ok: true, ip, publicIp, internalPort, externalPort: ext };
}

async function unmapPort({ port, externalPort } = {}) {
  const ext = Number(externalPort) || Number(port) || 25565;
  const loc = await discover();
  const base = new URL(loc);
  const xml = await getText(loc);
  const svc = serviceInfo(xml, base);
  if (!svc) throw new Error('路由器没有开放的 WAN 连接服务');
  await soap(svc.controlURL, svc.serviceType, 'DeletePortMapping', {
    NewRemoteHost: '', NewExternalPort: ext, NewProtocol: 'TCP'
  });
  return { ok: true };
}

module.exports = { mapPort, unmapPort, discover, lanIp };
