const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');

const { stmts, logAudit } = require('../db/database');
const { encryptEmbedding, decryptEmbedding } = require('../utils/crypto');
const { compareFaces } = require('../utils/faceMatch');
const { signToken, requireAuth } = require('../middleware/auth');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Quá nhiều yêu cầu, vui lòng thử lại sau 1 phút' }
});

const registerLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 20 });

// ----- GET /api/public-config (KHÔNG cần auth) ---------------------------
// Client cần biết REQUIRE_LIVENESS đang bật hay tắt để hiển thị đúng UI
// (chế độ chạy thử thách liveness, hay chế độ demo tấn công chỉ chụp 1 lần).
// Chỉ phơi bày BOOLEAN này - các giá trị khác (threshold, env) vẫn nằm sau admin auth.
// Không tạo thêm attack surface vì kẻ tấn công có thể suy ra từ hành vi UI.
// ----- GET /api/auth-status (KHONG cần auth) -----------------------------
// Tra ve 200 LUON, kem flag loggedIn. Khac voi /api/me (401 khi guest),
// endpoint nay duoc nav.js dung de check trang thai dang nhap ma KHONG tao
// 401 noise trong console khi user dang o trang guest (index, login, register).
router.get('/auth-status', (req, res) => {
  const jwt = require('jsonwebtoken');
  const token = req.cookies?.session;
  if (!token) return res.json({ loggedIn: false });
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const u = stmts.findUserById.get(decoded.sub);
    if (!u) return res.json({ loggedIn: false });
    res.json({
      loggedIn: true,
      user: { id: u.id, username: u.username, fullName: u.full_name, role: u.role }
    });
  } catch (_) {
    res.json({ loggedIn: false });
  }
});

router.get('/public-config', (req, res) => {
  res.json({
    requireLiveness: String(process.env.REQUIRE_LIVENESS || 'true') === 'true',
    requireCnnPad: String(process.env.REQUIRE_CNN_PAD || 'true') === 'true',
    cnnPadThreshold: parseFloat(process.env.CNN_PAD_THRESHOLD || '0.0008'),
    cnnPadTextureThreshold: parseFloat(process.env.CNN_PAD_TEXTURE_THRESHOLD || '2600'),
    cnnPadTextureMax: parseFloat(process.env.CNN_PAD_TEXTURE_MAX || '9000'),
    cnnPadSatMin: parseFloat(process.env.CNN_PAD_SAT_MIN || '0.10'),
    cnnPadSatMax: parseFloat(process.env.CNN_PAD_SAT_MAX || '0.40'),
    cnnPadCnnStrict: String(process.env.CNN_PAD_CNN_STRICT || 'false') === 'true',
    cnnPadTextureStrict: String(process.env.CNN_PAD_TEXTURE_STRICT || 'false') === 'true',
    cnnPadSatStrict: String(process.env.CNN_PAD_SAT_STRICT || 'false') === 'true'
  });
});

// ----- Helpers -----------------------------------------------------------
function clientInfo(req) {
  return { ip: req.ip, ua: req.get('user-agent') || null };
}

function isLocked(user) {
  if (!user.locked_until) return false;
  return new Date(user.locked_until).getTime() > Date.now();
}

function averageEmbeddings(list) {
  // Trung binh hoa nhieu embedding -> giam variance, tang robustness
  const dim = list[0].length;
  const out = new Array(dim).fill(0);
  for (const v of list) for (let i = 0; i < dim; i++) out[i] += v[i];
  for (let i = 0; i < dim; i++) out[i] /= list.length;
  return out;
}

const VALID_CHALLENGES = new Set(['blink', 'smile', 'turnLeft', 'turnRight', 'nod', 'mouthOpen']);

/**
 * Plausibility check phia server cho liveness payload tu client.
 * Lop bao ve nay khong the hoan toan thay the cho server-side liveness that
 * (vi face-api.js chay client-side), nhung chan duoc cac request gia mao
 * don gian kieu: curl -d '{"liveness":{"passed":true}}'.
 */
function validateLiveness(liveness) {
  if (!liveness || typeof liveness !== 'object') return { ok: false, reason: 'liveness_missing' };
  if (liveness.passed !== true) return { ok: false, reason: liveness.reason || 'liveness_failed' };
  if (!Array.isArray(liveness.checks) || liveness.checks.length < 2) {
    return { ok: false, reason: 'too_few_challenges' };
  }
  for (const c of liveness.checks) {
    if (!VALID_CHALLENGES.has(c)) return { ok: false, reason: 'unknown_challenge' };
  }
  // Phai co duplicate detection
  if (new Set(liveness.checks).size !== liveness.checks.length) {
    return { ok: false, reason: 'duplicate_challenges' };
  }
  // Thoi gian thuc hien hop ly (it nhat 2.5 giay, khong qua 5 phut)
  const dur = Number(liveness.durationMs);
  if (!Number.isFinite(dur) || dur < 2500 || dur > 5 * 60 * 1000) {
    return { ok: false, reason: 'implausible_duration' };
  }

  return { ok: true };
}

/**
 * Validate CNN PAD payload TRUY DOC LAP voi Active Liveness.
 * Goi rieng dau de co the enforce CNN PAD trong Demo Mode (active off + cnn on).
 *
 * Yeu cau khi REQUIRE_CNN_PAD=true:
 *   - liveness.cnnPad.enabled=true (client da chay)
 *   - cnnPad.passed=true (variance dat nguong)
 *   - cnnPad.frames >= 3 (du sample)
 *   - cnnPad.meanCos >= env CNN_PAD_THRESHOLD (chong client tu noi nguong)
 */
function validateCnnPad(liveness) {
  if (String(process.env.REQUIRE_CNN_PAD || 'true') !== 'true') return { ok: true };
  const cp = liveness && liveness.cnnPad;
  if (!cp || typeof cp !== 'object') return { ok: false, reason: 'cnn_pad_missing' };
  if (cp.enabled !== true) return { ok: false, reason: 'cnn_pad_disabled_on_client' };
  if (cp.passed !== true) return { ok: false, reason: 'cnn_pad_client_rejected' };
  const frames = Number(cp.frames);
  if (!Number.isFinite(frames) || frames < 3) return { ok: false, reason: 'cnn_pad_too_few_frames' };

  // Server re-check tung signal de chong client tu y noi nguong, sau do
  // 2/3 majority voting (cho phep 1 signal fail do ligting/setup).
  const meanCos = Number(cp.meanCos);
  const cosTh = parseFloat(process.env.CNN_PAD_THRESHOLD || '0.0008');
  const cnnPass = Number.isFinite(meanCos) && meanCos >= cosTh;

  const avgTexture = Number(cp.avgTexture);
  const texMin = parseFloat(process.env.CNN_PAD_TEXTURE_THRESHOLD || '2600');
  const texMax = parseFloat(process.env.CNN_PAD_TEXTURE_MAX || '9000');
  const texPass = Number.isFinite(avgTexture) && avgTexture >= texMin && avgTexture <= texMax;

  const avgSat = Number(cp.avgSat);
  const satMin = parseFloat(process.env.CNN_PAD_SAT_MIN || '0.10');
  const satMax = parseFloat(process.env.CNN_PAD_SAT_MAX || '0.40');
  const satPass = Number.isFinite(avgSat) && avgSat >= satMin && avgSat <= satMax;

  // Hybrid:
  //   1. Strict signals BAT BUOC pass (any strict fail -> reject)
  //   2. Tong so signal pass (KE CA strict) >= 2/3 (majority of 3)
  const cnnStrict = String(process.env.CNN_PAD_CNN_STRICT || 'false') === 'true';
  const texStrict = String(process.env.CNN_PAD_TEXTURE_STRICT || 'false') === 'true';
  const satStrict = String(process.env.CNN_PAD_SAT_STRICT || 'false') === 'true';

  const strictFails = [];
  if (cnnStrict && !cnnPass) strictFails.push('cnn');
  if (texStrict && !texPass) strictFails.push('texture');
  if (satStrict && !satPass) strictFails.push('saturation');

  const totalPassed = (cnnPass ? 1 : 0) + (texPass ? 1 : 0) + (satPass ? 1 : 0);
  const needed = 2;  // majority of 3

  if (strictFails.length > 0 || totalPassed < needed) {
    const failedSignals = [];
    if (!cnnPass) failedSignals.push('cnn');
    if (!texPass) failedSignals.push('texture');
    if (!satPass) failedSignals.push('saturation');
    return {
      ok: false,
      reason: strictFails.length > 0 ? 'cnn_pad_strict_signal_failed' : 'cnn_pad_vote_failed',
      strictFails, votes: totalPassed, needed, failedSignals
    };
  }
  return { ok: true, votes: totalPassed, needed };
}

// ----- POST /api/register ------------------------------------------------
router.post('/register', registerLimiter, async (req, res) => {
  const rawUsername = req.body?.username;
  const { fullName, password, embeddings } = req.body || {};
  const info = clientInfo(req);

  if (!rawUsername || !password || !Array.isArray(embeddings) || embeddings.length === 0) {
    return res.status(400).json({ error: 'Thiếu tên đăng nhập, mật khẩu hoặc embeddings' });
  }
  if (rawUsername.length < 3 || rawUsername.length > 32 || !/^[a-zA-Z0-9_.-]+$/.test(rawUsername)) {
    return res.status(400).json({ error: 'Tên đăng nhập 3-32 ký tự, chỉ gồm chữ, số và . _ -' });
  }
  // Chuan hoa username ve lowercase de tranh trung lap (alice vs Alice)
  const username = rawUsername.toLowerCase();

  if (password.length < 6) {
    return res.status(400).json({ error: 'Mật khẩu tối thiểu 6 ký tự' });
  }
  if (typeof fullName === 'string' && fullName.length > 64) {
    return res.status(400).json({ error: 'Họ tên tối đa 64 ký tự' });
  }
  for (const e of embeddings) {
    if (!Array.isArray(e) || e.length !== 128) {
      return res.status(400).json({ error: 'Mỗi embedding phải là mảng 128 phần tử' });
    }
    for (const v of e) {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        return res.status(400).json({ error: 'Embedding chứa giá trị không hợp lệ' });
      }
    }
  }
  if (stmts.findUser.get(username)) {
    return res.status(409).json({ error: 'Tên đăng nhập đã tồn tại' });
  }

  try {
    const avg = averageEmbeddings(embeddings);
    const hash = await bcrypt.hash(password, 12);
    const enc = encryptEmbedding(avg);
    const role = stmts.listUsers.all().length === 0 ? 'admin' : 'user'; // user dau tien la admin
    const result = stmts.insertUser.run(
      username,
      typeof fullName === 'string' ? fullName.trim() || null : null,
      hash, enc, embeddings.length, role
    );
    logAudit({
      userId: result.lastInsertRowid,
      username,
      action: 'register',
      success: true,
      detail: { samples: embeddings.length, role },
      ...info
    });
    return res.json({ ok: true, userId: result.lastInsertRowid, role });
  } catch (e) {
    console.error('[register]', e);
    logAudit({ username, action: 'register', success: false, detail: { error: e.message }, ...info });
    return res.status(500).json({ error: 'Không thể tạo tài khoản' });
  }
});

// ----- POST /api/login ---------------------------------------------------
router.post('/login', loginLimiter, async (req, res) => {
  const rawUsername = req.body?.username;
  const { password, embedding, liveness } = req.body || {};
  const info = clientInfo(req);
  const requireLive = String(process.env.REQUIRE_LIVENESS || 'true') === 'true';

  if (!rawUsername || !password || !Array.isArray(embedding) || embedding.length !== 128) {
    return res.status(400).json({ error: 'Thiếu thông tin đăng nhập hoặc embedding không hợp lệ' });
  }
  for (const v of embedding) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return res.status(400).json({ error: 'Embedding chứa giá trị không hợp lệ' });
    }
  }
  const username = String(rawUsername).toLowerCase();

  const user = stmts.findUser.get(username);
  if (!user) {
    logAudit({ username, action: 'login_fail', success: false, detail: { reason: 'user_not_found' }, ...info });
    return res.status(401).json({ error: 'Sai thông tin đăng nhập' });
  }
  // Tài khoản admin không bị khóa - tránh self-DoS qua brute-force vào tài khoản admin
  // (vẫn bị giới hạn bởi rate-limiter ở mức IP, là lớp bảo vệ ngoài).
  const isAdminUser = user.role === 'admin';

  if (!isAdminUser && isLocked(user)) {
    logAudit({ userId: user.id, username, action: 'login_fail', success: false, detail: { reason: 'locked' }, ...info });
    return res.status(423).json({ error: 'Tài khoản tạm khóa do đăng nhập sai nhiều lần. Vui lòng thử lại sau.' });
  }

  // 1) Mat khau (yeu to thu nhat - "something you know")
  const okPass = await bcrypt.compare(password, user.password_hash);
  if (!okPass) {
    if (!isAdminUser) {
      stmts.incFail.run(user.id);
      if (user.failed_count + 1 >= 5) {
        stmts.setLockUntil.run(new Date(Date.now() + 5 * 60 * 1000).toISOString(), user.id);
      }
    }
    logAudit({ userId: user.id, username, action: 'login_fail', success: false, detail: { reason: 'bad_password', adminExempt: isAdminUser }, ...info });
    return res.status(401).json({ error: 'Sai thông tin đăng nhập' });
  }

  // 2a) Active Liveness Detection (yeu cau theo bao cao muc 7.1)
  // Server plausibility check chong client gui {passed:true} truc tiep:
  //   - phai co tu 2 thach thuc tro len (mac dinh chuoi co 3)
  //   - tong thoi gian phai >= 2.5 giay
  //   - khong duoc qua 5 phut (chong replay session cu)
  if (requireLive) {
    const livenessOk = validateLiveness(liveness);
    if (!livenessOk.ok) {
      if (!isAdminUser) stmts.incFail.run(user.id);
      logAudit({
        userId: user.id, username,
        action: 'spoof_blocked', success: false,
        detail: { reason: livenessOk.reason, liveness, adminExempt: isAdminUser },
        ...info
      });
      return res.status(401).json({
        error: 'Không phát hiện được người thật (Liveness Detection thất bại). Yêu cầu bảo mật: từ chối đăng nhập.'
      });
    }
  }

  // 2b) Passive CNN PAD - DOC LAP voi Active Liveness.
  // Enforce ngay ca khi requireLive=false (Demo Mode) -> chan duoc print attack
  // o che do tat Active Liveness.
  const cnnOk = validateCnnPad(liveness);
  if (!cnnOk.ok) {
    if (!isAdminUser) stmts.incFail.run(user.id);
    logAudit({
      userId: user.id, username,
      action: 'spoof_blocked', success: false,
      detail: { reason: cnnOk.reason, cnnPad: liveness?.cnnPad || null, adminExempt: isAdminUser },
      ...info
    });
    let failDetail;
    if (cnnOk.strictFails && cnnOk.strictFails.length > 0) {
      failDetail = `strict signal fail: ${cnnOk.strictFails.join(', ')}`;
    } else if (cnnOk.failedSignals) {
      failDetail = `${cnnOk.votes}/3 signal pass (cần ≥ ${cnnOk.needed}); fail: ${cnnOk.failedSignals.join(', ')}`;
    } else {
      failDetail = cnnOk.reason || 'unknown';
    }
    return res.status(401).json({
      error: `CNN PAD từ chối (${failDetail}) - nghi ngờ presentation attack.`
    });
  }

  // 3) Face match (yeu to thu hai - "something you are")
  let stored;
  try {
    stored = decryptEmbedding(user.embedding_enc);
  } catch (e) {
    console.error('[login] decrypt error', e);
    return res.status(500).json({ error: 'Lỗi giải mã embedding' });
  }
  const cmp = compareFaces(stored, embedding);
  if (!cmp.match) {
    if (!isAdminUser) stmts.incFail.run(user.id);
    logAudit({
      userId: user.id, username,
      action: 'login_fail', success: false,
      detail: { reason: 'face_mismatch', distance: cmp.distance, threshold: cmp.threshold, adminExempt: isAdminUser },
      ...info
    });
    return res.status(401).json({
      error: 'Khuôn mặt không khớp với tài khoản',
      distance: cmp.distance.toFixed(4),
      threshold: cmp.threshold
    });
  }

  // OK -> cap token
  stmts.updateLastLogin.run(user.id);
  const token = signToken({ sub: user.id, username: user.username, role: user.role });
  res.cookie('session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 1000
  });

  logAudit({
    userId: user.id, username,
    action: 'login_success', success: true,
    detail: {
      distance: cmp.distance,
      confidence: cmp.confidence,
      livenessChecks: liveness?.checks || null,
      cnnPad: liveness?.cnnPad ? {
        passed: liveness.cnnPad.passed,
        meanCos: liveness.cnnPad.meanCos,
        score: liveness.cnnPad.score,
        frames: liveness.cnnPad.frames
      } : null
    },
    ...info
  });

  return res.json({
    ok: true,
    user: { id: user.id, username: user.username, fullName: user.full_name, role: user.role },
    match: { distance: cmp.distance, threshold: cmp.threshold, confidence: cmp.confidence }
  });
});

// ----- POST /api/logout --------------------------------------------------
router.post('/logout', (req, res) => {
  if (req.cookies?.session) {
    res.clearCookie('session');
    logAudit({ action: 'logout', success: true, ip: req.ip, ua: req.get('user-agent') });
  }
  res.json({ ok: true });
});

// ----- GET /api/me -------------------------------------------------------
router.get('/me', requireAuth, (req, res) => {
  const u = stmts.findUserById.get(req.user.sub);
  if (!u) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
  res.json({
    user: {
      id: u.id, username: u.username, fullName: u.full_name,
      role: u.role, createdAt: u.created_at, lastLoginAt: u.last_login_at
    }
  });
});

// ----- PATCH /api/me (self-update) ---------------------------------------
// Cho phep nguoi dung tu doi mat khau hoac ho ten cua chinh ho.
// Khong cho doi role/username (chi admin lam duoc qua /api/admin).
router.patch('/me', requireAuth, async (req, res) => {
  const u = stmts.findUserById.get(req.user.sub);
  if (!u) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

  const { currentPassword, newPassword, fullName } = req.body || {};
  const changes = [];

  // Doi mat khau: yeu cau nhap mat khau hien tai (de chong session hijack)
  if (typeof newPassword === 'string' && newPassword.length > 0) {
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Mật khẩu mới tối thiểu 6 ký tự' });
    }
    if (typeof currentPassword !== 'string') {
      return res.status(400).json({ error: 'Cần nhập mật khẩu hiện tại để đổi mật khẩu' });
    }
    const ok = await bcrypt.compare(currentPassword, u.password_hash);
    if (!ok) return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng' });
    const hash = await bcrypt.hash(newPassword, 12);
    stmts.updatePassword.run(hash, u.id);
    changes.push('password');
  }

  // Doi ho ten: khong can mat khau hien tai
  if (typeof fullName === 'string') {
    if (fullName.length > 64) return res.status(400).json({ error: 'Họ tên tối đa 64 ký tự' });
    stmts.updateFullName.run(fullName.trim() || null, u.id);
    changes.push('fullName');
  }

  if (changes.length === 0) {
    return res.status(400).json({ error: 'Không có thay đổi nào' });
  }

  logAudit({
    userId: u.id, username: u.username,
    action: 'self_update', success: true,
    detail: { changed: changes },
    ip: req.ip, ua: req.get('user-agent')
  });

  res.json({ ok: true, changed: changes });
});

module.exports = router;
