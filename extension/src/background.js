/**
 * 后台 service worker：配置存储、统计、以及把验证码图片转发给本地识别宿主。
 * 支持两种通道：Native Messaging（默认）与 HTTP（127.0.0.1）。
 */

const HOST_NAME = 'cn.edu.ncnu.jwxt.ocr';

const DEFAULTS = {
  settings: {
    username: '',
    password: '',
    storePassword: true,
    autoSubmit: true,
    mode: 'native',        // 'native' | 'http'
    httpPort: 8765,
    submitDelay: 250,
    maxRetry: 2,
    minVotes: 5,           // 投票一致的变体数低于该值则视为不可靠
    forceFill: true,       // 强制用配置的账号密码覆盖输入框（防浏览器自动填充别人的账号）
    autoLoginOnLoad: true
  },
  stats: {
    attempts: 0,
    ok: 0,
    captchaFail: 0,
    lastLoginAt: 0,
    lastOcr: '',
    lastOcrMs: 0,
    lastAccount: '',
    lastError: ''
  }
};

/* ---------------- 存储 ---------------- */

async function getSettings() {
  const got = await chrome.storage.local.get(['settings']);
  return Object.assign({}, DEFAULTS.settings, got.settings || {});
}

async function saveSettings(patch) {
  const cur = await getSettings();
  const next = Object.assign({}, cur, patch || {});
  await chrome.storage.local.set({ settings: next });
  return next;
}

async function getStats() {
  const got = await chrome.storage.local.get(['stats']);
  return Object.assign({}, DEFAULTS.stats, got.stats || {});
}

async function bumpStats(delta) {
  const s = Object.assign({}, await getStats());
  for (const [k, v] of Object.entries(delta || {})) {
    if (typeof v === 'number' && typeof s[k] === 'number') s[k] += v;
    else s[k] = v;
  }
  await chrome.storage.local.set({ stats: s });
  return s;
}

/* ---------------- Native Messaging ---------------- */

let port = null;
let seq = 1;
const waiters = new Map();

function rejectAll(msg) {
  for (const [, w] of waiters) {
    try { w.reject(new Error(msg)); } catch (e) { /* noop */ }
  }
  waiters.clear();
}

function ensurePort() {
  if (port) return port;
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (e) {
    port = null;
    throw new Error('无法启动本机识别宿主：' + (e && e.message ? e.message : e));
  }
  port.onMessage.addListener((msg) => {
    if (!msg || msg.id === undefined) return;
    const w = waiters.get(msg.id);
    if (!w) return;
    waiters.delete(msg.id);
    if (msg.ok === false) w.reject(new Error(msg.error || 'host error'));
    else w.resolve(msg);
  });
  port.onDisconnect.addListener(() => {
    const le = chrome.runtime.lastError;
    const why = le && le.message ? le.message : 'native host 连接已断开';
    port = null;
    rejectAll(why);
  });
  return port;
}

function callHost(payload, timeoutMs = 25000) {
  const p = ensurePort();
  const id = seq++;
  return new Promise((resolve, reject) => {
    waiters.set(id, { resolve, reject });
    const timer = setTimeout(() => {
      if (waiters.has(id)) {
        waiters.delete(id);
        reject(new Error('识别宿主响应超时（' + Math.round(timeoutMs / 1000) + 's）'));
      }
    }, timeoutMs);
    try {
      p.postMessage(Object.assign({ id }, payload));
    } catch (e) {
      clearTimeout(timer);
      waiters.delete(id);
      reject(e);
    }
  });
}

async function callHttp(payload, port) {
  const url = 'http://127.0.0.1:' + (port || 8765) + '/ocr';
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ }, payload))
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function doPing(mode, httpPort) {
  if (mode === 'http') {
    const r = await fetch('http://127.0.0.1:' + (httpPort || 8765) + '/ping');
    return await r.json();
  }
  return await callHost({ cmd: 'ping' }, 8000);
}

async function doOcr(base64, opts) {
  const s = await getSettings();
  const mode = (opts && opts.mode) || s.mode || 'native';
  const payload = { cmd: 'ocr', image: base64, vote: true };
  const res = mode === 'http' ? await callHttp(payload, s.httpPort) : await callHost(payload);
  if (!res || res.ok === false) throw new Error((res && res.error) || '识别失败');
  await bumpStats({
    lastOcr: res.text || '',
    lastOcrMs: res.ms || 0,
    lastError: ''
  });
  return res;
}

function disconnectHost() {
  if (port) {
    try { port.disconnect(); } catch (e) { /* noop */ }
    port = null;
  }
}

async function addLog(entry) {
  const got = await chrome.storage.local.get(['debuglog']);
  const arr = got.debuglog || [];
  arr.unshift(Object.assign({ t: Date.now() }, entry));
  while (arr.length > 100) arr.pop();
  await chrome.storage.local.set({ debuglog: arr });
  return arr.length;
}

async function getLog() {
  const got = await chrome.storage.local.get(['debuglog']);
  return got.debuglog || [];
}

/* ---------------- 消息路由 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'PING': {
          const r = await doPing(msg.mode, msg.httpPort);
          sendResponse({ ok: true, info: r });
          break;
        }
        case 'OCR': {
          const r = await doOcr(msg.image, msg);
          sendResponse({ ok: true, result: r });
          break;
        }
        case 'DISCONNECT': {
          disconnectHost();
          sendResponse({ ok: true });
          break;
        }
        case 'GET_SETTINGS': {
          await ensureDefaults();
          sendResponse({ ok: true, settings: await getSettings(), stats: await getStats() });
          break;
        }
        case 'SAVE_SETTINGS': {
          sendResponse({ ok: true, settings: await saveSettings(msg.settings) });
          break;
        }
        case 'BUMP_STATS': {
          sendResponse({ ok: true, stats: await bumpStats(msg.delta) });
          break;
        }
        case 'LOG': {
          sendResponse({ ok: true, count: await addLog(msg.entry || {}) });
          break;
        }
        case 'GET_LOG': {
          sendResponse({ ok: true, log: await getLog() });
          break;
        }
        case 'CLEAR_LOG': {
          await chrome.storage.local.set({ debuglog: [] });
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'unknown message' });
      }
    } catch (e) {
      const err = String((e && e.message) || e);
      try { await bumpStats({ lastError: err }); } catch (_) { /* noop */ }
      sendResponse({ ok: false, error: err });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => { ensureDefaults(); });
chrome.runtime.onStartup.addListener(() => { ensureDefaults(); });

async function ensureDefaults() {
  const got = await chrome.storage.local.get(['settings', 'stats']);
  const patch = {};
  if (!got.settings) {
    let preset = {};
    try {
      const r = await fetch(chrome.runtime.getURL('src/preset.json'));
      if (r.ok) preset = await r.json();
    } catch (e) { /* 没有 preset 就用默认值 */ }
    patch.settings = Object.assign({}, DEFAULTS.settings, preset);
  }
  if (!got.stats) patch.stats = DEFAULTS.stats;
  if (Object.keys(patch).length) await chrome.storage.local.set(patch);
}
