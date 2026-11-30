'use strict';
/* AI 修复：解析启动日志/崩溃报告 → 自动补齐正确版本的前置、降级冲突前置、清理加载器冲突 */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const util = require('./util');
const mcmeta = require('./mcmeta');
const instances = require('./instances');
const modicons = require('./modicons');
const modrinth = require('./modrinth');
const packfix = require('./packfix');
const { log } = require('./bus');

/** 从最近日志与崩溃报告里提取问题 */
function analyze(versionId) {
  const problems = { missing: [], conflicts: [], resolution: false, native: false, corrupt: false, files: [] };
  const logDir = paths.dirs.logs();
  let logs = [];
  try {
    logs = fs.readdirSync(logDir).filter((f) => f.endsWith('.log')).map((f) => path.join(logDir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, 4);
  } catch (_) { /* ignore */ }
  // 版本目录里的 crash-reports 也读一下
  try {
    const crashDir = path.join(mcmeta.versionDirById(versionId), 'crash-reports');
    for (const f of fs.readdirSync(crashDir).filter((x) => x.endsWith('.txt')).slice(-2)) logs.unshift(path.join(crashDir, f));
  } catch (_) { /* ignore */ }
  for (const f of logs) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    if (!/(Missing or unsupported|Unsupported installed optional|ResolutionException|ModLoadingException)/.test(text)) continue;
    problems.files.push(path.basename(f));
    const missIdx = text.indexOf('Missing or unsupported mandatory dependencies:');
    if (missIdx >= 0) {
      for (const line of text.slice(missIdx).split('\n').slice(0, 80)) {
        const m = line.match(/Mod ID:\s*'([^']+)',\s*Requested by:\s*'([^']+)',\s*Expected range:\s*'([^']*)'/);
        if (!m) break;
        if (!problems.missing.some((x) => x.modId === m[1] && x.requestedBy === m[2])) problems.missing.push({ modId: m[1], requestedBy: m[2], range: m[3] });
      }
    }
    const optIdx = text.indexOf('Unsupported installed optional dependencies:');
    if (optIdx >= 0) {
      for (const line of text.slice(optIdx).split('\n').slice(0, 40)) {
        const m = line.match(/Mod ID:\s*'([^']+)',\s*Requested by:\s*'([^']+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']*)'/);
        if (!m) break;
        if (!problems.conflicts.some((x) => x.modId === m[1] && x.requestedBy === m[2])) problems.conflicts.push({ modId: m[1], requestedBy: m[2], range: m[3], actual: m[4] });
      }
    }
    if (/ResolutionException/.test(text)) problems.resolution = true;
    if (/UnsatisfiedLinkError|Failed to locate library|no lwjgl in java\.library\.path/i.test(text)) problems.native = true;
    if (/invalid CEN header|zip END header not found|ZipException|bad signature/i.test(text)) problems.corrupt = true;
    const em = text.match(/ModLoadingException:[^\n]*?'([a-z0-9_]+)'[^\n]*?([\d.]+)/i);
    if (em && !problems.conflicts.some((x) => x.modId === em[1])) problems.conflicts.push({ modId: em[1], requestedBy: '', range: '', actual: em[2], fromException: true });
    break;
  }
  return problems;
}

function packEnv(versionId) {
  let mc = '';
  try {
    const entry = mcmeta.scanVersionsK().find((v) => v.id === versionId);
    mc = (entry && entry.mcVersion) || '';
    if (!mc) {
      const chain = mcmeta.resolveVersion(versionId).chainIds;
      const base = chain[chain.length - 1];
      const hits = [...String(base).matchAll(/(?<![\d.])(\d+\.\d+(?:\.\d+)?)/g)].map((m) => m[1]).filter((v) => v.startsWith('1.'));
      mc = hits.length ? hits[hits.length - 1] : '';
    }
  } catch (_) { /* ignore */ }
  let loader = 'vanilla';
  try { loader = mcmeta.detectLoader(mcmeta.resolveVersion(versionId)) || 'vanilla'; } catch (_) { /* ignore */ }
  if (loader === 'vanilla') loader = '';
  return { mc, loader };
}



/* ---------------- crash-report 解析 ---------------- */
function latestCrashReport(versionId) {
  const dir = path.join(mcmeta.versionDirById(versionId), 'crash-reports');
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => path.join(dir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    for (const f of files) {
      const text = fs.readFileSync(f, 'utf8');
      if (/Mod loading error has occurred|ModLoadingException|NoClassDefFoundError|Missing or unsupported/i.test(text)) return { file: f, text };
    }
  } catch (_) { /* ignore */ }
  return null;
}

/** 解析失败信息里的版本范围 */
function parseRequirement(message) {
  const between = message.match(/between ([\w.\-]+) and ([\w.\-]+)\s*\(inclusive\)/i);
  if (between) return '[' + between[1] + ',' + between[2] + ']';
  const lowerUpper = message.match(/requires ([\w.\-]+) ([\w.\-]+) or above, and below ([\w.\-]+)/i);
  if (lowerUpper) return '[' + lowerUpper[2] + ',' + lowerUpper[3] + ')';
  const above = message.match(/requires ([\w.\-:]+) ([\w.\-]+) or above/i);
  if (above) return '[' + above[2] + ',)';
  return '*';
}

/** 从 crash-report 提取问题清单 */
function parseCrashReport(versionId) {
  const dir = path.join(mcmeta.versionDirById(versionId), 'crash-reports');
  let reports = [];
  try {
    reports = fs.readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => path.join(dir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, 3)
      .map((f) => ({ file: f, text: fs.readFileSync(f, 'utf8') }));
  } catch (_) { /* ignore */ }
  if (!reports.length) return { wrongVersion: [], missing: [], forgeRequired: '', file: '' };
  const out = { wrongVersion: [], missing: [], forgeRequired: '', file: reports[0].file };
  const blocks = reports.flatMap((r) => [...r.text.matchAll(/-- MOD ([\w.\-]+) --([\s\S]*?)(?=-- MOD |$)/g)].map((m) => ({ owner: m[1], body: m[2] })));
  const pushMissing = (modId, range, requestedBy) => {
    if (!modId || BUILTIN.has(modId)) return;
    if (!out.missing.some((m) => m.modId === modId && m.requestedBy === (requestedBy || ''))) out.missing.push({ modId, range: range || '*', requestedBy: requestedBy || '' });
  };
  for (const blk of blocks) {
    const block = blk.body;
    const owner = BUILTIN.has(blk.owner) ? '' : blk.owner;
    const fileM = block.match(/Mod File:\s*([^\n]+)/);
    const failM = block.match(/Failure message:\s*([\s\S]*?)\n\tMod Version:/) || block.match(/Failure message:\s*([^\n]+)/);
    const fileName = fileM ? path.basename(fileM[1].trim()) : '';
    const failure = failM ? failM[1].replace(/\s+/g, ' ').trim() : '';
    if (!failure) continue;
    const jarFromFailure = /Mod File\s+([^\s]+\.jar)/i.exec(failure);
    const jarName = fileName || (jarFromFailure ? jarFromFailure[1] : '');
    // 语言加载器版本不对 → 这个 jar 是别的 MC 版本的
    if (/needs language provider (javafml|kotlinforforge|lowcodefml):(\d+)/i.test(failure)) {
      const want = /needs language provider javafml:(\d+)/i.exec(failure);
      if (want && Number(want[1]) >= 51) out.wrongVersion.push(jarName || failure.slice(0, 80));
      const kff = /needs language provider kotlinforforge:(\d+)/i.exec(failure);
      if (kff) pushMissing('kotlinforforge', '*', owner);
    }
    // 模组要求更高的 MC 版本 → jar 版本不对
    const mcReq = /requires minecraft ([\d.]+) or above/i.exec(failure);
    if (mcReq) out.wrongVersion.push(jarName || failure.slice(0, 80));
    // 模组要求更高的 Forge → 升级加载器
    const forgeReq = /requires forge ([\d.]+) or above/i.exec(failure);
    if (forgeReq) {
      const cur = /Currently, forge is ([\d.]+)/i.exec(failure);
      out.forgeRequired = forgeReq[1];
      out.forgeCurrent = cur ? cur[1] : '';
    }
    // 缺前置：requires <modid> ... 或 needs language provider <modid>
    const needs = /needs language provider ([a-z0-9_]+):/i.exec(failure);
    if (needs) pushMissing(needs[1], '*', owner);
    const req = /requires ([a-z0-9_]+) ([^\n]*?)Currently, /i.exec(failure + ' Currently, ');
    if (req) {
      const modId = req[1];
      if (!BUILTIN.has(modId)) pushMissing(modId, parseRequirement(failure), owner);
    }
  }
  return out;
}

/** 禁用错版本 jar */
function disableJars(versionId, names, report) {
  const modsDir = instances.subdir(versionId, 'mods');
  const disabled = [];
  const norm = (s) => String(s || '').trim();
  for (const raw of names) {
    const name = norm(raw);
    if (!name) continue;
    // 崩溃报告里的文件名可能带路径或只有前段
    let target = path.join(modsDir, name);
    if (!fs.existsSync(target)) {
      try {
        const hit = fs.readdirSync(modsDir).find((f) => f === name || f.startsWith(name.replace(/\.jar$/i, '')) || name.includes(f));
        if (hit) target = path.join(modsDir, hit);
      } catch (_) { /* ignore */ }
    }
    if (!fs.existsSync(target)) continue;
    try { fs.renameSync(target, target + '.disabled'); disabled.push(path.basename(target)); } catch (_) { /* ignore */ }
  }
  if (disabled.length) report.push({ type: 'wrongVersion', result: 'disabled', detail: disabled.slice(0, 6).join('、') });
  return disabled;
}

/** Forge 过旧：装新版 Forge，把整合包改成继承新 Forge */
async function upgradeForge(versionId, minForge, actions) {
  const loaders = require('./loaders');
  const env = packEnv(versionId);
  if (!env.mc) return false;
  const target = await loaders.install('forge', env.mc, minForge ? undefined : undefined).catch((e) => { actions.push({ type: 'forge', result: 'fail', detail: e.message.slice(0, 80) }); return null; });
  if (!target) return false;
  const installedId = target.id || target;
  const packJsonFile = path.join(mcmeta.versionDirById(versionId), versionId + '.json');
  try {
    const current = util.readJson(packJsonFile, null) || {};
    util.writeJson(packJsonFile + '.bak-' + Date.now(), current);
    util.writeJson(packJsonFile, {
      id: versionId,
      inheritsFrom: installedId,
      type: 'release',
      time: new Date().toISOString()
    });
    actions.push({ type: 'forge', result: 'upgraded', detail: '已切换到 ' + installedId + '（原 Forge ' + (minForge || '?') + '）' });
    log('aifix', 'Forge 已升级并重写整合包继承：' + installedId, 'ok');
    return true;
  } catch (err) {
    actions.push({ type: 'forge', result: 'fail', detail: err.message.slice(0, 80) });
    return false;
  }
}

const BUILTIN = new Set(['minecraft', 'forge', 'neoforge', 'fml', 'javafml', 'lowcodefml', 'mclanguage', 'java', 'fabricloader', 'fabric', 'quilt_loader']);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** 用 mod id 在 Modrinth 上找项目（严格名字匹配，避免装错） */
async function findProject(modId) {
  const key = norm(modId);
  const spaced = String(modId)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/(for|lib|api|mod|craft)/g, ' $1 ')
    .replace(/s+/g, ' ')
    .trim();
  const queries = [...new Set([modId, spaced, spaced.replace(/ (for|lib|api|mod|craft) /g, '$1 ').trim()])].filter(Boolean);
  for (const q of queries) {
    try {
      const r = await modrinth.search({ query: q, type: 'mod', gameVersion: '', loader: '', sort: 'relevance', limit: 8, offset: 0 });
      for (const hit of r.hits || []) {
        const s = norm(hit.slug);
        const ti = norm(hit.title);
        if ((s && (s.includes(key) || key.includes(s))) || (ti && (ti.includes(key) || key.includes(ti)))) return hit;
      }
    } catch (_) { /* ignore */ }
  }
  // 前缀搜索兜底：常见 modid 是 slug 去掉连字符，直接搜全名搜不到
  for (const cut of [10, 8, 6, 4]) {
    const prefix = String(modId).slice(0, cut);
    if (prefix.length < 4) continue;
    try {
      const r = await modrinth.search({ query: prefix, type: 'mod', gameVersion: '', loader: '', sort: 'relevance', limit: 20, offset: 0 });
      for (const hit of r.hits || []) {
        const s = norm(hit.slug);
        const ti = norm(hit.title);
        if (s === key || ti === key || (s && s.startsWith(key)) || (ti && ti.startsWith(key))) return hit;
      }
    } catch (_) { /* ignore */ }
  }
  // 最后按连字符切分逐个试 slug（如 commonnetworking -> common-networking）
  const s = String(modId).toLowerCase();
  const cands = [];
  for (let i = 2; i < s.length - 1; i++) cands.push(s.slice(0, i) + '-' + s.slice(i));
  for (const cand of [s, ...cands]) {
    try {
      const p = await modrinth.getProject(cand);
      if (p && p.id) return { id: p.id, slug: p.slug, title: p.title, icon: p.icon };
    } catch (_) { /* 404 继续 */ }
  }
  return null;
}

/** 在项目版本里挑一个满足版本范围的 */
async function pickVersion(projectId, mc, loader, range) {
  let list = [];
  try { list = await modrinth.getVersions(projectId, { gameVersion: mc, loader }); } catch (_) { return null; }
  const pool = (list || []).filter((v) => (!mc || (v.gameVersions || []).includes(mc)) && (!loader || (v.loaders || []).includes(loader)));
  if (!pool.length) return null; // 没有兼容 mc/loader 的文件就放弃，绝不装 1.21 的进 1.20.1
  if (!range || range === '*' || range === '') return pool[0];
  return pool.find((v) => packfix.inRange(range, v.number || v.name || '')) || null;
}

/** 找到 mods 目录里某个 mod id 对应的 jar */
function findJarByModId(modsDir, modId) {
  try {
    for (const f of fs.readdirSync(modsDir)) {
      if (!/\.jar$/i.test(f)) continue;
      if (modicons.modIdFromJar(path.join(modsDir, f)) === modId) return path.join(modsDir, f);
    }
  } catch (_) { /* ignore */ }
  return '';
}

/**
 * AI 修复
 * @returns {Promise<{actions:Array, problems:object, repaired:number, failed:number, disabled:string[]}>}
 */
async function repair(versionId) {
  const id = versionId || require('./store').get().selectedVersion;
  if (!id) throw new Error('缺少版本 id');
  let round = 0;
  let lastCrashFile = '';
  const unresolvedDependents = new Set();
  let totalRepaired = 0, totalFailed = 0;
  const allActions = [];
  while (round < 3) {
    round++;
  const problems = analyze(id);
  const env = packEnv(id);
  const modsDir = instances.subdir(id, 'mods');
  const actions = [];
  let repaired = 0, failed = 0;

  // 0) 先读 crash-report：错版本模组 / Forge 过旧 / 缺前置
  const crash = parseCrashReport(id);
  if (crash.file) actions.push({ type: 'crash', result: 'parsed', detail: path.basename(crash.file) });
  const wrongAll = [...new Set(crash.wrongVersion || [])];
  if (wrongAll.length) {
    disableJars(id, wrongAll, actions);
    repaired += wrongAll.length;
  }
  if (crash.forgeRequired) {
    const up = await upgradeForge(id, crash.forgeRequired, actions);
    if (up) repaired++;
  }
  for (const m of crash.missing) {
    const project = await findProject(m.modId);
    if (!project) { actions.push({ type: 'missing', mod: m.modId, result: 'skip', detail: 'Modrinth 上没找到同名项目' }); failed++; continue; }
    const ver = await pickVersion(project.id, env.mc, env.loader, m.range);
    if (!ver) { actions.push({ type: 'missing', mod: m.modId, result: 'skip', detail: '没有兼容 ' + (env.mc || '?') + '/' + (env.loader || '?') + ' 的文件' }); failed++; continue; }
    try {
      await modrinth.install({ projectId: project.id, versionId: ver.id, kind: 'mod', targetVersion: id, gameVersion: env.mc, loader: env.loader, skipDedupe: true });
      actions.push({ type: 'missing', mod: m.modId, result: 'installed', detail: project.title + ' ' + (ver.number || '') });
      repaired++;
    } catch (err) { actions.push({ type: 'missing', mod: m.modId, result: 'fail', detail: err.message.slice(0, 80) }); failed++; }
    if (m.requestedBy) unresolvedDependents.add(m.requestedBy);
  }
  // 前置装不上的，禁用依赖它的模组（否则每次启动都崩）
  if (unresolvedDependents.size) {
    const modicons = require('./modicons');
    const modsDir2 = instances.subdir(id, 'mods');
    let names = [];
    try { names = fs.readdirSync(modsDir2); } catch (_) { /* ignore */ }
    const disabledDeps = [];
    for (const f of names) {
      if (!/\.jar$/i.test(f)) continue;
      const mid = modicons.modIdFromJar(path.join(modsDir2, f)).toLowerCase();
      if (!mid || ![...unresolvedDependents].some((r) => r.toLowerCase() === mid)) continue;
      try { fs.renameSync(path.join(modsDir2, f), path.join(modsDir2, f + '.disabled')); disabledDeps.push(f); } catch (_) { /* ignore */ }
    }
    if (disabledDeps.length) { actions.push({ type: 'missing', result: 'disabled', detail: disabledDeps.slice(0, 8).join('、') }); repaired += disabledDeps.length; }
  }

  // 1) 缺前置：找项目 → 装兼容版本
  for (const item of problems.missing) {
    const project = await findProject(item.modId);
    if (!project) { actions.push({ type: 'missing', mod: item.modId, result: 'skip', detail: 'Modrinth 上没找到同名项目' }); failed++; continue; }
    const ver = await pickVersion(project.id, env.mc, env.loader, item.range);
    if (!ver) { actions.push({ type: 'missing', mod: item.modId, result: 'skip', detail: '没有满足版本的兼容文件' }); failed++; continue; }
    try {
      await modrinth.install({ projectId: project.id, versionId: ver.id, kind: 'mod', targetVersion: id, gameVersion: env.mc, loader: env.loader, skipDedupe: true });
      actions.push({ type: 'missing', mod: item.modId, result: 'installed', detail: project.title + ' ' + (ver.number || ''), requestedBy: item.requestedBy });
      repaired++;
    } catch (err) { actions.push({ type: 'missing', mod: item.modId, result: 'fail', detail: err.message.slice(0, 80) }); failed++; }
  }

  // 2) 版本冲突：删掉现有 jar → 装满足范围的低版本
  for (const item of problems.conflicts) {
    if (!item.range) { actions.push({ type: 'conflict', mod: item.modId, result: 'skip', detail: '没有版本范围信息' }); failed++; continue; }
    const project = await findProject(item.modId);
    if (!project) { actions.push({ type: 'conflict', mod: item.modId, result: 'skip', detail: 'Modrinth 上没找到同名项目' }); failed++; continue; }
    const ver = await pickVersion(project.id, env.mc, env.loader, item.range);
    if (!ver) { actions.push({ type: 'conflict', mod: item.modId, result: 'skip', detail: '没有落在 ' + item.range + ' 的版本' }); failed++; continue; }
    try {
      const oldJar = findJarByModId(modsDir, item.modId);
      if (oldJar) { fs.rmSync(oldJar, { force: true }); }
      await modrinth.install({ projectId: project.id, versionId: ver.id, kind: 'mod', targetVersion: id, gameVersion: env.mc, loader: env.loader, skipDedupe: true });
      actions.push({ type: 'conflict', mod: item.modId, result: 'installed', detail: (ver.number || '') + '（满足 ' + item.range + '）', requestedBy: item.requestedBy });
      repaired++;
    } catch (err) { actions.push({ type: 'conflict', mod: item.modId, result: 'fail', detail: err.message.slice(0, 80) }); failed++; }
  }

  // 2.5) 原生库错误（lwjgl.dll 找不到 / UnsatisfiedLinkError）：清掉 natives 让启动器重新解压
  if (problems.native) {
    try {
      const baseDir = path.join(mcmeta.versionDirById(env.mc ? versionId : versionId), 'natives');
      const jarBase = mcmeta.resolveVersion(versionId).jarId || versionId;
      const target = path.join(mcmeta.versionDirById(jarBase), 'natives');
      for (const dir of [target, baseDir]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ } }
      util.ensureDir(target);
      actions.push({ type: 'native', result: 'fixed', detail: '已清空并准备重新解压原生库（' + path.basename(target) + '/natives）' });
      repaired++;
    } catch (err) { actions.push({ type: 'native', result: 'fail', detail: err.message.slice(0, 80) }); failed++; }
  }

  // 2.6) ZIP 损坏：禁用损坏模组 + 清理损坏库文件（下次启动自动重下）
  if (problems.corrupt) {
    try {
      const zipcheck = require('./zipcheck');
      const disabledMods = zipcheck.disableCorruptMods(modsDir);
      if (disabledMods.length) { actions.push({ type: 'corrupt', result: 'disabled', detail: '损坏模组：' + disabledMods.slice(0, 5).join('、') }); repaired += disabledMods.length; }
      let removedLibs = 0;
      try {
        const libRoot = path.join(path.dirname(mcmeta.versionDirById(id)), '..', 'libraries');
        const walk = (dir, depth) => {
          if (depth > 8 || removedLibs > 30) return;
          let items = [];
          try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
          for (const it of items) {
            const full = path.join(dir, it.name);
            if (it.isDirectory()) { walk(full, depth + 1); continue; }
            if (!/\.jar$/i.test(it.name)) continue;
            try { if (!zipcheck.isZipValid(full)) { fs.rmSync(full, { force: true }); removedLibs++; } } catch (_) { /* ignore */ }
          }
        };
        walk(libRoot, 0);
      } catch (_) { /* ignore */ }
      if (removedLibs) { actions.push({ type: 'corrupt', result: 'cleaned', detail: '损坏库文件 ' + removedLibs + ' 个（重启自动补全）' }); repaired += removedLibs; }
    } catch (_) { /* ignore */ }
  }

  // 3) 模块冲突/加载器不匹配：跑包校验
  let fix = null;
  try { fix = packfix.fixPack(id, { mode: 'log' }); } catch (_) { /* ignore */ }
  const disabled = (fix && fix.disabled) || [];
  if (disabled.length) actions.push({ type: 'loader', result: 'disabled', detail: disabled.slice(0, 6).join('、') });

  totalRepaired += repaired; totalFailed += failed; allActions.push(...actions);
  const crashNow = parseCrashReport(id);
  if (!crashNow.file || crashNow.file === lastCrashFile) break;
  lastCrashFile = crashNow.file;
  }
  log('aifix', `AI 修复完成：修复 ${totalRepaired} 项，失败 ${totalFailed} 项（共 ${round} 轮）`, totalRepaired ? 'ok' : 'warn');
  return { actions: allActions, problems: analyze(id), repaired: totalRepaired, failed: totalFailed, disabled: allActions.filter((a) => a.type === 'wrongVersion' || a.type === 'loader').flatMap((a) => (a.detail ? String(a.detail).split('、') : [])), env: packEnv(id), rounds: round };
}

module.exports = { analyze, repair, findProject, pickVersion };
