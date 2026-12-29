(function () {
  'use strict';
  var cfg = window.serverConfig || (typeof serverConfig !== 'undefined' && serverConfig ? serverConfig : {});
  function adminUrl(p) {
    var base = String(cfg.baseUrl || '').replace(/\/+$/, '');
    return base + p;
  }
  var $ = function (id) { return document.getElementById(id); };
  var y = $('year'); if (y) y.textContent = String(new Date().getFullYear());
  function showView(name) {
    ['login', 'forbidden', 'admin'].forEach(function (v) {
      $('view-' + v).classList.toggle('hidden', v !== name);
    });
    $('logoutBtn').classList.toggle('hidden', name !== 'admin');
  }
  var toastTimer = null;
  function toast(msg, ok) {
    var t = $('toast');
    t.textContent = msg;
    t.className = (ok === false ? 'bad ' : '') + 'show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ok === false ? 'bad' : ''; }, 2600);
  }
  function loadConfig() {
    fetch(adminUrl('/admin/config'), { cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 401) { showView('login'); return null; }
        if (r.status === 403) { showView('forbidden'); return null; }
        if (!r.ok) throw new Error('load failed');
        return r.json();
      })
      .then(function (cfg) {
        if (!cfg) return;
        $('mailExpireMinutes').value = cfg.mailExpireMinutes;
        $('maxMails').value = cfg.maxMails;
        $('forbiddenPrefixes').value = cfg.forbiddenPrefixes;
        if (cfg.adminUser !== undefined) {
          $('adminUser').value = cfg.adminUser;
          $('tab-account').classList.remove('hidden');
        }
        showView('admin');
      })
      .catch(function () { toast('加载配置失败', false); });
  }
  $('admin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    fetch(adminUrl('/admin/config'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxMails: $('maxMails').value,
        mailExpireMinutes: $('mailExpireMinutes').value,
        forbiddenPrefixes: $('forbiddenPrefixes').value,
        adminUser: $('adminUser').value,
        adminPassword: $('adminPassword').value
      })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        toast(res.message || (res.success ? '已保存' : '保存失败'), !!res.success);
        if (res.success) $('adminPassword').value = '';
      })
      .catch(function () { toast('保存失败', false); });
  });
  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var body = new URLSearchParams({ username: $('login-user').value, password: $('login-pass').value });
    fetch(adminUrl('/admin/login'), { method: 'POST', body: body, redirect: 'manual', credentials: 'same-origin' })
      .then(function (r) {
        if (r.type === 'opaqueredirect' || r.status === 302 || r.ok) { loadConfig(); }
        else {
          $('login-error').textContent = '用户名或密码错误';
          $('login-error').classList.remove('hidden');
        }
      })
      .catch(function () {
        $('login-error').textContent = '登录失败，请重试';
        $('login-error').classList.remove('hidden');
      });
  });
  $('logoutBtn').addEventListener('click', function () { location.href = adminUrl('/admin/logout'); });
  loadConfig();
})();
