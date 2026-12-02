/**
 * 后台 service worker
 *
 * 职责：
 *  1. 按用户配置的教务站点，动态注入 content script（避免写死域名、避免全站注入）
 *  2. 把验证码图片转发给本地 OCR 宿主（Native Messaging，或 HTTP 兜底）
 *  3. 保存配置、统计与脱敏调试日志
 */

const HOST_NAME = 'app.urp.autologin.ocr';

const DEFAULTS = {
  settings: {
    siteHost: '',          // 教务系统域名，如 jwxt.example.edu.cn
    username: '',
    password: '',
    storePassword: true,
    autoSubmit: true,
    mode: 'native',        // 'native' | 'http'
    httpPort: 8765,
    submitDelay: 250,
    maxRetry: 2,
    minVotes: 5,
    forceFill: true,
    autoLoginOnLoad: true
  },
  stats: {
    attempts: 0, ok: 0, captchaFail: 0,
    lastLoginAt: 0, lastOcr: '', lastOcrMs: 0, lastAccount: '', lastError: ''
  }
};

/* ---------------- 配置 ---------------- */

async function getSettings() {
  const got = await chrome.storage.local.get(['settings']);
  return Object.assign({}, DEFAULTS.settings, got.settings || {});
}

async function saveSettings(patch) {
  const next = Object.assign({}, await getSettings(), patch || {});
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

/** 初始化：可用 preset.json 预填账号，但不会覆盖用户已保存的配置 */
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

chrome.runtime.onInstalled.addListener(() => { ensureDefaults(); });
chrome.runtime.onStartup.addListener(() => { ensureDefaults(); });

/* ---------------- 调试日志（不含密码） ---------------- */

async function addLog(entry) {
  const got = await chrome.storage.local.get(['debuglog']);
  const arr = got.debuglog || [];
  arr.unshift(Object.assign({ t: Date.now() }, entry));
  while (arr.length > 100) arr.pop();
  await chrome.storage.local.set({ debuglog: arr });
  return arr.length;
}

async function getLog() {
  return (await chrome.storage.local.get(['debuglog'])).debuglog || [];
}

/* ---------------- 本地 OCR 宿主 ---------------- */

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
    throw new Error('无法启动本地识别宿主：' + ((e && e.message) || e));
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
    const why = (le && le.message) || 'native host 连接已断开';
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
        reject(new Error('识别宿主响应超时'));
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

async function callHttp(payload) {
  const s = await getSettings();
  const r = await fetch('http://127.0.0.1:' + (s.httpPort || 8765) + '/ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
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

async function doOcr(base64) {
  const s = await getSettings();
  const payload = { cmd: 'ocr', image: base64, vote: true };
  const res = s.mode === 'http' ? await callHttp(payload) : await callHost(payload);
  if (!res || res.ok === false) throw new Error((res && res.error) || '识别失败');
  await bumpStats({ lastOcr: res.text || '', lastOcrMs: res.ms || 0, lastError: '' });
  return res;
}

function disconnectHost() {
  if (port) {
    try { port.disconnect(); } catch (e) { /* noop */ }
    port = null;
  }
}

/* ---------------- 按站点动态注入 content script ---------------- */

function normalizeSite(v) {
  return String(v || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
}

function matchSite(url, siteHost) {
  const s = normalizeSite(siteHost);
  if (!s) return false;
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return h === s || h.endsWith('.' + s);
}

async function hasOriginPermission(url) {
  try {
    const u = new URL(url);
    return await chrome.permissions.contains({ origins: [u.protocol + '//' + u.host + '/*'] });
  } catch (e) {
    return false;
  }
}

async function inject(tabId, url) {
  const s = await getSettings();
  if (!matchSite(url, s.siteHost)) return;
  if (!(await hasOriginPermission(url))) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] });
  } catch (e) {
    // 页面可能正在加载或已被自动化控制，忽略
  }
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && tab && tab.url) inject(tabId, tab.url);
});

/* ---------------- 消息路由 ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'PING':
          sendResponse({ ok: true, info: await doPing(msg.mode, msg.httpPort) });
          break;
        case 'OCR':
          sendResponse({ ok: true, result: await doOcr(msg.image) });
          break;
        case 'DISCONNECT':
          disconnectHost();
          sendResponse({ ok: true });
          break;
        case 'GET_SETTINGS':
          await ensureDefaults();
          sendResponse({ ok: true, settings: await getSettings(), stats: await getStats() });
          break;
        case 'SAVE_SETTINGS':
          sendResponse({ ok: true, settings: await saveSettings(msg.settings) });
          break;
        case 'BUMP_STATS':
          sendResponse({ ok: true, stats: await bumpStats(msg.delta) });
          break;
        case 'LOG':
          sendResponse({ ok: true, count: await addLog(msg.entry || {}) });
          break;
        case 'GET_LOG':
          sendResponse({ ok: true, log: await getLog() });
          break;
        case 'CLEAR_LOG':
          await chrome.storage.local.set({ debuglog: [] });
          sendResponse({ ok: true });
          break;
        case 'INJECT_NOW':
          if (msg.tabId && msg.url) await inject(msg.tabId, msg.url);
          sendResponse({ ok: true });
          break;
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
