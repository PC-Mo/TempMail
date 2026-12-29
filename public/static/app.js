(function () {
  'use strict';

  var cfg = window.serverConfig || {};
  // Support legacy config.js that declares `let serverConfig` (not attached to window).
  if (!window.serverConfig && typeof serverConfig !== 'undefined' && serverConfig) cfg = serverConfig;
  function cfgStr(v) { return v === undefined || v === null ? '' : String(v); }
  function trimSlash(s) { return cfgStr(s).replace(/\/+$/, ''); }
  function isAbsUrl(u) { return /^[a-z][a-z0-9+.-]*:\/\//i.test(cfgStr(u)); }
  var BASE_URL = trimSlash(cfg.baseUrl);
  function joinBase(value, fallbackPath) {
    var v = cfgStr(value) || cfgStr(fallbackPath);
    if (isAbsUrl(v)) return v;
    return BASE_URL + (v.charAt(0) === '/' ? v : '/' + v);
  }
  function apiUrl(path) {
    var prefix = cfgStr(cfg.apiPath) || '/api';
    if (isAbsUrl(prefix)) return trimSlash(prefix) + path;
    return joinBase(prefix + path, '/api' + path);
  }
  function wsBaseUrl() {
    if (isAbsUrl(BASE_URL)) return trimSlash(BASE_URL).replace(/^https/i, 'wss').replace(/^http/i, 'ws');
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  }
  function wsEndpoint() {
    var wsPath = cfgStr(cfg.wsPath) || '/ws';
    var custom = cfgStr(cfg.wsUrl);
    if (!custom && isAbsUrl(wsPath)) custom = wsPath;
    if (custom) {
      if (/^wss?:\/\//i.test(custom)) return custom;
      if (isAbsUrl(custom)) return custom.replace(/^https/i, 'wss').replace(/^http/i, 'ws');
      return wsBaseUrl() + (custom.charAt(0) === '/' ? custom : '/' + custom);
    }
    return wsBaseUrl() + (wsPath.charAt(0) === '/' ? wsPath : '/' + wsPath);
  }
  function logoutUrl() {
    return joinBase(cfg.logoutUrl, cfgStr(cfg.logoutPath) || '/auth/logout');
  }
  var DOMAIN = cfgStr(cfg.mailDomain) || cfgStr(cfg.domain);
  if (!DOMAIN && typeof window.getEmailDomain === 'function') {
    try { DOMAIN = cfgStr(window.getEmailDomain()); } catch (e) {}
  }
  if (!DOMAIN && window.location) DOMAIN = window.location.hostname;
  var EXPIRE_MIN = Number(cfg.mailExpireMinutes) > 0 ? Number(cfg.mailExpireMinutes) : 60;
  var EXPIRE_MS = EXPIRE_MIN * 60000;
  var MAX_MAILS = 50;
  var KEY = 'mailboxId';

  var $ = function (id) { return document.getElementById(id); };
  var el = {
    address: $('address'), copyBtn: $('copyBtn'), refreshBtn: $('refreshBtn'),
    newBtn: $('newBtn'), customBtn: $('customBtn'), conn: $('connState'),
    list: $('list'), empty: $('empty'), emptyAddr: $('emptyAddr'),
    count: $('mailCount'), updated: $('updatedAt'), expireMin: $('expireMin'),
    logoutBtn: $('logoutBtn'), themeBtn: $('themeBtn'),
    modal: $('modal'), modalSubject: $('modalSubject'), modalFrom: $('modalFrom'),
    modalDate: $('modalDate'), modalExpire: $('modalExpire'), modalBody: $('modalBody'),
    closeModal: $('closeModal'),
    customModal: $('customModal'), customForm: $('customForm'),
    customInput: $('customInput'), customError: $('customError'),
    customCancel: $('customCancel'), toast: $('toast')
  };

  var mailboxId = '';
  try { mailboxId = localStorage.getItem(KEY) || ''; } catch (e) {}
  var mails = [];
  var ws = null, wsOpen = false, reconnectTimer = null, reconnectDelay = 500;
  var pollTimer = null, tickTimer = null;
  var fetchSeq = 0, fetching = null, fetchingId = '', mailVersion = 0;
  var currentDetailKey = null;
  var newPending = false, newPendingTimer = null, newQueued = false;
  var toastTimer = null;

  function cleanAddr(id) { return id ? id + '@' + DOMAIN : ''; }
  function mailKey(m) {
    if (!m) return '';
    if (m.id) return 'id:' + m.id;
    return [m.from || '', m.subject || '', m.date || '', m._ts || '', (m.text || '').length, (m.html || '').length].join('|');
  }
  function mailTime(m) {
    // 优先用服务端接收时间戳 _ts（部分邮件缺少 Date 头时 date 为 0001-01-01，会导致过期判断错误）
    if (m && typeof m._ts === 'number' && isFinite(m._ts) && m._ts > 946684800000) return m._ts;
    var t = m && m.date ? Date.parse(m.date) : NaN;
    return isFinite(t) && t > 946684800000 ? t : null;
  }
  function expiresAt(m) {
    var t = mailTime(m);
    if (t === null) return null;
    return t + EXPIRE_MS;
  }
  function fmtTime(t) {
    if (t === null) return '';
    var d = new Date(t), now = new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return hh + ':' + mm;
    return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + hh + ':' + mm;
  }
  function fmtRemain(ms) {
    if (ms === null) return '';
    if (ms <= 0) return '已过期';
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    s = s % 60;
    if (m >= 60) {
      var h = Math.floor(m / 60);
      return h + '时' + (m % 60) + '分';
    }
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function showToast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.classList.remove('show'); }, 2400);
  }
  function setConn(state, text) {
    if (!el.conn) return;
    el.conn.dataset.state = state;
    el.conn.textContent = text;
  }
  function setAddress(id) {
    mailboxId = id || '';
    try {
      if (mailboxId) localStorage.setItem(KEY, mailboxId);
      else localStorage.removeItem(KEY);
    } catch (e) {}
    var addr = cleanAddr(mailboxId);
    if (el.address) el.address.textContent = addr || '正在生成邮箱地址…';
    if (el.emptyAddr) el.emptyAddr.textContent = addr || '…';
    if (el.copyBtn) el.copyBtn.disabled = !addr;
  }

  // ── List rendering (DOM API, no innerHTML for mail fields) ────────────────
  function renderList() {
    if (!el.list) return;
    el.list.textContent = '';
    var active = mails.filter(function (m) { var e = expiresAt(m); return e === null || e > Date.now(); });
    if (active.length !== mails.length) mails = active;
    if (el.count) el.count.textContent = String(mails.length);
    if (el.empty) el.empty.hidden = mails.length > 0;
    if (el.list) el.list.hidden = mails.length === 0;
    mails.forEach(function (m) {
      var key = mailKey(m);
      var row = document.createElement('div');
      row.className = 'mail';
      row.tabIndex = 0;
      row.setAttribute('role', 'listitem');
      row.dataset.key = key;

      var main = document.createElement('div');
      main.className = 'mail-main';
      var from = document.createElement('div');
      from.className = 'mail-from';
      from.textContent = m.from || '(未知发件人)';
      var subj = document.createElement('div');
      subj.className = 'mail-subject';
      subj.textContent = m.subject || '(无主题)';
      main.appendChild(from);
      main.appendChild(subj);

      var meta = document.createElement('div');
      meta.className = 'mail-meta';
      var tm = document.createElement('span');
      tm.className = 'mail-time';
      tm.textContent = fmtTime(mailTime(m));
      var ex = document.createElement('span');
      ex.className = 'mail-expire';
      var exp = expiresAt(m);
      ex.textContent = exp === null ? '' : fmtRemain(exp - Date.now());
      if (exp !== null) ex.title = '到期自动删除';
      meta.appendChild(tm);
      meta.appendChild(ex);

      var del = document.createElement('button');
      del.type = 'button';
      del.className = 'icon-btn';
      del.title = '删除邮件';
      del.setAttribute('aria-label', '删除邮件');
      del.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
      del.addEventListener('click', function (ev) { ev.stopPropagation(); deleteMail(key); });

      row.appendChild(main);
      row.appendChild(meta);
      row.appendChild(del);
      row.addEventListener('click', function () { openDetail(m); });
      row.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openDetail(m); }
      });
      el.list.appendChild(row);
    });
    ensureTick();
  }

  function tick() {
    var now = Date.now(), expired = false;
    if (el.list) {
      var rows = el.list.querySelectorAll('.mail');
      rows.forEach(function (row) {
        var m = mails.find(function (x) { return mailKey(x) === row.dataset.key; });
        if (!m) return;
        var exp = expiresAt(m);
        var span = row.querySelector('.mail-expire');
        if (!span) return;
        if (exp !== null) {
          if (exp <= now) { expired = true; }
          else span.textContent = fmtRemain(exp - now);
        }
      });
    }
    if (currentDetailKey) {
      var dm = mails.find(function (x) { return mailKey(x) === currentDetailKey; });
      if (dm && el.modalExpire) {
        var de = expiresAt(dm);
        el.modalExpire.textContent = de === null ? '' : '自动删除倒计时 ' + fmtRemain(de - now);
      }
    }
    if (expired) renderList();
    ensureTick();
  }
  function ensureTick() {
    var hasExpiry = mails.some(function (m) { return expiresAt(m) !== null; });
    if (hasExpiry && !tickTimer) tickTimer = setInterval(tick, 1000);
    if (!hasExpiry && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }

  // ── API ───────────────────────────────────────────────────────────────────
  function applyServerList(list) {
    var now = Date.now();
    var seen = {};
    var out = [];
    list.forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      var e = expiresAt(m);
      if (e !== null && e <= now) return;
      var k = mailKey(m);
      if (seen[k]) return;
      seen[k] = 1;
      out.push(m);
    });
    out.sort(function (a, b) { return (mailTime(b) || 0) - (mailTime(a) || 0); });
    mails = out.slice(0, MAX_MAILS);
  }

  function fetchMails(manual) {
    if (!mailboxId) return Promise.resolve();
    if (fetching && fetchingId === mailboxId) return fetching;
    var myId = mailboxId, seq = ++fetchSeq, ver = mailVersion;
    fetchingId = myId;
    var btn = el.refreshBtn;
    if (btn) { btn.disabled = true; btn.classList.add('busy'); }
    fetching = fetch(apiUrl('/mails/' + encodeURIComponent(cleanAddr(myId))), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { setConn('reconnecting', '未登录'); showToast('登录已过期，请重新登录'); return null; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (d) {
        if (!d) return;
        if (seq !== fetchSeq || myId !== mailboxId) return;
        applyServerList(Array.isArray(d.mails) ? d.mails : []);
        renderList();
        if (el.updated) {
          var t = new Date();
          el.updated.textContent = '更新于 ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
        }
        if (manual && mailVersion !== ver) fetchMails(false);
      })
      .catch(function () {
        if (manual) showToast('刷新失败，请重试');
      })
      .finally(function () {
        if (seq === fetchSeq) {
          fetching = null;
          fetchingId = '';
          if (btn) { btn.disabled = false; btn.classList.remove('busy'); }
        }
      });
    return fetching;
  }

  function deleteMail(key) {
    if (!mailboxId) return;
    var idx = mails.findIndex(function (m) { return mailKey(m) === key; });
    if (idx < 0) return;
    var myId = mailboxId;
    // Don't rely on stale index after expiry: re-fetch first if this address isn't current server state
    fetch(apiUrl('/mails/' + encodeURIComponent(cleanAddr(myId))), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !Array.isArray(d.mails)) return null;
        var raw = d.mails;
        // 用服务端原始顺序的索引删除，避免前端排序后索引错位
        var serverIdx = raw.findIndex(function (m) { return mailKey(m) === key; });
        applyServerList(raw);
        if (serverIdx < 0) { renderList(); return null; }
        return fetch(apiUrl('/mails/' + encodeURIComponent(cleanAddr(myId)) + '/' + serverIdx), { method: 'DELETE', credentials: 'same-origin' });
      })
      .then(function (r) {
        if (!r) return;
        if (!r.ok) { showToast('删除失败'); return; }
        mails = mails.filter(function (m) { return mailKey(m) !== key; });
        renderList();
      })
      .catch(function () { showToast('删除失败'); });
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────
  function wsSend(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(obj)); return true; }
    return false;
  }
  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectWS, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  }
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      if (!wsOpen && document.visibilityState === 'visible') fetchMails(false);
    }, 30000);
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  function connectWS() {
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    clearTimeout(reconnectTimer);
    var sock;
    try { sock = new WebSocket(wsEndpoint()); } catch (e) { scheduleReconnect(); return; }
    ws = sock;
    ws.onopen = function () {
      if (ws !== sock) return;
      wsOpen = true;
      reconnectDelay = 500;
      stopPolling();
      setConn('online', '已连接');
      if (newQueued) { newQueued = false; requestNewMailbox(); }
      else wsSend(mailboxId ? { type: 'set_mailbox', id: mailboxId } : { type: 'request_mailbox' });
    };
    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || !msg.type) return;
      if (msg.type === 'mailbox') {
        var isCustom = !el.customModal.hidden;
        finishNewMailbox();
        setAddress(msg.id);
        if (isCustom) closeCustom();
        refreshListAfterMailbox();
      } else if (msg.type === 'mail') {
        if (!msg.mail || typeof msg.mail !== 'object') return;
        mailVersion++;
        var key = mailKey(msg.mail);
        var exp = expiresAt(msg.mail);
        if (exp !== null && exp <= Date.now()) return;
        mails = [msg.mail].concat(mails.filter(function (m) { return mailKey(m) !== key; })).slice(0, MAX_MAILS);
        renderList();
      } else if (msg.type === 'mailbox_error') {
        finishNewMailbox();
        var m = msg.code === 'forbidden_prefix' ? '该邮箱前缀不可用，请换一个' : '操作失败，请重试';
        if (!el.customModal.hidden) { showCustomError(m); } else { showToast(m); }
      }
    };
    ws.onclose = function () {
      if (ws !== sock) return;
      wsOpen = false;
      if (newPending) {
        // 更换请求在途时断线：重置按钮并排队，重连后自动重发
        clearTimeout(newPendingTimer);
        newPending = false;
        newQueued = true;
        if (el.newBtn) { el.newBtn.disabled = false; el.newBtn.textContent = '换一个'; }
      }
      setConn('reconnecting', '重连中');
      startPolling();
      scheduleReconnect();
    };
    ws.onerror = function () { try { sock.close(); } catch (e) {} };
  }
  function finishNewMailbox() {
    clearTimeout(newPendingTimer);
    newPending = false;
    if (el.newBtn) { el.newBtn.disabled = false; el.newBtn.classList.remove('busy'); el.newBtn.textContent = '换一个'; }
  }
  function requestNewMailbox() {
    if (newPending) return;
    if (!wsSend({ type: 'request_mailbox' })) {
      newQueued = true;
      connectWS();
      if (el.newBtn) { el.newBtn.disabled = true; el.newBtn.textContent = '重连中…'; }
      showToast('连接已断开，正在重连后自动更换');
      return;
    }
    newPending = true;
    if (el.newBtn) { el.newBtn.disabled = true; el.newBtn.textContent = '更换中…'; }
    clearTimeout(newPendingTimer);
    newPendingTimer = setTimeout(function () {
      if (!newPending) return;
      finishNewMailbox();
      showToast('更换超时，请重试');
    }, 5000);
  }
  function refreshListAfterMailbox() {
    renderList();
    fetchMails(false);
  }

  // ── Detail modal ──────────────────────────────────────────────────────────
  function openDetail(m) {
    currentDetailKey = mailKey(m);
    el.modalSubject.textContent = m.subject || '(无主题)';
    el.modalFrom.textContent = m.from || '(未知发件人)';
    var t = mailTime(m);
    el.modalDate.textContent = t === null ? '' : new Date(t).toLocaleString('zh-CN', { hour12: false });
    var exp = expiresAt(m);
    el.modalExpire.textContent = exp === null ? '' : '自动删除倒计时 ' + fmtRemain(exp - Date.now());
    el.modalBody.textContent = '';
    if (m.html) {
      var frame = document.createElement('iframe');
      frame.className = 'mail-html';
      frame.title = '邮件正文';
      frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.srcdoc = m.html;
      el.modalBody.appendChild(frame);
    } else {
      var pre = document.createElement('pre');
      pre.className = 'mail-text';
      pre.textContent = m.text || '(无正文)';
      el.modalBody.appendChild(pre);
    }
    if (Array.isArray(m.attachments) && m.attachments.length) {
      var wrap = document.createElement('div');
      wrap.className = 'attachments';
      m.attachments.forEach(function (a) {
        var chip = document.createElement('span');
        chip.className = 'chip';
        var name = (a && a.filename) || '附件';
        var size = a && a.size ? ' · ' + formatSize(a.size) : '';
        chip.textContent = '📎 ' + name + size;
        wrap.appendChild(chip);
      });
      el.modalBody.appendChild(wrap);
    }
    el.modal.hidden = false;
    document.body.classList.add('modal-open');
    el.closeModal.focus();
  }
  function formatSize(n) {
    if (!n || n < 1024) return (n || 0) + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  }
  function closeDetail() {
    el.modal.hidden = true;
    currentDetailKey = null;
    if (el.customModal.hidden) document.body.classList.remove('modal-open');
  }

  // ── Custom address modal ──────────────────────────────────────────────────
  function openCustom() {
    if (!el.customModal) return;
    el.customInput.value = mailboxId || '';
    showCustomError('');
    el.customModal.hidden = false;
    document.body.classList.add('modal-open');
    el.customInput.focus();
    el.customInput.select();
  }
  function closeCustom() {
    el.customModal.hidden = true;
    if (el.modal.hidden) document.body.classList.remove('modal-open');
  }
  function showCustomError(msg) {
    if (!el.customError) return;
    el.customError.textContent = msg || '';
    el.customError.hidden = !msg;
  }
  function submitCustom(ev) {
    if (ev) ev.preventDefault();
    var val = (el.customInput.value || '').trim().toLowerCase();
    if (!val) { showCustomError('请输入邮箱前缀'); return; }
    if (!/^[a-z0-9]{1,32}$/.test(val)) { showCustomError('仅支持 1-32 位字母和数字'); return; }
    if (!wsSend({ type: 'set_mailbox', id: val })) { showCustomError('连接尚未就绪，请稍后重试'); return; }
    showCustomError('');
  }

  // ── Events ────────────────────────────────────────────────────────────────
  function bind() {
    if (el.expireMin) el.expireMin.textContent = String(EXPIRE_MIN);
    if (el.address) {
      el.address.addEventListener('click', copyAddress);
      el.address.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); copyAddress(); } });
    }
    var customCancel2 = document.getElementById('customCancel2');
    if (customCancel2) customCancel2.addEventListener('click', closeCustom);
    var customDomain = document.getElementById('customDomain');
    if (customDomain) customDomain.textContent = DOMAIN;
    if (el.copyBtn) el.copyBtn.addEventListener('click', copyAddress);
    if (el.refreshBtn) el.refreshBtn.addEventListener('click', function () {
      if (!mailboxId) { wsSend({ type: 'request_mailbox' }); return; }
      fetchMails(true);
    });
    if (el.newBtn) el.newBtn.addEventListener('click', requestNewMailbox);
    if (el.customBtn) el.customBtn.addEventListener('click', openCustom);
    if (el.customCancel) el.customCancel.addEventListener('click', closeCustom);
    if (el.customForm) el.customForm.addEventListener('submit', submitCustom);
    if (el.customModal) el.customModal.addEventListener('click', function (ev) { if (ev.target === el.customModal) closeCustom(); });
    if (el.closeModal) el.closeModal.addEventListener('click', closeDetail);
    if (el.modal) el.modal.addEventListener('click', function (ev) { if (ev.target === el.modal) closeDetail(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (!el.modal.hidden) closeDetail();
      else if (!el.customModal.hidden) closeCustom();
    });
    if (el.logoutBtn) el.logoutBtn.addEventListener('click', function () { location.href = logoutUrl(); });
    if (el.themeBtn) el.themeBtn.addEventListener('click', toggleTheme);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      if (!wsOpen) { connectWS(); if (mailboxId) fetchMails(false); }
    });
    window.addEventListener('online', function () { if (!wsOpen) connectWS(); });
  }
  function copyAddress() {
    var addr = cleanAddr(mailboxId);
    if (!addr) return;
    function ok() {
      if (!el.copyBtn) return;
      el.copyBtn.textContent = '已复制 ✓';
      el.copyBtn.classList.add('done');
      setTimeout(function () { el.copyBtn.textContent = '复制'; el.copyBtn.classList.remove('done'); }, 1600);
    }
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = addr;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var done = false;
      try { done = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      if (done) ok(); else showToast('复制失败，请手动选择地址复制');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(addr).then(ok, fallback);
    } else fallback();
  }
  function toggleTheme() {
    var root = document.documentElement;
    var next = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = next;
    try { localStorage.setItem('pctag:theme', next); } catch (e) {}
    if (el.themeBtn) el.themeBtn.setAttribute('aria-label', next === 'light' ? '切换到深色主题' : '切换到浅色主题');
  }
  function loadConfig() {
    fetch(apiUrl('/config'), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (c) {
        if (c && c.oidc_enabled && el.logoutBtn) el.logoutBtn.hidden = false;
      })
      .catch(function () {});
  }

  function init() {
    var y = document.getElementById('year');
    if (y) y.textContent = String(new Date().getFullYear());
    bind();
    setAddress(mailboxId);
    renderList();
    loadConfig();
    connectWS();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
