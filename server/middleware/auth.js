const jwt = require('jsonwebtoken');

function getSecret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new Error('JWT_SECRET phải được cấu hình trong .env');
  return s;
}

function signToken(payload, opts = {}) {
  return jwt.sign(payload, getSecret(), { expiresIn: '1h', ...opts });
}

function requireAuth(req, res, next) {
  const token = req.cookies?.session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Chưa đăng nhập' });
  try {
    req.user = jwt.verify(token, getSecret());
    next();
  } catch (_e) {
    return res.status(401).json({ error: 'Phiên không hợp lệ hoặc đã hết hạn' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Không đủ quyền truy cập' });
  next();
}

module.exports = { signToken, requireAuth, requireAdmin };
