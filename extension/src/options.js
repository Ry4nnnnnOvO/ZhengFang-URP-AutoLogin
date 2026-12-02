/* 设置页逻辑 */
const $ = (id) => document.getElementById(id);

const FIELDS = {
  siteHost: 'text',
  username: 'text',
  password: 'text',
  storePassword: 'bool',
  mode: 'text',
  httpPort: 'num',
  autoLoginOnLoad: 'bool',
  autoSubmit: 'bool',
  forceFill: 'bool',
  maxRetry: 'num',
  minVotes: 'num',
  submitDelay: 'num'
};

function ts(t) {
  if (!t) return '—';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderStats(stats) {
  if (!stats) return;
  $('stats').innerHTML =
    `尝试 <b>${stats.attempts || 0}</b> 次 · 成功 <b>${stats.ok || 0}</b> 次 · 验证码错 <b>${stats.captchaFail || 0}</b> 次<br>` +
    `上次识别：<code>${stats.lastOcr || '—'}</code>${stats.lastOcrMs ? ' · ' + stats.lastOcrMs + 'ms' : ''}` +
    ` · 上次账号：<code>${stats.lastAccount || '—'}</code>` +
    ` · 上次成功：${ts(stats.lastLoginAt)}` +
    (stats.lastError ? `<br><span style="color:#c62828">最近错误：${stats.lastError}</span>` : '');
}

async function load() {
  const r = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  const s = (r && r.settings) || {};
  for (const [k, kind] of Object.entries(FIELDS)) {
    const el = $(k);
    if (!el) continue;
    if (kind === 'bool') el.checked = !!s[k];
    else el.value = s[k] !== undefined ? s[k] : '';
  }
  $('portRow').style.display = s.mode === 'http' ? '' : 'none';
  renderStats(r && r.stats);
}

function collect() {
  const out = {};
  for (const [k, kind] of Object.entries(FIELDS)) {
    const el = $(k);
    if (!el) continue;
    if (kind === 'bool') out[k] = el.checked;
    else if (kind === 'num') out[k] = Number(el.value || 0);
    else out[k] = el.value;
  }
  return out;
}

$('btnSave').addEventListener('click', async () => {
  const r = await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: collect() });
  $('saveStatus').className = 'status ' + (r && r.ok ? 'ok' : 'err');
  $('saveStatus').textContent = r && r.ok ? '已保存' : ('保存失败：' + (r && r.error));
  setTimeout(() => { $('saveStatus').textContent = ''; }, 2500);
});

$('btnPing').addEventListener('click', async () => {
  const st = $('pingStatus');
  st.className = 'status';
  st.textContent = '连接中…';
  const s = collect();
  const r = await chrome.runtime.sendMessage({ type: 'PING', mode: s.mode, httpPort: s.httpPort });
  if (r && r.ok) {
    st.className = 'status ok';
    st.textContent = '可用 · ' + ((r.info && r.info.engine) || 'ok');
  } else {
    st.className = 'status err';
    st.textContent = '不可用：' + ((r && r.error) || '未知错误');
  }
});

$('btnReset').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'BUMP_STATS',
    delta: { attempts: 0, ok: 0, captchaFail: 0, lastLoginAt: 0, lastOcr: '', lastOcrMs: 0, lastError: '' }
  });
  load();
});

$('mode').addEventListener('change', () => {
  $('portRow').style.display = $('mode').value === 'http' ? '' : 'none';
});

$('btnSelfTest').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/selfcheck.html') });
});


/* ---------------- 调试日志 ---------------- */

function fmtTime(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtEntry(e) {
  const lines = [`[${fmtTime(e.t)}] ${e.event}`];
  const order = ['host', 'url', 'reason', 'error', 'paramErr', 'pageErr', 'retry',
    'account', 'accountBefore', 'pageAccount', 'configAccount',
    'password', 'configPassword', 'passLenBefore', 'pagePassLen',
    'captcha', 'votes', 'ms', 'engine', 'tokenPrefix',
    'passLen', 'expectPassLen', 'accountMatch', 'passwordMatch',
    'mode', 'forceFill', 'storePassword', 'autoSubmit', 'forced',
    'landUrl', 'pageTitle'];
  const seen = new Set(['t', 'event']);
  for (const k of order) {
    if (e[k] !== undefined && e[k] !== '' ) { lines.push(`  ${k}: ${e[k]}`); seen.add(k); }
  }
  for (const [k, v] of Object.entries(e)) {
    if (!seen.has(k) && v !== undefined && v !== '') lines.push(`  ${k}: ${v}`);
  }
  return lines.join('\n');
}

let lastLogText = '';

async function loadLog() {
  const r = await chrome.runtime.sendMessage({ type: 'GET_LOG' });
  const log = (r && r.log) || [];
  lastLogText = log.length ? log.map(fmtEntry).join('\n\n') : '(还没有日志)';
  $('logBox').textContent = lastLogText;
  $('logStatus').className = 'status';
  $('logStatus').textContent = log.length ? (log.length + ' 条') : '';
}

$('btnLogRefresh').addEventListener('click', loadLog);

$('btnLogCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(lastLogText);
    $('logStatus').className = 'status ok';
    $('logStatus').textContent = '已复制';
  } catch (e) {
    $('logStatus').className = 'status err';
    $('logStatus').textContent = '复制失败：' + e.message;
  }
});

$('btnLogDownload').addEventListener('click', () => {
  const blob = new Blob([lastLogText], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `urp-login-log-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
});

$('btnLogClear').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'CLEAR_LOG' });
  await loadLog();
  $('logStatus').className = 'status ok';
  $('logStatus').textContent = '已清空';
});

loadLog();

/* ---------------- 站点授权 ---------------- */

function normHost(v) {
  return String(v || '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

async function grantOrigins() {
  const h = normHost($('siteHost').value);
  if (!h) return null;
  return [`http://${h}/*`, `https://${h}/*`];
}

async function refreshGrant() {
  const origins = await grantOrigins();
  const st = $('grantStatus');
  if (!origins) { st.textContent = '先填站点域名'; st.className = 'status'; return; }
  const ok = await chrome.permissions.contains({ origins });
  st.textContent = ok ? '已授权' : '未授权';
  st.className = 'status ' + (ok ? 'ok' : 'warn');
}

$('btnGrant').addEventListener('click', async () => {
  const origins = await grantOrigins();
  if (!origins) { $('grantStatus').textContent = '先填站点域名'; return; }
  const ok = await chrome.permissions.request({ origins });
  $('grantStatus').textContent = ok ? '已授权' : '用户拒绝授权';
  $('grantStatus').className = 'status ' + (ok ? 'ok' : 'err');
  if (ok) await chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings: { siteHost: normHost($('siteHost').value) } });
});

$('btnRevoke').addEventListener('click', async () => {
  const origins = await grantOrigins();
  if (!origins) return;
  await chrome.permissions.remove({ origins });
  refreshGrant();
});

$('siteHost').addEventListener('change', refreshGrant);


refreshGrant();
load();
