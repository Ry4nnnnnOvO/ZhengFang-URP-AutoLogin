/**
 * content script：南昌师范学院教务系统自动登录
 *
 * 页面事实（实测）：
 *   - 登录页 /login，表单 action=/j_spring_security_check，字段
 *     j_username / j_password / j_captcha / tokenValue
 *   - 提交按钮 #loginButton 的 onclick 会调用页面自带的 encodePass()
 *     把密码改写成两层加盐 MD5，所以必须点按钮提交，不能自己 POST
 *   - 验证码失败：302 到 /login?errorCode=badCaptcha，或 forward 到
 *     /j_spring_security_check 且页面提示“发生错误！您输入的验证码错误”
 *   - 密码失败：forward 到 /j_spring_security_check 且提示“用户名或密码错误”
 *   - 多次失败会锁定账号（页面有 remainingTime 倒计时），所以必须保守重试
 *
 * 流程：
 *   1. 填账号密码
 *   2. 取验证码图片 → 交给本机 ddddocr 宿主识别（经 background 转发）
 *   3. 票数够 → 填验证码 → 点登录；不够 → 填入猜测并让用户核对
 *   4. 验证码错 → 换图重试（上限 maxRetry）；密码错/锁定 → 立即停止
 *   5. 登录成功（离开登录流程）→ 上报统计、断开宿主（进程退出）
 */
(function () {
  'use strict';

  const K_RETRY = 'ncnu.login.retry';
  const K_PENDING = 'ncnu.login.pending';
  const K_LAST_OCR = 'ncnu.login.lastOcr';

  let settings = null;
  let busy = false;

  const $ = (sel) => document.querySelector(sel);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function waitFor(selector, timeout) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      (function tick() {
        const el = $(selector);
        if (el) return resolve(el);
        if (Date.now() - t0 > (timeout || 5000)) return resolve(null);
        setTimeout(tick, 120);
      })();
    });
  }

  function waitImage(img, timeout) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      (function tick() {
        if (img && img.complete && img.naturalWidth > 0) return resolve(true);
        if (Date.now() - t0 > (timeout || 5000)) return resolve(false);
        setTimeout(tick, 100);
      })();
    });
  }

  function setValue(el, value) {
    if (!el) return false;
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(resp || { ok: false, error: 'no response' });
        });
      } catch (e) {
        resolve({ ok: false, error: String((e && e.message) || e) });
      }
    });
  }

  function captchaToBase64(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
  }

  /* ---------------- 提示条 ---------------- */

  let hostEl = null, bar = null, hideTimer = null;

  function ensureBar() {
    if (bar) return;
    hostEl = document.createElement('div');
    hostEl.id = '__ncnu_login_tips';
    hostEl.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:12px;left:50%;transform:translateX(-50%);';
    const shadow = hostEl.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        .wrap{font:13px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
              background:#1f2937;color:#f9fafb;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.28);
              padding:8px 10px 8px 12px;display:flex;align-items:center;gap:10px;max-width:92vw;
              opacity:0;transition:opacity .18s ease;pointer-events:auto}
        .wrap.on{opacity:1}
        .dot{width:8px;height:8px;border-radius:50%;background:#60a5fa;flex:0 0 auto}
        .wrap.ok .dot{background:#34d399}.wrap.err .dot{background:#f87171}.wrap.warn .dot{background:#fbbf24}
        .txt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:66vw}
        .sub{color:#9ca3af;font-size:11px;white-space:nowrap}
        button{all:unset;cursor:pointer;color:#9ca3af;font-size:16px;line-height:1;padding:2px 4px}
        button:hover{color:#fff}
      </style>
      <div class="wrap" id="w"><span class="dot"></span><span class="txt" id="t"></span>
        <span class="sub" id="s"></span><button id="x" title="关闭">×</button></div>`;
    (document.body || document.documentElement).appendChild(hostEl);
    shadow.getElementById('x').addEventListener('click', () => { bar.w.className = 'wrap'; });
    bar = { w: shadow.getElementById('w'), t: shadow.getElementById('t'), s: shadow.getElementById('s') };
  }

  function showBar(text, kind, sub, autoHide) {
    ensureBar();
    bar.t.textContent = text || '';
    bar.s.textContent = sub || '';
    bar.w.className = 'wrap on' + (kind ? ' ' + kind : '');
    clearTimeout(hideTimer);
    if (autoHide) hideTimer = setTimeout(() => { if (bar) bar.w.className = 'wrap'; }, autoHide);
  }

  /* ---------------- 页面状态判断 ---------------- */

  function isLoginFlow() {
    const p = location.pathname;
    return p.indexOf('/login') === 0 || p.indexOf('/j_spring_security_check') === 0;
  }

  function detectPageError() {
    const txt = ((document.body && document.body.textContent) || '').replace(/\s+/g, '');
    if (/账号已被锁定|已被锁定/.test(txt)) return 'locked';
    if (/验证码错误/.test(txt)) return 'badCaptcha';
    if (/用户名或密码错误|密码错误/.test(txt)) return 'badCredentials';
    return '';
  }

  function isLockedByForm() {
    const btn = $('#loginButton');
    const remain = $('#remainingTime');
    if (btn && btn.disabled) return true;
    if (remain && remain.value && Number(remain.value) > 0) return true;
    return false;
  }

  function errorText(code) {
    switch (code) {
      case 'badCaptcha': return '验证码错误';
      case 'badCredentials': return '账号或密码错误';
      case 'locked': return '账号已被锁定';
      case 'invalidSession': return '会话失效';
      default: return code ? ('登录失败（' + code + '）') : '';
    }
  }

  function focusCaptcha() {
    const box = $('#input_checkcode');
    if (!box) return;
    box.focus();
    try { box.select(); } catch (e) { /* noop */ }
  }

  /* ---------------- 设置 ---------------- */

  async function getSettingsCached(force) {
    if (settings && !force) return settings;
    const r = await send({ type: 'GET_SETTINGS' });
    settings = (r && r.settings) || {};
    return settings;
  }

  /* ---------------- 登录动作 ---------------- */

  /**
   * 调试日志：记录本次登录用到的明文账号密码、验证码、token 与结果。
   * 仅保存在本机扩展存储（最近 100 条），设置页可查看/复制/下载。
   */
  function logEvent(event, data) {
    return send({
      type: 'LOG',
      entry: Object.assign({
        event,
        url: location.href,
        host: location.host
      }, data || {})
    });
  }

  /** 账号脱敏：2026****13 */
  function maskAccount(s) {
    s = String(s || '');
    if (s.length <= 6) return s;
    return s.slice(0, 4) + '****' + s.slice(-2);
  }

  async function fillCredentials() {
    const u = $('#input_username');
    const p = $('#input_password');
    if (!u || !p) return false;

    const wantU = String(settings.username || '');
    const wantP = String(settings.password || '');
    const force = settings.forceFill !== false;   // 默认强制覆盖
    const allowPass = settings.storePassword !== false;

    if (force) {
      // 覆盖浏览器自动填充 / 上次失败残留的值，避免用别人的账号登录
      if (u.value !== wantU) setValue(u, wantU);
      if (allowPass && p.value !== wantP) setValue(p, wantP);
    } else {
      if (!u.value) setValue(u, wantU);
      if (allowPass && !p.value) setValue(p, wantP);
    }

    const okUser = u.value === wantU;
    const okPass = !allowPass || p.value === wantP;
    if (!okUser || !okPass) {
      showBar('账号/密码没能填入输入框', 'err',
        '实际账号：' + (u.value || '(空)') + '，请检查页面是否被其他脚本改动', 15000);
      return false;
    }
    return true;
  }

  async function submitLogin() {
    const btn = $('#loginButton');
    if (!btn || btn.disabled) return false;

    // 点击前最后一刻再写一遍：防止浏览器密码管理器/延迟脚本在这 250ms 内
    // 把输入框覆盖成别的值，导致 encodePass() 加密的是旧密码。
    const s = settings || {};
    const elU = $('#input_username');
    const elP = $('#input_password');
    if (s.forceFill !== false) {
      if (elU) setValue(elU, String(s.username || ''));
      if (elP && s.storePassword !== false) setValue(elP, String(s.password || ''));
    }

    const realU = (elU && elU.value) || '';
    const realP = (elP && elP.value) || '';
    const wantP = String(s.password || '');
    await logEvent('click', {
      account: realU,
      password: realP,
      passLen: realP.length,
      expectPassLen: wantP.length,
      accountMatch: realU === String(s.username || ''),
      passwordMatch: realP === wantP
    });

    sessionStorage.setItem(K_PENDING, '1');
    btn.click();   // 必须点按钮：它的 onclick 才会调用 encodePass()
    return true;
  }

  async function tryAutoLogin(reason) {
    if (busy) return;
    busy = true;
    try {
      const s = await getSettingsCached(true);

      if (!s.username || (s.storePassword !== false && !s.password)) {
        showBar('还没配置账号密码', 'warn', '点扩展图标 → 设置', 12000);
        focusCaptcha();
        return;
      }

      // 错误来源：URL 参数优先，其次页面提示文案
      const paramErr = new URLSearchParams(location.search).get('errorCode') || '';
      const pageErr = detectPageError();
      const err = paramErr || pageErr;

      if (err === 'locked' || isLockedByForm()) {
        sessionStorage.removeItem(K_PENDING);
        showBar('账号已被锁定，已停止自动登录', 'err', '等系统提示的倒计时结束后再试', 15000);
        return;
      }
      if (err && err !== 'badCaptcha') {
        sessionStorage.removeItem(K_PENDING);
        const pu = $('#input_username');
        const pp = $('#input_password');
        await logEvent('fail', {
          error: err,
          pageAccount: (pu && pu.value) || '',
          pagePassLen: ((pp && pp.value) || '').length,
          configAccount: s.username,
          configPassword: s.password
        });
        if (err === 'badCredentials') {
          showBar('账号或密码错误（本次提交账号：' + maskAccount(s.username) + '）', 'err',
            '若这不是你自己的账号，请到设置里改成自己的学号/密码并保存', 20000);
        } else {
          showBar('已停止自动登录：' + errorText(err), 'err', '', 15000);
        }
        return;
      }

      let retry = Number(sessionStorage.getItem(K_RETRY) || '0');
      if (err === 'badCaptcha') {
        await logEvent('retry', {
          reason: 'badCaptcha',
          retry,
          lastOcr: sessionStorage.getItem(K_LAST_OCR) || '',
          account: s.username,
          password: s.password
        });
        if (retry >= Number(s.maxRetry || 0)) {
          showBar('验证码连续识别失败，请手动输入', 'warn', '为避免账号被锁，已停止自动重试', 15000);
          await logEvent('giveup', {
            reason: 'captcha-retry-limit', retry,
            account: s.username, password: s.password
          });
          focusCaptcha();
          return;
        }
        retry += 1;
        sessionStorage.setItem(K_RETRY, String(retry));
      }

      await logEvent('start', {
        reason: reason || 'load',
        paramErr, pageErr, retry,
        account: s.username,
        password: s.password,
        mode: s.mode,
        forceFill: s.forceFill !== false,
        storePassword: s.storePassword !== false,
        autoSubmit: s.autoSubmit !== false
      });

      const elU = $('#input_username');
      const elP = $('#input_password');
      const beforeAccount = (elU && elU.value) || '';
      const beforePassLen = ((elP && elP.value) || '').length;

      if (!(await fillCredentials())) return;

      await logEvent('fill', {
        accountBefore: beforeAccount,
        passLenBefore: beforePassLen,
        account: (elU && elU.value) || '',
        password: (elP && elP.value) || '',
        forced: s.forceFill !== false
      });
      const img = await waitFor('#captchaImg', 4000);
      if (!img) { showBar('找不到验证码图片', 'err', '', 8000); return; }
      await waitImage(img, 4000);

      showBar('正在识别验证码…', '', '', 0);
      const t0 = Date.now();
      const r = await send({ type: 'OCR', image: captchaToBase64(img), mode: s.mode });
      if (!r || !r.ok) {
        showBar('识别服务不可用', 'warn', ((r && r.error) || '').slice(0, 70), 18000);
        focusCaptcha();
        return;
      }
      const res = r.result || {};
      const text = String(res.text || '').trim();
      const votes = Number(res.votes || 0);
      const ms = Number(res.ms || (Date.now() - t0));
      await logEvent('ocr', { text, votes, ms, engine: s.mode, error: r && r.error });

      const box = $('#input_checkcode');
      if (!box) { showBar('找不到验证码输入框', 'err', '', 8000); return; }
      setValue(box, text);
      sessionStorage.setItem(K_LAST_OCR, text);

      const reliable = text.length === 4 && votes >= Number(s.minVotes || 5);
      if (!reliable) {
        showBar('验证码识别不确定，已填入 ' + (text || '?'), 'warn',
          '请核对后按回车（票数 ' + votes + '/9）', 18000);
        focusCaptcha();
        return;
      }
      if (!s.autoSubmit) {
        showBar('已填好，请手动点登录', 'ok', text + ' · ' + ms + 'ms', 15000);
        await logEvent('ready-manual', {
          account: (elU && elU.value) || '', password: (elP && elP.value) || '',
          captcha: text, votes
        });
        return;
      }

      const tokEl = $('#tokenValue');
      await logEvent('submit', {
        account: (elU && elU.value) || '',
        password: (elP && elP.value) || '',
        captcha: text,
        votes,
        tokenPrefix: ((tokEl && tokEl.value) || '').slice(0, 8)
      });

      showBar('识别成功：' + text, 'ok',
        votes + '/9 票 · ' + ms + 'ms，正在用 ' + maskAccount(s.username) + ' 登录…', 0);
      await sleep(Number(s.submitDelay != null ? s.submitDelay : 250));
      await submitLogin();
    } finally {
      busy = false;
    }
  }

  /** 用户手动输入 4 位后回车提交 */
  function installManualSubmit() {
    const box = $('#input_checkcode');
    if (!box || box.dataset.ncnuBound) return;
    box.dataset.ncnuBound = '1';
    box.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter') return;
      if (String(box.value || '').length < 4) return;
      e.preventDefault();
      const s = await getSettingsCached();
      if (s.autoSubmit === false) return;
      showBar('正在提交…', '', '', 0);
      await submitLogin();
    }, true);
  }

  /** 离开登录流程 = 登录成功 */
  async function afterLogin() {
    if (sessionStorage.getItem(K_PENDING) !== '1') return;
    sessionStorage.removeItem(K_PENDING);
    sessionStorage.removeItem(K_RETRY);
    const ocr = sessionStorage.getItem(K_LAST_OCR) || '';
    sessionStorage.removeItem(K_LAST_OCR);
    const s = await getSettingsCached();
    await logEvent('success', {
      account: s.username, password: s.password, captcha: ocr,
      landUrl: location.href, pageTitle: document.title
    });
    await send({
      type: 'BUMP_STATS',
      delta: { ok: 1, lastLoginAt: Date.now(), lastOcr: ocr, lastAccount: maskAccount(s.username) }
    });
    send({ type: 'DISCONNECT' });   // 宿主进程随之退出
  }

  /* ---------------- 入口 ---------------- */

  async function main() {
    if (!isLoginFlow()) { await afterLogin(); return; }

    const s = await getSettingsCached(true);
    const btn = await waitFor('#loginButton', 8000);
    if (btn) installManualSubmit();

    if (s.autoLoginOnLoad === false) return;

    if (btn) {
      await send({ type: 'BUMP_STATS', delta: { attempts: 1 } });
      if (detectPageError() === 'badCaptcha' ||
          new URLSearchParams(location.search).get('errorCode') === 'badCaptcha') {
        await send({ type: 'BUMP_STATS', delta: { captchaFail: 1 } });
      }
    }

    await sleep(150);   // 让页面自己的 onload（聚焦用户名）先跑完
    await tryAutoLogin('load');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', main, { once: true });
  } else {
    main();
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'RUN_NOW') {
      (async () => {
        try {
          settings = null;
          await getSettingsCached(true);
          installManualSubmit();
          await tryAutoLogin('manual');
          sendResponse({ ok: true });
        } catch (e) {
          sendResponse({ ok: false, error: String((e && e.message) || e) });
        }
      })();
      return true;
    }
    return false;
  });
})();
