/**
 * 本地控制台前端逻辑
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    badge: $('plugin-badge'),
    keyword: $('keyword'),
    sort: $('filter-sort'),
    time: $('filter-time'),
    type: $('filter-type'),
    scope: $('filter-scope'),
    location: $('filter-location'),
    maxCount: $('max-count'),
    btnStart: $('btn-start'),
    btnStop: $('btn-stop'),
    hint: $('hint'),
    stStatus: $('st-status'),
    stPhase: $('st-phase'),
    stProgress: $('st-progress'),
    stMessage: $('st-message'),
    progressBar: $('progress-bar'),
    resultCount: $('result-count'),
    results: $('results'),
    empty: $('empty'),
    btnJson: $('btn-json'),
    btnCsv: $('btn-csv'),
    btnCopy: $('btn-copy'),
    btnReset: $('btn-reset'),
    toast: $('toast')
  };

  let lastResultsJson = '';
  let toastTimer = null;

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  async function api(path, options) {
    const res = await fetch(path, options);
    return res.json();
  }

  function post(path, body) {
    return api(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }

  const STATUS_MAP = {
    idle: '空闲', queued: '排队中', running: '采集中',
    done: '已完成', stopped: '已停止', error: '出错'
  };

  function render(state) {
    // 插件连接状态：扩展进程在线；worker 需另开小红书页面才就绪
    if (state.pluginOnline) {
      els.badge.textContent = state.workerOnline ? '插件已连接 · 采集器就绪' : '插件已连接 · 待打开小红书';
      els.badge.className = 'badge badge-on';
    } else {
      els.badge.textContent = '插件未连接';
      els.badge.className = 'badge badge-off';
    }

    // 状态
    els.stStatus.textContent = STATUS_MAP[state.status] || state.status;
    els.stPhase.textContent = state.progress.phase || '-';
    els.stProgress.textContent = `${state.progress.done || 0} / ${state.progress.total || 0}`;
    els.stMessage.textContent = state.message || '-';

    const busy = state.status === 'running' || state.status === 'queued';
    els.btnStart.disabled = busy;
    els.btnStop.disabled = !busy;
    els.hint.className = 'hint' + (state.status === 'queued' && !state.workerOnline ? ' hint-warn' : '');
    els.hint.textContent = busy
      ? (state.status === 'queued' && !state.workerOnline
          ? '任务排队中，但没有采集器在线：请在浏览器打开并登录一个小红书页面，任务会被自动领取。若已打开，请刷新该页面（Cmd+R）并确认扩展已重新加载。'
          : '任务进行中：请在已打开的、登录状态的小红书页面等待插件自动操作。可随时点「停止」。')
      : (!state.pluginOnline
          ? '插件未连接：请确认浏览器已加载扩展且本地服务已启动（扩展通过后台心跳上报在线）。'
          : (!state.workerOnline
            ? '扩展已在线，但尚未检测到采集器：请在浏览器打开并登录一个小红书页面（可停留在任意页）。'
            : '插件与采集器均已就绪。填写关键字与筛选条件后即可开始任务。'));

    const pct = state.progress.total
      ? Math.min(100, Math.round(state.progress.done / state.progress.total * 100))
      : (busy ? 5 : 0);
    els.progressBar.style.width = pct + '%';

    // 结果
    const results = state.results || [];
    els.resultCount.textContent = results.length;
    els.empty.hidden = results.length > 0;
    const json = JSON.stringify(results);
    if (json !== lastResultsJson) {
      lastResultsJson = json;
      els.results.innerHTML = results.map((item, i) => {
        const content = item.content || '';
        const meta = [item.time && `时间：${escapeHtml(item.time)}`,
          item.author && `作者：${escapeHtml(item.author)}`,
          item.likes && `赞 ${escapeHtml(item.likes)}`,
          item.collects && `藏 ${escapeHtml(item.collects)}`,
          item.comments && `评 ${escapeHtml(item.comments)}`].filter(Boolean).join(' · ');
        const link = item.url
          ? `<a class="card-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">打开原帖 →</a>`
          : '';
        return `<div class="card">
          <div class="card-title"><span class="card-index">${i + 1}.</span> ${escapeHtml(item.title || '(无标题)')}</div>
          ${content ? `<div class="card-content" title="点击展开/收起">${escapeHtml(content)}</div>` : ''}
          ${meta ? `<div class="card-meta">${meta}</div>` : ''}
          ${link}
        </div>`;
      }).join('');
    }
  }

  async function poll() {
    try {
      const state = await api('/api/state');
      render(state);
    } catch (_) { /* 服务不可用时忽略 */ }
  }

  els.results.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('card-content')) {
      e.target.classList.toggle('expanded');
    }
  });

  els.btnStart.addEventListener('click', async () => {
    const keyword = els.keyword.value.trim();
    if (!keyword) { toast('请输入搜索关键字'); els.keyword.focus(); return; }
    const num = parseInt(els.maxCount.value, 10);
    const task = {
      keyword,
      filters: {
        sortBy: els.sort.value,
        publishTime: els.time.value,
        noteType: els.type.value,
        searchScope: els.scope.value,
        location: els.location.value
      },
      maxCount: Number.isFinite(num) && num > 0 ? num : 0
    };
    try {
      const res = await post('/api/task', task);
      if (res.ok) { toast('任务已下发'); poll(); }
      else toast('下发失败：' + (res.error || ''));
    } catch (e) { toast('下发失败：' + e); }
  });

  els.btnStop.addEventListener('click', async () => {
    try {
      await post('/api/stop');
      toast('已发送停止指令');
      poll();
    } catch (e) { toast('停止失败：' + e); }
  });

  function safeName(ext) {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
    return `xhs-notes-${stamp}.${ext}`;
  }

  async function currentResults() {
    const state = await api('/api/state');
    return state.results || [];
  }

  function download(name, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  els.btnJson.addEventListener('click', async () => {
    const rows = await currentResults();
    download(safeName('json'), JSON.stringify(rows, null, 2), 'application/json;charset=utf-8');
    toast('已导出 JSON');
  });

  els.btnCsv.addEventListener('click', async () => {
    const rows = await currentResults();
    const cols = ['noteId', 'title', 'content', 'author', 'likes', 'collects', 'comments', 'url', 'collectedAt'];
    const cell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const lines = [cols.map(cell).join(',')];
    rows.forEach((r) => lines.push(cols.map((c) => cell(r[c])).join(',')));
    download(safeName('csv'), '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    toast('已导出 CSV');
  });

  els.btnCopy.addEventListener('click', async () => {
    const rows = await currentResults();
    try {
      await navigator.clipboard.writeText(JSON.stringify(rows, null, 2));
      toast('JSON 已复制');
    } catch (_) { toast('复制失败，请使用导出'); }
  });

  els.btnReset.addEventListener('click', async () => {
    if (!confirm('确定清空当前结果？')) return;
    await post('/api/reset');
    toast('已清空');
    poll();
  });

  poll();
  setInterval(poll, 1000);
})();
