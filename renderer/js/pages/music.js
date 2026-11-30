/* 音乐台页面：把音乐窗口内容嵌入启动器内部（不再弹独立窗口） */
(function () {
  const O = (window.O = window.O || {});
  O.pages = O.pages || {};

  function render(page) {
    page.classList.add('music-page');
    page.style.padding = '0';
    page.style.display = 'flex';
    page.style.flexDirection = 'column';
    page.style.height = 'calc(100vh - 118px)';
    page.style.overflow = 'hidden';

    const frame = document.createElement('iframe');
    frame.id = 'musicFrame';
    frame.src = 'music-window.html';
    frame.style.cssText = 'flex:1;width:100%;height:100%;border:0;border-radius:14px;overflow:hidden;background:#0a0b10;';
    frame.setAttribute('allow', 'autoplay; microphone; display-capture');
    frame.addEventListener('load', () => {
      try {
        const d = frame.contentDocument;
        if (!d) return;
        d.documentElement.classList.add('hide-topright');
        const st = d.createElement('style');
        st.textContent = '#top .top-right{display:none!important} body{padding-top:4px!important}';
        d.head.appendChild(st);
      } catch (_) { /* ignore */ }
    });
    page.appendChild(frame);

    // 把「一起听同步命令」转发给内嵌音乐台
    if (!O.__musicBridgeInstalled) {
      O.__musicBridgeInstalled = true;
      try {
        O.api.on('together:cmd', (cmd) => {
          const f = document.getElementById('musicFrame');
          if (f && f.contentWindow) f.contentWindow.postMessage({ __dshTogetherCmd: cmd || {} }, '*');
        });
      } catch (_) { /* ignore */ }
    }

    return () => {
      try { frame.remove(); } catch (_) { /* ignore */ }
    };
  }

  O.pages.music = { render };
})();
