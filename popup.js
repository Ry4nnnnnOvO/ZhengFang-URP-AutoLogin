/* popup 逻辑 */
const $ = (id) => document.getElementById(id);

async function init() {
  const r = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  const s = (r && r.settings) || {};
  const st = (r && r.stats) || {};

  $('acct').textContent = s.username ? s.username : '未配置';
  $('lastOcr').textContent = st.lastOcr ? `${st.lastOcr}${st.lastOcrMs ? ' · ' + st.lastOcrMs + 'ms' : ''}` : '—';
  $('ratio').textContent = `${st.ok || 0} / ${st.attempts || 0}`;
  if (st.lastError) $('tip').innerHTML = '最近错误：<code>' + st.lastError.slice(0, 80) + '</code>';

  // 当前标签页是不是教务系统
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isTarget = tab && tab.url && /jwxtxs\.ncnu\.edu\.cn/.test(tab.url);
  $('run').disabled = !isTarget;
  if (!isTarget) $('tip').textContent = '请先打开 jwxtxs.ncnu.edu.cn 的登录页。';

  const ping = await chrome.runtime.sendMessage({ type: 'PING', mode: s.mode, httpPort: s.httpPort });
  if (ping && ping.ok) {
    $('dot').className = 'dot ok';
    $('hostState').textContent = '可用（' + ((ping.info && ping.info.engine) || 'ok') + '）';
    $('headline').textContent = s.username ? '准备就绪' : '请先在设置里填账号';
  } else {
    $('dot').className = 'dot err';
    $('hostState').textContent = '不可用';
    $('headline').textContent = '识别宿主未连接';
    $('tip').innerHTML = '在项目目录运行 <code>host\\install_host.ps1</code> 后重试；' +
      '或改用 HTTP 模式（<code>python host\\host.py --http 8765</code>）。';
  }

  $('run').addEventListener('click', async () => {
    if (!tab) return;
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'RUN_NOW' }).catch(() => null);
    window.close();
  });

  $('opts').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
}

init();
