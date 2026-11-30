'use strict';
/* 模组加载器安装：Fabric / Quilt / Forge / NeoForge */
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
const { log, send } = require('./bus');

const FABRIC_META = 'https://meta.fabricmc.net/v2';
const QUILT_META = 'https://meta.quiltmc.org/v3';
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge';
const NEO_API = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';

function writeProfile(id, json) {
  const dir = util.ensureDir(path.join(paths.minecraftDir(store.get()), 'versions', id));
  util.writeJson(path.join(dir, id + '.json'), { ...json, id });
  return id;
}

async function fabricLoaders(mcVersion) {
  const list = await net.getJson(`${FABRIC_META}/versions/loader/${encodeURIComponent(mcVersion)}`, { source: 'mirror' });
  return (list || []).map((x) => ({ version: x.loader.version, stable: !!x.loader.stable }));
}

async function installFabric(mcVersion, loaderVersion) {
  const task = createTask({ title: `安装 Fabric ${loaderVersion || '最新'}` });
  try {
    task.update({ percent: 5, detail: '读取 Fabric 版本…' });
    const list = await fabricLoaders(mcVersion);
    if (!list.length) throw new Error(`Fabric 不支持 Minecraft ${mcVersion}`);
    const loader = loaderVersion || (list.find((l) => l.stable) || list[0]).version;
    task.update({ percent: 25, detail: '下载 Fabric 启动配置…' });
    const profile = await net.getJson(`${FABRIC_META}/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loader)}/profile/json`, { source: 'mirror' });
    const id = profile.id || `fabric-loader-${loader}-${mcVersion}`;
    writeProfile(id, profile);
    task.update({ percent: 55, detail: '检查对应原版版本…' });
    if (!fs.existsSync(mcmeta.versionJsonPath(mcVersion))) {
      await mcmeta.installVersion(mcVersion);
    }
    task.done({ detail: `Fabric ${loader} 安装完成` });
    log('loader', `Fabric ${loader} (${mcVersion}) 已写入 ${id}`, 'ok');
    return { ok: true, id, loader: 'fabric', loaderVersion: loader };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

async function quiltLoaders(mcVersion) {
  const list = await net.getJson(`${QUILT_META}/versions/loader/${encodeURIComponent(mcVersion)}`, { source: 'mirror' });
  return (list || []).map((x) => ({ version: x.loader.version, stable: true }));
}

async function installQuilt(mcVersion, loaderVersion) {
  const task = createTask({ title: `安装 Quilt ${loaderVersion || '最新'}` });
  try {
    task.update({ percent: 5, detail: '读取 Quilt 版本…' });
    const list = await quiltLoaders(mcVersion);
    if (!list.length) throw new Error(`Quilt 不支持 Minecraft ${mcVersion}`);
    const loader = loaderVersion || list[0].version;
    const profile = await net.getJson(`${QUILT_META}/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loader)}/profile/json`, { source: 'mirror' });
    const id = profile.id || `quilt-loader-${loader}-${mcVersion}`;
    writeProfile(id, profile);
    task.update({ percent: 55, detail: '检查对应原版版本…' });
    if (!fs.existsSync(mcmeta.versionJsonPath(mcVersion))) await mcmeta.installVersion(mcVersion);
    task.done({ detail: `Quilt ${loader} 安装完成` });
    return { ok: true, id, loader: 'quilt', loaderVersion: loader };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

async function forgeVersions(mcVersion) {
  const data = await net.getJson(FORGE_PROMOS, { source: 'mirror', timeout: 20000 });
  const promos = (data && data.promos) || {};
  const out = [];
  for (const [key, ver] of Object.entries(promos)) {
    if (!key.startsWith(mcVersion + '-')) continue;
    out.push({ version: ver, channel: key.split('-')[1] });
  }
  const seen = new Set();
  return out.filter((v) => (seen.has(v.version) ? false : (seen.add(v.version), true)));
}

/** 运行 Forge / NeoForge 安装器（需要 Java） */
function runInstaller(installerJar, gameDir, javaExe, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(javaExe, ['-jar', installerJar, '--installClient'], {
      cwd: gameDir,
      windowsHide: true,
      env: { ...process.env }
    });
    let out = '';
    const push = (t) => {
      out += t;
      for (const line of t.split(/\r?\n/)) if (line.trim() && onLine) onLine(line.trim());
    };
    child.stdout.on('data', (d) => push(d.toString()));
    child.stderr.on('data', (d) => push(d.toString()));
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve({ out });
      else reject(new Error(`安装器退出码 ${code}`));
    });
  });
}

async function installForge(mcVersion, forgeVersion) {
  const task = createTask({ title: `安装 Forge ${forgeVersion || ''}` });
  try {
    const list = await forgeVersions(mcVersion);
    if (!list.length) throw new Error(`Forge 暂不支持 Minecraft ${mcVersion}`);
    const pick = forgeVersion || (list.find((v) => v.channel === 'recommended') || list.find((v) => v.channel === 'latest') || list[0]).version;
    const id = `${mcVersion}-forge-${pick}`;
    const runtime = java.resolveRuntime(8) || java.resolveRuntime(17) || java.listInstalled()[0];
    if (!runtime) throw new Error('安装 Forge 需要 Java，请先在设置中下载 Java');
    task.update({ percent: 10, detail: `下载 Forge ${pick} 安装器…` });
    const fileName = `forge-${mcVersion}-${pick}-installer.jar`;
    const jarFile = path.join(paths.dirs.cache(), 'installers', fileName);
    util.ensureDir(path.dirname(jarFile));
    await net.downloadFile(jarFile, {
      url: `${FORGE_MAVEN}/${mcVersion}-${pick}/${fileName}`,
      source: 'mirror',
      timeout: 120000,
      onChunk: ({ received, total }) => task.update({ percent: 10 + (received / Math.max(1, total)) * 30, detail: `安装器 ${util.formatBytes(received)} / ${util.formatBytes(total)}` })
    });
    const gameDir = paths.minecraftDir(store.get());
    util.ensureDir(gameDir);
    // Forge 安装器需要 launcher_profiles.json 才会写入 .minecraft
    const profileFile = path.join(gameDir, 'launcher_profiles.json');
    if (!fs.existsSync(profileFile)) {
      util.writeJson(profileFile, { profiles: {}, settings: {}, version: 3 });
    }
    if (!fs.existsSync(mcmeta.versionJsonPath(mcVersion))) {
      task.update({ percent: 42, detail: '安装对应原版版本…' });
      await mcmeta.installVersion(mcVersion);
    }
    task.update({ percent: 50, detail: '运行 Forge 安装器（可能需要几分钟）…' });
    let lines = 0;
    await runInstaller(jarFile, gameDir, runtime.exe, (line) => {
      lines++;
      if (lines % 6 === 0) task.update({ percent: Math.min(95, 50 + lines), detail: line.slice(0, 90) });
    });
    task.done({ detail: 'Forge 安装完成' });
    return { ok: true, id, loader: 'forge', loaderVersion: pick };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

async function neoVersions(mcVersion) {
  const parts = String(mcVersion).split('.');
  const prefix = `${parts[1]}.${parts[2] || 0}.`;
  const data = await net.getJson(NEO_API, { source: 'mirror', timeout: 25000 });
  return (data.versions || [])
    .filter((v) => v.startsWith(prefix) || v.startsWith(parts[1] + '.'))
    .map((v) => ({ version: v, channel: 'release' }))
    .slice(-40)
    .reverse();
}

async function installNeoForge(mcVersion, neoVersion) {
  const task = createTask({ title: `安装 NeoForge ${neoVersion || ''}` });
  try {
    const list = await neoVersions(mcVersion);
    if (!list.length) throw new Error(`NeoForge 未找到 ${mcVersion} 对应版本（NeoForge 从 1.20.2 开始）`);
    const pick = neoVersion || list[0].version;
    const runtime = java.resolveRuntime(17) || java.listInstalled()[0];
    if (!runtime) throw new Error('安装 NeoForge 需要 Java，请先在设置中下载 Java');
    const fileName = `neoforge-${pick}-installer.jar`;
    const jarFile = path.join(paths.dirs.cache(), 'installers', fileName);
    util.ensureDir(path.dirname(jarFile));
    task.update({ percent: 10, detail: '下载 NeoForge 安装器…' });
    await net.downloadFile(jarFile, {
      url: `https://maven.neoforged.net/releases/net/neoforged/neoforge/${pick}/${fileName}`,
      source: 'mirror',
      timeout: 120000,
      onChunk: ({ received, total }) => task.update({ percent: 10 + (received / Math.max(1, total)) * 35, detail: `安装器 ${util.formatBytes(received)}` })
    });
    const gameDir = paths.minecraftDir(store.get());
    const profileFile = path.join(gameDir, 'launcher_profiles.json');
    if (!fs.existsSync(profileFile)) util.writeJson(profileFile, { profiles: {}, settings: {}, version: 3 });
    if (!fs.existsSync(mcmeta.versionJsonPath(mcVersion))) await mcmeta.installVersion(mcVersion);
    task.update({ percent: 52, detail: '运行 NeoForge 安装器…' });
    let lines = 0;
    await runInstaller(jarFile, gameDir, runtime.exe, (line) => {
      lines++;
      if (lines % 6 === 0) task.update({ percent: Math.min(95, 52 + lines), detail: line.slice(0, 90) });
    });
    task.done({ detail: 'NeoForge 安装完成' });
    return { ok: true, id: `neoforge-${pick}`, loader: 'neoforge', loaderVersion: pick };
  } catch (err) {
    task.fail(err);
    throw err;
  }
}

async function install(kind, mcVersion, loaderVersion) {
  switch (kind) {
    case 'fabric': return installFabric(mcVersion, loaderVersion);
    case 'quilt': return installQuilt(mcVersion, loaderVersion);
    case 'forge': return installForge(mcVersion, loaderVersion);
    case 'neoforge': return installNeoForge(mcVersion, loaderVersion);
    default: throw new Error('未知加载器：' + kind);
  }
}

async function listVersionsFor(kind, mcVersion) {
  if (kind === 'fabric') return { loaders: await fabricLoaders(mcVersion) };
  if (kind === 'quilt') return { loaders: await quiltLoaders(mcVersion) };
  if (kind === 'forge') return { loaders: await forgeVersions(mcVersion) };
  if (kind === 'neoforge') return { loaders: await neoVersions(mcVersion) };
  return { loaders: [] };
}

module.exports = { install, listVersionsFor, fabricLoaders, quiltLoaders, forgeVersions, neoVersions };
