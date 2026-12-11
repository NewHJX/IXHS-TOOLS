/**
 * 小红书抓取助手 - 本地 Web 服务（零依赖）
 * 管理页在这里操作；插件 content script 轮询本服务的 /api/command 领取任务并回报。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const PORT = Number(process.env.PORT || 8765);
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const STATE_FILE = path.join(__dirname, 'state.json');
const OCR_BIN = path.join(__dirname, 'ocr-bin');

function blankState() {
  return {
    status: 'idle',
    message: '',
    task: null,
    progress: { phase: '', done: 0, total: 0 },
    results: [],
    stopRequested: false,
    workerId: null,
    taskId: 0,
    lastPollAt: 0,
    lastWorkerPing: 0,
    lastHeartbeat: 0,
    updatedAt: Date.now()
  };
}

let state = blankState();
try {
  if (fs.existsSync(STATE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    state = { ...state, ...saved };
    if (state.status === 'running' || state.status === 'queued') {
      state.status = 'idle';
      state.message = '';
      state.task = null;
      state.progress = { phase: '', done: 0, total: 0 };
      state.results = [];
      state.workerId = null;
      state.stopRequested = false;
    }
  }
} catch (_) { /* 忽略损坏的存档 */ }

let saveTimer = null;
function saveSoon() {
  state.updatedAt = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch (_) { /* ignore */ }
  }, 200);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png'
};

function send(res, code, body, type) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// 用 macOS Vision 对图片做 OCR（识别烧录在图片里的文字）。零 npm 依赖，调用编译好的 ocr-bin。
function runOcr(imagePath) {
  return new Promise((resolve) => {
    if (!fs.existsSync(OCR_BIN)) return resolve({ ok: false, error: 'ocr-bin 不存在，请先在 server 目录执行 swiftc -O ocr.swift -o ocr-bin' });
    execFile(OCR_BIN, [imagePath], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve({ ok: false, error: 'ocr 执行失败: ' + String(err.message || err) });
      try {
        const out = JSON.parse(String(stdout).trim().split('\n').pop());
        resolve(out && out.ok ? { ok: true, text: out.text || '' } : { ok: false, error: (out && out.error) || 'ocr 解析失败' });
      } catch (e) {
        resolve({ ok: false, error: 'ocr 输出解析失败: ' + String(e) });
      }
    });
  });
}

async function downloadImage(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      'Referer': 'https://www.xiaohongshu.com/'
    },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('图片下载失败 HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 100) throw new Error('图片内容过小');
  return buf;
}

async function handleOcr(req, res) {
  const body = await readJson(req);
  const url = String(body.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return send(res, 400, { ok: false, error: 'invalid url' });
  let file = null;
  try {
    const buf = await downloadImage(url);
    file = path.join(os.tmpdir(), 'xhs-ocr-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.img');
    fs.writeFileSync(file, buf);
    // sips 统一转成 PNG，兼容 webp/avif 等 Vision 可能不认的格式
    const png = file + '.png';
    try {
      execFileSyncSafe('sips', ['-s', 'format', 'png', file, '--out', png]);
      fs.unlinkSync(file); file = png;
    } catch (_) { /* 转码失败就用原图试 */ }
    const result = await runOcr(file);
    return send(res, 200, result);
  } catch (e) {
    return send(res, 200, { ok: false, error: String(e && e.message || e) });
  } finally {
    if (file) { try { fs.unlinkSync(file); } catch (_) {} }
  }
}

function execFileSyncSafe(cmd, args) {
  const { execFileSync } = require('child_process');
  return execFileSync(cmd, args, { timeout: 15000, stdio: 'ignore' });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'not found' });
    send(res, 200, buf, MIME[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');

  try {
    if (req.method === 'GET' && !p.startsWith('/api/')) return serveStatic(req, res, p);

    if (p === '/api/heartbeat' && req.method === 'POST') {
      state.lastHeartbeat = Date.now();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/ocr' && req.method === 'POST') {
      return await handleOcr(req, res);
    }

    if (p === '/api/state' && req.method === 'GET') {
      const now = Date.now();
      const pluginOnline = (now - state.lastHeartbeat < 90000) || (now - state.lastPollAt < 8000);
      const workerOnline = now - state.lastPollAt < 8000;
      const view = { ...state, pluginOnline, workerOnline };
      if (state.status === 'queued' && !workerOnline) {
        view.message = '任务已排队：当前没有采集器在线，请打开并登录一个小红书页面，任务会自动开始。';
      }
      return send(res, 200, view);
    }

    if (p === '/api/task' && req.method === 'POST') {
      const body = await readJson(req);
      const keyword = String(body.keyword || '').trim();
      if (!keyword) return send(res, 400, { ok: false, error: '关键字为空' });
      state.taskId += 1;
      state.task = {
        taskId: state.taskId,
        keyword,
        filters: body.filters || {},
        maxCount: Number(body.maxCount) > 0 ? Number(body.maxCount) : 0
      };
      state.status = 'queued';
      state.message = '任务已排队，等待插件领取…';
      state.progress = { phase: 'queued', done: 0, total: 0 };
      state.results = [];
      state.stopRequested = false;
      state.workerId = null;
      saveSoon();
      return send(res, 200, { ok: true, taskId: state.taskId });
    }

    if (p === '/api/stop' && req.method === 'POST') {
      if (state.status === 'running' || state.status === 'queued') {
        state.stopRequested = true;
        state.message = '正在停止…';
        saveSoon();
      }
      return send(res, 200, { ok: true });
    }

    if (p === '/api/reset' && req.method === 'POST') {
      const keepTask = state.task;
      const keepId = state.taskId;
      state = blankState();
      state.task = keepTask;
      state.taskId = keepId;
      saveSoon();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/command' && req.method === 'GET') {
      const workerId = url.searchParams.get('workerId') || '';
      state.lastPollAt = Date.now();
      if (state.stopRequested) {
        return send(res, 200, { command: 'stop', taskId: state.taskId });
      }
      if (state.status === 'queued') {
        state.workerId = workerId;
        state.lastWorkerPing = Date.now();
        state.status = 'running';
        state.message = '插件已领取任务';
        state.progress = { phase: 'start', done: 0, total: 0 };
        saveSoon();
        return send(res, 200, { command: 'run', task: state.task, phase: 'start' });
      }
      // 任务运行中：同一 worker 直接续跑；worker 失联超时则允许新 worker 接管，避免卡死。
      if (state.status === 'running') {
        if (state.workerId === workerId) {
          state.lastWorkerPing = Date.now();
          return send(res, 200, { command: 'resume', task: state.task, phase: state.progress.phase });
        }
        const stale = Date.now() - (state.lastWorkerPing || state.lastPollAt) > 12000;
        if (stale) {
          state.workerId = workerId;
          state.lastWorkerPing = Date.now();
          state.message = '已接管中断的任务，继续处理…';
          saveSoon();
          return send(res, 200, { command: 'resume', task: state.task, phase: state.progress.phase });
        }
        return send(res, 200, { command: 'idle' });
      }
      return send(res, 200, { command: 'idle' });
    }

    if (p === '/api/progress' && req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.phase === 'string') state.progress.phase = body.phase;
      if (Number.isFinite(body.done)) state.progress.done = body.done;
      if (Number.isFinite(body.total)) state.progress.total = body.total;
      if (typeof body.message === 'string') state.message = body.message;
      state.lastWorkerPing = Date.now();
      saveSoon();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/result' && req.method === 'POST') {
      const body = await readJson(req);
      const item = body.item;
      if (item && typeof item === 'object') {
        const key = (x) => `${x.noteId || ''}|${x.title || ''}`;
        if (!state.results.some((r) => key(r) === key(item))) {
          state.results.push(item);
          saveSoon();
        }
        state.lastWorkerPing = Date.now();
      }
      return send(res, 200, { ok: true, count: state.results.length });
    }

    if (p === '/api/finish' && req.method === 'POST') {
      const body = await readJson(req);
      state.status = ['done', 'stopped', 'error'].includes(body.status) ? body.status : 'done';
      state.message = body.message || (state.status === 'done' ? '完成' : state.status);
      state.stopRequested = false;
      state.workerId = null;
      saveSoon();
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: 'not found' });
  } catch (err) {
    return send(res, 500, { error: String(err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`小红书抓取助手管理页: http://${HOST}:${PORT}`);
});
