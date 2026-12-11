/**
 * 小红书抓取助手 - content script（插件桥接层）
 * 职责：轮询本地 Web 服务领取任务；在页面内操作搜索/筛选/抓取；回报进度与结果。
 * 任务编排与界面都在本地 Web 服务，插件只提供浏览器能力。
 */
(() => {
  'use strict';

  const SERVICE = 'http://127.0.0.1:8765';
  // workerId 存 sessionStorage：tab 刷新/跳转后保持同一身份，任务才能续跑
  let WORKER_ID;
  try {
    WORKER_ID = sessionStorage.getItem('xhs_worker_id');
  } catch (_) { WORKER_ID = null; }
  if (!WORKER_ID) {
    WORKER_ID = 'worker-' + Math.random().toString(36).slice(2);
    try { sessionStorage.setItem('xhs_worker_id', WORKER_ID); } catch (_) { /* ignore */ }
  }

  // ---------- 工具 ----------

  function getText(el) {
    if (!el) return '';
    return (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    try { return getComputedStyle(el).visibility !== 'hidden'; } catch (_) { return true; }
  }

  function first(root, selectors) {
    for (const sel of selectors) {
      let el;
      try { el = root.querySelector(sel); } catch (_) { continue; }
      if (el) return el;
    }
    return null;
  }

  function all(root, selectors) {
    for (const sel of selectors) {
      let els;
      try { els = Array.from(root.querySelectorAll(sel)); } catch (_) { continue; }
      if (els.length) return els;
    }
    return [];
  }

  function findByText(root, tags, text, exact = true) {
    for (const tag of tags) {
      let els;
      try { els = Array.from(root.querySelectorAll(tag)); } catch (_) { continue; }
      for (const el of els) {
        if (!isVisible(el)) continue;
        const t = getText(el);
        if (!t) continue;
        if (exact ? t === text : t.includes(text)) return el;
      }
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 模拟人为操作间隔：基础时长 + 随机抖动 + 偶发长停顿，避免固定频率
  async function humanPause(base = 800, spread = 500) {
    let ms = base + (Math.random() * 2 - 1) * spread;
    if (Math.random() < 0.15) ms += 1200 + Math.random() * 1800;
    await sleep(Math.max(250, Math.round(ms)));
  }

  // 模拟真实鼠标点击：派发 mousemove → mousedown → mouseup → click，带随机坐标与按下时长
  async function humanClick(el) {
    if (!el) return false;
    try { el.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch (_) { /* ignore */ }
    await sleep(80 + Math.random() * 160);
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width * (0.25 + Math.random() * 0.5);
    const y = rect.top + rect.height * (0.25 + Math.random() * 0.5);
    const base = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
    el.dispatchEvent(new MouseEvent('mousemove', { ...base, buttons: 0 }));
    await sleep(50 + Math.random() * 100);
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1, detail: 1 }));
    await sleep(60 + Math.random() * 130);
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0, detail: 1 }));
    el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0, detail: 1 }));
    return true;
  }

  // 逐字模拟键盘输入：每个字符派发 keydown → keypress → input → keyup，不直接整体赋值
  async function humanType(input, text) {
    const proto = input.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    await humanClick(input);
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await humanPause(200, 120);

    for (const ch of String(text)) {
      const key = ch;
      const code = ch === ' ' ? 'Space' : (/[a-zA-Z0-9]/.test(ch) ? 'Key' + ch.toUpperCase() : 'Unidentified');
      const keyCode = ch.charCodeAt(0);
      const evtOpts = { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, view: window };
      input.dispatchEvent(new KeyboardEvent('keydown', evtOpts));
      input.dispatchEvent(new KeyboardEvent('keypress', evtOpts));
      setter.call(input, input.value + ch);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', evtOpts));
      await sleep(45 + Math.random() * 85);
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // 模拟按下回车键触发搜索
  async function humanEnter(input) {
    const evtOpts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, view: window };
    input.dispatchEvent(new KeyboardEvent('keydown', evtOpts));
    await sleep(40 + Math.random() * 60);
    input.dispatchEvent(new KeyboardEvent('keypress', evtOpts));
    input.dispatchEvent(new KeyboardEvent('keyup', evtOpts));
  }

  function waitFor(fn, timeout = 8000, interval = 250) {
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        let value = null;
        try { value = fn(); } catch (_) { /* ignore */ }
        if (value) return resolve(value);
        if (Date.now() - start >= timeout) return resolve(null);
        setTimeout(tick, interval);
      };
      tick();
    });
  }

  function noteIdFrom(href) {
    if (!href) return '';
    const match = String(href).match(/\/(?:explore|discovery\/item)\/([0-9a-fA-F]{16,})/);
    if (match) return match[1];
    const long = String(href).match(/([0-9a-fA-F]{24})/);
    return long ? long[1] : '';
  }

  // ---------- 与服务通信 ----------

  // 通过 background 代理访问本地服务：content script 在 https 页面直接 fetch http 会被混合内容策略拦截
  async function apiGet(path) {
    const res = await chrome.runtime.sendMessage({ action: 'apiGet', path });
    if (!res || !res.ok) throw new Error((res && res.error) || 'apiGet failed');
    return res.data;
  }

  async function apiPost(path, body) {
    const res = await chrome.runtime.sendMessage({ action: 'apiPost', path, body });
    if (!res || !res.ok) throw new Error((res && res.error) || 'apiPost failed');
    return res.data;
  }

  function report(phase, message, done, total) {
    return apiPost('/api/progress', { phase, message, done, total }).catch(() => {});
  }

  // ---------- 抓取选择器 ----------

  const CARD_SELECTORS = [
    'section.note-item', 'div.note-item', '[data-note-id]',
    'section[class*="note-item"]', 'div[class*="note-item"]',
    '[class*="noteCard"]', '[class*="note-card"]', '[class*="note_item"]'
  ];
  const LINK_SELECTORS = [
    'a.cover', 'a[href*="/explore/"]', 'a[href*="/search_result/"]',
    'a[href*="/discovery/item/"]', 'a[href*="xsec_token"]'
  ];
  const NOTE_LINK_SELECTOR = 'a[href*="/explore/"], a[href*="/search_result/"], a[href*="/discovery/item/"], a[href*="xsec_token"]';

  function findNoteLinks() {
    try { return Array.from(document.querySelectorAll(NOTE_LINK_SELECTOR)); } catch (_) { return []; }
  }

  function toDetailUrl(url, noteId) {
    if (!noteId) return url;
    try {
      const u = new URL(url, location.href);
      u.pathname = '/explore/' + noteId; // 保留 query（含 xsec_token），详情页据此判定
      return u.href;
    } catch (_) {
      return 'https://www.xiaohongshu.com/explore/' + noteId;
    }
  }
  const TITLE_SELECTORS = ['.footer .title span', '.footer a.title span', 'a.title span', '.title span', '.title'];
  const DESC_SELECTORS = ['.footer .desc', '.desc', '.note-desc', '[class*="desc"]'];
  const AUTHOR_SELECTORS = ['.author .name', '.author-wrapper .name', '.author span.name', '.name'];
  const LIKE_SELECTORS = ['.like-wrapper .count', '.like-wrapper span', '[class*="like"] [class*="count"]'];
  const COVER_SELECTORS = ['.cover img', 'img[class*="cover"]', 'img'];
  const TIME_SELECTORS = [
    '.author .time', '.author-wrapper .time', '.footer .time', '.info .time',
    'span.time', 'div.time', '[class*="time"]', '[class*="date"]',
    '[class*="publishTime"]', '[class*="publish-time"]', '.date'
  ];
  // 从一段文本里挑出像发布时间的片段（绝对日期优先，其次相对时间）
  function pickDateText(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return '';
    const m = t.match(/\d{4}[-.]\d{1,2}[-.]\d{1,2}(?:\s+\d{1,2}:\d{2})?/) ||
              t.match(/\d{1,2}[-.]\d{1,2}(?:\s+\d{1,2}:\d{2})?/) ||
              t.match(/(今天|昨天|前天|\d+\s*(天|小时|分钟|周|个月)前|刚刚|编辑于\s*\d+[-.]\d+[-.]\d+)/);
    return m ? m[0] : '';
  }
  // 提取帖子发布时间：先在候选元素里找日期文本，再退回整块卡片/正文文本里找
  function extractPostTime(root, fallbackText) {
    let best = '';
    for (const sel of TIME_SELECTORS) {
      let els = [];
      try { els = Array.from(root.querySelectorAll(sel)); } catch (_) { continue; }
      for (const el of els) {
        if (inNonContentArea(el)) continue;
        const d = pickDateText(getText(el));
        if (d) { if (!best || /\d{4}/.test(d)) best = d; }
      }
      if (best && /\d{4}/.test(best)) break;
    }
    if (!best && fallbackText) best = pickDateText(fallbackText);
    return best;
  }

  // 判断元素是否位于评论区（评论里的图片/文字不属于帖子正文）
  function inNonContentArea(el) {
    if (!el || !el.closest) return false;
    return !!el.closest([
      '[class*="comment"]', '[class*="Comment"]', '[id*="comment"]',
      '[class*="comments"]', '[class*="reply"]', '[class*="Reply"]'
    ].join(','));
  }

  // 图文笔记：提取封面/图片上的文字（仅正文区，排除评论区）。
  // 1) DOM 可达部分：alt / title / aria-label / 图注 / 图片文字层
  // 2) 烧录进图片像素的大字：把图片 URL 交给本地服务用 Vision OCR 识别
  function extractImageTextSync() {
    const parts = [];
    const seen = new Set();
    const add = (t) => {
      t = String(t || '').replace(/\s+/g, ' ').trim();
      if (t && t.length <= 200 && !seen.has(t)) { seen.add(t); parts.push(t); }
    };
    for (const img of Array.from(document.querySelectorAll('img'))) {
      if (inNonContentArea(img)) continue;
      add(img.getAttribute('alt'));
      add(img.getAttribute('title'));
      add(img.getAttribute('aria-label'));
    }
    const capSelectors = [
      'figcaption', '[class*="caption"]', '[class*="image-desc"]',
      '[class*="img-desc"]', '[class*="picture-desc"]', '[class*="note-text"]'
    ];
    for (const sel of capSelectors) {
      let els = [];
      try { els = Array.from(document.querySelectorAll(sel)); } catch (_) { continue; }
      for (const el of els) {
        if (inNonContentArea(el)) continue;
        add(getText(el));
      }
    }
    return { parts, seen };
  }

  // 收集详情页【正文】图片 URL：优先小红书正文轮播容器，严格排除评论区图片。
  // 小红书正文图通常在 note-slider/swiper 内；取不到才退回正文区（仍排除评论）。
  function collectDetailImageUrls(limit = 4) {
    const urls = [];
    const seen = new Set();
    const pick = (img) => {
      if (!img || inNonContentArea(img)) return;
      let u = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-original');
      if (!u) {
        const srcset = img.getAttribute('srcset') || '';
        if (srcset) u = srcset.split(',').pop().trim().split(' ')[0];
      }
      if (!u || seen.has(u)) return;
      if (!/^https?:\/\//i.test(u)) return;
      if (/\.(svg|gif)(\?|$)/i.test(u)) return;
      seen.add(u); urls.push(u);
    };
    const collectFrom = (root) => {
      for (const img of Array.from(root.querySelectorAll('img'))) {
        pick(img);
        if (urls.length >= limit) break;
      }
    };

    // 1) 正文轮播容器（最可靠，天然不含评论）
    const gallerySelectors = [
      '[class*="note-slider"]', '[class*="swiper"]', '[class*="carousel"]',
      '[class*="detail-image"]', '[class*="image-container"]'
    ];
    for (const sel of gallerySelectors) {
      const els = all(document, [sel]);
      for (const root of els) { collectFrom(root); if (urls.length >= limit) break; }
      if (urls.length >= limit) break;
    }
    // 2) 退回正文主区（排除评论/作者区）
    if (!urls.length) {
      const main = first(document, ['#note-container', '[class*="note-container"]', 'main', 'article']);
      if (main) collectFrom(main);
    }
    return urls.slice(0, limit);
  }

  async function ocrImage(url) {
    try {
      const res = await chrome.runtime.sendMessage({ action: 'apiPost', path: '/api/ocr', body: { url } });
      if (res && res.ok && res.data && res.data.ok && res.data.text) return res.data.text.trim();
    } catch (_) { /* ignore */ }
    return '';
  }

  async function extractImageText() {
    const { parts, seen } = extractImageTextSync();
    const urls = collectDetailImageUrls(4);
    for (const u of urls) {
      const text = await ocrImage(u);
      if (!text) continue;
      for (const line of text.split('\n')) {
        const s = line.replace(/\s+/g, ' ').trim();
        if (s && s.length <= 200 && !seen.has(s)) { seen.add(s); parts.push(s); }
      }
    }
    return parts.join('\n');
  }

  function pageType() {
    const path = location.pathname || '';
    // 单条笔记页（可能落在 /explore/<id> 或 /search_result/<id>）优先判为 detail
    if (/\/explore\/[0-9a-fA-F]/i.test(path) || /\/discovery\/item\//i.test(path)) return 'detail';
    if (/\/search_result\/[0-9a-fA-F]{16,}/i.test(path)) return 'detail';
    if (/search_result/i.test(path)) return 'search';
    if (/explore/i.test(path) || path === '/') return 'explore';
    return 'other';
  }

  function scrapeCards() {
    let cards = all(document, CARD_SELECTORS);
    // 兜底：标准卡片选择器落空时，用笔记链接反推卡片容器（小红书前端结构常变）
    if (!cards.length) {
      const links = findNoteLinks();
      const parents = new Set();
      for (const a of links) {
        let p = a;
        for (let i = 0; i < 6 && p && p !== document.body; i++) {
          p = p.parentElement;
          if (p && p.querySelectorAll(NOTE_LINK_SELECTOR).length >= 1) { parents.add(p); break; }
        }
      }
      cards = Array.from(parents);
    }
    const results = [];
    const seen = new Set();
    for (const card of cards) {
      const linkEl = first(card, LINK_SELECTORS) || (card.matches && card.matches(NOTE_LINK_SELECTOR) ? card : null);
      const href = linkEl ? (linkEl.getAttribute('href') || '') : '';
      let url = '';
      if (href) { try { url = new URL(href, location.href).href; } catch (_) { url = href; } }
      const noteId = noteIdFrom(href) || card.getAttribute('data-note-id') || noteIdFrom(url);
      const title = getText(first(card, TITLE_SELECTORS));
      const desc = getText(first(card, DESC_SELECTORS));
      const author = getText(first(card, AUTHOR_SELECTORS));
      const likes = getText(first(card, LIKE_SELECTORS));
      const coverEl = first(card, COVER_SELECTORS);
      const cover = coverEl ? (coverEl.getAttribute('src') || coverEl.getAttribute('data-src') || '') : '';
      if (!title && !desc && !noteId) continue;
      const key = noteId || url || `${title}|${author}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const time = extractPostTime(card, [title, desc, author, getText(card)].join(' '));
      results.push({ noteId, title, desc, author, likes, time, url, cover, source: pageType(), collectedAt: new Date().toISOString() });
    }
    return results;
  }

  // ---------- 搜索与筛选 ----------

  function searchUrl(keyword) {
    return 'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(keyword);
  }

  // 先在搜索框模拟真人输入并回车；若页面未跳转到结果页，交由 background 真实导航兜底。
  async function performSearch(keyword) {
    const input = first(document, [
      'input[placeholder*="搜索"]', 'input[placeholder*="搜"]', 'input#search-input',
      '[class*="search"] input[type="text"]', 'header input[type="text"]', 'input[type="text"]'
    ]);
    if (input) {
      try {
        await humanType(input, keyword);
        await humanPause(350, 200);
        await humanEnter(input);
        // 等待 SPA 路由跳转到搜索结果页
        const jumped = await waitFor(() => /search_result/i.test(location.pathname), 4000, 250);
        if (jumped) return 'input';
      } catch (_) { /* 继续走导航兜底 */ }
    }
    // 兜底：交由 background 用 tabs.update 真实导航（避免在当前上下文 location.href 导致任务中断）
    try {
      await chrome.runtime.sendMessage({ action: 'navigateTo', url: searchUrl(keyword) });
    } catch (_) {
      location.href = searchUrl(keyword);
    }
    return 'navigate';
  }

  // URL 里的 keyword 可能被编码多次（如 %25E5... → %E5... → 中文），解到稳定为止
  function deepDecode(s) {
    let cur = String(s || '');
    for (let i = 0; i < 5; i++) {
      let next;
      try { next = decodeURIComponent(cur); } catch (_) { break; }
      if (next === cur) break;
      cur = next;
    }
    return cur;
  }

  function urlKeyword() {
    const raw = (location.search.match(/[?&]keyword=([^&]*)/) || [])[1] || '';
    return deepDecode(raw);
  }

  // 页面诊断：搜索就绪失败时上报，便于定位小红书前端结构变化
  function searchDiagnostics(keyword) {
    return [
      'url=' + location.href.slice(0, 160),
      'title=' + (document.title || '').slice(0, 60),
      'keyword=' + keyword + ' / urlKeyword=' + urlKeyword(),
      'cards=' + all(document, CARD_SELECTORS).length,
      'noteLinks=' + findNoteLinks().length
    ].join(' | ');
  }

  // 等待搜索结果页真正就绪：URL 是搜索页 + 页面上出现笔记（卡片或详情链接）。
  // keyword 仅作弱校验：URL 未带 keyword 参数时不拦；带了的经多次解码后仍明显不符才拦。
  async function waitForSearchReady(keyword, timeout = 22000) {
    return waitFor(() => {
      if (!/search_result/i.test(location.pathname)) return false;
      const kw = urlKeyword();
      if (kw && keyword && !kw.includes(keyword) && !keyword.includes(kw)) return false;
      const cards = all(document, CARD_SELECTORS);
      const links = findNoteLinks();
      return cards.length > 0 || links.length > 0;
    }, timeout, 300);
  }

  const FILTER_LABELS = {
    sortBy: '排序依据', noteType: '笔记类型', publishTime: '发布时间',
    searchScope: '搜索范围', location: '位置距离'
  };

  async function applyFilters(filters = {}) {
    const applied = [];
    let panel = first(document, [
      '[class*="filter-panel"]', '[class*="filterPanel"]',
      '[class*="filter-container"]', '[class*="filter-wrapper"]'
    ]);
    if (!isVisible(panel)) {
      const trigger = findByText(document, ['button', 'span', 'div'], '筛选', false) ||
        findByText(document, ['button', 'span', 'div'], '已筛选', false);
      if (trigger) {
        await humanClick(trigger);
        await humanPause(500, 250);
        panel = first(document, ['[class*="filter-panel"]', '[class*="filterPanel"]', '[class*="filter-container"]']);
      }
    }
    const scope = isVisible(panel) ? panel : document.body;

    for (const [key, label] of Object.entries(FILTER_LABELS)) {
      const value = filters[key];
      if (!value || value === '不限') continue;
      const labelEl = findByText(scope, ['div', 'span', 'p', 'label'], label, true);
      if (!labelEl) continue;
      let group = labelEl.parentElement;
      for (let i = 0; i < 4 && group; i++) {
        if (findByText(group, ['button', 'span', 'div'], value, true)) break;
        group = group.parentElement;
      }
      if (!group) continue;
      const option = findByText(group, ['button', 'span', 'div'], value, true);
      if (option && option !== labelEl) {
        await humanClick(option);
        applied.push(`${label}：${value}`);
        await humanPause(600, 300);
      }
    }

    const collapse = findByText(document, ['button', 'span', 'div'], '收起', true);
    if (collapse) await humanClick(collapse);
    // 等筛选后的结果重新渲染
    await humanPause(1800, 700);
    return applied;
  }

  // ---------- 任务执行 ----------

  let currentTask = null;
  let stopped = false;

  async function checkStop() {
    try {
      const cmd = await apiGet('/api/command?workerId=' + WORKER_ID);
      if (cmd.command === 'stop') stopped = true;
    } catch (_) { /* ignore */ }
    return stopped;
  }

  async function runTask(task, startPhase) {
    currentTask = task;
    stopped = false;
    const { keyword, filters, maxCount } = task;
    const limit = maxCount > 0 ? maxCount : 0;
    const phase = startPhase || 'start';

    try {
      // 1) 搜索阶段：页面尚未在搜索结果页时才执行（导航跳转后会由新页面从断点续跑）
      if (phase === 'start' || phase === 'search' || phase === 'filter') {
        if (!/search_result/i.test(location.pathname)) {
          await report('search', `正在搜索「${keyword}」…`, 0, 0);
          const how = await performSearch(keyword);
          if (how === 'navigate') {
            // background 已发起跳转，本页上下文即将销毁；标记阶段，交由新页面续跑
            await report('search', '已跳转搜索页，等待加载…', 0, 0);
            return;
          }
        }
        const ready = await waitForSearchReady(keyword, 25000);
        if (!ready) {
          const diag = searchDiagnostics(keyword);
          await report('error', '搜索结果未出现（' + diag + '）', 0, 0);
          await apiPost('/api/finish', { status: 'error', message: '搜索未成功触发，未开始采集；' + diag });
          return;
        }
        if (await checkStop()) return finishStopped();

        // 2) 筛选
        await report('filter', '正在应用筛选条件…', 0, 0);
        const applied = await applyFilters(filters || {});
        if (applied.length) await report('filter', '已应用筛选：' + applied.join('、'), 0, 0);
        if (await checkStop()) return finishStopped();
      }

      // 3) 抓列表（滚动加载更多，接近真人浏览节奏）
      await report('list', '正在抓取笔记列表…', 0, 0);
      let notes = [];
      const seen = new Set();
      for (let round = 0; round < 6; round++) {
        for (const note of scrapeCards()) {
          const key = note.noteId || note.url || `${note.title}|${note.author}`;
          if (seen.has(key)) continue;
          seen.add(key);
          notes.push(note);
        }
        if (limit > 0 && notes.length >= limit) break;
        if (round < 5) {
          window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' });
          await humanPause(1100, 600);
        }
      }
      if (limit > 0 && notes.length > limit) notes = notes.slice(0, limit);
      await report('list', `列表共 ${notes.length} 条，开始抓取详情`, 0, notes.length);
      if (await checkStop()) return finishStopped();

      // 4) 逐条抓详情（随机化节奏），边抓边回报
      const results = [];
      for (let i = 0; i < notes.length; i++) {
        if (await checkStop()) return finishStopped();
        const note = notes[i];
        const item = {
          noteId: note.noteId || '', title: note.title || '', content: note.desc || '',
          author: note.author || '', likes: note.likes || '', time: note.time || '', url: note.url || '',
          cover: note.cover || '', collectedAt: new Date().toISOString()
        };

        if (note.url) {
          const detailUrl = toDetailUrl(note.url, note.noteId);
          let detail = { ok: false };
          try {
            detail = await chrome.runtime.sendMessage({ action: 'fetchDetail', url: detailUrl });
          } catch (_) { /* ignore */ }
          if (detail && detail.ok && detail.data) {
            const d = detail.data;
            item.title = d.title || item.title;
            item.content = d.content || d.desc || item.content;
            item.author = d.author || item.author;
            item.likes = d.likes || item.likes;
            item.time = d.time || item.time;
            item.collects = d.collects || '';
            item.comments = d.comments || '';
            // 图文帖封面文字：单独保留，并并入正文（去重）
            const coverText = d.coverText || '';
            if (coverText) {
              item.coverText = coverText;
              const extra = coverText.split('\n').filter((t) => {
                const s = t.trim();
                return s && !item.content.includes(s) && s !== item.title;
              });
              if (extra.length) item.content = [item.content, extra.join('\n')].filter(Boolean).join('\n');
            }
          }
        }

        await apiPost('/api/result', { item }).catch(() => {});
        results.push(item);
        await report('detail', `已抓取 ${results.length}/${notes.length} 条`, results.length, notes.length);
        await humanPause(900, 600);
      }

      await apiPost('/api/finish', { status: 'done', message: `完成，共 ${results.length} 条` });
    } catch (err) {
      await apiPost('/api/finish', { status: 'error', message: '任务出错：' + String(err) }).catch(() => {});
    } finally {
      currentTask = null;
    }
  }

  async function finishStopped() {
    await apiPost('/api/finish', { status: 'stopped', message: '已手动停止' }).catch(() => {});
    currentTask = null;
  }

  // ---------- 轮询任务 ----------

  let polling = false;
  async function poll() {
    if (polling || currentTask) return;
    polling = true;
    try {
      const cmd = await apiGet('/api/command?workerId=' + WORKER_ID);
      if ((cmd.command === 'run' || cmd.command === 'resume') && cmd.task) {
        runTask(cmd.task, cmd.phase);
      }
    } catch (_) { /* 服务未启动 */ }
    polling = false;
  }

  setInterval(poll, 1200);
  poll();

  // 页面内原能力仍保留，供调试/兼容
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.action !== 'string') return;
    if (message.action === 'ping') {
      sendResponse({ ok: true, url: location.href, title: document.title, type: pageType() });
      return;
    }
    if (message.action === 'scrape') {
      (async () => {
        const type = pageType();
        let data;
        if (type === 'detail') {
          const body = getText(first(document, ['#detail-desc', '.detail-desc', '[class*="detail-desc"]', '[class*="desc"]']));
          const coverText = await extractImageText();
          data = [{
            noteId: noteIdFrom(location.href) || location.pathname.split('/').filter(Boolean).pop() || '',
            title: getText(first(document, ['#detail-title', '.detail-title', 'h1'])),
            content: body,
            desc: body,
            author: getText(first(document, ['.author-container .username', '.username'])),
            likes: getText(first(document, ['.like-count', '[class*="like"] [class*="count"]'])),
            time: extractPostTime(document, document.body ? getText(document.body).slice(0, 3000) : ''),
            coverText,
            collects: '', comments: '', url: location.href, source: 'detail', collectedAt: new Date().toISOString()
          }];
        } else {
          data = scrapeCards();
        }
        sendResponse({ ok: true, type, data, url: location.href, title: document.title });
      })();
      return true;
    }
  });
})();
