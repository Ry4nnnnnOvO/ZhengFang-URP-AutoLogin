/* 工具栏弹窗 */
const $ = (id) => document.getElementById(id);

function send(msg) {
  return new Promise((res) => chrome.runtime.sendMessage(msg, (r) => {
    if (chrome.runtime.lastError) res({ ok: false, error: chrome.runtime.lastError.message });
    else res(r || { ok: false, error: 'no response' });
  }));
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (e) { return ''; }
}

function matchSite(url, siteHost) {
  const s = String(siteHost || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const h = hostOf(url);
  if (!s || !h) return false;
  return h === s || h.endsWith('.' + s);
}

async function init() {
  const r = await send({ type: 'GET_SETTINGS' });
  const s = (r && r.settings) || {};
  const st = (r && r.stats) || {};

  $('acct').textContent = s.username ? s.username : '未配置';
  $('lastOcr').textContent = st.lastOcr ? `${st.lastOcr}${st.lastOcrMs ? ' · ' + st.lastOcrMs + 'ms' : ''}` : '—';
  $('ratio').textContent = `${st.ok || 0} / ${st.attempts || 0}`;

  if (!s.siteHost) {
    $('tip').innerHTML = '还没配置教务系统地址，去设置页填一下（例如 <code>jwxt.example.edu.cn</code>）。';
  } else if (st.lastError) {
    $('tip').innerHTML = '最近错误：<code>' + String(st.lastError).slice(0, 80) + '</code>';
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isTarget = tab && tab.url && matchSite(tab.url, s.siteHost);
  $('run').disabled = !isTarget;
  if (tab && !isTarget && s.siteHost) {
    $('tip').textContent = '请先打开 ' + s.siteHost + ' 的登录页。';
  }

  const ping = await send({ type: 'PING', mode: s.mode, httpPort: s.httpPort });
  if (ping && ping.ok) {
    $('dot').className = 'dot ok';
    $('hostState').textContent = '可用（' + ((ping.info && ping.info.engine) || 'ok') + '）';
    $('headline').textContent = s.username ? '准备就绪' : '请先填账号';
  } else {
    $('dot').className = 'dot err';
    $('hostState').textContent = '不可用';
    $('headline').textContent = '识别宿主未连接';
    $('tip').innerHTML = '在项目目录运行 <code>host\\install_host.ps1</code> 后重试；' +
      '或改用 HTTP 模式（<code>python host\\host.py --http 8765</code>）。';
  }

  $('run').addEventListener('click', async () => {
    if (!tab) return;
    // 确保页面里已注入脚本
    await send({ type: 'INJECT_NOW', tabId: tab.id, url: tab.url });
    await chrome.tabs.sendMessage(tab.id, { type: 'RUN_NOW' }).catch(() => null);
    window.close();
  });

  $('opts').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
}

init();
