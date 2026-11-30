'use strict';
const { BrowserWindow, ipcMain, app } = require('electron');
const path = require('path');

const DURATION = 28;
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function run(win) {
  const rec = new BrowserWindow({
    x: -3200,
    y: 0,
    width: 1280,
    height: 720,
    show: true,
    skipTaskbar: true,
    focusable: false,
    backgroundColor: '#05070b',
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false }
  });
  rec.setMenuBarVisibility(false);
  rec.loadFile(path.join(__dirname, '..', 'tools', 'recorder.html'), { query: { duration: String(DURATION) } });

  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 8000);
    ipcMain.once('recorder:ready', () => { clearTimeout(timer); resolve(); });
  });

  let capturing = true;
  const captureLoop = async () => {
    while (capturing) {
      const started = Date.now();
      try {
        const img = await win.webContents.capturePage();
        if (!rec.isDestroyed() && !img.isEmpty()) {
          rec.webContents.send('frame', img.toDataURL());
        }
      } catch (_) { /* ignore */ }
      await sleep(Math.max(30, 90 - (Date.now() - started)));
    }
  };
  captureLoop();

  const js = (code) => win.webContents.executeJavaScript(code, true).catch(() => null);
  js(`(()=>{const l=[...document.querySelectorAll('.skin-switch')].find(x=>x.textContent.includes('自动旋转'));const i=l&&l.querySelector('input');if(i&&!i.checked)i.click();return 'ok'})()`);

  await sleep(3500);
  await js(`O.go('download')`);
  await sleep(9000);
  await js(`(()=>{const c=document.querySelector('.dl-card');if(c)c.click();return c?'clicked':'no'})()`);
  await sleep(4500);
  await js(`O.go('netplay')`);
  await sleep(3500);
  await js(`O.go('settings')`);
  await sleep(3000);
  await js(`O.go('home')`);

  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 8000);
    ipcMain.once('recorder:done', () => { clearTimeout(timer); resolve(); });
  });
  capturing = false;
  setTimeout(() => { try { app.quit(); } catch (_) { } }, 800);
}

function start(win) {
  if (!win) return;
  setTimeout(() => { run(win).catch((e) => { console.error('[demo]', e); }); }, 1800);
}

module.exports = { start };
