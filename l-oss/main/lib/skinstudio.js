'use strict';
/* 皮肤工坊（Skin Studio）：本机自制皮肤的保存 / 读取 / 删除 / 导入 / 导出 / 应用到账号
 * 存到 数据目录/skins/studio/<id>.png + index.json（作品名、时间）
 */
const fs = require('fs');
const path = require('path');
const { dialog } = require('electron');
const paths = require('./paths');
const util = require('./util');
const store = require('./store');

function dir() {
  return util.ensureDir(path.join(paths.root(), 'skins', 'studio'));
}

function indexFile() {
  return path.join(dir(), 'index.json');
}

function loadIndex() {
  const data = util.readJson(indexFile(), { items: [] });
  return Array.isArray(data && data.items) ? data.items : [];
}

function saveIndex(items) {
  util.writeJson(indexFile(), { items });
}

function safeId(name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 32) || '我的皮肤';
}

function decodePng(dataUrl) {
  const m = /^data:image\/png;base64,([\s\S]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('皮肤数据不是 PNG');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 100) throw new Error('皮肤数据太小');
  if (buf.length > 4 * 1024 * 1024) throw new Error('皮肤文件过大');
  return buf;
}

function toDataUrl(buf) {
  return 'data:image/png;base64,' + buf.toString('base64');
}

function list() {
  return {
    items: loadIndex().map((it) => ({
      ...it,
      exists: fs.existsSync(path.join(dir(), it.id + '.png'))
    })),
    dir: dir()
  };
}

function save({ name, dataUrl } = {}) {
  const buf = decodePng(dataUrl);
  const id = safeId(name);
  const file = path.join(dir(), id + '.png');
  fs.writeFileSync(file, buf);
  const items = loadIndex().filter((it) => it.id !== id);
  items.unshift({ id, name: String(name || id).slice(0, 32), updatedAt: Date.now(), bytes: buf.length });
  saveIndex(items);
  return { id, name: String(name || id), bytes: buf.length };
}

function read({ name } = {}) {
  const id = safeId(name);
  const file = path.join(dir(), id + '.png');
  if (!fs.existsSync(file)) throw new Error('找不到这张皮肤：' + id);
  return { name: id, dataUrl: toDataUrl(fs.readFileSync(file)) };
}

function remove({ name } = {}) {
  const id = safeId(name);
  try { fs.rmSync(path.join(dir(), id + '.png'), { force: true }); } catch (_) { /* ignore */ }
  saveIndex(loadIndex().filter((it) => it.id !== id));
  return { id, removed: true };
}

/** 应用到当前账号（启动器展示 + 启动时上传给正版服务器用不到，仅本地展示/存档） */
function apply({ name, model } = {}) {
  const { dataUrl } = read({ name });
  const cur = store.currentAccount && store.currentAccount();
  if (!cur) throw new Error('还没有登录账号，先登录后再应用');
  const acc = { ...cur, skin: dataUrl, skinModel: model === 'slim' ? 'slim' : 'classic' };
  store.setAccount(acc);
  return { account: acc.name || '', name: safeId(name) };
}

/** 从本机文件导入皮肤，返回 dataUrl */
async function importFile() {
  const win = require('electron').BrowserWindow.getFocusedWindow() || require('electron').BrowserWindow.getAllWindows()[0] || null;
  const res = await dialog.showOpenDialog(win, {
    title: '导入皮肤 PNG（64×64 / 128×128）',
    filters: [{ name: 'Minecraft 皮肤', extensions: ['png'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths[0]) return { canceled: true };
  const file = res.filePaths[0];
  const st = fs.statSync(file);
  if (st.size > 4 * 1024 * 1024) throw new Error('文件过大（皮肤应小于 4MB）');
  const buf = fs.readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 文件');
  return { canceled: false, name: path.basename(file, path.extname(file)), dataUrl: toDataUrl(buf), path: file };
}

/** 导出当前画布到 PNG */
async function exportFile({ name, dataUrl } = {}) {
  const buf = decodePng(dataUrl);
  const win = require('electron').BrowserWindow.getFocusedWindow() || require('electron').BrowserWindow.getAllWindows()[0] || null;
  const res = await dialog.showSaveDialog(win, {
    title: '导出皮肤',
    defaultPath: (safeId(name) || 'my-skin') + '.png',
    filters: [{ name: 'PNG 图片', extensions: ['png'] }]
  });
  if (res.canceled || !res.filePath) return { canceled: true };
  fs.writeFileSync(res.filePath, buf);
  return { canceled: false, path: res.filePath };
}

function openDir() {
  const { shell } = require('electron');
  return shell.openPath(dir());
}

module.exports = { list, save, read, remove, apply, importFile, exportFile, openDir, dir };
