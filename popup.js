(() => {
  'use strict';
  const statusEl = document.getElementById('status');
  const openBtn = document.getElementById('open-console');

  // 打开插件时顺带检查：若任务已排队但没有小红书标签，自动开一个
  try { chrome.runtime.sendMessage({ action: 'checkWorker' }); } catch (_) {}

  // 扩展页同样受混合内容限制，统一走 background 代理访问本地服务
  chrome.runtime.sendMessage({ action: 'apiGet', path: '/api/state' }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      statusEl.textContent = '● 本地服务未启动，请先运行 server.js';
      statusEl.className = 'status status-err';
      return;
    }
    const state = res.data;
    if (state.pluginOnline) {
      statusEl.textContent = '● 本地服务运行中 · 插件已连接';
      statusEl.className = 'status status-ok';
    } else {
      statusEl.textContent = '● 本地服务运行中 · 请打开小红书页面';
      statusEl.className = 'status status-warn';
    }
  });

  openBtn.addEventListener('click', () => {
    try { chrome.tabs.create({ url: 'http://127.0.0.1:8765' }); } catch (_) { /* ignore */ }
  });
})();
