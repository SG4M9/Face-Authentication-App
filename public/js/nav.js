/*
 * nav.js - auth-aware navigation bar for all pages.
 * Calls /api/auth-status (200 always, no 401 noise in console for guests).
 * If logged in: shows avatar + name + admin link + logout.
 * If not logged in: shows guest links (Cơ chế, Demo tấn công, Đăng ký, Đăng nhập).
 * Depends on utils.js (api, makeAvatar, escapeHtml).
 */
(async function () {
  const linksEl = document.querySelector('.nav .links');
  if (!linksEl) return;

  const page = location.pathname.split('/').pop().replace('.html', '') || 'index';

  const core = [];
  if (page !== 'how-it-works') core.push('<a href="/how-it-works.html">Cơ chế</a>');
  if (page !== 'attack-demo') core.push('<a href="/attack-demo.html">Demo tấn công</a>');

  let me = null;
  try {
    const data = await api('/api/auth-status');
    if (data.loggedIn) me = data.user;
  } catch (_) { /* network error - render guest nav */ }

  const auth = [];
  if (me) {
    if (me.role === 'admin' && page !== 'admin') {
      auth.push('<a href="/admin.html">Quản trị</a>');
    }
    const av = makeAvatar(me.fullName || me.username, 30);
    const name = escapeHtml(me.fullName || me.username);
    const userEl = page === 'dashboard'
      ? `<span class="nav-user">${av}<span>${name}</span></span>`
      : `<a href="/dashboard.html" class="nav-user">${av}<span>${name}</span></a>`;
    auth.push(userEl);
    auth.push('<a href="#" id="navLogout">Đăng xuất</a>');
  } else {
    if (page !== 'register') auth.push('<a href="/register.html">Đăng ký</a>');
    if (page !== 'login') auth.push('<a href="/login.html">Đăng nhập</a>');
  }

  linksEl.innerHTML = [...core, ...auth].join('');

  const logoutBtn = document.getElementById('navLogout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      try { await api('/api/logout', { method: 'POST' }); } catch (_) {}
      location.href = '/';
    });
  }
})();
