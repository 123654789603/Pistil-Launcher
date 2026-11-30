'use strict';
/* Windows 语音识别：调用系统 System.Speech，离线可用 */
const path = require('path');
const { spawn } = require('child_process');
const { send, getWindow } = require('./bus');

let proc = null;
let stopping = false;

function scriptPath() {
  return path.join(__dirname, '..', '..', 'assets', 'speech-recognize.ps1');
}

function stop() {
  if (!proc) return { ok: true };
  stopping = true;
  try { proc.kill(); } catch (_) { /* ignore */ }
  proc = null;
  send('speech:end', { reason: 'stopped' });
  return { ok: true };
}

function start({ timeout = 20 } = {}) {
  if (proc) stop();
  stopping = false;
  const script = scriptPath();
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  try {
    proc = spawn(ps, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Timeout', String(Math.max(5, Math.min(60, Number(timeout) || 20)))], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch (err) {
    return { ok: false, error: '无法启动语音识别：' + err.message };
  }
  let buf = '';
  const handle = (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '').trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      if (line.startsWith('RESULT:')) { const raw = line.slice(7); const idx = raw.indexOf('|'); const text = (idx >= 0 ? raw.slice(0, idx) : raw).trim(); const confidence = idx >= 0 ? Number(raw.slice(idx + 1)) : 0; if (text) send('speech:result', { text, confidence: Number.isFinite(confidence) ? confidence : 0 }); }
      else if (line === 'READY') send('speech:ready', {});
      else if (line === 'DONE') send('speech:end', { reason: 'done' });
    }
  };
  proc.stdout.on('data', handle);
  let errBuf = '';
  proc.stderr.on('data', (chunk) => { errBuf += chunk.toString('utf8'); });
  proc.on('error', (err) => {
    proc = null;
    send('speech:error', { message: err.message });
    send('speech:end', { reason: 'error' });
  });
  proc.on('exit', (code) => {
    proc = null;
    const err = errBuf.trim();
    if (err) send('speech:error', { message: err.replace(/^ERR:/, '').slice(0, 200) });
    if (!stopping) send('speech:end', { reason: code === 0 ? 'done' : 'error', code });
    stopping = false;
  });
  return { ok: true };
}

module.exports = { start, stop };
