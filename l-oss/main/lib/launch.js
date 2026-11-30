'use strict';
/* 游戏启动：参数构建 / 文件校验 / 进程托管 / 日志与局域网端口嗅探 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const net = require('./net');
const util = require('./util');
const mcmeta = require('./mcmeta');
const java = require('./java');
const store = require('./store');
const paths = require('./paths');
const { send, log } = require('./bus');
const { createTask } = require('./tasks');

let current = null; // { child, versionId, startedAt, logFile }
let prepareAbort = null; // 启动准备阶段（补资源/下载）的取消控制器
const autoFixGuard = new Map(); // 版本 → 本次会话自动修复次数，避免重启死循环
const listeners = new Set();

function emitState(state) {
  send('launch:state', state);
  for (const fn of listeners) { try { fn(state); } catch (_) { /* ignore */ } }
}

function onState(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function isIsolated(versionId, resolved, cfgOverride) {
  const cfg = cfgOverride || store.get();
  if (!cfg.launch.isolation) return false;
  if (resolved && resolved.chainIds && resolved.chainIds.length > 1) return true;
  const vdir = mcmeta.versionDirById(versionId);
  return ['mods', 'saves', 'config', 'shaderpacks'].some((d) => fs.existsSync(path.join(vdir, d)));
}

function resolveGameDir(versionId, resolved, cfgOverride) {
  const cfg = cfgOverride || store.get();
  if (!isIsolated(versionId, resolved, cfg)) return paths.minecraftDir(cfg);
  const dir = path.join(paths.minecraftDir(cfg), 'versions', versionId);
  for (const sub of ['mods', 'saves', 'resourcepacks', 'shaderpacks', 'config', 'logs', 'screenshots']) {
    util.ensureDir(path.join(dir, sub));
  }
  return dir;
}

/* ---------------- 参数与类路径 ---------------- */

function parseMcVersion(id) {
  const m = String(id).match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] || 0) } : { major: 1, minor: 20, patch: 0 };
}

async function ensureRuntimeFiles(resolved, gameDir, task, signal) {
  const source = store.get().download.source;
  const cfg = store.get();
  const root = paths.minecraftDir(cfg);
  const libRoot = path.join(root, 'libraries');
  const { libs, natives } = mcmeta.planLibraries(resolved);
  const missing = [];

  for (const lib of libs) {
    const f = path.join(libRoot, lib.path);
    if (!fs.existsSync(f) || fs.statSync(f).size === 0) missing.push({ file: f, url: lib.url, sha1: lib.sha1, size: lib.size });
  }
  for (const nat of natives) {
    const f = path.join(libRoot, nat.path);
    if (!fs.existsSync(f)) missing.push({ file: f, url: nat.url, sha1: nat.sha1, size: nat.size });
  }
  if (resolved.clientJar && !fs.existsSync(resolved.clientJar)) {
    const meta = store.get();
    try {
      const baseJson = mcmeta.readVersionJson(resolved.jarId);
      if (baseJson.downloads && baseJson.downloads.client) {
        missing.push({ file: resolved.clientJar, url: baseJson.downloads.client.url, sha1: baseJson.downloads.client.sha1, size: baseJson.downloads.client.size });
      }
    } catch (_) { /* ignore */ }
  }
  // 资源索引与对象抽查（迁移/复制来的版本可能缺少资源，自动补齐）
  const assetIndexId = (resolved.assetIndex && resolved.assetIndex.id) || resolved.assets || 'legacy';
  const idxFile = path.join(root, 'assets', 'indexes', assetIndexId + '.json');
  if (!cfg.download.skipAssets && !fs.existsSync(idxFile)) {
    log('launch', '缺少游戏资源索引，正在自动补齐（首次可能需要几分钟）', 'warn');
    emitState({ phase: 'downloading', detail: '补齐游戏资源…' });
    try { await mcmeta.installVersion(resolved.jarId, { signal }); } catch (err) {
      throw new Error(`游戏资源不完整，自动补齐失败：${err.message}`);
    }
    if (!fs.existsSync(idxFile)) {
      throw new Error('游戏资源不完整，请在「下载 → 游戏本体」重新安装该版本');
    }
  }

  if (missing.length) {
    task.update({ percent: 5, detail: `补全 ${missing.length} 个缺失文件…` });
    await net.downloadMany(missing, {
      concurrency: Math.max(8, Number(cfg.download.concurrency) || 16),
      source,
      label: '补全文件',
      signal,
      onProgress: (p) => task.update({ percent: 5 + p.percent * 0.7, detail: `${p.files}/${p.totalFiles} · ${util.formatBytes(p.speed)}/s` })
    });
  }

  // natives 解压（空目录时）
  const nativesDir = util.ensureDir(path.join(mcmeta.versionDirById(resolved.jarId), 'natives'));
  const nativeCount = fs.readdirSync(nativesDir).filter((f) => /\.(dll|so|dylib)$/i.test(f)).length;
  if (nativeCount === 0) {
    const { unzip } = require('./zip');
    const isNativeFile = (name) => {
      if (name.endsWith('/') || name.includes('META-INF')) return false;
      if (!/\.(dll|so|dylib)$/i.test(name)) return false;
      if (/\/(arm64|aarch64|i386|x86)\//i.test(name)) return false;
      return true;
    };
    for (const nat of natives) {
      const jar = path.join(libRoot, nat.path);
      if (!fs.existsSync(jar)) continue;
      try { await unzip(jar, nativesDir, { filter: isNativeFile, flatten: true }); } catch (_) { /* ignore */ }
    }
  }
  // 新版版本 JSON 会把 jna/lwjgl/netty 的临时目录指到 natives 子目录，先建好
  for (const sub of ['jna', 'lwjgl', 'netty', 'java']) {
    try { util.ensureDir(path.join(nativesDir, sub)); } catch (_) { /* ignore */ }
  }
  return { nativesDir };
}

function substitute(template, vars) {
  return String(template).replace(/\$\{([^}]+)\}/g, (m, key) => (vars[key] !== undefined ? vars[key] : m));
}

function buildArgs(resolved, ctx) {
  const cfg = ctx.cfg || store.get();
  const { runtime, gameDir, nativesDir, classpath, account, versionId, server } = ctx;
  const mcVersion = parseMcVersion(versionId.replace(/^.*?(\d+\.\d+(\.\d+)?).*$/, '$1') || versionId);
  const features = {
    is_demo_user: false,
    has_custom_resolution: !cfg.launch.fullscreen,
    has_quick_plays_support: true,
    is_quick_play_multiplayer: !!server,
    is_quick_play_singleplayer: false,
    is_quick_play_realms: false
  };
  const uuid = String(account.uuid || store.normalizeUuid(account.name)).replace(/-/g, '');
  const [srvHost, srvPortRaw] = server ? String(server).split(':') : [];
  const srvPort = Number(srvPortRaw) || 25565;
  const vars = {
    auth_player_name: account.name || 'Steve',
    version_name: versionId,
    game_directory: gameDir,
    assets_root: path.join(paths.minecraftDir(cfg), 'assets'),
    game_assets: path.join(paths.minecraftDir(cfg), 'assets', 'virtual', 'legacy'),
    assets_index_name: (resolved.assetIndex && resolved.assetIndex.id) || resolved.assets || 'legacy',
    auth_uuid: uuid,
    auth_access_token: account.accessToken || '0',
    auth_session: account.accessToken || '0',
    clientid: account.clientId || 'obsidian-launcher',
    auth_xuid: account.xuid || '0',
    user_type: account.userType || (account.type === 'offline' ? 'legacy' : 'msa'),
    version_type: resolved.type || 'release',
    user_properties: '{}',
    natives_directory: nativesDir,
    launcher_name: 'ObsidianLauncher',
    launcher_version: '1.0.0',
    classpath,
    classpath_separator: process.platform === 'win32' ? ';' : ':',
    library_directory: path.join(paths.minecraftDir(cfg), 'libraries'),
    // 1.20+ 的快速加入参数由版本 JSON 的 arguments 提供，这里填变量值
    quickPlayMultiplayer: server ? `${srvHost}:${srvPort}` : '',
    quickPlayPath: path.join(gameDir, 'logs', 'quickplay.log'),
    quickPlaySingleplayer: '',
    quickPlayRealms: '',
    // 分辨率占位符（版本 JSON 的 arguments 里会用到）
    resolution_width: String(cfg.launch.width || 1280),
    resolution_height: String(cfg.launch.height || 720)
  };

  const jvmArgs = [];
  // JVM 参数（来自版本 JSON，含规则过滤）
  for (const item of resolved.arguments.jvm || []) {
    if (typeof item === 'string') { jvmArgs.push(substitute(item, vars)); continue; }
    if (item && item.value !== undefined && mcmeta.ruleAllows(item.rules, features)) {
      const values = Array.isArray(item.value) ? item.value : [item.value];
      for (const v of values) jvmArgs.push(substitute(v, vars));
    }
  }
  // 如果没有 ${classpath} 参数（老版本），手动补
  const hasClasspathArg = jvmArgs.some((a) => a === classpath || a.includes(classpath.slice(0, 20)));
  if (!hasClasspathArg) jvmArgs.push('-cp', classpath);
  // Forge/NeoForge 的 -DignoreList 需要包含客户端 jar 名，
  // 否则它会被当成自动模块加载，和 Forge 的 minecraft 模块冲突（module ResolutionException）
  const clientJarName = resolved.clientJar ? path.basename(resolved.clientJar) : '';
  if (clientJarName) {
    const idx = jvmArgs.findIndex((a) => typeof a === 'string' && a.startsWith('-DignoreList='));
    if (idx >= 0) {
      const value = jvmArgs[idx].slice('-DignoreList='.length);
      if (!value.split(',').includes(clientJarName)) jvmArgs[idx] = jvmArgs[idx] + ',' + clientJarName;
    } else if ((resolved.mainClass || '').includes('bootstraplauncher')) {
      jvmArgs.push('-DignoreList=' + clientJarName);
    }
  }
  // java.library.path 必须指向我们实际解压 DLL 的目录（新版 JSON 会写 ${natives_directory}/java，那里没有 DLL）
  const libPathIdx = jvmArgs.findIndex((a) => typeof a === 'string' && /^-Djava\.library\.path=/.test(a));
  if (libPathIdx >= 0) {
    const raw = jvmArgs[libPathIdx].slice('-Djava.library.path='.length).trim();
    let exists = false;
    try { exists = !!raw && fs.existsSync(raw) && fs.readdirSync(raw).some((f) => /\.(dll|so|dylib)$/i.test(f)); } catch (_) { exists = false; }
    if (!exists) jvmArgs[libPathIdx] = '-Djava.library.path=' + nativesDir;
  } else {
    jvmArgs.push('-Djava.library.path=' + nativesDir);
  }
  // 其它 natives 子目录（jna/lwjgl/netty）若父目录是我们解压的 natives 目录，保持可用
  for (let i = 0; i < jvmArgs.length; i++) {
    if (typeof jvmArgs[i] !== 'string') continue;
    if (/^-D(jna\.tmpdir|org\.lwjgl\.system\.SharedLibraryExtractPath|io\.netty\.native\.workdir)=/.test(jvmArgs[i])) {
      const m = jvmArgs[i].match(/^-(D[^=]+)=(.*)$/);
      if (m && m[2]) { try { util.ensureDir(m[2]); } catch (_) { /* ignore */ } }
    }
  }
  if (!jvmArgs.some((a) => a.startsWith('-Dfile.encoding'))) jvmArgs.push('-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8');
  jvmArgs.push(`-Xmx${Math.max(512, Number(cfg.java.maxMb) || 2048)}M`);
  jvmArgs.push(`-Xms${Math.max(512, Number(cfg.java.minMb) || 1024)}M`);
  if (!jvmArgs.some((a) => a.includes('UseG1GC'))) {
    jvmArgs.push(
      '-XX:+UseG1GC',
      '-XX:+ParallelRefProcEnabled',
      '-XX:MaxGCPauseMillis=50',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:+DisableExplicitGC',
      '-XX:G1NewSizePercent=30',
      '-XX:G1MaxNewSizePercent=40',
      '-XX:G1HeapRegionSize=8M',
      '-XX:G1ReservePercent=20',
      '-XX:G1HeapWastePercent=5',
      '-XX:G1MixedGCCountTarget=4',
      '-XX:InitiatingHeapOccupancyPercent=15',
      '-XX:G1MixedGCLiveThresholdPercent=90',
      '-XX:G1RSetUpdatingPauseTimePercent=5',
      '-XX:SurvivorRatio=32',
      '-XX:MaxTenuringThreshold=1',
      '-XX:+PerfDisableSharedMem'
    );
  }
  jvmArgs.push('-Dminecraft.launcher.brand=ObsidianLauncher', '-Dminecraft.launcher.version=1.0.0');
  if (cfg.java.extraArgs) jvmArgs.push(...cfg.java.extraArgs.split(/\s+/).filter(Boolean));

  // 日志配置
  const logging = resolved.logging && resolved.logging.client;
  if (logging && logging.file) {
    const logConf = path.join(paths.minecraftDir(cfg), 'assets', 'log_configs', logging.file.id);
    if (fs.existsSync(logConf)) jvmArgs.push(substitute(logging.argument || '-Dlog4j.configurationFile=${path}', { path: logConf }));
  }

  // 游戏参数
  const gameArgs = [];
  if (Array.isArray(resolved.arguments.game) && resolved.arguments.game.length) {
    for (const item of resolved.arguments.game) {
      if (typeof item === 'string') { gameArgs.push(substitute(item, vars)); continue; }
      if (item && item.value !== undefined && mcmeta.ruleAllows(item.rules, features)) {
        const values = Array.isArray(item.value) ? item.value : [item.value];
        for (const v of values) gameArgs.push(substitute(v, vars));
      }
    }
  } else if (resolved.minecraftArguments) {
    for (const piece of resolved.minecraftArguments.split(/\s+/)) gameArgs.push(substitute(piece, vars));
  }
  if (cfg.launch.fullscreen) gameArgs.push('--fullscreen');
  if (!cfg.launch.fullscreen && !gameArgs.includes('--width')) {
    gameArgs.push('--width', String(cfg.launch.width || 1280), '--height', String(cfg.launch.height || 720));
  }
  if (cfg.launch.extraArgs) gameArgs.push(...cfg.launch.extraArgs.split(/\s+/).filter(Boolean));

  // 直连服务器：1.20+ 由版本 JSON 的 quickPlayMultiplayer 参数块处理；
  // 老版本没有该参数块，才追加 --server/--port（不能重复添加，joptsimple 会报错）
  if (server) {
    const hasQuickPlay = gameArgs.includes('--quickPlayMultiplayer');
    const hasServerArg = gameArgs.includes('--server');
    if (!hasQuickPlay && !hasServerArg) {
      gameArgs.push('--server', srvHost, '--port', String(srvPort));
    }
  }

  const authArgs = account.type === 'offline' ? [] : [];
  return { jvmArgs, gameArgs: [...authArgs, ...gameArgs], mainClass: resolved.mainClass };
}

/* ---------------- 启动主流程 ---------------- */

async function launch({ versionId, server = '', account } = {}) {
  if (current) throw new Error('已有游戏进程在运行，请先关闭游戏');
  const baseCfg = store.get();
  const id = versionId || baseCfg.selectedVersion;
  if (!id) throw new Error('请先选择一个版本');
  if (!server && baseCfg.launch.autoJoinServer) server = baseCfg.launch.autoJoinServer;
  const acc = account || store.currentAccount();
  if (acc.type === 'offline' && !acc.name) throw new Error('离线用户名不能为空');

  // 版本级设置覆盖全局设置
  const vs = (baseCfg.versionSettings || {})[id] || {};
  const cfg = {
    ...baseCfg,
    java: {
      ...baseCfg.java,
      ...(vs.memoryMb ? { maxMb: vs.memoryMb, minMb: Math.min(1024, vs.memoryMb) } : {}),
      ...(vs.jvmArgs ? { extraArgs: vs.jvmArgs } : {})
    },
    launch: {
      ...baseCfg.launch,
      ...(vs.isolation === false ? { isolation: false } : {}),
      ...(vs.width ? { width: vs.width } : {}),
      ...(vs.height ? { height: vs.height } : {}),
      ...(typeof vs.fullscreen === 'boolean' ? { fullscreen: vs.fullscreen } : {}),
      ...(vs.gameArgs ? { extraArgs: vs.gameArgs } : {})
    },
    download: { ...baseCfg.download, ...(vs.skipAssets ? { skipAssets: true } : {}) }
  };

  const task = createTask({ title: `启动 ${id}`, scope: 'launch' });
  prepareAbort = new AbortController();
  const signal = prepareAbort.signal;
  emitState({ phase: 'preparing', versionId: id, percent: 2, detail: '解析版本…' });
  try {
    let resolved;
    try {
      resolved = mcmeta.resolveVersion(id);
    } catch (err) {
      emitState({ phase: 'downloading', versionId: id, percent: 2, detail: '版本未安装，开始自动安装…' });
      await mcmeta.installVersion(id, { signal });
      resolved = mcmeta.resolveVersion(id);
    }
    task.update({ percent: 4, detail: '检查 Java 运行时…' });
    const major = mcmeta.javaMajorFor(resolved);
    let runtime = null;
    if (vs.javaPath && fs.existsSync(vs.javaPath)) {
      const info = java.runJavaVersion(vs.javaPath);
      if (info.major > 0) {
        const javawPath = vs.javaPath.replace(/java\.exe$/i, 'javaw.exe');
        runtime = { ...info, javaw: fs.existsSync(javawPath) ? javawPath : vs.javaPath };
      }
    }
    if (!runtime) runtime = java.resolveRuntime(major);
    if (!runtime) {
      // 缺 Java 时自动下载对应主版本（可在设置里关闭）
      if (baseCfg.java.autoDownload !== false) {
        emitState({ phase: 'preparing', versionId: id, percent: 6, detail: `未检测到 Java ${major}，正在自动下载…` });
        log('launch', `缺少 Java ${major}，开始自动下载`, 'warn');
        try {
          await java.downloadMajor(major);
          runtime = java.resolveRuntime(major);
        } catch (err) {
          throw new Error(`自动下载 Java ${major} 失败：${err.message}（可在「设置 → Java 运行时」手动下载或指定）`);
        }
      }
    }
    if (!runtime) {
      throw new Error(`未找到 Java ${major} 运行时，请在「设置 → Java」中自动下载或手动选择`);
    }
    // 手动指定的 Java 太老时自动回退（否则会以 JVM 直接崩溃，报错很难懂）
    if (runtime.major && runtime.major < major) {
      const fallback = java.pickForMajor(major);
      if (fallback && fallback.major >= major) {
        log('launch', `手动指定的 Java ${runtime.major} 低于该版本要求的 ${major}，已自动改用 Java ${fallback.major}`, 'warn');
        emitState({ phase: 'preparing', detail: `Java ${runtime.major} 过旧，改用 Java ${fallback.major}` });
        runtime = fallback;
      } else {
        log('launch', `手动指定的 Java ${runtime.major} 低于要求（需要 ${major}），启动可能失败`, 'warn');
      }
    }
    if (signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });
    emitState({ phase: 'preparing', versionId: id, percent: 8, detail: `使用 Java ${runtime.version || runtime.major}` });
    log('launch', `Java: ${runtime.exe} (${runtime.version})`, 'info');

    // AI 组包生成的整合包：首次启动前自动校验一次（缺前置 / 版本冲突 / 加载器不匹配）
    try {
      const packMeta = util.readJson(path.join(mcmeta.versionDirById(id), '.obsidian-pack.json'), null);
      if (packMeta && packMeta.source === 'ai-composer') {
        emitState({ phase: 'preparing', versionId: id, percent: 5, detail: '校验整合包模组…' });
        const fixReport = require('./packfix').fixPack(id);
        packMeta.validatedAt = Date.now();
        packMeta.fixReport = { disabled: (fixReport.disabled || []).length, duplicates: (fixReport.duplicates || []).length };
        try { util.writeJson(path.join(mcmeta.versionDirById(id), '.obsidian-pack.json'), packMeta); } catch (_) { /* ignore */ }
        const n = (fixReport.disabled || []).length + (fixReport.duplicates || []).length;
        if (n) log('launch', '整合包自检：自动清理 ' + n + ' 个有问题的模组', 'warn');
      }
    } catch (_) { /* 自检失败不阻塞启动 */ }
    const gameDir = vs.customDir ? util.ensureDir(vs.customDir) : resolveGameDir(id, resolved, cfg);

    // 启动前自愈：损坏的模组 jar（invalid CEN header / 截断）直接禁用，避免游戏启动即崩
    try {
      const zipcheck = require('./zipcheck');
      const modsDir = path.join(gameDir, 'mods');
      if (fs.existsSync(modsDir)) {
        const disabled = zipcheck.disableCorruptMods(modsDir);
        if (disabled.length) {
          log('launch', '检测到 ' + disabled.length + ' 个损坏的模组文件，已自动禁用：' + disabled.slice(0, 5).join('、'), 'warn');
          send('ui:toast', { message: '检测到 ' + disabled.length + ' 个损坏的模组，已自动禁用（见 版本内容 → 已禁用）', kind: 'warn' });
        }
      }
    } catch (_) { /* 自愈失败不阻塞启动 */ }
    const { nativesDir } = await ensureRuntimeFiles(resolved, gameDir, task, signal);
    if (signal.aborted) throw Object.assign(new Error('已取消'), { cancelled: true });

    // 类路径
    const cfgNow = baseCfg;
    const libRoot = path.join(paths.minecraftDir(cfgNow), 'libraries');
    const { libs } = mcmeta.planLibraries(resolved);
    const cpEntries = libs.map((l) => path.join(libRoot, l.path)).filter((p) => fs.existsSync(p));
    if (resolved.clientJar && fs.existsSync(resolved.clientJar)) cpEntries.push(resolved.clientJar);
    const classpath = cpEntries.join(process.platform === 'win32' ? ';' : ':');

    const { jvmArgs, gameArgs, mainClass } = buildArgs(resolved, { runtime, gameDir, nativesDir, classpath, account: acc, versionId: id, server });
    if (!mainClass) throw new Error('版本缺少 mainClass，文件可能损坏');

    // 日志文件
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFile = path.join(paths.dirs.logs(), `launch-${stamp}.log`);
    util.ensureDir(path.dirname(logFile));
    fs.writeFileSync(logFile, `# Pistil Launcher ${new Date().toLocaleString('zh-CN')}\n# Java: ${runtime.exe}\n# Version: ${id}\n\n`, 'utf8');

    task.update({ percent: 92, detail: '启动游戏进程…' });
    const allArgs = [...jvmArgs, mainClass, ...gameArgs];
    const exe = runtime.javaw && fs.existsSync(runtime.javaw) ? runtime.javaw : runtime.exe;

    // 命令行超长时才用 argfile（Windows CreateProcess 上限约 32767 字符）。
    // 注意 1：Java 读取 @argfile 用默认字符集 —— Java 17 是 GBK、Java 18+ 是 UTF-8，
    //         写错编码会把中文路径变成乱码（gameDir 找不到目录）。
    // 注意 2：argfile 里引号内的反斜杠是转义符，必须写成双反斜杠，否则路径被吃掉。
    let spawnArgs = allArgs;
    let usingArgFile = false;
    const estimatedLen = allArgs.reduce((s, a) => s + a.length + 3, 0) + exe.length;
    const quoteArg = (s) => {
      if (!/[\s"]/.test(s)) return s;
      return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
    };
    const buildArgFile = async () => {
      const argFile = path.join(mcmeta.versionDirById(id), 'launch-args.txt');
      const body = allArgs.map(quoteArg).join('\n');
      const useAnsi = (runtime.major || 21) < 18; // Java 17 及更低按系统 ANSI 代码页读
      if (!useAnsi) {
        fs.writeFileSync(argFile, body, 'utf8');
      } else {
        const tmpJson = argFile + '.json';
        fs.writeFileSync(tmpJson, JSON.stringify(allArgs.map(quoteArg)), 'utf8');
        await new Promise((resolve, reject) => {
          const q = (p) => String(p).replace(/'/g, "''");
          const script = "$ErrorActionPreference='Stop'; $lines = Get-Content -LiteralPath '" + q(tmpJson) + "' -Raw -Encoding UTF8 | ConvertFrom-Json; [System.IO.File]::WriteAllLines('" + q(argFile) + "', [string[]]$lines, [System.Text.Encoding]::Default)";
          const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
          ps.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('生成启动参数文件失败'))));
          ps.on('error', reject);
        });
        try { fs.unlinkSync(tmpJson); } catch (_) { /* ignore */ }
      }
      return argFile;
    };
    if (estimatedLen > 30000 && (runtime.major || 0) >= 9) {
      const argFile = await buildArgFile();
      spawnArgs = ['@' + argFile];
      usingArgFile = true;
    }

    const child = spawn(exe, spawnArgs, {
      cwd: gameDir,
      windowsHide: true,
      env: (() => {
        const env = { ...process.env };
        delete env.JAVA_TOOL_OPTIONS;
        delete env._JAVA_OPTIONS;
        return env;
      })()
    });
    current = { child, versionId: id, startedAt: Date.now(), logFile, gameDir };
    if (signal.aborted) { try { child.kill(); } catch (_) { /* ignore */ } throw Object.assign(new Error('已取消'), { cancelled: true }); }
    emitState({ phase: 'starting', versionId: id, percent: 96, detail: '等待游戏窗口…', pid: child.pid });
    task.update({ percent: 98, detail: '已启动' });

    let lanPort = null;
    let runningEmitted = false;
    let lastError = '';
    // 日志：异步写盘 + 200ms 批量推送（逐行 IPC 在 400 模组启动时会把进程压满）
    let logStream = null;
    try { logStream = fs.createWriteStream(logFile, { flags: 'a' }); } catch (_) { logStream = null; }
    const logQueue = [];
    let logTimer = null;
    const flushLogs = () => {
      logTimer = null;
      if (!logQueue.length) return;
      const batch = logQueue.splice(0, logQueue.length);
      try {
        send('launch:log', {
          versionId: id,
          lines: batch.map((b) => b.line),
          line: batch[batch.length - 1].line,
          level: batch.some((b) => b.level === 'error') ? 'error' : 'info',
          batch: true
        });
      } catch (_) { /* ignore */ }
    };
    const pushLog = (line, level = 'info') => {
      logQueue.push({ line, level });
      if (logQueue.length > 800) logQueue.splice(0, logQueue.length - 800); // 内存兜底
      if (!logTimer) logTimer = setTimeout(flushLogs, 200);
    };

    const handle = (chunk, isErr) => {
      const text = chunk.toString('utf8');
      try { if (logStream) logStream.write(text); } catch (_) { /* ignore */ }
      const lines = text.split(/\r?\n/).filter((l) => l.length);
      for (const line of lines) {
        if (/ERROR|FATAL|Error:|Exception|Caused by/i.test(line)) lastError = line.slice(0, 300);
        const m = line.match(/Local game hosted on port (\d+)/i) || line.match(/本地游戏已在端口\s*(\d+)\s*开放/) || line.match(/Started serving on (\d+)/i);
        if (m) {
          lanPort = Number(m[1]);
          send('launch:lan', { versionId: id, port: lanPort });
          require('./bus').bus.emit('lan-port', { versionId: id, port: lanPort });
          log('launch', `检测到局域网端口：${lanPort}`, 'ok');
        }
        if (!runningEmitted && /Backend library:|LWJGL|OpenAL initialized|Setting user|Created: 1024x512/i.test(line)) {
          runningEmitted = true;
          emitState({ phase: 'running', versionId: id, pid: child.pid, detail: '游戏运行中' });
          task.done({ detail: '游戏运行中' });
        }
        pushLog(line);
      }
    };

    child.stdout.on('data', (d) => handle(d, false));
    child.stderr.on('data', (d) => handle(d, true));
    child.on('error', (err) => {
      emitState({ phase: 'error', versionId: id, detail: '启动失败：' + err.message });
      task.fail(err);
    });
    child.on('exit', (code, signal) => {
      const ms = Date.now() - current.startedAt;
      if (logTimer) clearTimeout(logTimer);
      flushLogs();
      try { if (logStream) logStream.end(); } catch (_) { /* ignore */ }
      send('launch:log', { versionId: id, line: `\n游戏进程结束（退出码 ${code}）`, level: code === 0 ? 'ok' : 'error' });
      emitState({ phase: 'exited', versionId: id, code, signal, durationMs: ms, lastError, logFile });
      if (code !== 0 && !runningEmitted) {
        task.fail(new Error(`游戏启动失败（退出码 ${code}）${lastError ? '：' + lastError : ''}`));
      }
      store.patch({ stats: { launches: (store.get().stats.launches || 0) + 1, totalMs: (store.get().stats.totalMs || 0) + ms } });
      current = null;
      // 游戏没启动起来：AI 自动分析并修复（补正确版本前置 / 降级冲突前置 / 清加载器冲突），修好后自动重启一次
      if (code !== 0 && !runningEmitted) {
        // 如果是 ZIP 损坏类崩溃：清掉损坏的库文件，重启会自动重下
        try {
          if (/invalid CEN header|zip END header|ZipException|bad signature/i.test(lastError || '') || logCrashedWithZip(logFile)) {
            const zipcheck = require('./zipcheck');
            const libRoot = path.join(root, 'libraries');
            let removed = 0;
            const walk = (dir, depth) => {
              if (depth > 8 || removed > 30) return;
              let items = [];
              try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
              for (const it of items) {
                const full = path.join(dir, it.name);
                if (it.isDirectory()) { walk(full, depth + 1); continue; }
                if (!/\.jar$/i.test(it.name)) continue;
                try {
                  if (!zipcheck.isZipValid(full)) { fs.rmSync(full, { force: true }); removed++; }
                } catch (_) { /* ignore */ }
              }
            };
            try { walk(libRoot, 0); } catch (_) { /* ignore */ }
            if (removed) {
              log('launch', '已清理 ' + removed + ' 个损坏的库文件，重新启动会自动补全', 'warn');
              send('ui:toast', { message: '检测到 ' + removed + ' 个损坏的库文件，已清理；重新启动会自动修复', kind: 'ok' });
            }
          }
        } catch (_) { /* ignore */ }
        const guardKey = id;
        const tries = autoFixGuard.get(guardKey) || 0;
        if (tries >= 3) {
          log('launch', '本次会话已连续自动修复 3 次仍未成功，停止重启（避免死循环），请查看崩溃报告', 'warn');
        } else {
          autoFixGuard.set(guardKey, tries + 1);
          Promise.resolve().then(async () => {
            // 第 0 步：崩溃日志直接点名的坏模组（Mixin 注入失败 / 构造失败）→ 禁用后立刻重启。
            // 这一步不需要联网、不需要 AI，命中率最高，专门修「整合包里塞了缺前置的模组」这类崩溃。
            try {
              const packfix = require('./packfix');
              const rep = packfix.autoRepairStartup(id, logFile);
              if (rep.disabled.length) {
                const why = (rep.reasons || []).filter(Boolean).slice(0, 2).join('；');
                log('launch', `自动修复：禁用 ${rep.disabled.length} 个导致崩溃的模组（${rep.disabled.join(', ')}）${why ? '：' + why : ''}`, 'warn');
                send('ui:toast', { message: `检测到 ${rep.disabled.length} 个导致崩溃的模组，已自动禁用并重新启动`, kind: 'ok' });
                emitState({ phase: 'preparing', versionId: id, percent: 8, detail: '已禁用冲突模组，正在重新启动…' });
                setTimeout(() => { launch({ versionId: id, server: server || undefined, account: store.currentAccount() }).catch((e) => log('launch', '自动重启失败：' + e.message, 'error')); }, 1200);
                return;
              }
              if ((rep.skipped || []).length) log('launch', '自动修复：以下模组被列为可疑但未禁用 —— ' + rep.skipped.join('，'), 'info');
            } catch (e) {
              log('launch', '崩溃日志自动分析失败：' + e.message, 'warn');
            }
            try {
              const aifix = require('./aifix');
              const problems = aifix.analyze(id);
              const count = (problems.missing || []).length + (problems.conflicts || []).length + (problems.resolution ? 1 : 0);
              if (!count) { log('launch', 'AI 修复：没有识别到可自动修复的问题', 'info'); return; }
              emitState({ phase: 'preparing', versionId: id, percent: 10, detail: `AI 诊断到 ${count} 个问题，正在自动修复…` });
              send('ui:toast', { message: `AI 诊断到 ${count} 个启动问题，正在自动修复…`, kind: 'warn' });
              const rep = await aifix.repair(id);
              if (rep.repaired > 0) {
                send('ui:toast', { message: `AI 已修复 ${rep.repaired} 项问题，正在重新启动…`, kind: 'ok' });
                setTimeout(() => { launch({ versionId: id, server: server || undefined, account: store.currentAccount() }).catch((e) => log('launch', '自动重启失败：' + e.message, 'error')); }, 1500);
              } else {
                send('ui:toast', { message: `AI 未能自动修复（失败 ${rep.failed} 项），已禁用 ${(rep.disabled || []).length} 个冲突模组`, kind: 'warn' });
              }
            } catch (err) {
              log('launch', 'AI 自动修复异常：' + err.message, 'error');
            }
          });
        }
      }
      // 进世界/联机瞬间就崩（启动后 5 分钟内）：同样自动找出肇事模组，禁用后重启。
      // 这类崩溃的典型代表是某模组在世界加载事件里抛异常（重复配方 ID、注册表冲突…）。
      if (code !== 0 && runningEmitted && ms < 5 * 60 * 1000) {
        const rtKey = 'rt:' + id;
        const rtTries = autoFixGuard.get(rtKey) || 0;
        if (rtTries < 2) {
          autoFixGuard.set(rtKey, rtTries + 1);
          Promise.resolve().then(() => {
            try {
              const rep = require('./packfix').autoRepairRuntime(id, logFile);
              if (!rep.disabled.length) {
                if ((rep.skipped || []).length) log('launch', '运行时崩溃自动分析：可疑但未禁用 —— ' + rep.skipped.join('，'), 'info');
                return;
              }
              log('launch', `自动修复：禁用 ${rep.disabled.length} 个导致进世界崩溃的模组（${rep.disabled.join(', ')}）`, 'warn');
              send('ui:toast', { message: `进世界时崩溃：已自动禁用 ${rep.disabled.join('、')}，正在重新启动`, kind: 'ok' });
              setTimeout(() => { launch({ versionId: id, server: server || undefined, account: store.currentAccount() }).catch((e) => log('launch', '自动重启失败：' + e.message, 'error')); }, 1200);
            } catch (e) {
              log('launch', '运行时崩溃自动分析失败：' + e.message, 'warn');
            }
          });
        } else {
          log('launch', '本次会话已自动修复 2 次运行时崩溃，停止重启（避免死循环）', 'warn');
        }
      }
    });

    // 记录最近游玩
    const lastPlayed = { ...(cfg.lastPlayed || {}), [id]: Date.now() };
    store.patch({ lastPlayed, selectedVersion: id });

    if (!runningEmitted) {
      setTimeout(() => {
        if (current && current.child === child && !runningEmitted) {
          runningEmitted = true;
          emitState({ phase: 'running', versionId: id, pid: child.pid, detail: '游戏运行中（无日志输出）' });
          task.done({ detail: '游戏运行中' });
        }
      }, 12000);
    }

    log('launch', `已启动 ${id}（PID ${child.pid}）`, 'ok');
    return { ok: true, pid: child.pid, logFile, usingArgFile };
  } catch (err) {
    if (signal.aborted) {
      emitState({ phase: 'exited', versionId: id, cancelled: true, code: null, detail: '已取消启动' });
      try { task.done({ percent: 0, detail: '已取消' }); } catch (_) { /* ignore */ }
      log('launch', '已取消启动', 'warn');
      return { ok: false, cancelled: true };
    }
    emitState({ phase: 'error', versionId: id, detail: err.message });
    task.fail(err);
    log('launch', err.message, 'error');
    throw err;
  }
}

function logCrashedWithZip(logFile) {
  try {
    const st = fs.statSync(logFile);
    if (st.size > 8 * 1024 * 1024) return false;
    const text = fs.readFileSync(logFile, 'utf8');
    return /invalid CEN header|zip END header not found|ZipException|bad signature/i.test(text);
  } catch (_) { return false; }
}

function stop() {
  // 准备阶段（下载/补资源/安装）没有子进程，直接中断
  if (prepareAbort && !prepareAbort.signal.aborted) {
    try { prepareAbort.abort(); } catch (_) { /* ignore */ }
  }
  if (!current) {
    try { emitState({ phase: 'exited', cancelled: true, code: null, detail: '已取消启动' }); } catch (_) { /* ignore */ }
    return { ok: true, cancelled: true };
  }
  try {
    current.child.kill();
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

function status() {
  if (!current) return { running: false };
  return { running: true, versionId: current.versionId, pid: current.child.pid, startedAt: current.startedAt, logFile: current.logFile };
}

module.exports = { launch, stop, status, onState, resolveGameDir, buildArgs };
