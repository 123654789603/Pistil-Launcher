'use strict';
/* 任务进度：主进程任意耗时任务向渲染层推送统一进度 */
const { send, getWindow } = require('./bus');
const { uid } = require('./util');

const active = new Map();
const refs = new Map();
let lastCliLog = 0;

function createTask({ id, title, scope = 'task', total = 0 }) {
  const taskId = id || 'task-' + uid(10);
  const startedAt = Date.now();
  const state = { id: taskId, title, scope, percent: 0, detail: '', speed: 0, status: 'running', startedAt, total };
  active.set(taskId, state);
  emit(state);

  function emit(patch) {
    Object.assign(state, patch || {});
    state.elapsed = Date.now() - startedAt;
    send('task:progress', { ...state });
    // 无窗口（CLI 模式）时把进度打到控制台，便于脚本/排错观察
    if (!getWindow()) {
      const now = Date.now();
      if (now - lastCliLog > 2000 || state.status !== 'running') {
        lastCliLog = now;
        console.log(`[task] ${state.title || ''} ${Math.round(state.percent || 0)}% ${state.detail || ''}`);
      }
    }
  }

  let cancelled = false;
  const cancelHandlers = new Set();
  const api = {
    id: taskId,
    get state() { return { ...state }; },
    get cancelled() { return cancelled; },
    onCancel(fn) { try { cancelHandlers.add(fn); } catch (_) { /* ignore */ } },
    throwIfCancelled() { if (cancelled) throw new Error('已取消'); },
    update(patch) {
      const next = { ...patch };
      if (typeof next.percent === 'number') next.percent = Math.max(0, Math.min(100, next.percent));
      emit(next);
    },
    /** 由 net.downloadMany 的进度回调直接喂进来 */
    onDownload(p) {
      emit({ percent: p.percent, detail: `${p.files}/${p.totalFiles} 个文件`, speed: p.speed, label: p.label });
    },
    done(patch = {}) {
      emit({ percent: 100, status: 'done', ...patch });
      setTimeout(() => active.delete(taskId), 4000);
    },
    fail(err) {
      emit({ status: 'error', detail: (err && err.message) || String(err) });
      setTimeout(() => active.delete(taskId), 8000);
    },
    _cancel() {
      if (cancelled || state.status !== 'running') return false;
      cancelled = true;
      for (const fn of cancelHandlers) { try { fn(); } catch (_) { /* ignore */ } }
      emit({ status: 'cancelled', detail: '已取消' });
      setTimeout(() => { active.delete(taskId); refs.delete(taskId); }, 3000);
      return true;
    }
  };
  refs.set(taskId, api);
  return api;
}

function cancelTask(id) {
  const ref = refs.get(id);
  return ref ? ref._cancel() : false;
}

function listTasks() { return [...active.values()]; }

module.exports = { createTask, listTasks, cancelTask };
