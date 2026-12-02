/* 自检页：验证扩展 ↔ 本机识别宿主 */
const SAMPLES = ['s1.jpg', 's2.jpg', 's3.jpg'];
const $ = (id) => document.getElementById(id);

function send(msg) {
  return new Promise((res) => chrome.runtime.sendMessage(msg, (r) => {
    if (chrome.runtime.lastError) res({ ok: false, error: chrome.runtime.lastError.message });
    else res(r || { ok: false, error: 'no response' });
  }));
}

function fileToBase64(url) {
  return fetch(url).then(r => r.blob()).then(b => new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.readAsDataURL(b);
  }));
}

async function init() {
  // 渲染样本
  const box = $('samples');
  for (const s of SAMPLES) {
    const div = document.createElement('div');
    div.className = 's';
    div.innerHTML = `<img src="samples/${s}" alt="${s}"><div class="r">—</div><div class="m"></div>`;
    box.appendChild(div);
  }

  $('ping').addEventListener('click', async () => {
    $('pingState').textContent = '连接中…';
    $('pingState').className = 'm';
    const t0 = Date.now();
    const r = await send({ type: 'PING' });
    if (r && r.ok) {
      $('pingState').textContent = `可用 · ${(r.info && r.info.engine) || 'ok'} · ${Date.now() - t0}ms`;
      $('pingState').className = 'm ok';
    } else {
      $('pingState').textContent = '不可用：' + ((r && r.error) || '未知错误');
      $('pingState').className = 'm err';
    }
  });

  $('run').addEventListener('click', async () => {
    $('runState').textContent = '识别中…';
    const cells = Array.from(box.children);
    let okCount = 0;
    for (let i = 0; i < SAMPLES.length; i++) {
      const b64 = await fileToBase64('samples/' + SAMPLES[i]);
      const t0 = Date.now();
      const r = await send({ type: 'OCR', image: b64 });
      const cell = cells[i];
      if (r && r.ok) {
        const res = r.result || {};
        cell.querySelector('.r').textContent = res.text || '(空)';
        cell.querySelector('.r').className = 'r ok';
        cell.querySelector('.m').textContent = `${res.votes || 0}/9 票 · ${res.ms || Date.now() - t0}ms`;
        okCount++;
      } else {
        cell.querySelector('.r').textContent = '识别失败';
        cell.querySelector('.r').className = 'r err';
        cell.querySelector('.m').textContent = ((r && r.error) || '').slice(0, 60);
      }
    }
    $('runState').textContent = okCount + '/' + SAMPLES.length + ' 成功';
    $('runState').className = 'm ' + (okCount ? 'ok' : 'err');
  });

  // 页面打开时自动测一次连接
  $('ping').click();
}

init();
