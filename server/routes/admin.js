const express = require('express');
const bcrypt = require('bcryptjs');
const { stmts, logAudit } = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth, requireAdmin);

// ----- GET /users -------------------------------------------------------
router.get('/users', (req, res) => {
  const users = stmts.listUsers.all().map(u => ({
    ...u,
    is_locked: u.locked_until ? new Date(u.locked_until).getTime() > Date.now() : false
  }));
  res.json({ users });
});

// ----- PATCH /users/:id -------------------------------------------------
// Body: { fullName?, password?, role? }
router.patch('/users/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'id không hợp lệ' });

  const target = stmts.findUserById.get(id);
  if (!target) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

  const { fullName, password, role } = req.body || {};
  const changes = {};

  // Cập nhật họ tên
  if (typeof fullName === 'string') {
    if (fullName.length > 64) return res.status(400).json({ error: 'Họ tên tối đa 64 ký tự' });
    stmts.updateFullName.run(fullName.trim() || null, id);
    changes.fullName = true;
  }

  // Cập nhật mật khẩu
  if (typeof password === 'string' && password.length > 0) {
    if (password.length < 6) return res.status(400).json({ error: 'Mật khẩu tối thiểu 6 ký tự' });
    try {
      const hash = await bcrypt.hash(password, 12);
      stmts.updatePassword.run(hash, id);
      // Reset luôn failed_count để admin reset password xong user vào ngay được
      stmts.unlockUser.run(id);
      changes.password = true;
    } catch (e) {
      return res.status(500).json({ error: 'Không thể đặt lại mật khẩu' });
    }
  }

  // Cập nhật vai trò
  if (typeof role === 'string') {
    if (!['user', 'admin'].includes(role)) {
      return res.status(400).json({ error: "Vai trò phải là 'user' hoặc 'admin'" });
    }
    // Không cho tự hạ cấp chính mình (mất admin -> không quay lại được)
    if (id === req.user.sub && role !== 'admin') {
      return res.status(400).json({ error: 'Không thể tự hạ cấp chính mình' });
    }
    // Bảo vệ tài khoản admin cuối cùng
    if (target.role === 'admin' && role !== 'admin') {
      const { n } = stmts.countAdmins.get();
      if (n <= 1) return res.status(400).json({ error: 'Không thể hạ cấp tài khoản admin cuối cùng' });
    }
    stmts.updateRole.run(role, id);
    changes.role = true;
  }

  if (Object.keys(changes).length === 0) {
    return res.status(400).json({ error: 'Không có trường hợp lệ nào để cập nhật' });
  }

  logAudit({
    userId: req.user.sub, username: req.user.username,
    action: 'admin_update_user', success: true,
    detail: { targetId: id, targetUsername: target.username, changed: Object.keys(changes) },
    ip: req.ip, ua: req.get('user-agent')
  });
  res.json({ ok: true, changed: Object.keys(changes) });
});

// ----- POST /users/:id/unlock -------------------------------------------
router.post('/users/:id/unlock', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'id không hợp lệ' });

  const target = stmts.findUserById.get(id);
  if (!target) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

  stmts.unlockUser.run(id);
  logAudit({
    userId: req.user.sub, username: req.user.username,
    action: 'admin_unlock_user', success: true,
    detail: { targetId: id, targetUsername: target.username },
    ip: req.ip, ua: req.get('user-agent')
  });
  res.json({ ok: true });
});

// ----- DELETE /users/:id ------------------------------------------------
router.delete('/users/:id', (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'id không hợp lệ' });
  if (id === req.user.sub) return res.status(400).json({ error: 'Không thể tự xóa chính mình' });

  const target = stmts.findUserById.get(id);
  if (!target) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

  // Không xóa admin cuối cùng
  if (target.role === 'admin') {
    const { n } = stmts.countAdmins.get();
    if (n <= 1) return res.status(400).json({ error: 'Không thể xóa admin cuối cùng' });
  }

  const r = stmts.deleteUser.run(id);
  logAudit({
    userId: req.user.sub, username: req.user.username,
    action: 'admin_delete_user', success: true,
    detail: { targetId: id, targetUsername: target.username },
    ip: req.ip, ua: req.get('user-agent')
  });
  res.json({ ok: true, deleted: r.changes });
});

// ----- GET /stats -------------------------------------------------------
// Tổng quan bảo mật để hiển thị trên dashboard quản trị.
router.get('/stats', (req, res) => {
  const totalUsers = stmts.countUsers.get().n;
  const all = Object.fromEntries(stmts.countByAction.all().map(r => [r.action, r.n]));
  const today = Object.fromEntries(stmts.countActionLast24h.all().map(r => [r.action, r.n]));

  // Khoảng cách trung bình trong các lần login_success gần đây (chỉ số chất lượng match)
  const distances = [];
  for (const r of stmts.recentDistance.all()) {
    try {
      const d = JSON.parse(r.detail);
      if (typeof d.distance === 'number') distances.push(d.distance);
    } catch (_) {}
  }
  const avgDistance = distances.length
    ? distances.reduce((a, b) => a + b, 0) / distances.length
    : null;

  res.json({
    totalUsers,
    allTime: {
      registers: all.register || 0,
      loginSuccess: all.login_success || 0,
      loginFail: all.login_fail || 0,
      spoofBlocked: all.spoof_blocked || 0
    },
    today: {
      loginSuccess: today.login_success || 0,
      loginFail: today.login_fail || 0,
      spoofBlocked: today.spoof_blocked || 0
    },
    avgMatchDistance: avgDistance,
    sampleSize: distances.length
  });
});

// ----- GET /audit -------------------------------------------------------
router.get('/audit', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const rows = stmts.recentAudit.all(limit).map(r => ({
    ...r,
    detail: r.detail ? JSON.parse(r.detail) : null,
    success: !!r.success
  }));
  res.json({ events: rows });
});

// ----- GET/POST /config -------------------------------------------------
router.get('/config', (req, res) => {
  res.json({
    requireLiveness: String(process.env.REQUIRE_LIVENESS || 'true') === 'true',
    threshold: parseFloat(process.env.FACE_MATCH_THRESHOLD || '0.45'),
    requireCnnPad: String(process.env.REQUIRE_CNN_PAD || 'true') === 'true',
    cnnPadThreshold: parseFloat(process.env.CNN_PAD_THRESHOLD || '0.0008'),
    cnnPadTextureThreshold: parseFloat(process.env.CNN_PAD_TEXTURE_THRESHOLD || '2600'),
    cnnPadTextureMax: parseFloat(process.env.CNN_PAD_TEXTURE_MAX || '9000'),
    cnnPadSatMin: parseFloat(process.env.CNN_PAD_SAT_MIN || '0.10'),
    cnnPadSatMax: parseFloat(process.env.CNN_PAD_SAT_MAX || '0.40'),
    cnnPadCnnStrict: String(process.env.CNN_PAD_CNN_STRICT || 'false') === 'true',
    cnnPadTextureStrict: String(process.env.CNN_PAD_TEXTURE_STRICT || 'false') === 'true',
    cnnPadSatStrict: String(process.env.CNN_PAD_SAT_STRICT || 'false') === 'true',
    nodeEnv: process.env.NODE_ENV || 'development'
  });
});

router.post('/config', (req, res) => {
  const { requireLiveness, threshold, requireCnnPad, cnnPadThreshold, cnnPadTextureThreshold, cnnPadTextureMax, cnnPadSatMin, cnnPadSatMax, cnnPadCnnStrict, cnnPadTextureStrict, cnnPadSatStrict } = req.body || {};
  if (typeof requireLiveness === 'boolean') {
    process.env.REQUIRE_LIVENESS = requireLiveness ? 'true' : 'false';
  }
  if (typeof threshold === 'number' && threshold > 0 && threshold < 1.5) {
    process.env.FACE_MATCH_THRESHOLD = String(threshold);
  }
  if (typeof requireCnnPad === 'boolean') {
    process.env.REQUIRE_CNN_PAD = requireCnnPad ? 'true' : 'false';
  }
  // CNN PAD threshold: mean cosine distance. Range hop ly 0.0001 .. 0.01
  if (typeof cnnPadThreshold === 'number' && cnnPadThreshold > 0 && cnnPadThreshold < 0.1) {
    process.env.CNN_PAD_THRESHOLD = String(cnnPadThreshold);
  }
  // Texture sharpness min threshold (Laplacian variance).
  if (typeof cnnPadTextureThreshold === 'number' && cnnPadTextureThreshold >= 0 && cnnPadTextureThreshold <= 20000) {
    process.env.CNN_PAD_TEXTURE_THRESHOLD = String(cnnPadTextureThreshold);
  }
  // Texture sharpness max threshold - cap tren chong digital edge sharp tu phone screen
  if (typeof cnnPadTextureMax === 'number' && cnnPadTextureMax > 0 && cnnPadTextureMax <= 20000) {
    process.env.CNN_PAD_TEXTURE_MAX = String(cnnPadTextureMax);
  }
  // HSV saturation range cho da nguoi. Phone screen thuong over-saturate (OLED).
  if (typeof cnnPadSatMin === 'number' && cnnPadSatMin >= 0 && cnnPadSatMin < 0.5) {
    process.env.CNN_PAD_SAT_MIN = String(cnnPadSatMin);
  }
  if (typeof cnnPadSatMax === 'number' && cnnPadSatMax > 0.05 && cnnPadSatMax <= 1) {
    process.env.CNN_PAD_SAT_MAX = String(cnnPadSatMax);
  }
  // Strict flags - signal nao strict thi BAT BUOC pass
  if (typeof cnnPadCnnStrict === 'boolean') {
    process.env.CNN_PAD_CNN_STRICT = cnnPadCnnStrict ? 'true' : 'false';
  }
  if (typeof cnnPadTextureStrict === 'boolean') {
    process.env.CNN_PAD_TEXTURE_STRICT = cnnPadTextureStrict ? 'true' : 'false';
  }
  if (typeof cnnPadSatStrict === 'boolean') {
    process.env.CNN_PAD_SAT_STRICT = cnnPadSatStrict ? 'true' : 'false';
  }
  logAudit({
    userId: req.user.sub, username: req.user.username,
    action: 'admin_config_change', success: true,
    detail: { requireLiveness, threshold, requireCnnPad, cnnPadThreshold, cnnPadTextureThreshold, cnnPadTextureMax, cnnPadSatMin, cnnPadSatMax },
    ip: req.ip, ua: req.get('user-agent')
  });
  res.json({
    ok: true,
    requireLiveness: String(process.env.REQUIRE_LIVENESS) === 'true',
    threshold: parseFloat(process.env.FACE_MATCH_THRESHOLD),
    requireCnnPad: String(process.env.REQUIRE_CNN_PAD) === 'true',
    cnnPadThreshold: parseFloat(process.env.CNN_PAD_THRESHOLD || '0.0008'),
    cnnPadTextureThreshold: parseFloat(process.env.CNN_PAD_TEXTURE_THRESHOLD || '2600'),
    cnnPadTextureMax: parseFloat(process.env.CNN_PAD_TEXTURE_MAX || '9000'),
    cnnPadSatMin: parseFloat(process.env.CNN_PAD_SAT_MIN || '0.10'),
    cnnPadSatMax: parseFloat(process.env.CNN_PAD_SAT_MAX || '0.40'),
    cnnPadCnnStrict: String(process.env.CNN_PAD_CNN_STRICT) === 'true',
    cnnPadTextureStrict: String(process.env.CNN_PAD_TEXTURE_STRICT) === 'true',
    cnnPadSatStrict: String(process.env.CNN_PAD_SAT_STRICT) === 'true'
  });
});

module.exports = router;
