/* 渲染层 -> 主进程 IPC 封装 */
(function () {
  const O = (window.O = window.O || {});
  let ipcRenderer = null;
  try { ipcRenderer = require('electron').ipcRenderer; } catch (err) { console.error('IPC 不可用', err); }

  async function invoke(channel, ...args) {
    if (!ipcRenderer) throw new Error('IPC 通道不可用');
    const res = await ipcRenderer.invoke(channel, ...args);
    if (res && res.ok === false) {
      const err = new Error(res.error || '操作失败');
      err.payload = res;
      throw err;
    }
    return res;
  }

  function on(channel, fn) {
    if (!ipcRenderer) return () => {};
    const wrapped = (_evt, payload) => { try { fn(payload); } catch (err) { console.error('事件处理失败', channel, err); } };
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  }

  function send(channel, payload) { if (ipcRenderer) ipcRenderer.send(channel, payload); }

  O.api = { invoke, on, send, hasIpc: !!ipcRenderer };
})();
