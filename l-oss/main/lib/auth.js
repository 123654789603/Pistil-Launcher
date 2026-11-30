'use strict';
/* 账号：离线 / 旧版 Mojang（Yggdrasil）/ 外置登录（authlib-injector） */
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const net = require('./net');
const store = require('./store');
const paths = require('./paths');
const util = require('./util');
const { log } = require('./bus');

const LEGACY_AUTH = 'https://authserver.mojang.com/authenticate';
const LEGACY_REFRESH = 'https://authserver.mojang.com/refresh';
const LEGACY_VALIDATE = 'https://authserver.mojang.com/validate';

function offline(name) {
  const clean = String(name || '').trim().slice(0, 16) || 'Steve';
  const uuid = store.normalizeUuid(clean);
  return {
    id: 'offline-' + uuid.slice(0, 8),
    type: 'offline',
    name: clean,
    uuid,
    accessToken: '0',
    userType: 'legacy',
    createdAt: Date.now()
  };
}

async function legacyLogin(username, password) {
  const clientToken = crypto.randomBytes(16).toString('hex');
  let data;
  try {
    const res = await net.fetchBuffer(LEGACY_AUTH, {
      timeout: 15000,
      headers: { 'content-type': 'application/json' },
      method: 'POST'
    }).catch((err) => { throw err; });
    data = JSON.parse(res.buf.toString('utf8'));
  } catch (err) {
    // fetchBuffer 只支持 GET，这里用原生 fetch 走 POST
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch(LEGACY_AUTH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': net.UA },
        body: JSON.stringify({ agent: { name: 'Minecraft', version: 1 }, username, password, clientToken, requestUser: true }),
        signal: ctrl.signal
      });
      if (res.status === 403 || res.status === 401) {
        throw new Error('账号或密码错误（旧版验证接口已停止服务，仅极少数旧账号仍可用）');
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        let msg = text;
        try { msg = JSON.parse(text).errorMessage || text; } catch (_) { /* keep raw */ }
        throw new Error(`验证失败（HTTP ${res.status}）：${msg || '未知原因'}`);
      }
      data = await res.json();
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('连接验证服务器超时');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  if (!data || !data.selectedProfile) throw new Error('验证响应异常：缺少角色信息');
  const account = {
    id: 'mojang-' + data.selectedProfile.id.slice(0, 8),
    type: 'mojang',
    name: data.selectedProfile.name,
    uuid: data.selectedProfile.id,
    accessToken: data.accessToken,
    clientToken,
    userType: 'mojang',
    legacy: true,
    createdAt: Date.now()
  };
  log('auth', `旧版验证成功：${account.name}`, 'ok');
  return account;
}

async function legacyValidate(account) {
  try {
    const res = await fetch(LEGACY_VALIDATE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': net.UA },
      body: JSON.stringify({ accessToken: account.accessToken, clientToken: account.clientToken })
    });
    return res.status === 204;
  } catch (_) { return false; }
}

/** 外置登录（authlib-injector 兼容的 Yggdrasil 服务，如 LittleSkin） */async function yggdrasilLogin(serverUrl, username, password) {
  const base = String(serverUrl || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('外置登录地址需以 http(s):// 开头');
  const clientToken = crypto.randomBytes(16).toString('hex');
  const res = await fetch(base + '/authserver/authenticate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': net.UA },
    body: JSON.stringify({ agent: { name: 'Minecraft', version: 1 }, username, password, clientToken, requestUser: true })
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* ignore */ }
  if (!res.ok || !data) {
    const msg = (data && (data.errorMessage || data.error)) || text.slice(0, 160) || '未知错误';
    throw new Error(`外置登录失败（HTTP ${res.status}）：${msg}`);
  }
  if (!data.selectedProfile) {
    throw new Error('该账号下没有已创建的角色，请先在皮肤站创建角色');
  }
  return {
    id: 'ygg-' + data.selectedProfile.id.slice(0, 8),
    type: 'yggdrasil',
    name: data.selectedProfile.name,
    uuid: data.selectedProfile.id,
    accessToken: data.accessToken,
    clientToken,
    userType: 'mojang',
    server: base,
    createdAt: Date.now()
  };
}

/** 下载 authlib-injector（外置登录需要注入） */
async function ensureAuthlibInjector(serverUrl) {  const target = path.join(paths.root(), 'libraries', 'authlib-injector.jar');
  if (fs.existsSync(target) && fs.statSync(target).size > 100000) return target;
  util.ensureDir(path.dirname(target));
  await net.downloadFile(target, {
    url: 'https://authlib-injector.yushi.moe/artifact/latest/authlib-injector.jar',
    source: 'official',
    timeout: 60000
  });
  return target;
}

/* ---------------- 微软正版登录（设备码流程） ---------------- */

const MS_CLIENT_ID = '00000000402b5328'; // 微软官方 Minecraft/Xbox 公共客户端 ID
const MS_SCOPE = 'XboxLive.signin offline_access';

function httpsJson(urlStr, { method = 'GET', headers = {}, body = null, timeout = 20000 } = {}) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const h = { 'user-agent': net.UA, accept: 'application/json', ...headers };
    if (payload) { h['content-type'] = h['content-type'] || 'application/json'; h['content-length'] = Buffer.byteLength(payload); }
    const req = https.request({ host: url.hostname, path: url.pathname + url.search, method, timeout, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(text); } catch (_) { data = null; }
        resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, data, text });
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('连接微软服务器超时')); });
    req.on('error', (err) => reject(new Error('连接微软服务器失败：' + err.message)));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 第一步：申请设备码，让用户在浏览器里输入 */
async function msDeviceStart() {
  const body = new URLSearchParams({
    client_id: MS_CLIENT_ID,
    scope: MS_SCOPE,
    response_type: 'device_code'
  }).toString();
  const res = await httpsJson('https://login.live.com/oauth20_connect.srf', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!res.ok || !res.data || !res.data.device_code) {
    throw new Error('获取微软设备码失败：' + ((res.data && res.data.error_description) || res.status));
  }
  return {
    deviceCode: res.data.device_code,
    userCode: res.data.user_code,
    verificationUri: res.data.verification_uri || 'https://www.microsoft.com/link',
    interval: Number(res.data.interval) || 5,
    expiresIn: Number(res.data.expires_in) || 900
  };
}

const XSTS_ERRORS = {
  2148916233: '该微软账号还没有 Xbox 账号，请先到 xbox.com 创建一个（免费）',
  2148916235: '当前地区不支持 Xbox Live，无法登录',
  2148916236: '需要完成 Xbox 账号的年龄验证',
  2148916237: '需要完成 Xbox 账号的年龄验证',
  2148916238: '未成年账号需要家长在 Microsoft 家庭组中同意',
  2148916227: '该 Xbox 账号已被封禁'
};

/** 第二步：轮询授权结果，成功后换取 Minecraft 令牌 */
async function msDevicePoll(deviceCode) {
  const body = new URLSearchParams({
    client_id: MS_CLIENT_ID,
    device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  }).toString();
  const res = await httpsJson('https://login.live.com/oauth20_token.srf', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  const err = (res.data && res.data.error) || '';
  if (res.status === 400 && /authorization_pending|slow_down|expired_token/i.test(err)) {
    if (/expired_token/i.test(err)) throw new Error('设备码已过期，请重新发起登录');
    return { pending: true };
  }
  if (!res.ok || !res.data || !res.data.access_token) {
    throw new Error('微软授权失败：' + ((res.data && res.data.error_description) || err || res.status));
  }

  // Xbox Live 身份验证
  const xbl = await httpsJson('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST',
    body: {
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 'd=' + res.data.access_token },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT'
    }
  });
  if (!xbl.ok || !xbl.data || !xbl.data.Token) throw new Error('Xbox Live 验证失败：' + xbl.status);

  // XSTS 授权
  const xsts = await httpsJson('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST',
    body: {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.data.Token] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT'
    }
  });
  if (!xsts.ok) {
    const xerr = xsts.data && xsts.data.XErr;
    throw new Error(XSTS_ERRORS[xerr] || ('XSTS 授权失败（XErr ' + xerr + '）'));
  }
  const uhs = (xsts.data.DisplayClaims && xsts.data.DisplayClaims.xui && xsts.data.DisplayClaims.xui[0].uhs) || '';

  // 换取 Minecraft 访问令牌
  const mc = await httpsJson('https://api.minecraftservices.com/authentication/login_with_xbox', {
    method: 'POST',
    body: { identityToken: `XBL3.0 x=${uhs};${xsts.data.Token}` }
  });
  if (!mc.ok || !mc.data || !mc.data.access_token) throw new Error('Minecraft 令牌获取失败：' + mc.status);

  // 读取角色资料
  const prof = await httpsJson('https://api.minecraftservices.com/minecraft/profile', {
    headers: { authorization: 'Bearer ' + mc.data.access_token }
  });
  if (prof.status === 404) throw new Error('该账号还没有购买 / 创建 Minecraft Java 版角色');
  if (!prof.ok || !prof.data || !prof.data.id) throw new Error('读取 Minecraft 角色失败：' + prof.status);

  const account = {
    id: 'ms-' + prof.data.id.slice(0, 8),
    type: 'microsoft',
    name: prof.data.name,
    uuid: prof.data.id,
    accessToken: mc.data.access_token,
    refreshToken: res.data.refresh_token || '',
    userType: 'msa',
    xuid: (xsts.data.DisplayClaims && xsts.data.DisplayClaims.xui && xsts.data.DisplayClaims.xui[0].xid) || '',
    createdAt: Date.now()
  };
  log('auth', `微软登录成功：${account.name}`, 'ok');
  return { account };
}


async function checkSession() {
  const account = store.currentAccount();
  if (!account || account.type === 'offline') {
    return { ok: true, type: 'offline', name: (account && account.name) || '', valid: true };
  }
  if (!account.accessToken || account.accessToken === '0') {
    return { ok: true, type: account.type, name: account.name, valid: false, reason: '没有访问令牌' };
  }
  try {
    const res = await net.fetchBuffer('https://api.minecraftservices.com/minecraft/profile', {
      timeout: 10000,
      headers: { authorization: 'Bearer ' + account.accessToken }
    });
    if (res.status === 200) {
      let profile = null;
      try { profile = JSON.parse(res.buf.toString('utf8')); } catch (_) { /* ignore */ }
      return { ok: true, type: account.type, name: account.name, valid: true, profile };
    }
    return { ok: true, type: account.type, name: account.name, valid: false, status: res.status, reason: res.status === 401 ? '会话已过期，请重新登录正版账号' : 'HTTP ' + res.status };
  } catch (err) {
    return { ok: true, type: account.type, name: account.name, valid: false, reason: err.message };
  }
}

module.exports = { checkSession, offline, legacyLogin, legacyValidate, yggdrasilLogin, ensureAuthlibInjector, msDeviceStart, msDevicePoll, MS_CLIENT_ID };
