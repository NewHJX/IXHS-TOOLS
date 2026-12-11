/**
 * 小红书抓取助手 - background service worker
 * 作为插件内部能力层：为 content script 提供「打开笔记详情并抓取正文」的能力。
 * 任务编排已迁移到本地 Web 服务，popup 仅做状态展示与入口。
 */
(() => {
  'use strict';

  const SERVICE = 'http://127.0.0.1:8765';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 心跳：告诉本地服务「扩展仍在运行」，与是否打开小红书页面无关
  function heartbeat() {
    return fetch(SERVICE + '/api/heartbeat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }).catch(() => {});
  }

  // 任务已提交但没有采集器时，自动打开一个小红书标签页，让 content script 注入并领取任务。
  // 仅在 queued 状态下触发；已有小红书标签则复用，避免重复开标签。
  let openingWorkerTab = false;
  async function ensureWorkerTab() {
    if (openingWorkerTab) return;
    openingWorkerTab = true;
    try {
      const st = await fetch(SERVICE + '/api/state', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
      if (!st || st.status !== 'queued') return;
      const tabs = await chrome.tabs.query({ url: '*://*.xiaohongshu.com/*' });
      if (tabs.length) return; // 已有小红书标签，worker 会自行注入
      await chrome.tabs.create({ url: 'https://www.xiaohongshu.com/', active: false });
    } catch (_) { /* ignore */ } finally {
      openingWorkerTab = false;
    }
  }

  function tick() {
    heartbeat();
    ensureWorkerTab();
  }
  tick();
  if (chrome.alarms) {
    chrome.alarms.create('xhs-heartbeat', { periodInMinutes: 0.1 });
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === 'xhs-heartbeat') tick();
    });
  }

  // 代理 content script 与本地服务的通信。
  // content script 运行在 https 页面，直接 fetch http://127.0.0.1 会被混合内容策略拦截；
  // 由 service worker（具备 localhost 权限）代为请求即可绕过。
  async function proxyGet(path) {
    const res = await fetch(SERVICE + path, { cache: 'no-store' });
    return res.json();
  }

  async function proxyPost(path, body) {
    const res = await fetch(SERVICE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
    return res.json();
  }

  async function waitForLoad(tabId, timeout = 15000) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = async () => {
        if (Date.now() - start >= timeout) return resolve(false);
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab.status === 'complete') return resolve(true);
        } catch (_) { return resolve(false); }
        setTimeout(check, 250);
      };
      check();
    });
  }

  async function pingWithRetry(tabId, retries = 20) {
    for (let i = 0; i < retries; i++) {
      try {
        const res = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
        if (res && res.ok) return true;
      } catch (_) { /* not ready */ }
      await sleep(350);
    }
    return false;
  }

  async function fetchDetail(url) {
    let tabId = null;
    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      await waitForLoad(tabId, 15000);
      const ready = await pingWithRetry(tabId, 20);
      if (!ready) return { ok: false, error: '详情页未就绪' };
      const res = await chrome.tabs.sendMessage(tabId, { action: 'scrape' });
      if (res && res.ok && res.data && res.data[0]) return { ok: true, data: res.data[0] };
      return { ok: false, error: (res && res.error) || '抓取详情失败' };
    } catch (err) {
      return { ok: false, error: String(err) };
    } finally {
      if (tabId !== null) {
        try { await chrome.tabs.remove(tabId); } catch (_) { /* ignore */ }
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.action !== 'string') return;
    if (message.action === 'checkWorker') {
      ensureWorkerTab().then(() => sendResponse({ ok: true }));
      return true;
    }
    if (message.action === 'fetchDetail') {
      fetchDetail(message.url)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    // 用 background 导航标签页：真实跳转由扩展发起，不受页面脚本上下文限制
    if (message.action === 'navigateTo') {
      chrome.tabs.update(message.tabId || (sender.tab && sender.tab.id), { url: message.url }, () => {
        sendResponse({ ok: !chrome.runtime.lastError });
      });
      return true;
    }

    if (message.action === 'apiGet') {
      proxyGet(message.path)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }

    if (message.action === 'apiPost') {
      proxyPost(message.path, message.body)
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
  });
})();
