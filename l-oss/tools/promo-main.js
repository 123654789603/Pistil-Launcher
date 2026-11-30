'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

let win = null;
app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1280,
    height: 720,
    show: true,
    backgroundColor: '#05070b',
    title: 'Pistil Promo Recorder',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'promo-video.html'));
});

ipcMain.on('promo:done', () => {
  setTimeout(() => { try { app.quit(); } catch (_) { } }, 800);
});

app.on('window-all-closed', () => app.quit());
