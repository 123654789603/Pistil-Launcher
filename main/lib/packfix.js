'use strict';
/* 整合包校验与修复：加载器不匹配 / 重复 / 缺前置 / 版本范围冲突（静态 + 日志双通道） */
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const mcmeta = require('./mcmeta');
const instances = require('./instances');
const { readFileFromZip, listEntries } = require('./zip');
const { log } = require('./bus');

const BUILTIN = new Set(['minecraft', 'forge', 'neoforge', 'fml', 'javafml', 'lowcodefml', 'mclanguage', 'java', 'fabricloader', 'fabric', 'quilt_loader', 'quilted_fabric_api']);

function packLoader(versionId) {
  try { return mcmeta.detectLoader(mcmeta.resolveVersion(versionId)) || 'vanilla'; } catch (_) { return 'vanilla'; }
}

/* ---------- 版本号与 Maven 范围 ---------- */
function verParts(v) {
  const clean = String(v || '').replace(/^[^0-9]*/, '');
  return clean.split(/[.\-+_]/).map((x) => {
    const m = String(x).match(/\d+/);
    return m ? Number(m[0]) : -1;
  }).filter((n) => n >= 0);
}
function cmpVer(a, b) {
  const A = verParts(a);
  const B = verParts(b);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] ?? 0;
    const y = B[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
/** 支持 "*"、"[a,b]"、"(,b]"、"[a,)"、多段逗号分隔 */
function inRange(range, actual) {
  const r = String(range || '').trim();
  if (!r || r === '*' || r === '+') return true;
  if (!actual) return false;
  // 多段范围可能是 "[1,2),[3,4)"，按 ")," 切分
  const segs = r.split(/\),\s*/).map((s) => s.trim()).filter(Boolean);
  for (const raw of segs) {
    let seg = raw;
    if (!/[\])]$/.test(seg)) seg += ']'; // 补全 "[1,2" 这种被切掉右括号的段
    const lowInc = seg[0] === '[';
    const highInc = seg[seg.length - 1] === ']';
    if (seg[0] !== '[' && seg[0] !== '(') continue;
    const body = seg.slice(1, seg.length - 1);
    const parts = body.split(',');
    const low = (parts[0] || '').trim();
    const high = (parts[1] || '').trim();
    let ok = true;
    if (low) { const c = cmpVer(actual, low); if (c < 0 || (c === 0 && !lowInc)) ok = false; }
    if (ok && high) { const c = cmpVer(actual, high); if (c > 0 || (c === 0 && !highInc)) ok = false; }
    if (ok) return true;
  }
  return false;
}

/* ---------- 读取 jar 元数据 ---------- */
function jarMeta(file) {
  const meta = { fabric: false, forge: false, id: '', version: '', deps: [], loaderVersion: '' };
  try {
    const lower = listEntries(file).map((e) => String(e).toLowerCase());
    meta.fabric = lower.includes('fabric.mod.json');
    meta.forge = lower.includes('meta-inf/mods.toml') || lower.includes('meta-inf/neoforge.mods.toml');
    if (meta.fabric) {
      const buf = readFileFromZip(file, 'fabric.mod.json');
      if (buf && buf.length) {
        const j = JSON.parse(buf.toString('utf8'));
        meta.id = String(j.id || '');
        meta.version = String(j.version || '');
        for (const [k, v] of Object.entries(j.depends || {})) {
          if (BUILTIN.has(k)) continue;
          meta.deps.push({ id: k, range: Array.isArray(v) ? '*' : String(v || '*'), mandatory: true });
        }
      }
    }
    if (meta.forge) {
      for (const name of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
        const buf = readFileFromZip(file, name);
        if (!buf || !buf.length) continue;
        const text = buf.toString('utf8');
        const lvm = text.match(/loaderVersion\s*=\s*["']([^"']+)["']/);
        if (lvm) meta.loaderVersion = lvm[1];
        const idm = text.match(/^\s*modId\s*=\s*["']([^"']+)["']/m);
        if (idm && !meta.id) meta.id = idm[1];
        const vm = text.match(/^\s*version\s*=\s*["']([^"']+)["']/m);
        if (vm && !meta.version) meta.version = vm[1];
        for (const block of text.split(/\[\[dependencies\./).slice(1)) {
          const depId = (block.match(/^\s*modId\s*=\s*["']([^"']+)["']/m) || [])[1];
          const mandatory = /mandatory\s*=\s*true/i.test(block);
          const range = (block.match(/versionRange\s*=\s*["']([^"']+)["']/m) || [])[1] || '*';
          if (!depId || !mandatory) continue; // 保留 minecraft/forge 等，供 AI 修复校验版本
          meta.deps.push({ id: depId, range, mandatory: true });
        }
        break;
      }
    }
  } catch (_) { /* ignore */ }
  return meta;
}

/** 从最近日志里解析 Forge 报告的问题 mod：缺前置 / 不支持的版本 */
function problemsFromLogs() {
  const out = new Map(); // 被要求禁用的 mod id -> 原因
  const dir = paths.dirs.logs();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).map((f) => path.join(dir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, 4);
  } catch (_) { return out; }
  for (const f of files) {
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch (_) { continue; }
    // 优先识别「Mixin 注入失败」的根因模组：一次崩溃里往往还连带十几个无辜模组报错，
    // 只禁用根因才能修好；把受害者也禁掉会让整合包越修越少。
    // 只有日志里真的出现过 Fatal 时才这么做 —— 正常启动的日志也会有 WARN 级 Mixin 失败。
    const fatalLoad = /Failed to complete lifecycle event|MixinTransformerError|failed during APPLY|InvalidMixinException|InjectionError/i.test(text);
    const mixinCulprits = new Set();
    if (fatalLoad) {
      const mixinRe = /Mixin apply for mod ([\w\-]+) failed/gi;
      let mm;
      while ((mm = mixinRe.exec(text))) mixinCulprits.add(mm[1]);
    }
    if (mixinCulprits.size) {
      for (const id of mixinCulprits) out.set(id, 'Mixin 注入失败（缺少前置或版本不匹配）');
      return out;
    }
    if (text.indexOf('Missing or unsupported mandatory dependencies') < 0 && text.indexOf('Unsupported installed optional dependencies') < 0 && text.indexOf('ModLoadingException') < 0) continue;
    const blocks = ['Missing or unsupported mandatory dependencies:', 'Unsupported installed optional dependencies:'];
    for (const mark of blocks) {
      const idx = text.indexOf(mark);
      if (idx < 0) continue;
      for (const line of text.slice(idx).split('\n').slice(0, 80)) {
        const m = line.match(/Mod ID:\s*'([^']+)',\s*Requested by:\s*'([^']+)'/);
        if (!m) break;
        out.set(m[2], `${mark.includes('optional') ? '版本不兼容' : '缺前置'}：${m[1]}`);
      }
    }
    // 模组自身抛的 ModLoadingException：only supports icarus 2.13.2 or below
    const em = text.match(/ModLoadingException:[^\n]*?'([a-z0-9_]+)'[^\n]*?([\d.]+)/i);
    if (em) out.set(em[1], '版本不兼容');
    if (out.size) break;
  }
  return out;
}

function fixPack(versionId, opts = {}) {
  const dir = instances.dirFor(versionId);
  const modsDir = path.join(dir, 'mods');
  const report = { loader: 'vanilla', wrongLoader: [], duplicates: [], missingDeps: [], versionConflicts: [], disabled: [] };
  if (!fs.existsSync(modsDir)) return report;
  const loader = packLoader(versionId);
  report.loader = loader;

  // 0) 隔离损坏 jar（下载损坏会让 Forge 直接崩在 UnionFileSystem / invalid CEN header）
  try {
    const zipcheck = require('./zipcheck');
    const broken = zipcheck.disableCorruptMods(modsDir);
    if (broken.length) { report.quarantined = broken; log('packfix', '隔离损坏模组 ' + broken.length + ' 个：' + broken.slice(0, 6).join(', '), 'warn'); }
  } catch (_) { /* ignore */ }

  const jars = () => {
    try { return fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)); } catch (_) { return []; }
  };
  const cache = new Map();
  const meta = (file) => {
    if (!cache.has(file)) cache.set(file, jarMeta(path.join(modsDir, file)));
    return cache.get(file);
  };
  const disable = (file, bucket, reason) => {
    try {
      fs.renameSync(path.join(modsDir, file), path.join(modsDir, file + '.disabled'));
      report[bucket].push(reason ? `${file}（${reason}）` : file);
      log('packfix', `禁用 ${file}${reason ? '（' + reason + '）' : ''}`, 'warn');
      return true;
    } catch (_) { return false; }
  };

  // 1) 加载器不匹配
  for (const j of jars()) {
    const m = meta(j);
    const mismatch = (loader === 'forge' || loader === 'neoforge') ? (m.fabric && !m.forge)
      : (loader === 'fabric' || loader === 'quilt') ? (m.forge && !m.fabric) : false;
    if (mismatch) disable(j, 'wrongLoader', '加载器不匹配');
  }

  // 1.5) MC/Forge 版本不匹配（例如把 1.21 的模组装进 1.20.1 整合包）
  try {
    const vjson = (() => { try { return mcmeta.resolveVersion(versionId); } catch (_) { return {}; } })();
    const idText = String((vjson && vjson.id) || versionId || '') + ' ' + String((vjson && (vjson.inheritsFrom || vjson.jar || '')) || '');
    const fm = idText.match(/forge-(\d+)\./i);
    const targetMajor = fm ? Number(fm[1]) : 0;
    if (targetMajor) {
      for (const j of jars()) {
        const m = meta(j);
        if (!m.forge || !m.loaderVersion) continue;
        const low = Number((String(m.loaderVersion).match(/\d+/) || [0])[0]);
        if (low && low > targetMajor) {
          disable(j, 'wrongLoader', '版本不匹配（需要 Forge ' + low + '+，包是 Forge ' + targetMajor + '）');
        }
      }
    }
  } catch (_) { /* ignore */ }

  // 2) 同一 mod id 只留最新
  const byId = new Map();
  for (const j of jars()) {
    const m = meta(j);
    if (!m.id) continue;
    if (!byId.has(m.id)) byId.set(m.id, []);
    byId.get(m.id).push(j);
  }
  for (const [mid, files] of byId) {
    if (files.length < 2) continue;
    files.sort((a, b) => {
      const c = cmpVer(meta(b).version, meta(a).version);
      if (c) return c;
      return fs.statSync(path.join(modsDir, b)).size - fs.statSync(path.join(modsDir, a)).size;
    });
    for (const extra of files.slice(1)) {
      // 只改名禁用，绝不删除（误判时还能恢复）
      if (disable(extra, 'duplicates', '重复版本')) { try { log('packfix', `禁用重复模组 ${extra}（保留 ${files[0]}）`, 'warn'); } catch (_) { /* ignore */ } }
    }
  }

  // 2.5) 恢复被误禁的必需前置：启用模组的 mandatory 依赖如果只在 .disabled 里，自动恢复
  try {
    const enabledFiles = () => { try { return fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)); } catch (_) { return []; } };
    const disabledFiles = () => { try { return fs.readdirSync(modsDir).filter((n) => /\.jar\.disabled$/i.test(n)); } catch (_) { return []; } };
    const enabledIds = new Map();
    for (const j of enabledFiles()) { const m = meta(j); if (m.id) enabledIds.set(m.id, j); }
    const need = new Set();
    for (const j of enabledFiles()) for (const d of meta(j).deps || []) { if (d.mandatory && d.id && !enabledIds.has(d.id)) need.add(d.id); }
    // Forge 包里不要把 Fabric API / Connector 当成必需前置恢复：它们会把 Forge 包直接注入崩掉
    const FORGE_FABRIC_BLOCK = new Set([
      'fabric_api', 'fabric-api', 'fabric_rendering_fluids_v1', 'fabric_resource_loader_v0',
      'fabric_language_kotlin', 'fabric_language_kotlin', 'connector', 'connectorextras', 'qsl'
    ]);
    for (const file of disabledFiles()) {
      const m = meta(file);
      if (!m.id || !need.has(m.id)) continue;
      if (loader === 'forge' && FORGE_FABRIC_BLOCK.has(String(m.id).toLowerCase())) {
        try { log('packfix', '跳过恢复 Fabric/Connector 前置 ' + file + '（Forge 包不兼容）', 'warn'); } catch (_) { }
        continue;
      }
      try {
        fs.renameSync(path.join(modsDir, file), path.join(modsDir, file.replace(/\.disabled$/i, '')));
        report.duplicates = report.duplicates.filter((x) => !String(x).startsWith(file));
        report.disabled = report.disabled.filter((x) => !String(x).startsWith(file));
        log('packfix', `恢复必需前置 ${file}`, 'info');
      } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }

  // 2.6) 日志里点名加载失败的 jar（JarJar 嵌套损坏 / ProviderNotFound）直接隔离
  try {
    const dirLogs = paths.dirs.logs();
    const logs = fs.readdirSync(dirLogs).filter((f) => f.endsWith('.log')).map((f) => path.join(dirLogs, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs).slice(0, 2);
    const named = new Set();
    for (const lf of logs) {
      let text = '';
      try { text = fs.readFileSync(lf, 'utf8'); } catch (_) { continue; }
      const re = /Failed to load mod file ([^\s|]+?\.jar)/g;
      let m;
      while ((m = re.exec(text))) {
        const name = String(m[1]).replace(/^.*[\\/]/, '');
        if (fs.existsSync(path.join(modsDir, name))) named.add(name);
      }
    }
    for (const name of named) {
      try {
        const brokenDir = path.join(path.dirname(modsDir), '.obsidian-broken');
        fs.mkdirSync(brokenDir, { recursive: true });
        fs.renameSync(path.join(modsDir, name), path.join(brokenDir, name));
        report.disabled.push(name + '（加载失败，已隔离）');
        log('packfix', '隔离加载失败的模组 ' + name, 'warn');
      } catch (_) { /* ignore */ }
    }
  } catch (_) { /* ignore */ }

  // 3) 静态校验（mode:'log' 时跳过，避免把模组误判成缺前置）
  for (let round = 0; round < (opts.mode === 'log' ? 0 : 6); round++) {
    const providers = new Map();
    for (const j of jars()) {
      const m = meta(j);
      if (m.id) providers.set(m.id, { version: m.version, file: j });
    }
    let changed = 0;
    for (const j of jars()) {
      const m = meta(j);
      if (!m.id) continue;
      const bad = [];
      for (const d of m.deps) {
        if (BUILTIN.has(d.id)) continue; // minecraft/forge 等由启动器提供，不算缺失
        const p = providers.get(d.id);
        if (!p) { bad.push(`缺前置 ${d.id}`); continue; }
        if (/\$\{/.test(String(p.version || ''))) continue; // 版本号未解析（Maven 占位符），不做可靠判断
        if (d.range && d.range !== '*' && !/\$\{/.test(d.range) && !inRange(d.range, p.version)) bad.push(`前置 ${d.id} 版本 ${p.version} 不在 ${d.range}`);
      }
      if (!bad.length) continue;
      const bucket = bad.some((x) => x.includes('缺前置')) ? 'missingDeps' : 'versionConflicts';
      if (disable(j, bucket, bad.slice(0, 2).join('；'))) changed++;
    }
    if (!changed) break;
  }

  // 4) 日志通道：Forge 明确报过问题的 mod（含模组自身抛的版本限制）
  const logProblems = problemsFromLogs();
  if (logProblems.size) {
    for (const j of jars()) {
      const m = meta(j);
      if (!m.id || !logProblems.has(m.id)) continue;
      disable(j, 'missingDeps', logProblems.get(m.id));
    }
  }

  report.disabled = [...new Set([...report.wrongLoader, ...report.missingDeps, ...report.versionConflicts])];
  log('packfix', `校验完成：${loader}，禁用 ${report.disabled.length} 个（缺前置 ${report.missingDeps.length} / 版本冲突 ${report.versionConflicts.length}），去重 ${report.duplicates.length} 个`, 'ok');
  return report;
}

/** 自动下载缺失的强制前置（Modrinth，1.20.1 + forge）。返回安装列表。 */
async function autoInstallDeps(versionId) {
  const net = require('./net');
  const dir = instances.dirFor(versionId);
  const modsDir = path.join(dir, 'mods');
  const installed = [];
  if (!fs.existsSync(modsDir)) return installed;
  let jarsNow = () => { try { return fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)); } catch (_) { return []; } };
  const provide = new Set();
  for (const j of jarsNow()) { const m = jarMeta(path.join(modsDir, j)); if (m.id) provide.add(m.id); }
  const missing = new Set();
  for (const j of jarsNow()) {
    const m = jarMeta(path.join(modsDir, j));
    for (const d of m.deps || []) { if (d.mandatory && d.id && !BUILTIN.has(d.id) && !provide.has(d.id)) missing.add(d.id); }
  }
  // 语言提供器（如 KotlinForForge）：mods.toml 里声明特殊 modLoader 时自动补
  try {
    const needKotlin = jarsNow().some((j) => {
      try {
        const m = jarMeta(path.join(modsDir, j));
        return false;
      } catch (_) { return false; }
    });
    // 直接扫描 jar 的 mods.toml 文本找 kotlinforforge 引用
    const hasKotlinRef = jarsNow().some((j) => {
      try {
        for (const name of ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml']) {
          const buf = readFileFromZip(path.join(modsDir, j), name);
          if (buf && /kotlinforforge/i.test(buf.toString('utf8'))) return true;
        }
      } catch (_) { }
      return false;
    });
    if (hasKotlinRef && !provide.has('kotlinforforge')) missing.add('kotlinforforge');
  } catch (_) { }

  const target = [...missing].slice(0, 8);
  // 常用语言提供器/前置内置缓存：网络不稳定时直接本地复制，避免下载超时后又删掉
  const LOCAL_PROVIDERS = {
    kotlinforforge: 'kotlinforforge-4.12.0-all.jar',
    mafglib: 'MaFgLib-0.1.14-mc1.20.1.jar',
    itemphysic: 'ItemPhysic_FORGE_v1.8.17_mc1.20.1.jar'
  };
  for (const modId of target) {
    const localName = LOCAL_PROVIDERS[modId];
    if (!localName) continue;
    const src = path.join(__dirname, '..', '..', 'assets', 'fixmods', localName);
    const dest = path.join(modsDir, localName);
    try {
      if (fs.existsSync(src)) {
        let need = !fs.existsSync(dest);
        if (!need) {
          try { need = fs.statSync(dest).size < fs.statSync(src).size * 0.95; } catch (_) { need = true; }
        }
        if (need) {
          fs.copyFileSync(src, dest);
          installed.push(localName);
          log('packfix', '本地安装前置 ' + modId + ' → ' + localName, 'ok');
        }
      }
    } catch (_) { }
  }
  for (const modId of target) {
    if (LOCAL_PROVIDERS[modId]) continue;
    try {
      const facets = encodeURIComponent(JSON.stringify([['project_type:mod'], ['versions:1.20.1'], ['categories:forge']]));
      const SPECIAL_SLUG = { kotlinforforge: 'kotlin-for-forge' };
      const q = String(modId).replace(/[_\-]+/g, ' ').trim();
      if (SPECIAL_SLUG[modId]) {
        const slug = SPECIAL_SLUG[modId];
        const versions2 = await net.getJson('https://api.modrinth.com/v2/project/' + slug + '/version?loaders=' + encodeURIComponent('["forge"]') + '&game_versions=' + encodeURIComponent('["1.20.1"]'), { timeout: 12000, retries: 0 });
        const v2 = Array.isArray(versions2) && versions2[0];
        const f2 = v2 && ((v2.files || []).find((x) => x.primary) || (v2.files || [])[0]);
        if (f2 && f2.url) {
          const dest2 = path.join(modsDir, String(f2.filename || (modId + '.jar')));
          const got = await net.fetchBuffer(f2.url, { timeout: 180000 });
          if (got && got.buf && got.buf.length > 5000) { fs.writeFileSync(dest2, got.buf); installed.push(f2.filename); log('packfix', '自动安装语言提供器 ' + modId + ' → ' + f2.filename, 'ok'); }
        }
        continue;
      }
      const search = await net.getJson('https://api.modrinth.com/v2/search?query=' + encodeURIComponent(q) + '&facets=' + facets + '&limit=8', { timeout: 12000, retries: 0 });
      const hits = (search && search.hits) || [];
      const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      const want = norm(modId);
      const hit = hits.find((h) => norm(h.slug) === want || norm(h.slug).includes(want) || norm(h.title).includes(want)) || hits[0];
      if (!hit || !hit.slug) { log('packfix', '找不到前置 ' + modId + ' 的 Modrinth 项目', 'warn'); continue; }
      const versions = await net.getJson('https://api.modrinth.com/v2/project/' + encodeURIComponent(hit.slug) + '/version?loaders=' + encodeURIComponent('["forge"]') + '&game_versions=' + encodeURIComponent('["1.20.1"]'), { timeout: 12000, retries: 0 });
      const v = Array.isArray(versions) && versions[0];
      const f = v && ((v.files || []).find((x) => x.primary) || (v.files || [])[0]);
      if (!f || !f.url) { log('packfix', '前置 ' + modId + ' 没有 1.20.1 Forge 文件', 'warn'); continue; }
      const filename = String(f.filename || ('dep-' + modId + '.jar')).replace(/[\\/:*?"<>|]/g, '_');
      const dest = path.join(modsDir, filename);
      if (fs.existsSync(dest)) continue;
      const { buf } = await net.fetchBuffer(f.url, { timeout: 120000 });
      if (!buf || buf.length < 5000) { log('packfix', '前置 ' + modId + ' 下载失败', 'warn'); continue; }
      fs.writeFileSync(dest, buf);
      installed.push(filename);
      log('packfix', '自动安装前置 ' + modId + ' → ' + filename + '（' + Math.round(buf.length / 1048576) + 'MB）', 'ok');
    } catch (e) {
      try { log('packfix', '自动安装前置 ' + modId + ' 失败：' + e.message, 'warn'); } catch (_) { }
    }
  }
  return installed;
}

/* ================= 启动崩溃自动定位与自动修复 =================
 * 场景：整合包里塞了依赖缺失的模组（例如装了 EpicFight×铁魔法的桥接模组却没装 EpicFight），
 * 它会在 CONSTRUCT 阶段抛 Mixin 注入失败，并把同一批类的其它模组一起带崩（一次报十几个错，
 * 用户看到的就是"崩溃报告里一堆模组，不知道删哪个"）。
 * 处理：从崩溃日志里只挑出「根因模组」——第一优先是 Mixin apply 失败的那个模组，
 * 没有 Mixin 失败时才退回到 Failed to create mod instance 点名的模组。
 * 只改名禁用（.jar → .jar.disabled），随时可恢复，绝不删除。
 */

// 这些是众多模组共用的前置/库：禁用它们会让整个包更糟，宁可不动（交给补前置流程）
const PROTECTED_IDS = new Set([
  'forge', 'minecraft', 'fml', 'javafml', 'lowcodefml', 'mclanguage', 'neoforge',
  'geckolib', 'curios', 'architectury', 'architectury_api', 'patchouli', 'cloth_config', 'cloth-config',
  'kotlinforforge', 'azurelib', 'mafglib', 'itemphysic', 'itemphysiclite', 'l2library', 'lionfishapi', 'irons_lib', 'magiclib',
  'more_rpg_library', 'player_animation_lib', 'player-animation-lib', 'spell_engine', 'spell_power',
  'puzzleslib', 'puzzles_lib', 'kiwi', 'caelus', 'structure_pool_api', 'structure-pool-api',
  'connector', 'connectorextras', 'fabric_api', 'fabric-api', 'fluffy_fur', 'attribute_fix', 'attributefix',
  'pehkui', 'puffish_skills', 'puffish_attributes', 'farmersdelight', 'farmers_delight'
]);

/** modId → mods 目录里的 jar 文件名 */
function modJarIndex(versionId) {
  const modsDir = path.join(instances.dirFor(versionId), 'mods');
  const map = new Map();
  let names = [];
  try { names = fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)); } catch (_) { return map; }
  for (const n of names) {
    try {
      const m = jarMeta(path.join(modsDir, n));
      if (m.id && !map.has(m.id)) map.set(m.id, n);
    } catch (_) { /* ignore */ }
  }
  return map;
}

/** 读取本次启动日志：优先启动器记录的日志，回退到游戏 latest.log */
function startupLogText(versionId, logFile) {
  const candidates = [];
  if (logFile) candidates.push(logFile);
  try {
    const dir = instances.dirFor(versionId);
    candidates.push(path.join(dir, 'logs', 'latest.log'));
    const crashDir = path.join(dir, 'crash-reports');
    const crash = fs.readdirSync(crashDir).filter((f) => /\.txt$/i.test(f))
      .map((f) => path.join(crashDir, f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (crash) candidates.push(crash);
  } catch (_) { /* ignore */ }
  for (const f of candidates) {
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.size < 64) continue;
      // 超大日志只读尾部，避免一次性吃掉几百 MB
      if (st.size > 24 * 1024 * 1024) {
        const fd = fs.openSync(f, 'r');
        const len = 24 * 1024 * 1024;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, st.size - len);
        fs.closeSync(fd);
        return buf.toString('utf8');
      }
      return fs.readFileSync(f, 'utf8');
    } catch (_) { /* ignore */ }
  }
  return '';
}

/** 只做分析，不改文件。返回 { kind, culprits:[{id}] , reasons:[] } */
function analyzeStartupFailure(versionId, logFile) {
  const text = startupLogText(versionId, logFile);
  if (!text) return { kind: 'none', culprits: [], reasons: [] };

  const found = new Map(); // modId -> reason
  // 只有真的 Fatal（生命周期事件失败 / Mixin 转换抛异常）时，Mixin 失败才是根因；
  // 正常启动的日志里也会出现一些 WARN 级别的 "Mixin apply for mod x failed"，不能据此禁模组。
  const fatalLoad = /Failed to complete lifecycle event|MixinTransformerError|failed during APPLY|InvalidMixinException|InjectionError/i.test(text);
  if (fatalLoad) {
    // 1) 根因：Mixin 注入失败。两个模组共用注入目标时，失败会连累一串模组一起崩，
    //    所以只认「Mixin apply for mod X failed」里的 X。
    const mixinPatterns = [
      /Mixin apply for mod ([\w\-]+) failed/gi,
      /Mixin apply failed[^\n]*?from mod ([\w\-]+)/gi,
      /InvalidMixinException[^\n]*?from mod ([\w\-]+)/gi
    ];
    for (const re of mixinPatterns) {
      let m;
      while ((m = re.exec(text))) {
        const id = String(m[1] || '').trim();
        if (id) found.set(id, 'Mixin 注入失败（缺少前置或版本不匹配）');
      }
    }
    if (found.size) return { kind: 'mixin', culprits: [...found.keys()], reasons: [...found.values()] };
  }

  // 2) 没有 Mixin 失败：取 CONSTRUCT 阶段直接创建失败的模组
  const constructPatterns = [
    /Failed to create mod instance\. ModID:\s*([\w\-]+)/g,
    /Failed to register automatic subscribers\. ModID:\s*([\w\-]+)/g,
    /Failed to load mod file[^\n]*?'([\w\-]+)'/g
  ];
  for (const re of constructPatterns) {
    let m;
    while ((m = re.exec(text))) {
      const id = String(m[1] || '').trim();
      if (id && !found.has(id)) found.set(id, '构造阶段加载失败（缺少前置或版本不匹配）');
    }
  }
  if (found.size) return { kind: 'construct', culprits: [...found.keys()], reasons: [...found.values()] };
  return { kind: 'none', culprits: [], reasons: [] };
}

/**
 * 崩溃后自动禁用根因模组（只改名，不删除）。
 * 返回 { disabled:[文件名], skipped:[id], kind, reasons }
 */
function autoRepairStartup(versionId, logFile) {
  const analysis = analyzeStartupFailure(versionId, logFile);
  const out = { disabled: [], skipped: [], kind: analysis.kind, reasons: [], analysis };
  if (!analysis.culprits.length) return out;
  const index = modJarIndex(versionId);
  const modsDir = path.join(instances.dirFor(versionId), 'mods');
  for (const id of analysis.culprits) {
    if (PROTECTED_IDS.has(String(id).toLowerCase())) { out.skipped.push(id + '（公共前置，不自动禁用）'); continue; }
    const file = index.get(id);
    if (!file) { out.skipped.push(id + '（找不到对应 jar）'); continue; }
    try {
      fs.renameSync(path.join(modsDir, file), path.join(modsDir, file + '.disabled'));
      out.disabled.push(file);
      out.reasons.push(analysis.reasons[0] || '启动失败');
      log('packfix', `自动禁用导致启动崩溃的模组 ${file}（${id}）`, 'warn');
    } catch (e) {
      out.skipped.push(id + '（禁用失败：' + e.message + '）');
    }
  }
  return out;
}

/**
 * 运行时崩溃（进世界/联机瞬间）定位。只认「崩溃当段」的栈，绝不扫描整份日志里
 * 别的模组打印的无关异常栈（那样会误伤）。返回最多 1 个肇事模组：
 *   ① 若崩溃是「Duplicate recipe ignored with ID <命名空间>:…」，命名空间即肇事模组；
 *   ② 否则取崩溃栈里第一个来自整合包 mods 目录的 jar。
 */
function analyzeRuntimeFailure(versionId, logFile) {
  const empty = { kind: 'none', culprits: [], reasons: [] };
  const modsDir = path.join(instances.dirFor(versionId), 'mods');
  let names = [];
  try { names = fs.readdirSync(modsDir).filter((n) => /\.jar$/i.test(n)); } catch (_) { return empty; }
  const byFile = new Map();
  for (const n of names) {
    try { const m = jarMeta(path.join(modsDir, n)); if (m.id) byFile.set(n.toLowerCase(), m.id); } catch (_) { /* ignore */ }
  }
  const markers = ['Encountered an unexpected exception', 'Exception in server tick loop', 'Minecraft Crash Report', 'Description:'];
  const pick = (fullText) => {
    if (!fullText) return '';
    let idx = -1;
    for (const mk of markers) idx = Math.max(idx, fullText.lastIndexOf(mk));
    return idx >= 0 ? fullText.slice(idx, idx + 60000) : '';
  };

  let section = pick(startupLogText(versionId, logFile));
  // 启动器日志里没找到崩溃段时，退回读最新的崩溃报告
  if (!section) {
    try {
      const crashDir = path.join(instances.dirFor(versionId), 'crash-reports');
      const newest = fs.readdirSync(crashDir).filter((f) => /\.txt$/i.test(f))
        .map((f) => path.join(crashDir, f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (newest) section = pick(fs.readFileSync(newest, 'utf8'));
    } catch (_) { /* ignore */ }
  }
  if (!section) return empty;

  // ① 配方 ID 冲突：命名空间就是肇事模组（比 jar 文件名更可靠）
  const dup = section.match(/Duplicate recipe ignored with ID ([\w\-]+):/);
  if (dup) return { kind: 'runtime', culprits: [dup[1]], reasons: ['运行时崩溃（配方 ID 冲突，模组自身 bug）'] };
  // ② 崩溃栈里第一个属于整合包的 jar
  const hit = section.match(/~\[([^[\]%|]+?\.jar)(?:%[\w]+)?!/);
  if (hit) {
    const file = String(hit[1]).replace(/^.*[\\/]/, '').toLowerCase();
    const id = byFile.get(file);
    if (id) return { kind: 'runtime', culprits: [id], reasons: ['运行时崩溃（模组在世界加载事件里抛异常）'] };
  }
  return empty;
}

/** 运行时崩溃自动修复：禁用肇事模组（只改名，不删除；一次最多 1 个，避免误伤） */
function autoRepairRuntime(versionId, logFile) {
  const analysis = analyzeRuntimeFailure(versionId, logFile);
  const out = { disabled: [], skipped: [], kind: analysis.kind, reasons: [], analysis };
  if (!analysis.culprits.length) return out;
  const index = modJarIndex(versionId);
  const modsDir = path.join(instances.dirFor(versionId), 'mods');
  for (const id of analysis.culprits.slice(0, 1)) {
    if (PROTECTED_IDS.has(String(id).toLowerCase())) { out.skipped.push(id + '（公共前置，不自动禁用）'); continue; }
    const file = index.get(id);
    if (!file) { out.skipped.push(id + '（找不到对应 jar）'); continue; }
    try {
      fs.renameSync(path.join(modsDir, file), path.join(modsDir, file + '.disabled'));
      out.disabled.push(file);
      out.reasons.push(analysis.reasons[0] || '运行时崩溃');
      log('packfix', `自动禁用导致运行时崩溃的模组 ${file}（${id}）`, 'warn');
    } catch (e) {
      out.skipped.push(id + '（禁用失败：' + e.message + '）');
    }
  }
  return out;
}

module.exports = {
  fixPack, autoInstallDeps, packLoader, inRange, cmpVer, jarMeta,
  analyzeStartupFailure, autoRepairStartup, analyzeRuntimeFailure, autoRepairRuntime, PROTECTED_IDS
};
