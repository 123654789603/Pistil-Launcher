'use strict';
/* 一键开服：下载服务端 / 生成配置 / 启停控制台 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const net = require('./net');
const util = require('./util');
const mcmeta = require('./mcmeta');
const java = require('./java');
const store = require('./store');
const paths = require('./paths');
const { createTask } = require('./tasks');
const { log, send, toast } = require('./bus');

const running = new Map(); // id -> { child, info }

function serverRoot() { return paths.dirs.serverDir(); }
function serverDir(id) { return path.join(serverRoot(), id); }

function listServers() {
  const root = serverRoot();
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return out; }
  for (const d of dirs) {
    const info = util.readJson(path.join(root, d.name, 'server.json'), null);
    if (!info) continue;
    out.push({ ...info, running: running.has(info.id), pid: running.has(info.id) ? running.get(info.id).child.pid : null });
  }
  return out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

async function paperLike(project, label, mcVersion) {
  const builds = await net.getJson(`https://fill.papermc.io/v3/projects/${project}/versions/${encodeURIComponent(mcVersion)}/builds`, { source: 'mirror', timeout: 30000 });
  const list = Array.isArray(builds) ? builds : [];
  if (!list.length) throw new Error(`${label} 没有 ${mcVersion} 的构建`);
  const last = list[0]; // Fill API 新构建在前
  const dl = last.downloads && (last.downloads['server:default'] || last.downloads['server:mojang']);
  if (!dl || !dl.url) throw new Error(`${label} 没有可下载的服务端文件`);
  return { url: dl.url, file: dl.name || `${project}-${mcVersion}-${last.id}.jar` };
}

async function fetchServerJar(kind, mcVersion) {
  if (kind === 'vanilla') {
    const json = await mcmeta.fetchVersionJson(mcVersion);
    if (json.downloads && json.downloads.server) {
      return { url: json.downloads.server.url, file: 'server.jar' };
    }
    throw new Error('该版本没有官方服务端下载（快照可能未提供）');
  }
  if (kind === 'paper') return paperLike('paper', 'Paper', mcVersion);
  if (kind === 'folia') return paperLike('folia', 'Folia', mcVersion);
  if (kind === 'purpur') {
    const info = await net.getJson(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}`, { source: 'mirror', timeout: 30000 });
    const build = info && info.builds && info.builds.latest;
    if (!build) throw new Error(`Purpur 没有 ${mcVersion} 的构建`);
    return { url: `https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mcVersion)}/${build}/download`, file: `purpur-${mcVersion}-${build}.jar` };
  }
  if (kind === 'fabric') {
    const loadersList = await net.getJson(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}`, { source: 'mirror' });
    const entry = (loadersList || [])[0] || {};
    const loader = entry.loader;
    if (!loader) throw new Error(`Fabric 暂不支持 ${mcVersion}，请改用原版服务端`);
    if (!entry.intermediary || entry.intermediary.version === '0.0.0') {
      throw new Error(`Fabric 还没有 ${mcVersion} 的服务端映射，暂时无法部署 Fabric 服务端；请改用原版，或换一个 Fabric 已支持的版本。`);
    }
    return { url: `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mcVersion)}/${loader.version}/server/jar`, file: `fabric-server-${mcVersion}-${loader.version}.jar` };
  }
  if (kind === 'forge') {
    const xml = await net.getText('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml', { source: 'mirror', timeout: 30000 });
    const vers = [...String(xml).matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]).filter((v) => v.startsWith(mcVersion + '-'));
    vers.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const full = vers[vers.length - 1];
    if (!full) throw new Error(`Forge 没有 ${mcVersion} 的安装器版本`);
    return {
      url: `https://maven.minecraftforge.net/net/minecraftforge/forge/${encodeURIComponent(full)}/forge-${full}-installer.jar`,
      file: 'forge-installer.jar', installer: true, loaderVersion: full.slice(mcVersion.length + 1)
    };
  }
  if (kind === 'neoforge') {
    let url = '';
    if (mcVersion === '1.20.1') {
      const xml = await net.getText('https://neoforged.forgecdn.net/releases/net/neoforged/forge/maven-metadata.xml', { source: 'mirror', timeout: 30000 });
      const vers = [...String(xml).matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]).filter((v) => v.startsWith('1.20.1-'));
      vers.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const full = vers[vers.length - 1];
      if (!full) throw new Error('NeoForge 1.20.1 没有可用安装器');
      url = `https://neoforged.forgecdn.net/releases/net/neoforged/forge/${full}/forge-${full}-installer.jar`;
    } else {
      const m = String(mcVersion).match(/^1\.(\d+)(?:\.(\d+))?$/);
      if (!m) throw new Error('NeoForge 只支持正式版 1.20.2+');
      const prefix = `${m[1]}.${m[2] || '0'}.`;
      const xml = await net.getText('https://neoforged.forgecdn.net/releases/net/neoforged/neoforge/maven-metadata.xml', { source: 'mirror', timeout: 30000 });
      const vers = [...String(xml).matchAll(/<version>([^<]+)<\/version>/g)].map((x) => x[1]).filter((v) => v.startsWith(prefix));
      vers.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const ver = vers[vers.length - 1];
      if (!ver) throw new Error(`NeoForge 没有 ${mcVersion} 的安装器`);
      url = `https://neoforged.forgecdn.net/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`;
    }
    return { url, file: 'neoforge-installer.jar', installer: true };
  }
  throw new Error('未知服务端类型：' + kind);
}

function runInstaller(file, dir, task) {
  return new Promise((resolve, reject) => {
    const runtime = java.resolveRuntime(17) || java.resolveRuntime(21) || java.listInstalled()[0];
    if (!runtime) return reject(new Error('安装 Forge/NeoForge 需要 Java 17，请先在设置中下载'));
    const child = spawn(runtime.exe, ['-Djava.awt.headless=true', '-jar', file, '--installServer'], {
      cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let tail = '';
    const push = (b) => {
      tail += b.toString('utf8');
      if (tail.length > 60000) tail = tail.slice(-60000);
      const last = tail.split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
      if (last) task.update({ percent: 88, detail: `安装服务端：${last.slice(0, 120)}` });
    };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve(tail);
      else reject(new Error('服务端安装器失败（退出码 ' + code + '）：' + tail.slice(-800)));
    });
  });
}

async function installServer({ kind = 'vanilla', mcVersion, name, port = 25565, memory = 2048 } = {}) {
  if (!mcVersion) throw new Error('请选择 Minecraft 版本');
  if (!['vanilla', 'paper', 'folia', 'purpur', 'fabric', 'forge', 'neoforge'].includes(kind)) throw new Error('不支持的服务端类型：' + kind);
  const id = util.safeName(`${kind}-${mcVersion}-${util.uid(4)}`);
  const dir = util.ensureDir(serverDir(id));
  const task = createTask({ title: `部署服务器 ${mcVersion}`, scope: 'server' });
  try {
    task.update({ percent: 2, detail: '解析服务端下载地址…' });
    const jarInfo = await fetchServerJar(kind, mcVersion);
    task.update({ percent: 5, detail: '下载服务端核心…' });
    await net.downloadFile(path.join(dir, jarInfo.file), {
      url: jarInfo.url,
      source: store.get().download.source,
      timeout: 0,
      onChunk: ({ received, total }) => task.update({ percent: 5 + (received / Math.max(1, total)) * 80, detail: `服务端 ${util.formatBytes(received)} / ${util.formatBytes(total)}` })
    });
    fs.writeFileSync(path.join(dir, 'eula.txt'), '# 由 Pistil Launcher 生成：视为你已同意 Minecraft EULA\n# https://aka.ms/MinecraftEULA\neula=true\n', 'utf8');
    const motd = `Pistil Launcher · ${mcVersion}`;
    fs.writeFileSync(path.join(dir, 'server.properties'), [
      `motd=${motd}`,
      `server-port=${port}`,
      'online-mode=false',
      'max-players=10',
      'view-distance=8',
      'simulation-distance=8',
      'spawn-protection=0',
      'enable-command-block=true',
      'allow-flight=true',
      'pvp=true',
      ''
    ].join('\n'), 'utf8');

    let startScript = '';
    let javaMajor = 21;
    if (jarInfo.installer) {
      task.update({ percent: 86, detail: '运行 Forge/NeoForge 安装器…' });
      await runInstaller(path.join(dir, jarInfo.file), dir, task);
      startScript = fs.existsSync(path.join(dir, 'run.bat')) ? 'run.bat' : (fs.existsSync(path.join(dir, 'run.sh')) ? 'run.sh' : '');
      if (!startScript) throw new Error('安装器没有生成 run.bat/run.sh');
      javaMajor = mcVersion === '1.20.1' ? 17 : 21;
      // 让生成的启动脚本按启动器分配的内存运行
      try { fs.writeFileSync(path.join(dir, 'user_jvm_args.txt'), `-Xms${Math.min(1024, memory)}M\n-Xmx${memory}M\n`, 'utf8'); } catch (_) { /* ignore */ }
      const runtime = java.resolveRuntime(javaMajor) || java.resolveRuntime(17) || java.listInstalled()[0];
      const javaExe = runtime ? runtime.exe : 'java';
      fs.writeFileSync(path.join(dir, 'start.bat'), `@echo off\r\ncd /d "%~dp0"\r\nset "PATH=${path.dirname(javaExe)};%PATH%"\r\ncall "${startScript}" nogui\r\npause\r\n`, 'utf8');
    } else {
      fs.writeFileSync(path.join(dir, 'start.bat'), `@echo off\r\ncd /d "%~dp0"\r\n"java" -Xms${Math.min(1024, memory)}M -Xmx${memory}M -jar "${jarInfo.file}" nogui\r\npause\r\n`, 'utf8');
    }

    const info = {
      id,
      name: name || `${kind} ${mcVersion}`,
      kind,
      mcVersion,
      port,
      memory,
      jar: jarInfo.file,
      startScript,
      javaMajor,
      dir,
      createdAt: Date.now()
    };
    util.writeJson(path.join(dir, 'server.json'), info);
    task.done({ detail: '服务端已就绪' });
    log('server', `服务端部署完成：${info.name}`, 'ok');
    return { ok: true, server: info };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

function forceOfflineMode(dir) {
  try {
    const file = path.join(dir, 'server.properties');
    if (!fs.existsSync(file)) return;
    let text = fs.readFileSync(file, 'utf8');
    let changed = false;
    if (/^online-mode=/m.test(text)) {
      const next = text.replace(/^online-mode=.*$/m, 'online-mode=false');
      if (next !== text) { text = next; changed = true; }
    } else {
      text += (text.endsWith('\n') ? '' : '\n') + 'online-mode=false\n';
      changed = true;
    }
    if (/^enforce-secure-profile=/m.test(text)) {
      const next = text.replace(/^enforce-secure-profile=.*$/m, 'enforce-secure-profile=false');
      if (next !== text) { text = next; changed = true; }
    } else {
      text += (text.endsWith('\n') ? '' : '\n') + 'enforce-secure-profile=false\n';
      changed = true;
    }
    if (changed) fs.writeFileSync(file, text, 'utf8');
  } catch (_) { /* ignore */ }
}

function startServer(id) {
  if (running.has(id)) throw new Error('该服务器已在运行');
  const info = util.readJson(path.join(serverDir(id), 'server.json'), null);
  if (!info) throw new Error('找不到服务器配置');
  const major = info.javaMajor || ((info.kind === 'forge' || info.kind === 'neoforge') ? (info.mcVersion === '1.20.1' ? 17 : 21) : 21);
  const runtime = java.resolveRuntime(major) || java.resolveRuntime(21) || java.listInstalled()[0];
  if (!runtime) throw new Error('未找到 Java，请先在设置中下载');
  const dir = serverDir(id);
  forceOfflineMode(dir);
  let child;
  if (info.startScript) {
    const script = path.join(dir, info.startScript);
    if (!fs.existsSync(script)) throw new Error('服务端启动脚本缺失，请重新部署');
    const env = { ...process.env, PATH: path.dirname(runtime.exe) + ';' + (process.env.PATH || '') };
    child = process.platform === 'win32'
      ? spawn('cmd.exe', ['/d', '/s', '/c', script, 'nogui'], { cwd: dir, windowsHide: true, env, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn('sh', [script, 'nogui'], { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  } else {
    const jarPath = path.join(dir, info.jar);
    if (!fs.existsSync(jarPath)) throw new Error('服务端核心缺失，请重新部署');
    const args = [`-Xms${Math.min(1024, info.memory || 2048)}M`, `-Xmx${info.memory || 2048}M`, '-Dfile.encoding=UTF-8', '-jar', jarPath, 'nogui'];
    child = spawn(runtime.exe, args, { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  running.set(id, { child, info, startedAt: Date.now() });
  log('server', `服务器 ${info.name} 启动中（PID ${child.pid}）`, 'info');
  send('server:state', { id, running: true, pid: child.pid });

  const push = (text) => {
    try { fs.appendFileSync(path.join(serverDir(id), 'console.log'), text); } catch (_) { /* ignore */ }
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
      const isErr = /ERROR|WARN|Exception/i.test(line);
      send('server:log', { id, line, level: isErr ? 'warn' : 'info' });
      if (/Done \([\d.]+s\)!/.test(line)) {
        send('server:state', { id, running: true, ready: true, port: info.port });
        log('server', `${info.name} 已就绪，端口 ${info.port}`, 'ok');
        toast(`服务器已就绪，端口 ${info.port}`, 'ok');
      }
      if (/You need to agree to the EULA/i.test(line)) {
        send('server:log', { id, line: '※ 需要同意 EULA：已自动写入 eula.txt，重启即可', level: 'warn' });
      }
    }
  };
  child.stdout.on('data', (d) => push(d.toString('utf8')));
  child.stderr.on('data', (d) => push(d.toString('utf8')));
  child.on('exit', (code) => {
    running.delete(id);
    send('server:state', { id, running: false, code });
    send('server:log', { id, line: `—— 服务器已停止（退出码 ${code}）——`, level: code === 0 ? 'ok' : 'error' });
  });
  return { ok: true, pid: child.pid };
}

function stopServer(id) {
  const rec = running.get(id);
  if (!rec) return { ok: false, message: '服务器未在运行' };
  const child = rec.child;
  try { child.stdin.write('stop\n'); } catch (_) { /* 有的子进程没有 stdin */ }
  // 控制台 stop 不生效时强制结束整棵进程树（尤其 Forge/NeoForge 的 run.bat）
  const timer = setTimeout(() => {
    if (!running.has(id)) return;
    try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (_) { /* ignore */ }
    setTimeout(() => {
      if (!running.has(id)) return;
      try { child.kill(); } catch (_) { /* ignore */ }
    }, 1200);
  }, 4000);
  if (timer.unref) timer.unref();
  return { ok: true };
}

function sendCommand(id, cmd) {
  const rec = running.get(id);
  if (!rec) return { ok: false, message: '服务器未在运行' };
  rec.child.stdin.write(cmd + '\n');
  return { ok: true };
}

function deleteServer(id) {
  if (running.has(id)) stopServer(id);
  fs.rmSync(serverDir(id), { recursive: true, force: true });
  return { ok: true };
}

function setAllOffline() {
  let count = 0;
  for (const s of listServers()) {
    try { forceOfflineMode(serverDir(s.id)); count += 1; } catch (_) { /* ignore */ }
  }
  return { ok: true, count };
}

module.exports = { setAllOffline, listServers, installServer, startServer, stopServer, sendCommand, deleteServer, serverDir, fetchServerJar };
