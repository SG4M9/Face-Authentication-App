(async function () {
  // Phải đăng nhập admin
  let me;
  try {
    me = await api('/api/me');
    if (me.user.role !== 'admin') {
      toast('Không đủ quyền truy cập', 'err');
      return setTimeout(() => location.href = '/dashboard.html', 1200);
    }
  } catch (e) {
    return setTimeout(() => location.href = '/login.html', 800);
  }

  // Cache user objects theo id - tránh nhúng JSON vào HTML attribute (chống XSS)
  const userCache = new Map();

  // ----- Stats overview -----
  async function loadStats() {
    try {
      const s = await api('/api/admin/stats');
      const grid = document.getElementById('statsGrid');
      const avgD = s.avgMatchDistance != null
        ? s.avgMatchDistance.toFixed(3)
        : '-';
      grid.innerHTML = `
        <div class="stat-card">
          <div class="stat-label">Tổng số người dùng</div>
          <div class="stat-value">${s.totalUsers}</div>
          <div class="stat-sub">Đã đăng ký</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đăng nhập thành công</div>
          <div class="stat-value ok">${s.allTime.loginSuccess}</div>
          <div class="stat-sub">Hôm nay: ${s.today.loginSuccess}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Đăng nhập thất bại</div>
          <div class="stat-value warn">${s.allTime.loginFail}</div>
          <div class="stat-sub">Hôm nay: ${s.today.loginFail}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Spoof bị chặn</div>
          <div class="stat-value err">${s.allTime.spoofBlocked}</div>
          <div class="stat-sub">Hôm nay: ${s.today.spoofBlocked}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Khoảng cách trung bình</div>
          <div class="stat-value">${avgD}</div>
          <div class="stat-sub">Mẫu: ${s.sampleSize} login_success</div>
        </div>
      `;
    } catch (e) {
      console.warn('[loadStats]', e.message);
    }
  }

  // ----- Cấu hình -----
  async function loadConfig() {
    const cfg = await api('/api/admin/config');
    document.getElementById('liveness').value = String(cfg.requireLiveness);
    document.getElementById('threshold').value = cfg.threshold;
    document.getElementById('cnnPad').value = String(cfg.requireCnnPad);
    document.getElementById('cnnPadThreshold').value = cfg.cnnPadThreshold;
    document.getElementById('cnnPadTextureThreshold').value = cfg.cnnPadTextureThreshold;
    document.getElementById('cnnPadTextureMax').value = cfg.cnnPadTextureMax;
    document.getElementById('cnnPadSatMin').value = cfg.cnnPadSatMin;
    document.getElementById('cnnPadSatMax').value = cfg.cnnPadSatMax;
    document.getElementById('cnnPadCnnStrict').checked = !!cfg.cnnPadCnnStrict;
    document.getElementById('cnnPadTextureStrict').checked = !!cfg.cnnPadTextureStrict;
    document.getElementById('cnnPadSatStrict').checked = !!cfg.cnnPadSatStrict;
  }
  document.getElementById('save').addEventListener('click', async () => {
    const requireLiveness = document.getElementById('liveness').value === 'true';
    const threshold = parseFloat(document.getElementById('threshold').value);
    const requireCnnPad = document.getElementById('cnnPad').value === 'true';
    const cnnPadThreshold = parseFloat(document.getElementById('cnnPadThreshold').value);
    const cnnPadTextureThreshold = parseFloat(document.getElementById('cnnPadTextureThreshold').value);
    const cnnPadTextureMax = parseFloat(document.getElementById('cnnPadTextureMax').value);
    const cnnPadSatMin = parseFloat(document.getElementById('cnnPadSatMin').value);
    const cnnPadSatMax = parseFloat(document.getElementById('cnnPadSatMax').value);
    const cnnPadCnnStrict = document.getElementById('cnnPadCnnStrict').checked;
    const cnnPadTextureStrict = document.getElementById('cnnPadTextureStrict').checked;
    const cnnPadSatStrict = document.getElementById('cnnPadSatStrict').checked;
    const s = document.getElementById('cfgStatus');
    s.className = 'status warn'; s.textContent = 'Đang lưu...';
    try {
      const res = await api('/api/admin/config', {
        method: 'POST',
        body: { requireLiveness, threshold, requireCnnPad, cnnPadThreshold, cnnPadTextureThreshold, cnnPadTextureMax, cnnPadSatMin, cnnPadSatMax, cnnPadCnnStrict, cnnPadTextureStrict, cnnPadSatStrict }
      });
      // Sync nguoc ve form de detect neu server reject 1 truong (validation range)
      const sentVsActual = [];
      if (Math.abs(cnnPadTextureThreshold - res.cnnPadTextureThreshold) > 0.001) sentVsActual.push(`textureMin: gửi ${cnnPadTextureThreshold}, server giữ ${res.cnnPadTextureThreshold}`);
      if (Math.abs(cnnPadTextureMax - res.cnnPadTextureMax) > 0.001) sentVsActual.push(`textureMax: gửi ${cnnPadTextureMax}, server giữ ${res.cnnPadTextureMax}`);
      if (Math.abs(cnnPadSatMin - res.cnnPadSatMin) > 0.0001) sentVsActual.push(`satMin: gửi ${cnnPadSatMin}, server giữ ${res.cnnPadSatMin}`);
      if (Math.abs(cnnPadSatMax - res.cnnPadSatMax) > 0.0001) sentVsActual.push(`satMax: gửi ${cnnPadSatMax}, server giữ ${res.cnnPadSatMax}`);
      // Cap nhat input fields ve gia tri thuc te server dang dung
      document.getElementById('cnnPadTextureThreshold').value = res.cnnPadTextureThreshold;
      document.getElementById('cnnPadTextureMax').value = res.cnnPadTextureMax;
      document.getElementById('cnnPadSatMin').value = res.cnnPadSatMin;
      document.getElementById('cnnPadSatMax').value = res.cnnPadSatMax;
      if (sentVsActual.length > 0) {
        s.className = 'status warn'; s.textContent = 'Một số giá trị bị server từ chối (range)';
        toast('⚠ ' + sentVsActual.join('; '), 'err', 8000);
      } else {
        s.className = 'status ok'; s.textContent = 'Đã lưu';
        toast('Cấu hình đã cập nhật', 'ok');
      }
    } catch (e) {
      s.className = 'status err'; s.textContent = e.message;
    }
  });

  // ----- Danh sách user -----
  function statusBadge(u) {
    if (u.role === 'admin') return '<span class="status ok">không khóa (admin)</span>';
    if (u.is_locked) return '<span class="status err">đang khóa</span>';
    return '<span class="status muted">bình thường</span>';
  }

  async function loadUsers() {
    const { users } = await api('/api/admin/users');
    userCache.clear();
    for (const u of users) userCache.set(u.id, u);

    const tb = document.querySelector('#users tbody');
    tb.innerHTML = users.map(u => `
      <tr>
        <td>${u.id}</td>
        <td><div style="display:flex;align-items:center;gap:8px;">${makeAvatar(u.full_name || u.username, 28)}<span>${escapeHtml(u.username)}</span></div></td>
        <td>${escapeHtml(u.full_name) || '-'}</td>
        <td><span class="status ${u.role === 'admin' ? 'ok' : 'muted'}">${escapeHtml(u.role)}</span></td>
        <td>${escapeHtml(u.created_at)}</td>
        <td>${escapeHtml(u.last_login_at) || '-'}</td>
        <td>${u.failed_count}</td>
        <td>${statusBadge(u)}</td>
        <td style="white-space:nowrap;">
          <button class="btn" data-edit="${u.id}">Sửa</button>
          ${u.is_locked ? `<button class="btn success" data-unlock="${u.id}">Mở khóa</button>` : ''}
          <button class="btn danger" data-del="${u.id}">Xóa</button>
        </td>
      </tr>
    `).join('');

    tb.querySelectorAll('button[data-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const u = userCache.get(parseInt(btn.dataset.del, 10));
        if (!u) return;
        if (!confirm(`Xóa người dùng "${u.username}"?`)) return;
        try {
          await api(`/api/admin/users/${u.id}`, { method: 'DELETE' });
          toast('Đã xóa', 'ok');
          loadUsers();
        } catch (e) { toast(e.message, 'err'); }
      });
    });

    tb.querySelectorAll('button[data-unlock]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/users/${btn.dataset.unlock}/unlock`, { method: 'POST' });
          toast('Đã mở khóa', 'ok');
          loadUsers();
        } catch (e) { toast(e.message, 'err'); }
      });
    });

    tb.querySelectorAll('button[data-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const u = userCache.get(parseInt(btn.dataset.edit, 10));
        if (u) openEditModal(u);
      });
    });
  }

  // ----- Modal sửa user -----
  const modal = document.getElementById('editModal');
  let currentEdit = null;

  function openEditModal(u) {
    currentEdit = { id: u.id, username: u.username, fullName: u.full_name || '', role: u.role };
    document.getElementById('editTarget').textContent = `#${u.id} - ${u.username}`;
    document.getElementById('editFullName').value = currentEdit.fullName;
    document.getElementById('editRole').value = u.role;
    document.getElementById('editPassword').value = '';
    modal.style.display = 'flex';
  }
  function closeEditModal() {
    modal.style.display = 'none';
    currentEdit = null;
  }
  document.getElementById('editCancel').addEventListener('click', closeEditModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeEditModal(); });

  document.getElementById('editSave').addEventListener('click', async () => {
    if (!currentEdit) return;
    const fullName = document.getElementById('editFullName').value.trim();
    const role = document.getElementById('editRole').value;
    const password = document.getElementById('editPassword').value;

    const body = {};
    if (fullName !== currentEdit.fullName) body.fullName = fullName;
    if (role !== currentEdit.role) body.role = role;
    if (password) body.password = password;

    if (Object.keys(body).length === 0) {
      toast('Không có thay đổi nào', 'err');
      return;
    }

    try {
      const res = await api(`/api/admin/users/${currentEdit.id}`, { method: 'PATCH', body });
      toast(`Đã cập nhật: ${res.changed.join(', ')}`, 'ok');
      closeEditModal();
      loadUsers();
    } catch (e) {
      toast(e.message, 'err', 5000);
    }
  });

  // ----- Audit log -----
  async function loadAudit() {
    try {
      const { events } = await api('/api/admin/audit?limit=200');
      const tb = document.querySelector('#audit tbody');
      tb.innerHTML = events.map(e => `
        <tr>
          <td><code>${escapeHtml(e.created_at)}</code></td>
          <td><strong>${escapeHtml(e.action)}</strong></td>
          <td>${escapeHtml(e.username) || '-'}</td>
          <td><span class="status ${e.success ? 'ok' : 'err'}">${e.success ? 'OK' : 'LỖI'}</span></td>
          <td>${escapeHtml(e.ip) || '-'}</td>
          <td>${e.detail ? `<span class="json-cell">${escapeHtml(JSON.stringify(e.detail))}</span>` : ''}</td>
        </tr>
      `).join('');
    } catch (e) {
      // Không spam toast khi polling - chỉ log console
      console.warn('[loadAudit]', e.message);
    }
  }

  await loadStats();
  await loadConfig();
  await loadUsers();
  await loadAudit();

  // Tự động làm mới audit log + stats mỗi 10 giây - dừng khi rời trang
  const auditTimer = setInterval(() => { loadAudit(); loadStats(); }, 10_000);
  window.addEventListener('beforeunload', () => clearInterval(auditTimer));
})();
