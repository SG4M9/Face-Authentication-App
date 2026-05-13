(async function () {
  let me;
  try {
    me = await api('/api/me');
  } catch (e) {
    toast('Phiên không hợp lệ, đang chuyển về trang đăng nhập...', 'err');
    return setTimeout(() => location.href = '/login.html', 1200);
  }

  const u = me.user;

  // Avatar
  document.getElementById('avatar').innerHTML = makeAvatar(u.fullName || u.username, 64);

  // Bảng thông tin
  document.getElementById('info').innerHTML = `
    <table>
      <tr><th style="width:200px;">Tên đăng nhập</th><td>${escapeHtml(u.username)}</td></tr>
      <tr><th>Họ tên</th><td>${escapeHtml(u.fullName) || '<span class="muted">(chưa đặt)</span>'}</td></tr>
      <tr><th>Vai trò</th><td><span class="status ${u.role === 'admin' ? 'ok' : 'muted'}">${escapeHtml(u.role)}</span></td></tr>
      <tr><th>Tạo lúc</th><td>${escapeHtml(u.createdAt)}</td></tr>
      <tr><th>Lần đăng nhập gần nhất</th><td>${escapeHtml(u.lastLoginAt) || '-'}</td></tr>
    </table>
  `;

  // Pre-fill form cập nhật
  document.getElementById('meFullName').value = u.fullName || '';

  document.getElementById('saveProfile').addEventListener('click', async () => {
    const fullName = document.getElementById('meFullName').value.trim();
    const currentPassword = document.getElementById('meCurrentPassword').value;
    const newPassword = document.getElementById('meNewPassword').value;
    const status = document.getElementById('profileStatus');

    const body = {};
    if (fullName !== (u.fullName || '')) body.fullName = fullName;
    if (newPassword) {
      if (!currentPassword) {
        status.className = 'status err';
        status.textContent = 'Cần nhập mật khẩu hiện tại';
        return;
      }
      body.currentPassword = currentPassword;
      body.newPassword = newPassword;
    }

    if (Object.keys(body).length === 0) {
      status.className = 'status muted';
      status.textContent = 'Không có thay đổi';
      return;
    }

    status.className = 'status warn';
    status.textContent = 'Đang lưu...';
    try {
      const res = await api('/api/me', { method: 'PATCH', body });
      status.className = 'status ok';
      status.textContent = `Đã cập nhật: ${res.changed.join(', ')}`;
      toast('Cập nhật thành công', 'ok');
      // Clear password fields
      document.getElementById('meCurrentPassword').value = '';
      document.getElementById('meNewPassword').value = '';
      // Reload info
      const fresh = await api('/api/me');
      Object.assign(u, fresh.user);
      document.getElementById('avatar').innerHTML = makeAvatar(u.fullName || u.username, 64);
    } catch (e) {
      status.className = 'status err';
      status.textContent = e.message;
    }
  });
})();
