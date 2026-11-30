'use strict';
/* 基岩版：安装检测 / 启动 / 资源包与行为包管理 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const util = require('./util');
const paths = require('./paths');
const { log, send } = require('./bus');
const { unzip } = require('./zip');

const PACKAGE_FAMILIES = ['Microsoft.MinecraftUWP_8wekyb3d8bbwe', 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'];

const COM_MOJANG_DIRS = [
  () => path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.MinecraftUWP_8wekyb3d8bbwe', 'LocalState', 'games', 'com.mojang'),
  () => path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe', 'LocalState', 'games', 'com.mojang'),
  () => path.join(process.env.APPDATA || '', 'Minecraft Bedrock', 'Users', 'Shared', 'games', 'com.mojang'),
  () => path.join(process.env.LOCALAPPDATA || '', 'Packages', 'Microsoft.MinecraftUWP_8wekyb3d8bbwe', 'LocalState', 'games', 'com.mojang')
];

function psJson(script, timeout = 15000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
      if (err && !stdout) return resolve(null);
      try { resolve(JSON.parse(stdout.trim() || 'null')); } catch (_) { resolve(stdout ? stdout.trim() : null); }
    });
  });
}

async function detectPackages() {
  const out = await psJson('Get-AppxPackage -Name Microsoft.Minecraft* | Select-Object Name,Version,PackageFamilyName,InstallLocation | ConvertTo-Json -Compress');
  if (!out) return [];
  const list = Array.isArray(out) ? out : [out];
  return list
    .filter((p) => p && p.Name)
    // 只要基岩版（UWP / 预览版），排除 MinecraftJavaEdition 等其它包
    .filter((p) => /MinecraftUWP|MinecraftWindowsBeta|MinecraftPreview/i.test(p.Name))
    .map((p) => ({
      name: p.Name,
      version: p.Version,
      family: p.PackageFamilyName,
      location: p.InstallLocation,
      edition: /Preview|Beta/i.test(p.Name) ? 'preview' : 'retail'
    }));
}

function comMojang() {
  for (const fn of COM_MOJANG_DIRS) {
    const p = fn();
    try { if (p && fs.existsSync(p)) return p; } catch (_) { /* ignore */ }
  }
  return '';
}

function listPacks(comDir) {
  const root = comDir || comMojang();
  const readPacks = (sub) => {
    const dir = path.join(root, sub);
    const out = [];
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return out; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const manifest = util.readJson(path.join(dir, e.name, 'manifest.json'), null);
      out.push({
        folder: e.name,
        path: path.join(dir, e.name),
        name: (manifest && manifest.header && manifest.header.name) || e.name,
        description: (manifest && manifest.header && manifest.header.description) || '',
        uuid: manifest && manifest.header && manifest.header.uuid,
        version: manifest && manifest.header && manifest.header.version && [].concat(manifest.header.version).join('.'),
        kind: sub.startsWith('resource') ? 'resource' : 'behavior'
      });
    }
    return out;
  };
  return {
    root,
    resourcepacks: readPacks('resource_packs'),
    behaviorpacks: readPacks('behavior_packs'),
    worlds: (() => {
      const dir = path.join(root, 'minecraftWorlds');
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return []; }
      return entries.map((d) => {
        let name = d.name;
        try { name = fs.readFileSync(path.join(dir, d.name, 'levelname.txt'), 'utf8').trim() || d.name; } catch (_) { /* keep folder */ }
        return { folder: d.name, name };
      });
    })()
  };
}

/** 安装 .mcpack / .mcaddon（解压到临时目录，按 manifest 模块类型归位） */
async function installPack(file) {
  if (!fs.existsSync(file)) throw new Error('文件不存在');
  const root = comMojang();
  if (!root) throw new Error('未找到基岩版游戏目录，请先在设备上安装并启动一次《我的世界》基岩版');
  const tmp = path.join(paths.dirs.cache(), 'bedrock-pack-' + Date.now());
  util.ensureDir(tmp);
  try {
    await unzip(file, tmp);
    // .mcaddon 里可能包含多个子包
    const candidates = [];
    const walk = (dir, depth = 0) => {
      if (depth > 2) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
      if (entries.some((e) => e.isFile() && e.name === 'manifest.json')) candidates.push(dir);
      for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1);
    };
    walk(tmp);
    if (!candidates.length) throw new Error('不是有效的基岩版整合包（缺少 manifest.json）');
    const installed = [];
    for (const dir of candidates) {
      const manifest = util.readJson(path.join(dir, 'manifest.json'), null);
      if (!manifest || !manifest.header) continue;
      const modules = manifest.modules || [];
      const hasResources = modules.some((m) => m.type === 'resources') || /resource/i.test(manifest.header.name || '');
      const hasData = modules.some((m) => /data|script|javascript/i.test(m.type));
      const target = path.join(root, hasResources && !hasData ? 'resource_packs' : 'behavior_packs', util.safeName(manifest.header.name || path.basename(dir)));
      fs.cpSync(dir, target, { recursive: true, force: true });
      installed.push({ name: manifest.header.name, path: target, kind: hasResources && !hasData ? 'resource' : 'behavior' });
    }
    log('bedrock', `已安装基岩版内容包：${installed.map((i) => i.name).join('、')}`, 'ok');
    return { ok: true, installed };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function launch() {
  const pkgs = await detectPackages();
  if (!pkgs.length) {
    return { ok: false, message: '未检测到已安装的《我的世界》基岩版。请在 Microsoft Store 安装后重试，或用「导出/导入」方式管理存档。' };
  }
  const target = pkgs[0];
  const appId = `${target.family}!App`;
  try {
    spawn('explorer.exe', [`shell:appsFolder\\${appId}`], { detached: true, stdio: 'ignore' }).unref();
    log('bedrock', `已启动基岩版：${target.family}`, 'ok');
    return { ok: true, package: target };
  } catch (err) {
    try {
      spawn('cmd.exe', ['/c', 'start', '', 'minecraft://'], { detached: true, stdio: 'ignore' }).unref();
      return { ok: true, via: 'protocol' };
    } catch (err2) {
      return { ok: false, message: '启动失败：' + err2.message };
    }
  }
}

async function status() {
  const pkgs = await detectPackages();
  const comDir = comMojang();
  return {
    installed: pkgs.length > 0,
    packages: pkgs,
    comMojang: comDir,
    packs: comDir ? listPacks(comDir) : { resourcepacks: [], behaviorpacks: [], worlds: [] }
  };
}

module.exports = { detectPackages, comMojang, listPacks, installPack, launch, status };
