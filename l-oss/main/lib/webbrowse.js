'use strict';
/* 内置浏览器：在启动器窗口里浏览地图站，下载的 zip 自动装进当前版本存档 */
const fs = require('fs');
const path = require('path');
const { BrowserWindow } = require('electron');
const paths = require('./paths');
const util = require('./util');
const instances = require('./instances');
const store = require('./store');
const { log, send } = require('./bus');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let win = null;

function isMapArchive(name) {
  return /\.(zip|mcworld|tar\.gz|rar)$/i.test(String(name || ''));
}

/** 把下载好的地图压缩包解压进 saves，返回文件夹名 */
async function installZip(zipFile, suggestedName) {
  const versionId = store.get().selectedVersion;
  if (!versionId) throw new Error('请先在启动页选择一个版本');
  const savesDir = util.ensureDir(path.join(instances.dirFor(versionId), 'saves'));
  const tmp = util.ensureDir(path.join(paths.dirs.cache(), 'maps', util.uid(6)));
  const { unzip } = require('./zip');
  await unzip(zipFile, tmp);
  let root = tmp;
  const entries = fs.readdirSync(tmp, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) {
    const inner = path.join(tmp, entries[0].name);
    if (fs.existsSync(path.join(inner, 'level.dat'))) root = inner;
  }
  const base = util.safeName(String(suggestedName || path.basename(zipFile, path.extname(zipFile))));
  let folder = base || '地图';
  let n = 1;
  while (fs.existsSync(path.join(savesDir, folder))) { n++; folder = `${base} #${n}`; }
  fs.cpSync(root, path.join(savesDir, folder), { recursive: true });
  fs.rmSync(tmp, { recursive: true, force: true });
  return { folder, versionId };
}

/** 在启动器里打开内置浏览器 */
function open(url = 'https://www.minecraftmaps.com/', parent) {
  if (win && !win.isDestroyed()) {
    win.loadURL(url);
    win.focus();
    return { reused: true };
  }
  const ses = require('electron').session.fromPartition('persist:mapbrowser');
  ses.setUserAgent(UA);
  ses.on('will-download', (event, item) => {
    const filename = item.getFilename();
    if (!isMapArchive(filename)) return; // 非地图包：交给默认下载流程
    const tmp = path.join(paths.dirs.cache(), 'maps', util.uid(6) + path.extname(filename));
    util.ensureDir(path.dirname(tmp));
    item.setSavePath(tmp);
    item.once('done', async (e, state) => {
      if (state !== 'completed') {
        log('maps', `地图下载失败：${filename}（${state}）`, 'error');
        send('web:map-download-failed', { name: filename, state });
        return;
      }
      try {
        const hint = filename.replace(/\.(zip|mcworld)$/i, '').replace(/[_-]+/g, ' ');
        const res = await installZip(tmp, hint);
        log('maps', `已从内置浏览器安装地图：${res.folder}`, 'ok');
        send('web:map-downloaded', { name: filename, folder: res.folder, versionId: res.versionId });
      } catch (err) {
        log('maps', `地图安装失败：${err.message}`, 'error');
        send('web:map-download-failed', { name: filename, state: err.message });
      } finally {
        try { fs.rmSync(tmp, { force: true }); } catch (_) { /* ignore */ }
      }
    });
  });

  win = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 820,
    minHeight: 560,
    title: '地图浏览器',
    parent: parent || undefined,
    autoHideMenuBar: true,
    backgroundColor: '#0e1220',
    webPreferences: { session: ses, javascript: true, contextIsolation: true }
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    win.loadURL(u);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
  win.loadURL(url);
  return { opened: true };
}

function close() {
  if (win && !win.isDestroyed()) win.close();
  win = null;
}

module.exports = { open, close, installZip };
