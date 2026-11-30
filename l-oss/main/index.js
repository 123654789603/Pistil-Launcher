'use strict';
/* Pistil Launcher · 主进程入口 */
const { app, BrowserWindow, Menu, shell, session } = require('electron');
const path = require('path');
const fs = require('fs');

const paths = require('./lib/paths');
const store = require('./lib/store');
const bus = require('./lib/bus');
const { register } = require('./lib/ipc');
const netplay = require('./lib/netplay');
const launch = require('./lib/launch');
const mcmeta = require('./lib/mcmeta');
const { log } = require('./lib/bus');

app.setName('Pistil Launcher');
if (process.platform === 'win32') app.setAppUserModelId('studio.pistil.launcher');

// 关键：游戏窗口遮挡启动器时，不能让渲染进程被冻结/降频（否则启动动画会卡住）
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const isCli = process.argv.includes('--shot') || process.argv.includes('--install');

const gotLock = isCli ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow = null;

/* 调试用：--shot <输出.png> [--page home|download|settings|more] [--window together] [--wait 毫秒] */
function shotOptions() {
  const argv = process.argv;
  const idx = argv.indexOf('--shot');
  if (idx < 0) return null;
  const out = argv[idx + 1];
  if (!out) return null;
  const pageIdx = argv.indexOf('--page');
  const waitIdx = argv.indexOf('--wait');
  const windowIdx = argv.indexOf('--window');
  return {
    out,
    page: pageIdx > 0 ? argv[pageIdx + 1] : '',
    window: windowIdx > 0 ? argv[windowIdx + 1] : '',
    wait: waitIdx > 0 ? Number(argv[waitIdx + 1]) || 2600 : 2600
  };
}

async function maybeCapture() {
  const opt = shotOptions();
  if (!opt || !mainWindow) return;
  const fs = require('fs');
  const pathMod = require('path');
  try {
    await new Promise((r) => setTimeout(r, 1400));
    if (opt.page) {
      await mainWindow.webContents.executeJavaScript(`(function(){ try { if (window.O && O.go) O.go(${JSON.stringify(opt.page)}); } catch(e){} return true; })()`);
    }
    const evalIdx = process.argv.indexOf('--evalfile');
    if (evalIdx > 0) {
      const code = fs.readFileSync(process.argv[evalIdx + 1], 'utf8');
      console.log('[eval] running… ' + Date.now());
      const result = await Promise.race([
        mainWindow.webContents.executeJavaScript(code),
        new Promise((r) => setTimeout(() => r({ timeout: true }), 45000))
      ]);
      const text = JSON.stringify(result);
      console.log('[eval] done ' + Date.now() + ' ' + (text && text.length > 6000 ? text.slice(0, 6000) + '…(' + text.length + ')' : text));
    }
    await new Promise((r) => setTimeout(r, opt.wait));
    let target = mainWindow;
    if (opt.window) {
      const { BrowserWindow } = require('electron');
      const name = String(opt.window).toLowerCase();
      target = BrowserWindow.getAllWindows().find((w) => {
        try { return w.webContents.getURL().toLowerCase().includes(name); } catch (_) { return false; }
      }) || mainWindow;
    }
    if (!target || target.isDestroyed()) { console.log('[shot] target window missing'); return; }
    const image = await Promise.race([
      target.webContents.capturePage(),
      new Promise((r) => setTimeout(() => r(null), 15000))
    ]);
    if (!image) { console.log('[shot] capture timeout'); return; }
    fs.mkdirSync(pathMod.dirname(pathMod.resolve(opt.out)), { recursive: true });
    fs.writeFileSync(pathMod.resolve(opt.out), image.toPNG());
    console.log('[shot] saved', pathMod.resolve(opt.out));
  } catch (err) {
    console.error('[shot] failed', err);
  } finally {
    setTimeout(() => app.quit(), 120);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1060,
    height: 640,
    minWidth: 940,
    minHeight: 580,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0b0d12',
    roundedCorners: true,
    autoHideMenuBar: true,
    maximizable: false,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: true,
      nodeIntegrationInSubFrames: true,
      contextIsolation: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  Menu.setApplicationMenu(null);
  bus.bindWindow(mainWindow);

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (process.argv.includes('--dev')) mainWindow.webContents.openDevTools({ mode: 'detach' });
    maybeCapture();
  });

  mainWindow.on('closed', () => { mainWindow = null; bus.bindWindow(null); });

  // 调试：把渲染进程的控制台/异常转发到主进程输出
  if (process.argv.includes('--shot') || process.argv.includes('--dev')) {
    mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      if (level >= 2) console.log(`[renderer:${level}] ${String(message).slice(0, 400)} @${String(sourceId).split('/').pop()}:${line}`);
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => console.log('[renderer] gone', JSON.stringify(details)));
    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => console.log('[renderer] load failed', code, desc));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log('app', `渲染进程异常：${details.reason}`, 'error');
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  paths.init(app);
  // 调试/快捷入口：--music 启动后直接打开音乐台
  const wantMusic = process.argv.includes('--music');
  paths.ensureAll();
  store.load();
  if (wantMusic) { setTimeout(() => { try { require('./lib/ipc').openMusicWindow(); } catch (err) { console.error('[music]', err.message); } }, 1200); }

  /* 无界面安装模式：electron . --install 1.20.1 [--select] */
  const installIdx = process.argv.indexOf('--install');
  if (installIdx > 0) {
    const versionId = process.argv[installIdx + 1];
    try {
      console.log('[cli] installing', versionId);
      await mcmeta.installVersion(versionId);
      // 仅在显式要求时切换选中版本，避免打扰正在运行的启动器
      if (process.argv.includes('--select')) store.patch({ selectedVersion: versionId });
      console.log('[cli] install done', versionId);
      app.exit(0);
    } catch (err) {
      console.error('[cli] install failed', err.message);
      app.exit(1);
    }
    return;
  }

  register();
  createWindow();
  if (process.argv.includes('--record-demo')) setTimeout(() => require('./demo').start(mainWindow), 1200);
  netplay.startHeartbeat();

  // 联机服务在本地时自动拉起，免去手动开中继
  setTimeout(async () => {
    try {
      const relayUrl = store.get().netplay.relayUrl || '';
      const host = new URL(relayUrl).hostname;
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) return;
      const health = await netplay.relayHealth();
      if (!health.ok) {
        netplay.startLocalRelay();
        log('relay', '检测到联机服务未运行，已自动启动本机中继', 'info');
        setTimeout(() => {
          try { bus.send('room:state', { status: 'relay-started' }); } catch (_) { /* ignore */ }
        }, 1500);
      }
    } catch (_) { /* ignore */ }
  }, 1400);

  // 游戏局域网端口 -> 自动绑定联机房间
  bus.bus.on('lan-port', (info) => {
    const status = netplay.status();
    if (status.connected && info && info.port) {
      netplay.rebind(info.port).catch(() => { /* ignore */ });
    }
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['clipboard-read', 'clipboard-sanitized-write', 'media', 'display-capture', 'notifications'].includes(permission));
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  try { store.saveNow(); } catch (_) { /* ignore */ }
});

process.on('uncaughtException', (err) => {
  try { log('app', '未捕获异常：' + err.stack, 'error'); } catch (_) { /* ignore */ }
});
process.on('unhandledRejection', (err) => {
  try { log('app', '未处理 Promise：' + (err && err.stack ? err.stack : err), 'error'); } catch (_) { /* ignore */ }
});
